package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/api"
	"github.com/tetratelabs/wazero/experimental"
	"github.com/tetratelabs/wazero/imports/wasi_snapshot_preview1"
)

func testEditorCompiler(t testing.TB, ctx context.Context) compiler {
	t.Helper()
	rt := wazero.NewRuntimeWithConfig(ctx, wazero.NewRuntimeConfig().WithMemoryLimitPages(4096).WithCloseOnContextDone(true))
	t.Cleanup(func() { rt.Close(context.Background()) })
	if _, err := wasi_snapshot_preview1.Instantiate(ctx, rt); err != nil {
		t.Fatal(err)
	}
	compiled, err := rt.CompileModule(ctx, front)
	if err != nil {
		t.Fatal(err)
	}
	return compiler{ctx, rt, compiled}
}

func TestEditorSessionViews(t *testing.T) {
	ctx, stop := context.WithTimeout(t.Context(), 30*time.Second)
	defer stop()
	s := editorSession{c: testEditorCompiler(t, ctx), out: io.Discard, docs: map[string]*editorDocument{}}
	defer s.stopWorker()
	dir := t.TempDir()
	worker, err := s.startWorker()
	if err != nil {
		t.Fatal(err)
	}
	var order []int
	for i := range editorCacheSlots {
		order = append(order, i)
	}
	order = append(order, 0, editorCacheSlots, 0)
	for _, i := range order {
		name := fmt.Sprintf("文稿%d.qm", i)
		path := filepath.Join(dir, name)
		uri := editorURI(path)
		fn := fmt.Sprintf("函数%d", i)
		overlay := map[string]string{editorKey(path): "函数 " + fn + "（） → 整数 { 返回 1 }\r\n"}
		a, err := s.analyze(path, overlay)
		if err != nil {
			t.Fatal(err)
		}
		// A warm query must need only its method and parameters. An invalid
		// local index would make JSON encoding fail if it were sent again.
		if i == 0 && worker.tick > 0 {
			a.idx = json.RawMessage("ignored")
		}
		reply, err := s.query(rpcMessage{Method: "textDocument/documentSymbol", Params: json.RawMessage("{}")}, uri, a, map[string]string{name: uri})
		if err != nil || !bytes.Contains(reply, []byte(fn)) || s.worker != worker {
			t.Fatalf("文稿 %d 查询 %s %v", i, reply, err)
		}
	}
	if len(s.indexCache) != editorCacheSlots || worker.tick != uint64(len(order)) {
		t.Fatal("索引或查询缓存未复用")
	}
	if _, err := s.call("文稿/索引", []byte("{}"), nil); err == nil || s.worker != nil {
		t.Fatal("错误请求之后未丢弃实例")
	}
	if _, err := s.ask("能力", nil); err != nil || s.worker == nil || s.worker == worker || s.worker.tick != 0 {
		t.Fatalf("实例没有干净重建 %v", err)
	}
}

func TestEditorSessionWorkspaceLinks(t *testing.T) {
	ctx, stop := context.WithTimeout(t.Context(), 30*time.Second)
	defer stop()
	s := editorSession{c: testEditorCompiler(t, ctx), out: io.Discard, docs: map[string]*editorDocument{}}
	defer s.stopWorker()
	one, two := t.TempDir(), t.TempDir()
	for _, root := range []string{one, two, one} {
		main := filepath.Join(root, "用.qm")
		dep := filepath.Join(root, "库.qm")
		overlay := map[string]string{
			editorKey(main): "引入 “库.qm” 为 方\r\n输出（方.计算（））\r\n",
			editorKey(dep):  "函数 计算（） → 整数 { 返回 1 }\r\n",
		}
		a, err := s.analyze(main, overlay)
		if err != nil {
			t.Fatal(err)
		}
		uri := editorURI(main)
		params := fmt.Sprintf(`{"textDocument":{"uri":%q},"position":{"line":1,"character":5}}`, uri)
		message := rpcMessage{Method: "textDocument/definition", Params: json.RawMessage(params)}
		links := map[string]string{"用.qm": uri, "库.qm": editorURI(dep)}
		reply, err := s.query(message, uri, a, links)
		var target editorFile
		if err != nil || json.Unmarshal(reply, &target) != nil || target.URI != editorURI(dep) {
			t.Fatalf("相同源卷跳转到错误工作区 %q %s %v", main, reply, err)
		}
	}
	if len(s.indexCache) != 1 || len(s.dependencies) != 1 || s.worker.views[0].lastUsed != 3 || s.worker.views[1].lastUsed != 2 {
		t.Fatal("同一内容应共用索引，但按工作区分开存储跳转链接")
	}
}

func TestEditorNestedProject(t *testing.T) {
	ctx, stop := context.WithTimeout(t.Context(), 30*time.Second)
	defer stop()
	dir := t.TempDir()
	main := filepath.Join(dir, "代码", "主程序.qm")
	helper := filepath.Join(dir, "代码", "同级.qm")
	dep := filepath.Join(dir, "包", "读数包.qm")
	const lib = "函数 取数（） → 整数 { 返回 7 }\n"
	putFile(t, dir, "契墨.json", `{"入口":"代码/主程序.qm"}`)
	putFile(t, dir, "代码/同级.qm", "函数 示范（） → 整数 { 返回 2 }\n")
	putFile(t, dir, "包/读数包.qm", lib)
	putFile(t, dir, lockFile, fmt.Sprintf(`{"读数包":%q}`, sumText([]byte(lib))))
	// The entry does not exist on disk yet. Its overlay must still resolve
	// imports relative to the document and packages relative to the manifest.
	const body = "引入 “@读数包” 为 库\n引入 “同级.qm” 为 辅\n输出（库.取数（））\n输出（辅.示范（））\n"
	var out bytes.Buffer
	s := editorSession{c: testEditorCompiler(t, ctx), state: 1, out: &out, en: true, docs: map[string]*editorDocument{}, roots: map[string]string{editorKey(dir): dir}}
	defer s.stopWorker()
	uri := editorURI(main)
	version := int32(1)
	text := body
	var p editorParams
	p.TextDocument.URI, p.TextDocument.Version, p.TextDocument.Text = uri, &version, &text
	s.sync("textDocument/didOpen", main, p)
	query := func(method string, line int) []byte {
		t.Helper()
		params := fmt.Sprintf(`{"textDocument":{"uri":%q},"position":{"line":%d,"character":5},"newName":"演示","context":{"includeDeclaration":true}}`, uri, line)
		reply, failure := s.dispatch(rpcMessage{Method: "textDocument/" + method, Params: json.RawMessage(params)})
		result, err := json.Marshal(reply)
		if failure != nil || err != nil {
			t.Fatalf("查询 %s 失败 %v %v", method, failure, err)
		}
		return result
	}
	for i, expected := range []string{dep, helper} {
		var target editorFile
		result := query("definition", 2+i)
		if json.Unmarshal(result, &target) != nil || target.URI != editorURI(expected) {
			t.Fatalf("未跳到 %s %s", expected, result)
		}
	}
	// The package directory is excluded from workspace scans. The definition
	// must still be included when requested alongside the reference site.
	var refs []editorFile
	result := query("references", 2)
	if json.Unmarshal(result, &refs) != nil || len(refs) != 2 || refs[0].URI != uri || refs[1].URI != editorURI(dep) {
		t.Fatalf("包引用缺少声明 %s", result)
	}
	var edits struct{ Changes map[string][]editorEdit }
	result = query("rename", 3)
	if json.Unmarshal(result, &edits) != nil || len(edits.Changes) != 2 || len(edits.Changes[uri]) != 1 || len(edits.Changes[editorURI(helper)]) != 1 {
		t.Fatalf("跨文件改名缺少声明或引用 %s", result)
	}
	out.Reset()
	version++
	p.ContentChanges = []json.RawMessage{json.RawMessage(fmt.Sprintf(`{"text":%q}`, body+"令 错 = 错误值\n"))}
	s.sync("textDocument/didChange", main, p)
	frame, err := readEditorFrame(bufio.NewReader(&out))
	var msg struct {
		Params struct {
			Diagnostics []struct {
				Range   editorRange
				Code    string
				Message string
			}
		}
	}
	if err != nil || json.Unmarshal(frame, &msg) != nil || len(msg.Params.Diagnostics) != 1 ||
		msg.Params.Diagnostics[0].Code != "E107" || msg.Params.Diagnostics[0].Range.Start != (editorPosition{4, 6}) {
		t.Fatalf("子目录文稿诊断位置错误 %s %v", frame, err)
	}
	out.Reset()
	version++
	p.ContentChanges = []json.RawMessage{json.RawMessage(`{"text":"引入 “缺失.qm” 为 辅\n"}`)}
	s.sync("textDocument/didChange", main, p)
	frame, err = readEditorFrame(bufio.NewReader(&out))
	if err != nil || json.Unmarshal(frame, &msg) != nil || len(msg.Params.Diagnostics) != 1 ||
		msg.Params.Diagnostics[0].Code != "E402" || !strings.HasPrefix(msg.Params.Diagnostics[0].Message, "Cannot read the project.") ||
		!strings.Contains(msg.Params.Diagnostics[0].Message, "缺失.qm") {
		t.Fatalf("宿主诊断应在英文提示后保留文件名 %s %v", frame, err)
	}
}

func TestEditorSyncAtomicVersion(t *testing.T) {
	ctx, stop := context.WithTimeout(t.Context(), 30*time.Second)
	defer stop()
	s := editorSession{c: testEditorCompiler(t, ctx), out: io.Discard, docs: map[string]*editorDocument{}}
	defer s.stopWorker()
	path := filepath.Join(t.TempDir(), "编辑.qm")
	uri := editorURI(path)
	d := &editorDocument{uri: uri, path: path, text: "# 🙂\r\n", version: 10}
	s.docs[editorKey(path)] = d
	change := func(version int32, edits ...json.RawMessage) {
		var p editorParams
		p.TextDocument.Version, p.TextDocument.URI = &version, uri
		p.ContentChanges = edits
		s.sync("textDocument/didChange", path, p)
	}
	replace := json.RawMessage(`{"text":"# 第二稿\r\n"}`)
	change(10, replace)
	if d.text != "# 🙂\r\n" || d.lost {
		t.Fatal("相同版本覆盖了正文")
	}
	change(11, editorChange(0, 2, 0, 4, "替换"), editorChange(1, 0, 1, 9, "越界"))
	if d.text != "# 🙂\r\n" || !d.lost || d.version != 11 {
		t.Fatal("部分应用了失败的增量，或没有记录失步版本")
	}
	change(10, replace)
	change(11, replace)
	change(12, editorChange(0, 2, 0, 4, "过期"))
	if d.text != "# 🙂\r\n" || !d.lost || d.version != 12 {
		t.Fatal("旧版全文或局部修改取消了失步状态")
	}
	change(13, replace, editorChange(0, 3, 0, 4, "三"))
	if d.text != "# 第三稿\r\n" || d.lost || d.version != 13 {
		t.Fatal("新版全文未恢复同步")
	}
	change(15, editorChange(0, 3, 0, 4, "四"))
	if d.text != "# 第四稿\r\n" || d.lost || d.version != 15 {
		t.Fatal("跳号后合法修改未生效")
	}
}

func TestEditorLockedProject(t *testing.T) {
	ctx, stop := context.WithTimeout(t.Context(), 30*time.Second)
	defer stop()
	s := editorSession{c: testEditorCompiler(t, ctx), out: io.Discard, docs: map[string]*editorDocument{}}
	defer s.stopWorker()
	dir := t.TempDir()
	path := filepath.Join(dir, "主程序.qm")
	const code = "函数 读数（） → 整数 { 返回 7 }\n"
	digest := sumText([]byte(code))
	graph := fmt.Sprintf(`{"Format":2,"Roots":{"读数包":"1.0.0"},"Packages":{"读数包":{"Name":"读数包","Version":"1.0.0","SourceSHA":%q,"BlobSHA":%q,"Minimum":"1.0.0","License":"MIT","Requires":{}}}}`,
		digest, sumText([]byte("临时归档")))
	writeLocks := func(body string) {
		putFile(t, dir, graphFile, body)
		putFile(t, dir, lockFile, fmt.Sprintf(`{"读数包":%q,":依赖":%q}`, digest, sumText([]byte(body))))
	}
	overlay := map[string]string{editorKey(path): "引入 “@读数包” 为 库\n输出（库.读数（））\n"}
	putFile(t, dir, "包/读数包.qm", code)
	writeLocks(graph)
	first, err := s.analyze(path, overlay)
	if err != nil {
		t.Fatal(err)
	}
	worker := s.worker
	if next, err := s.analyze(path, overlay); err != nil || first.key != next.key || s.worker != worker {
		t.Fatalf("已锁工程未复用同一实例与索引 %v", err)
	}
	// Every read rechecks the lock and the graph, including an index hit.
	putFile(t, dir, graphFile, graph+"\n")
	if _, err = s.analyze(path, overlay); err == nil || !strings.Contains(err.Error(), "E401") {
		t.Fatalf("未检测到依赖图摘要变更 %v", err)
	}
	writeLocks("{}")
	if _, err = s.analyze(path, overlay); err == nil || !strings.Contains(err.Error(), "E401") || s.worker != nil {
		t.Fatalf("摘要匹配时未校验依赖图内容或未停止失效实例 %v", err)
	}
	writeLocks(graph)
	if next, err := s.analyze(path, overlay); err != nil || next.key != first.key || s.worker == nil || s.worker == worker {
		t.Fatalf("恢复锁文件后未能重新分析 %v", err)
	}
	putFile(t, dir, lockFile, `{"读数包":"无效"}`)
	if _, err = s.analyze(path, overlay); err == nil || !strings.Contains(err.Error(), "E401") || s.worker != nil {
		t.Fatalf("索引命中时未重新核对项目锁 %v", err)
	}
}

func TestEditorRequestIDs(t *testing.T) {
	q := newEditorRequests()
	decode := func(raw string) *editorRequest { return q.decode(t.Context(), []byte(raw)) }
	const raw = `{"jsonrpc":"2.0","method":"workspace/symbol","id":"甲"}`
	req := decode(raw)
	if other := decode(`{"jsonrpc":"2.0","method":"workspace/symbol","id":"\u7532"}`); other.failure == nil || other.failure.Code != -32600 || q.finish(other) {
		t.Fatal("重复编号干扰待处理请求")
	}
	q.cancel(json.RawMessage(`{"id":1}`))
	if q.finish(req) {
		t.Fatal("无关编号中断请求")
	}
	q.cancel(json.RawMessage(`{"id":"甲"}`))
	next := decode(raw)
	if next.failure != nil || q.finish(next) || len(q.pending) != 0 {
		t.Fatal("过期通知取消了后续同编号请求")
	}
	for _, id := range []string{"null", "false", "1.2", "{}", "[]"} {
		bad := decode(`{"jsonrpc":"2.0","method":"x","id":` + id + `}`)
		if bad.failure == nil || bad.failure.Code != -32600 {
			t.Fatalf("接受了无效请求编号 %s", id)
		}
	}
}

func TestEditorCancellation(t *testing.T) {
	ctx, stop := context.WithTimeout(t.Context(), 30*time.Second)
	defer stop()
	// Synchronize at an actual large WASI body read. This proves the
	// cancellation interrupts a running module, without timing guesses.
	started, interrupted := make(chan struct{}), make(chan struct{})
	var once sync.Once
	factory := experimental.FunctionListenerFactoryFunc(func(def api.FunctionDefinition) experimental.FunctionListener {
		if def.Name() != "fd_read" {
			return nil
		}
		return experimental.FunctionListenerFunc(func(call context.Context, mod api.Module, _ api.FunctionDefinition, args []uint64, _ experimental.StackIterator) {
			if n, ok := mod.Memory().ReadUint32Le(uint32(args[1]) + 4); ok && n > 8192 {
				once.Do(func() {
					close(started)
					select {
					case <-call.Done():
						close(interrupted)
					case <-ctx.Done():
					}
				})
			}
		})
	})
	c := testEditorCompiler(t, experimental.WithFunctionListenerFactory(ctx, factory))
	dir := t.TempDir()
	// More than one 128-file batch, so cancellation must stop iteration
	// as well as interrupt the module processing the first batch.
	for i := range 160 {
		putFile(t, dir, fmt.Sprintf("稿%03d.qm", i), fmt.Sprintf("函数 样本%d（） → 整数 { 返回 %d }\n", i, i))
	}
	putFile(t, dir, "试.qm", strings.Repeat("# "+strings.Repeat("x", 200)+"\n", 512)+"函数 查到（） → 整数 { 返回 1 }\n")
	reader, input := io.Pipe()
	defer input.Close()
	var output bytes.Buffer
	done := make(chan error, 1)
	go func() {
		defer reader.Close()
		done <- c.languageService(reader, &output, false)
	}()
	write := func(raw string) {
		t.Helper()
		if _, err := fmt.Fprintf(input, "Content-Length: %d\r\n\r\n%s", len(raw), raw); err != nil {
			t.Fatal(err)
		}
	}
	write(fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"rootUri":%q}}`, editorURI(dir)))
	write(`{"jsonrpc":"2.0","id":2,"method":"workspace/symbol","params":{"query":""}}`)
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("工作区分析没有进入 Wasm")
	}
	write(`{"jsonrpc":"2.0","id":"2","method":"workspace/symbol","params":{"query":"查到"}}`)
	write(`{"jsonrpc":"2.0","id":"慢","method":"workspace/symbol","params":{"query":""}}`)
	write(`{"jsonrpc":"2.0","method":"$/cancelRequest","params":{"id":"\u6162"}}`)
	write(`{"jsonrpc":"2.0","method":"$/cancelRequest","params":{"id":2}}`)
	select {
	case <-interrupted:
	case <-ctx.Done():
		t.Fatal("没有中断正在运行的 Wasm")
	}
	write(`{"jsonrpc":"2.0","id":3,"method":"shutdown"}`)
	write(`{"jsonrpc":"2.0","method":"exit"}`)
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-ctx.Done():
		t.Fatal("取消后服务未恢复")
	}
	replies := bufio.NewReader(&output)
	for _, id := range []string{"1", "2", `"2"`, `"慢"`, "3"} {
		data, err := readEditorFrame(replies)
		var msg struct {
			ID, Result json.RawMessage
			Error      *rpcError
		}
		if err != nil || json.Unmarshal(data, &msg) != nil || string(msg.ID) != id {
			t.Fatalf("编号 %s 应答顺序错误 %s %v", id, data, err)
		}
		if id == "2" || id == `"慢"` {
			if msg.Error == nil || msg.Error.Code != -32800 || msg.Result != nil {
				t.Fatalf("未返回 RequestCancelled %s", data)
			}
		} else if msg.Error != nil || id == `"2"` && !bytes.Contains(msg.Result, []byte("查到")) {
			t.Fatalf("误取消或分析未恢复 %s", data)
		}
	}
	if _, err := readEditorFrame(replies); !errors.Is(err, io.EOF) {
		t.Fatal("取消通知产生额外应答")
	}
}
