package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

func TestEditorWatchedInputs(t *testing.T) {
	ctx, stop := context.WithTimeout(t.Context(), 30*time.Second)
	defer stop()
	dir := t.TempDir()
	uri := func(name string) string { return editorURI(filepath.Join(dir, name)) }
	const body = "引入 “库.qm” 为 甲\n引入 “@读数包” 为 乙\n输出（甲.读数（）+乙.读数（））\n"
	const lib = "函数 读数（） → 整数 { 返回 7 }\n"
	lock := fmt.Sprintf(`{"读数包":%q}`, sumText([]byte(lib)))
	putFile(t, dir, "契墨.json", `{"入口":"代码/a.qm"}`)
	putFile(t, dir, "包/读数包.qm", lib)
	putFile(t, dir, lockFile, lock)
	const a, b, leaf = "代码/a.qm", "代码/b.qm", "代码/库.qm"
	var out bytes.Buffer
	s := editorSession{c: testEditorCompiler(t, ctx), state: 1, out: &out, docs: map[string]*editorDocument{}}
	defer s.stopWorker()
	send := func(method string, p rpcObject) {
		t.Helper()
		raw, err := json.Marshal(p)
		if err != nil {
			t.Fatal(err)
		}
		if _, e := s.dispatch(rpcMessage{Method: method, Params: raw}); e != nil {
			t.Fatalf("%s: %v", method, e)
		}
	}
	doc := func(method, name, text string) {
		send("textDocument/"+method, rpcObject{"textDocument": rpcObject{"uri": uri(name), "version": 7, "text": text}})
	}
	watch := func(kind int, names ...string) {
		var changes []rpcObject
		for _, name := range names {
			changes = append(changes, rpcObject{"uri": uri(name), "type": kind})
		}
		send("workspace/didChangeWatchedFiles", rpcObject{"changes": changes})
	}
	expect := func(want ...string) {
		t.Helper()
		var got []string
		r := bufio.NewReader(&out)
		for out.Len()+r.Buffered() > 0 {
			buf, err := readEditorFrame(r)
			var msg struct {
				Method string
				Params struct {
					URI         string
					Version     int
					Diagnostics []struct{ Code string }
				}
			}
			if err != nil || json.Unmarshal(buf, &msg) != nil {
				t.Fatalf("应答错误 %s %v", buf, err)
			}
			p := msg.Params
			if msg.Method != "textDocument/publishDiagnostics" || p.URI == uri(leaf) {
				continue
			}
			if p.Version != 7 || p.URI != uri(a) && p.URI != uri(b) {
				t.Fatalf("依赖变化误改文稿或版本 %s", buf)
			}
			code := ""
			for _, diag := range p.Diagnostics {
				code += diag.Code
			}
			got = append(got, code)
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("诊断 %q，预期 %q", got, want)
		}
	}
	// Both callers need a missing module. An unsaved buffer repairs both.
	// The query must pick up the second pending check before the idle loop.
	doc("didOpen", a, body)
	doc("didOpen", b, body)
	expect("E402", "E402")
	doc("didOpen", leaf, lib)
	expect("")
	doc("documentSymbol", b, "")
	expect("")
	putFile(t, dir, leaf, "函数 更名（） → 整数 { 返回 1 }\n")
	watch(2, leaf)
	expect()
	doc("didClose", leaf, "")
	doc("documentSymbol", b, "")
	expect("E501", "E501")
	putFile(t, dir, leaf, lib)
	// A directory match, unrelated URI or invalid event type cannot cause
	// a read. The actual dependency repairs both drafts once per batch.
	watch(2, "代码/其他.qm", "代码/依赖.lock")
	watch(4, leaf)
	expect()
	watch(2, leaf, leaf, lockFile)
	expect("", "")
	putFile(t, dir, lockFile, "{}")
	watch(2, lockFile)
	expect("E401", "E401")
	putFile(t, dir, lockFile, lock)
	watch(2, lockFile)
	expect("", "")
	// Creation/deletion of a nearer manifest changes @ package resolution.
	for _, name := range []string{"代码/契墨.json", graphFile} {
		putFile(t, dir, name, "{}")
		watch(1, name)
		if name == graphFile {
			expect("E401", "E401")
		} else {
			expect("E402", "E402")
		}
		if err := os.Remove(filepath.Join(dir, name)); err != nil {
			t.Fatal(err)
		}
		watch(3, name)
		expect("", "")
	}
}
