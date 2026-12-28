package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/tetratelabs/wazero/api"
	"github.com/tetratelabs/wazero/experimental"
)

func BenchmarkEditorSparseReferences(b *testing.B) {
	const lines = 1 << 20
	text := strings.Repeat("\n", lines) + "目标\r\n"
	b.ReportAllocs()
	for b.Loop() {
		var c sourceSpanCursor
		_, start, end := c.next(text, lines+1, 1, 2)
		if start != lines || text[start:end] != "目标" {
			b.Fatal(start, end)
		}
	}
}

// Exercise the real project without writing its sources. One iteration edits
// the imported module, refreshes the caller and verifies its hover. Every
// eighth edit interrupts a workspace search inside the running WASI worker.
func BenchmarkEditorSession(b *testing.B) {
	cancelNext := make(chan context.CancelFunc, 1)
	factory := experimental.FunctionListenerFactoryFunc(func(def api.FunctionDefinition) experimental.FunctionListener {
		if def.Name() != "fd_read" {
			return nil
		}
		return experimental.FunctionListenerFunc(func(call context.Context, _ api.Module, _ api.FunctionDefinition, _ []uint64, _ experimental.StackIterator) {
			select {
			case cancel := <-cancelNext:
				cancel()
				select {
				case <-call.Done():
				case <-time.After(10 * time.Second):
				}
			default:
			}
		})
	})
	ctx := experimental.WithFunctionListenerFactory(b.Context(), factory)
	root, err := filepath.Abs(filepath.Join("..", "示例", "寄单"))
	if err != nil {
		b.Fatal(err)
	}
	s := editorSession{c: testEditorCompiler(b, ctx), state: 1, out: io.Discard,
		docs: map[string]*editorDocument{}, roots: map[string]string{editorKey(root): root}}
	defer s.stopWorker()
	open := func(name, prefix string) *editorDocument {
		path := filepath.Join(root, name)
		raw, err := os.ReadFile(path)
		if err != nil {
			b.Fatal(err)
		}
		body, version := prefix+string(raw), int32(1)
		var p editorParams
		p.TextDocument.URI, p.TextDocument.Text, p.TextDocument.Version = editorURI(path), &body, &version
		s.sync("textDocument/didOpen", path, p)
		return s.docs[editorKey(path)]
	}
	lib := open("列.qm", "# 000000\n")
	main := open("主程序.qm", "")
	before, _, ok := strings.Cut(main.text, "取列")
	if !ok {
		b.Fatal("寄单示例缺少取列调用")
	}
	pos := editorPosition{strings.Count(before, "\n"), utf16Length(before[strings.LastIndexByte(before, '\n')+1:])}
	raw, _ := json.Marshal(rpcObject{"textDocument": editorFile{main.uri}, "position": pos})
	hover := rpcMessage{Method: "textDocument/hover", Params: raw}
	version := int32(1)
	var p editorParams
	p.TextDocument.URI, p.TextDocument.Version = lib.uri, &version
	b.ReportAllocs()
	for b.Loop() {
		version++
		tag := fmt.Sprintf("%06d", (version-1)%1000000)
		p.ContentChanges = []json.RawMessage{editorChange(0, 2, 0, 8, tag)}
		s.sync("textDocument/didChange", lib.path, p)
		if (version-1)%8 == 0 {
			req, cancel := context.WithCancel(ctx)
			s.c.ctx = req
			cancelNext <- cancel
			_, err := s.symbols("运费")
			s.c.ctx = ctx
			if err == nil || !errors.Is(req.Err(), context.Canceled) || s.worker != nil {
				cancel()
				b.Fatal("未中断运行中的工作区检索", err)
			}
			cancel()
		}
		reply, failure := s.dispatch(hover)
		body, ok := reply.(json.RawMessage)
		if failure != nil || !ok || !bytes.Contains(body, []byte(tag)) {
			b.Fatalf("未查到当前编辑版本 %s: %s %v", tag, body, failure)
		}
	}
	runtime.GC()
	var stats runtime.MemStats
	runtime.ReadMemStats(&stats)
	runtime.KeepAlive(s)
	b.ReportMetric(float64(stats.HeapAlloc)/(1<<20), "live-MiB")
}
