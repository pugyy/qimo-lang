package main

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func editorChange(line, col, lastLine, lastCol int, text string) json.RawMessage {
	return json.RawMessage(fmt.Sprintf(`{"range":{"start":{"line":%d,"character":%d},"end":{"line":%d,"character":%d}},"text":%q}`, line, col, lastLine, lastCol, text))
}

func TestEditorSequentialChanges(t *testing.T) {
	changes := []json.RawMessage{
		json.RawMessage(`{"text":"甲🙂乙\r\n二\r三\n"}`),
		editorChange(0, 1, 0, 3, "替换"),
		editorChange(0, 2, 1, 0, "🎉\r\n四"),
		editorChange(2, 0, 3, 0, "尾"),
		editorChange(2, 1, 2, 1, "!"),
	}
	got, err := applyEditorChanges("过期", true, changes)
	if err != nil || got != "甲替🎉\r\n四二\r尾!" {
		t.Fatalf("顺序增量 %q %v", got, err)
	}
	width := json.RawMessage(`{"range":{"start":{"line":0,"character":0},"end":{"line":1,"character":0}},"rangeLength":4,"text":"新"}`)
	if got, err = applyEditorChanges("🙂\r\n尾", false, []json.RawMessage{width}); err != nil || got != "新尾" {
		t.Fatalf("UTF-16 长度 %q %v", got, err)
	}
	if _, err = applyEditorChanges("🙂\n尾", false, []json.RawMessage{width}); err == nil {
		t.Fatal("接收了不匹配的 rangeLength")
	}
}

func TestEditorRejectedChanges(t *testing.T) {
	for _, change := range []json.RawMessage{
		editorChange(0, 1, 0, 2, ""), // split surrogate
		editorChange(-1, 0, 0, 0, "x"),
		editorChange(0, 0, 0, -1, "x"),
		editorChange(0, 0, 0, 3, "x"), // past a line
		editorChange(1, 2, 1, 2, "x"), // past EOF
		editorChange(2, 0, 2, 0, "x"),
		editorChange(1, 0, 0, 2, "x"),
		editorChange(1, 1, 1, 0, "x"),
		json.RawMessage(`{"range":{"start":{},"end":{"line":0,"character":0}},"text":""}`),
		json.RawMessage(`{"range":{},"text":"x"}`),
		json.RawMessage(`{"range":null,"text":"x"}`),
		json.RawMessage(`{"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":2}},"rangeLength":null,"text":"x"}`),
		json.RawMessage(`{"text":null}`),
		json.RawMessage(`{"text":"x","rangeLength":2}`),
	} {
		if _, err := applyEditorChanges("🙂\r\n尾", false, []json.RawMessage{change}); err == nil {
			t.Fatalf("接收无效增量 %s", change)
		}
	}
	if _, err := applyEditorChanges("旧", true, []json.RawMessage{editorChange(0, 0, 0, 0, "x")}); err == nil {
		t.Fatal("失步状态允许局部修改")
	}
	if _, err := applyEditorChanges(strings.Repeat("x", 4<<20), false, []json.RawMessage{editorChange(0, 0, 0, 0, "x"), json.RawMessage(`{"text":"短"}`)}); err == nil {
		t.Fatal("中间文稿超限仍被接受")
	}
	for _, count := range []int{0, 129} {
		if _, err := applyEditorChanges("", false, make([]json.RawMessage, count)); err == nil {
			t.Fatalf("变更条数越界 %d", count)
		}
	}
}
