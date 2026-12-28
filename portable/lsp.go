package main

// LSP 3.17, stdio only. The host owns document lifetimes, URIs and framing.
// Every semantic query runs the same 契墨 sources as the Windows service.
// No editor request runs a user's program, installs packages or writes a file.

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const maxEditorFrame = 16 << 20
const editorCacheSlots = 4 // 与随行文稿.qm 的常驻查询槽保持一致

type rpcObject = map[string]any
type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}
type rpcMessage struct {
	Protocol      string          `json:"jsonrpc"`
	ID            json.RawMessage `json:"id"`
	Method        string          `json:"method"`
	Params        json.RawMessage `json:"params"`
	Result, Error json.RawMessage
}
type editorPosition struct {
	Line      int `json:"line"`
	Character int `json:"character"`
}
type editorRange struct {
	Start editorPosition `json:"start"`
	End   editorPosition `json:"end"`
}
type editorFile struct {
	URI string
}
type editorParams struct {
	RootURI          string
	WorkspaceFolders []editorFile
	Event            struct{ Added, Removed []editorFile }
	TextDocument     struct {
		URI     string
		Version *int32
		Text    *string
	}
	Text           *string
	Changes        json.RawMessage
	ContentChanges []json.RawMessage
	Position       *editorPosition
	Query, NewName string
	Context        struct{ IncludeDeclaration bool }
}
type editorDocument struct {
	uri, path, text string
	main            string // project-relative name from the last analysis
	version         int32
	lost            bool
	imports         editorInputs
	diagnostic      [sha256.Size]byte
	recheck         bool
}
type editorSession struct {
	c     compiler
	out   io.Writer
	err   error
	en    bool
	state int
	roots map[string]string
	docs  map[string]*editorDocument
	// A small LRU keeps nearby edits in separate documents from repeatedly
	// rebuilding the same workspace index. The key is a SHA-256 of the complete
	// source payload. The source payload itself is still rebuilt for each query,
	// so the cache never changes document ownership or lock semantics.
	indexCache   editorCache
	dependencies editorCache
	worker       *editorWorker
}

type editorCache []editorIndexCacheEntry

type editorIndexCacheEntry struct {
	key   [sha256.Size]byte
	index json.RawMessage
}

func (s *editorSession) cachedIndex(key [sha256.Size]byte) (json.RawMessage, bool) {
	return s.indexCache.lookup(key)
}

func (cache editorCache) lookup(key [sha256.Size]byte) (json.RawMessage, bool) {
	for i := range cache {
		if cache[i].key != key {
			continue
		}
		item := cache[i]
		copy(cache[1:i+1], cache[:i])
		cache[0] = item
		return item.index, true
	}
	return nil, false
}

func (s *editorSession) rememberIndex(key [sha256.Size]byte, index json.RawMessage) {
	s.indexCache.store(key, index)
}

func (cache *editorCache) store(key [sha256.Size]byte, index json.RawMessage) {
	if _, found := cache.lookup(key); !found {
		if len(*cache) < editorCacheSlots {
			*cache = append(*cache, editorIndexCacheEntry{})
		}
		copy((*cache)[1:], *cache)
	}
	(*cache)[0] = editorIndexCacheEntry{key: key, index: bytes.Clone(index)}
}

func readEditorFrame(r *bufio.Reader) ([]byte, error) {
	length, headerBytes := 0, 0
	for {
		line, err := r.ReadSlice('\n')
		if err != nil {
			if err == io.EOF && (len(line) > 0 || headerBytes > 0) {
				return nil, io.ErrUnexpectedEOF
			}
			return nil, err
		}
		headerBytes += len(line)
		if headerBytes > 8192 || !bytes.HasSuffix(line, []byte("\r\n")) {
			return nil, errors.New("语言服务报头无效")
		}
		if len(line) == 2 {
			break
		}
		key, value, ok := strings.Cut(string(line[:len(line)-2]), ":")
		if !ok {
			return nil, errors.New("语言服务报头缺少字段")
		}
		if strings.EqualFold(key, "Content-Length") {
			n, e := strconv.ParseUint(strings.TrimSpace(value), 10, 32)
			if e != nil || length > 0 || n == 0 || n > maxEditorFrame {
				return nil, errors.New("语言服务消息长度无效")
			}
			length = int(n)
		}
	}
	if length == 0 {
		return nil, errors.New("缺少 Content-Length")
	}
	data := make([]byte, length)
	_, err := io.ReadFull(r, data)
	if err == io.EOF {
		// The header already promised a nonempty message. Only EOF before
		// the next header is an orderly end of the transport.
		err = io.ErrUnexpectedEOF
	}
	return data, err
}
func (s *editorSession) send(obj rpcObject) {
	if s.err != nil {
		return
	}
	obj["jsonrpc"] = "2.0"
	b, err := json.Marshal(obj)
	if err == nil && len(b) > maxEditorFrame {
		err = errors.New("响应超过 16 MiB")
	}
	if err == nil {
		_, err = fmt.Fprintf(s.out, "Content-Length: %d\r\n\r\n", len(b))
	}
	if err == nil {
		_, err = s.out.Write(b)
	}
	s.err = err
}
func (s *editorSession) reject(id json.RawMessage, code int, message string) {
	if len(id) > 0 {
		s.send(rpcObject{"id": id, "error": rpcError{code, message}})
	}
}
func (c compiler) languageService(input io.Reader, output io.Writer, en bool) error {
	session, closeSession := context.WithCancel(c.ctx)
	defer closeSession()
	queue := newEditorRequests()
	go queue.read(session, input)
	s := editorSession{c: c, out: output, en: en, docs: map[string]*editorDocument{}, roots: map[string]string{}}
	defer s.stopWorker()
	for {
		// A shared dependency can have many open callers. Drain additional
		// diagnostics between client messages, never ahead of queued queries.
		if s.state == 1 && len(queue.jobs) == 0 && session.Err() == nil {
			if d := s.nextRecheck(); d != nil {
				ctx, stop := context.WithTimeout(session, 30*time.Second)
				s.c.ctx = ctx
				s.diagnose(d, s.overlays())
				stop()
				if s.err != nil {
					return s.err
				}
				continue
			}
		}
		var req *editorRequest
		select {
		case <-session.Done():
			return session.Err()
		case req = <-queue.jobs:
			if req == nil {
				return queue.err
			}
		}
		for range req.charge {
			<-queue.budget
		}
		msg := req.msg
		if msg.Method == "exit" {
			if s.state != 2 {
				return errors.New("语言服务未正常关闭")
			}
			return nil
		}
		ctx, stop := context.WithTimeout(req.ctx, 30*time.Second)
		s.c.ctx = ctx
		var result any
		failure := req.failure
		if failure == nil && ctx.Err() == nil {
			result, failure = s.dispatch(msg)
		}
		if queue.finish(req) {
			failure = &rpcError{-32800, "请求已取消"}
		} else if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			failure = &rpcError{-32803, "文稿分析超时"}
		}
		stop()
		if len(msg.ID) > 0 {
			if failure != nil {
				s.reject(msg.ID, failure.Code, failure.Message)
			} else {
				s.send(rpcObject{"id": msg.ID, "result": result})
			}
		}
		if s.err != nil {
			return s.err
		}
	}
}

func editorKey(path string) string {
	path = filepath.Clean(path)
	if runtime.GOOS == "windows" {
		return strings.ToLower(path)
	}
	return path
}
func editorPath(uri string, folder bool) (string, error) {
	bad := errors.New("需要本机 file URI")
	u, e := url.Parse(uri)
	if e != nil || len(uri) > 8192 || !strings.HasPrefix(strings.ToLower(uri), "file:///") || u.Scheme != "file" || u.Host != "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.Opaque != "" || !utf8.ValidString(u.Path) || strings.ContainsAny(u.Path, "\\\x00\r\n") || strings.Contains(u.Path, "//") {
		return "", bad
	}
	path := u.Path
	for _, part := range strings.Split(path, "/") {
		if part == "." || part == ".." {
			return "", bad
		}
	}
	if runtime.GOOS == "windows" {
		if len(path) < 4 || path[0] != '/' || path[2] != ':' || path[3] != '/' || strings.Contains(path[3:], ":") {
			return "", bad
		}
		path = path[1:]
	}
	path = filepath.Clean(filepath.FromSlash(path))
	if !filepath.IsAbs(path) || path == filepath.Dir(path) || !folder && !strings.HasSuffix(path, ".qm") {
		return "", bad
	}
	return path, nil
}
func editorURI(path string) string {
	slash := filepath.ToSlash(path)
	if runtime.GOOS == "windows" {
		slash = "/" + slash
	}
	return (&url.URL{Scheme: "file", Path: slash}).String()
}
func (s *editorSession) folders(add, remove []editorFile) {
	for _, f := range remove {
		if path, e := editorPath(f.URI, true); e == nil {
			delete(s.roots, editorKey(path))
		}
	}
	for _, f := range add {
		if path, e := editorPath(f.URI, true); e == nil && len(s.roots) < 16 {
			s.roots[editorKey(path)] = path
		}
	}
}

// Reuse only lexer output, never an old directory listing or file handle.
// readSources still reopens dependencies and checks locks on every request.
func (s *editorSession) call(cmd string, input []byte, extra []string) ([]byte, error) {
	if cmd == "工程/直接依赖" {
		if len(extra) != 1 || extra[0] != "--json" {
			return nil, errors.New("依赖分析需要 JSON 诊断")
		}
		key := sha256.Sum256(input)
		if data, ok := s.dependencies.lookup(key); ok {
			return data, s.c.ctx.Err()
		}
		result, err := s.callSlot(cmd, 0, input)
		if err == nil {
			s.dependencies.store(key, result)
		}
		return result, err
	}
	return s.callSlot(cmd, 0, input)
}

func (s *editorSession) callSlot(cmd string, slot int, input []byte) ([]byte, error) {
	if err := s.c.ctx.Err(); err != nil {
		return nil, err
	}
	if len(input) > maxEditorFrame {
		return nil, errors.New("文稿请求超过 16 MiB")
	}
	w, e := s.startWorker()
	if e != nil {
		return nil, e
	}
	out, stderr, e := w.exchange(s.c.ctx, cmd, slot, input)
	if e != nil {
		s.stopWorker()
		var r struct {
			Diagnostics []struct {
				File, Message, OriginalMessage, Code string
				Line, Column                         int
			}
		}
		if json.Unmarshal(out, &r) == nil && len(r.Diagnostics) > 0 {
			d := r.Diagnostics[0]
			if d.OriginalMessage != "" {
				d.Message += "\n" + d.OriginalMessage
			}
			return nil, &editorError{d.File, d.Code, d.Message, d.Line, d.Column}
		}
		if len(stderr) > 0 {
			return nil, errors.New(strings.TrimSpace(string(stderr)))
		}
		return nil, e
	}
	if !json.Valid(out) {
		s.stopWorker()
		return nil, errors.New("文稿分析没有返回有效 JSON")
	}
	return bytes.TrimSpace(out), nil
}
func (s *editorSession) ask(cmd string, payload any) (json.RawMessage, error) {
	buf, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	return s.call("文稿/"+cmd, buf, nil)
}

type editorError struct {
	file, code, message string
	line, column        int
}

func (e *editorError) Error() string { return e.message + " [" + e.code + "]" }
func (s *editorSession) publish(d *editorDocument, err error, closed bool) {
	list := []rpcObject{}
	if err != nil {
		code, msg, span := "E402", err.Error(), editorRange{}
		var problem *editorError
		if errors.As(err, &problem) {
			code, msg = problem.code, problem.message
			if problem.file == "" || strings.TrimPrefix(problem.file, ":工程/") == d.main {
				span, _, _ = sourceLocation(d.text, problem.line, problem.column, 1)
			} else {
				msg = fmt.Sprintf("%s:%d %s", strings.TrimPrefix(problem.file, ":工程/"), problem.line, msg)
			}
		} else {
			// The compiler translates its own diagnostics. Project reads and
			// rejected edits can fail in the host before the compiler runs.
			hint := "Cannot read the project. Check the manifest, entry file and dependencies."
			if d.lost || strings.Contains(msg, "[E321]") {
				code = "E321"
				hint = "Language service protocol error. Check Content-Length in UTF-8 bytes, document versions and UTF-16 positions. Send a full document to resynchronize."
			} else if strings.Contains(msg, "[E401]") {
				code = "E401"
				hint = "Package verification failed. Check the dependency graph, package sources and lockfile."
			}
			if s.en {
				msg = hint + "\n" + msg
			}
		}
		list = append(list, rpcObject{"range": span, "severity": 1, "code": code, "source": "契墨", "message": msg})
	}
	params := rpcObject{"uri": d.uri, "diagnostics": list}
	if !closed {
		raw, _ := json.Marshal(list)
		digest := sha256.Sum256(raw)
		if d.recheck && digest == d.diagnostic {
			return
		}
		d.diagnostic = digest
		params["version"] = d.version
	}
	s.send(rpcObject{"method": "textDocument/publishDiagnostics", "params": params})
}
func (s *editorSession) overlays() map[string]string {
	all := make(map[string]string, len(s.docs))
	for key, d := range s.docs {
		all[key] = d.text
	}
	return all
}

func (s *editorSession) sync(method, path string, p editorParams) {
	file := p.TextDocument
	key := editorKey(path)
	d := s.docs[key]
	if d != nil && d.uri != file.URI {
		return
	}
	if method == "textDocument/didClose" {
		if d != nil {
			delete(s.docs, key)
			s.publish(d, nil, true)
			s.invalidateImports(key, nil, s.overlays())
		}
		return
	}
	if method == "textDocument/didOpen" {
		if file.Text == nil || file.Version == nil || d != nil && *file.Version <= d.version {
			return
		}
		if d == nil && len(s.docs) >= 128 {
			s.publish(&editorDocument{uri: file.URI, version: *file.Version}, errors.New("已打开 128 份 [E321]"), false)
			return
		}
		d = &editorDocument{uri: file.URI, path: path, version: *file.Version}
		s.docs[key] = d
	}
	if d == nil {
		return
	}
	lose := func(err error) {
		d.lost = true
		d.recheck = false
		s.publish(d, err, false)
	}
	var text string
	switch method {
	case "textDocument/didOpen":
		text = *file.Text
	case "textDocument/didSave":
		if p.Text == nil && d.lost {
			return
		}
		text = d.text
		if p.Text != nil {
			text = *p.Text
		}
	case "textDocument/didChange":
		if file.Version == nil || *file.Version <= d.version {
			return
		}
		d.version = *file.Version
		var err error
		text, err = applyEditorChanges(d.text, d.lost, p.ContentChanges)
		if err != nil {
			lose(err)
			return
		}
	}
	total := len(text)
	for _, other := range s.docs {
		if other != d {
			total += len(other.text)
		}
	}
	if len(text) > 4<<20 || total > 16<<20 {
		lose(errors.New("单份文稿上限 4 MiB，文稿总量上限 16 MiB"))
		return
	}
	d.text = text
	d.lost = false
	d.recheck = false
	overlay := s.overlays()
	s.diagnose(d, overlay)
	s.invalidateImports(key, d, overlay)
}

func (s *editorSession) dispatch(m rpcMessage) (any, *rpcError) {
	if s.state == 2 {
		return nil, &rpcError{-32600, "服务已关闭"}
	}
	if s.state == 0 && m.Method != "initialize" {
		return nil, &rpcError{-32002, "请先初始化"}
	}
	var p editorParams
	if len(m.Params) > 0 && json.Unmarshal(m.Params, &p) != nil {
		return nil, &rpcError{-32602, "参数无效"}
	}
	switch m.Method {
	case "initialize":
		if s.state != 0 || len(m.ID) == 0 {
			return nil, &rpcError{-32600, "初始化请求无效"}
		}
		b, e := s.ask("能力", nil)
		if e != nil {
			return nil, &rpcError{-32603, e.Error()}
		}
		if p.WorkspaceFolders == nil && p.RootURI != "" {
			p.WorkspaceFolders = []editorFile{{p.RootURI}}
		}
		s.folders(p.WorkspaceFolders, nil)
		s.state = 1
		return b, nil
	case "initialized", "$/setTrace":
		return nil, nil
	case "shutdown":
		if len(m.ID) > 0 {
			s.state = 2
		}
		return nil, nil
	case "workspace/didChangeWorkspaceFolders":
		s.folders(p.Event.Added, p.Event.Removed)
		return nil, nil
	case "workspace/didChangeWatchedFiles":
		return nil, s.watched(p.Changes)
	case "workspace/symbol":
		items, e := s.symbols(p.Query)
		if e != nil {
			return nil, &rpcError{-32803, e.Error()}
		}
		return items, nil
	}
	if !strings.HasPrefix(m.Method, "textDocument/") {
		return nil, &rpcError{-32601, "未知方法"}
	}
	path, e := editorPath(p.TextDocument.URI, false)
	if e != nil {
		if m.Method == "textDocument/didOpen" {
			s.publish(&editorDocument{uri: p.TextDocument.URI}, e, false)
		}
		return nil, &rpcError{-32602, e.Error()}
	}
	switch m.Method {
	case "textDocument/didOpen", "textDocument/didChange", "textDocument/didClose", "textDocument/didSave":
		s.sync(m.Method, path, p)
		return nil, nil
	case "textDocument/prepareRename", "textDocument/rename", "textDocument/references", "textDocument/hover", "textDocument/definition", "textDocument/documentHighlight", "textDocument/completion", "textDocument/signatureHelp", "textDocument/foldingRange", "textDocument/documentSymbol", "textDocument/formatting":
	default:
		return nil, &rpcError{-32601, "未知文稿方法"}
	}
	d := s.docs[editorKey(path)]
	if d == nil || d.uri != p.TextDocument.URI {
		return nil, &rpcError{-32602, "请先打开文稿"}
	}
	cross := m.Method == "textDocument/rename" || m.Method == "textDocument/prepareRename" || m.Method == "textDocument/references"
	for _, item := range s.docs {
		if (item == d || cross) && item.lost {
			return nil, &rpcError{-32801, "文稿失步，请发送全文"}
		}
	}
	overlay := s.overlays()
	var a analysis
	var err error
	if d.recheck {
		a, err = s.diagnose(d, overlay)
	} else {
		a, err = s.analyze(path, overlay)
	}
	if cross {
		if err != nil {
			return nil, &rpcError{-32602, err.Error()}
		}
		result, e := s.crossQuery(m.Method, d, p, a, overlay)
		if e != nil {
			return nil, &rpcError{-32602, e.Error()}
		}
		return result, nil
	}
	if err != nil {
		name := filepath.Base(path)
		a = analysis{entry: sourceEntry{filepath.Dir(path), name}, src: sources{name, map[string]string{name: d.text}, map[string]string{}}, idx: json.RawMessage(`{"项目":[],"引用":[],"库":{},"项":{}}`)}
	}
	links := map[string]string{}
	for name := range a.src.Files {
		file := filepath.Join(a.entry.folder, filepath.FromSlash(name))
		if doc := s.docs[editorKey(file)]; doc != nil {
			links[name] = doc.uri
		} else {
			links[name] = editorURI(file)
		}
	}
	result, err := s.query(m, d.uri, a, links)
	if err != nil {
		return nil, &rpcError{-32603, err.Error()}
	}
	return result, nil
}

type analysis struct {
	entry sourceEntry
	src   sources
	idx   json.RawMessage
	key   [sha256.Size]byte
}

func (s *editorSession) analyze(path string, overlay map[string]string) (analysis, error) {
	return s.analyzeObserved(path, overlay, nil)
}

func (s *editorSession) analyzeObserved(path string, overlay map[string]string, observe observeSource) (analysis, error) {
	var a analysis
	if e := s.c.ctx.Err(); e != nil {
		return a, e
	}
	entry, e := locateObservedSource(path, overlay, observe)
	if e != nil {
		return a, e
	}
	a.entry = entry
	input, e := s.c.readSources(entry, "", false, overlay, s.call, observe, "--json")
	if e != nil {
		return a, e
	}
	if e = json.Unmarshal(input, &a.src); e != nil {
		return a, e
	}
	// Validate the full project snapshot and hash it below, including the
	// icon. Only source files belong in query payloads, links and references.
	for name := range a.src.Files {
		if !strings.HasSuffix(name, ".qm") {
			delete(a.src.Files, name)
		}
	}
	if e = s.c.ctx.Err(); e != nil {
		return a, e
	}
	key := sha256.Sum256(input)
	a.key = key
	if index, ok := s.cachedIndex(key); ok {
		a.idx = index
		return a, nil
	}
	a.idx, e = s.call("文稿/索引", input, nil)
	if e == nil {
		s.rememberIndex(key, a.idx)
	}
	return a, e
}
