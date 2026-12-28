package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"strings"
	"testing"
)

func TestEditorFrame(t *testing.T) {
	for _, s := range []string{
		"Content-Length: 1\r\n\r\n",
		"Content-Length: 3\r\n\r\nxy",
		"Content-Length: 1\r\nContent-Length: 2\r\n\r\nxy",
		"Content-Length: 1\n\nx",
		"Content-Length: -3\r\n\r\n",
		"Content-Length: 16777217\r\n\r\n",
		"Header: " + strings.Repeat("a", 8200) + "\r\n\r\n",
		"Missing: length\r\n\r\n",
	} {
		if b, e := readEditorFrame(bufio.NewReader(strings.NewReader(s))); e == nil || e == io.EOF {
			t.Fatalf("accepted invalid frame %q", b)
		}
	}
	r := bufio.NewReader(strings.NewReader("content-length: 4\r\nContent-Type: utf-8\r\n\r\n🙂Content-Length: 1\r\n\r\n0"))
	for _, want := range []string{"🙂", "0"} {
		if b, e := readEditorFrame(r); e != nil || string(b) != want {
			t.Fatalf("%q %v", b, e)
		}
	}
}
func TestEditorPaths(t *testing.T) {
	path := filepath.Join(t.TempDir(), "一 份🙂#%.qm")
	uri := editorURI(path)
	if p, e := editorPath(uri, false); e != nil || p != path {
		t.Fatalf("uri %s to %s %v", uri, p, e)
	}
	for _, bad := range []string{"https://example.invalid/ab.qm", "file://server/x.qm", "file:////server/x.qm", "file:///a/../x.qm", uri + "?query", uri + "#x", uri + "%00.qm", uri + ".txt", "untitled:a.qm", "file:///"} {
		if p, e := editorPath(bad, false); e == nil {
			t.Fatalf("invalid URI %s: %s", bad, p)
		}
	}
}

// A complete line table serves as an independent reference for the
// production cursor, which keeps only a single line.
func sourceLines(text string) []sourceLine {
	lines := make([]sourceLine, 0, 32)
	start := 0
	for i := 0; i < len(text); i++ {
		if text[i] == '\n' || text[i] == '\r' {
			lines = append(lines, sourceLine{start, text[start:i]})
			if text[i] == '\r' && i+1 < len(text) && text[i+1] == '\n' {
				i++
			}
			start = i + 1
		}
	}
	return append(lines, sourceLine{start, text[start:]})
}
func sourceRange(lines []sourceLine, line, column, width int) (editorRange, int, int) {
	if line < 1 || line > len(lines) {
		return editorRange{}, -1, -1
	}
	return lines[line-1].span(line, column, width)
}

func TestEditorUnits(t *testing.T) {
	text := "标题\r\n😀中文₿🎉\r新行\n"
	lines := sourceLines(text)
	span, first, last := sourceRange(lines, 2, 2, 4)
	if len(lines) != 4 || span.Start.Character != 2 || span.End.Character != 7 || text[first:last] != "中文₿🎉" {
		t.Fatal(span, first, last)
	}
	span, first, last = sourceRange(lines, 3, 1, 2)
	if span.Start.Line != 2 || span.End.Character != 2 || text[first:last] != "新行" {
		t.Fatal(span, first, last)
	}
	if _, off, _ := sourceRange(lines, 5, 1, 2); off >= 0 {
		t.Fatal("line past end")
	}
	for line := 0; line <= len(lines)+1; line++ {
		for column := 0; column < 10; column++ {
			old, a, b := sourceRange(lines, line, column, 2)
			got, x, y := sourceLocation(text, line, column, 2)
			if old != got || a != x || b != y {
				t.Fatalf("单行与完整行表定位不一致 %d %d", line, column)
			}
		}
	}
}

func TestEditorLongLookup(t *testing.T) {
	const count = 8000
	d := editorDocument{text: "前\r\n🙂\t" + strings.Repeat("甲 ", count) + "末尾\r下一行"}
	idx := editorIndex{Items: []editorSymbol{{ID: "a", Name: "甲"}, {ID: "z", Name: "末尾"}}}
	for i := range count {
		idx.Uses = append(idx.Uses, symbolUse{Line: 2, Column: 3 + 2*i, ID: "a"})
	}
	idx.Uses = append(idx.Uses, symbolUse{Line: 2, Column: 3 + 2*count, ID: "z"})
	at := editorPosition{Line: 1, Character: 4 + 2*count}
	sym, span, found := idx.lookup(t.Context(), &d, &at)
	if !found || sym.ID != "z" || span.Start.Character != at.Character-1 || span.End.Character != at.Character+1 {
		t.Fatalf("长行补充平面字符后的定位错误 %+v %+v", sym, span)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, _, found := idx.lookup(ctx, &d, &at); found {
		t.Fatal("已取消的查找仍然返回结果")
	}
	lines := sourceLines(d.text)
	var cursor sourceSpanCursor
	for i := range count {
		span, start, end := cursor.next(d.text, 2, 3+2*i, 1)
		if span.Start.Character != 3+2*i || span.End.Character != 4+2*i || d.text[start:end] != "甲" {
			t.Fatalf("连续引用定位错误 %d %+v", i, span)
		}
	}
	for _, p := range [][3]int{{2, 1, 1}, {2, 2, 3}, {2, 2, 2}, {1, 1, 1}, {3, 3, 8}, {3, 4, 1}, {4, 1, 2}} {
		expect, a, b := sourceRange(lines, p[0], p[1], p[2])
		span, x, y := cursor.next(d.text, p[0], p[1], p[2])
		if span != expect || a != x || b != y {
			t.Fatalf("重叠或逆序引用定位不一致 %+v", p)
		}
	}
}

func TestEditorIndexCacheLRU(t *testing.T) {
	var s editorSession
	var keys [5][32]byte
	for i := range keys {
		keys[i][0] = byte(i + 1)
		s.rememberIndex(keys[i], json.RawMessage(fmt.Sprintf(`{"index":%d}`, i)))
	}
	if len(s.indexCache) != 4 {
		t.Fatalf("cache size %d", len(s.indexCache))
	}
	if _, ok := s.cachedIndex(keys[0]); ok {
		t.Fatal("oldest cache entry was retained")
	}
	if got, ok := s.cachedIndex(keys[4]); !ok || string(got) != `{"index":4}` {
		t.Fatalf("newest cache entry %q %v", got, ok)
	}
	if s.indexCache[0].key != keys[4] {
		t.Fatal("cache hit did not move entry to the front")
	}
}
