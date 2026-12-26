package main

import (
	"bufio"
	"io"
	"path/filepath"
	"strings"
	"testing"
)

func TestEditorFrame(t *testing.T) {
	for _, s := range []string{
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
}
