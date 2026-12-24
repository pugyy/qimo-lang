package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"
)

type object = map[string]any
type document struct {
	URI     string
	Text    string
	Version int
}
type request struct {
	ID     json.RawMessage
	Method string
	Params struct {
		TextDocument   document
		ContentChanges []document
		Position       struct{ Line, Character int }
	}
}

func pathOf(s string) string {
	u, e := url.Parse(s)
	mustOK(e)
	if u.Scheme != "file" || u.Host != "" && u.Host != "localhost" {
		problem("只支持本地文件")
	}
	p := u.Path
	if runtime.GOOS == "windows" {
		p = strings.TrimPrefix(p, "/")
	}
	return filepath.Clean(filepath.FromSlash(p))
}
func pos(line, ch int) object    { return object{"line": line, "character": ch} }
func segment(l, a, b int) object { return object{"start": pos(l, a), "end": pos(l, b)} }
func units(s string) int         { return len(utf16.Encode([]rune(s))) }
func offset(lines []string, t token) int {
	if t.row < 1 || t.row > len(lines) {
		return 0
	}
	r := []rune(lines[t.row-1])
	return units(string(r[:min(len(r), max(0, t.col-1))]))
}

var diagPos = regexp.MustCompile("(?m)^(.+?\\.qm):([0-9]+):([0-9]+)  (.*)$")

func inspectDocument(file string, docs map[string]string) (ds []object) {
	ds = []object{}
	lines := strings.Split(docs[file], "\n")
	defer func() {
		if e := recover(); e != nil {
			msg := fmt.Sprint(e)
			matches := diagPos.FindAllStringSubmatch(msg, -1)
			if len(matches) == 0 {
				matches = [][]string{{"", "", "1", "1", msg}}
			}
			for _, m := range matches {
				line, _ := strconv.Atoi(m[2])
				col, _ := strconv.Atoi(m[3])
				detail := m[4]
				if !strings.EqualFold(m[1], filepath.Base(file)) && m[1] != "" {
					line = 1
					col = 1
					detail = m[0]
				}
				line = min(max(1, line), len(lines))
				start := offset(lines, token{row: line, col: col})
				chars := []rune(lines[line-1])
				end := start
				if col > 0 && col <= len(chars) {
					end += utf16.RuneLen(chars[col-1])
				}
				ds = append(ds, object{"range": segment(line-1, start, end), "severity": 1, "source": "契墨", "code": codeOf(m[4]), "message": detail})
			}
		}
	}()
	tree, _ := loadGraph(file, false, docs)
	generate(tree, false)
	return
}
func notifyLSP(uri string, ds []object) {
	sendLSP(object{"method": "textDocument/publishDiagnostics", "params": object{"uri": uri, "diagnostics": ds}})
}
func sendLSP(data object) {
	data["jsonrpc"] = "2.0"
	body, err := json.Marshal(data)
	mustOK(err)
	fmt.Fprintf(os.Stdout, "Content-Length: %d\r\n\r\n", len(body))
	os.Stdout.Write(body)
}
func handleLSP(r request, docs map[string]string, closing *bool) {
	reply := func(v any) {
		if len(r.ID) > 0 {
			sendLSP(object{"id": r.ID, "result": v})
		}
	}
	fail := func(code int, s string) {
		if len(r.ID) > 0 {
			sendLSP(object{"id": r.ID, "error": object{"code": code, "message": s}})
		}
	}
	defer func() {
		if e := recover(); e != nil {
			fail(-32602, fmt.Sprint(e))
		}
	}()
	switch r.Method {
	case "initialize":
		reply(object{"capabilities": object{"textDocumentSync": 1, "documentFormattingProvider": true, "documentSymbolProvider": true, "completionProvider": object{}, "hoverProvider": true, "definitionProvider": true}, "serverInfo": object{"name": "Qimo", "version": version}})
		return
	case "shutdown":
		*closing = true
		reply(nil)
		return
	case "initialized", "$/cancelRequest":
		return
	}
	if *closing {
		fail(-32600, "语言服务已关闭")
		return
	}
	if !strings.HasPrefix(r.Method, "textDocument/") {
		fail(-32601, "不支持的方法")
		return
	}
	doc := r.Params.TextDocument
	file := pathOf(doc.URI)
	switch r.Method {
	case "textDocument/didClose":
		delete(docs, file)
		notifyLSP(doc.URI, []object{})
		return
	case "textDocument/didOpen", "textDocument/didChange":
		if r.Method == "textDocument/didChange" {
			changes := r.Params.ContentChanges
			if len(changes) == 0 {
				return
			}
			doc.Text = changes[len(changes)-1].Text
		}
		docs[file] = doc.Text
		notifyLSP(doc.URI, inspectDocument(file, docs))
		return
	}
	s, ok := docs[file]
	if !ok {
		fail(-32602, "文档未打开")
		return
	}
	lines := strings.Split(s, "\n")
	if r.Method == "textDocument/formatting" {
		reply([]object{{"range": object{"start": pos(0, 0), "end": pos(len(lines)-1, units(lines[len(lines)-1]))}, "newText": formatSource(file, s)}})
		return
	}
	if r.Method == "textDocument/completion" {
		opts := append(strings.Fields("函数 操作 令 可变 返回 结构 单位 枚举 判表 反推 穷举分区 流程 要求 保证 分辨 若 否则 遍历 测试 穷举 断言"), builtins...)
		func() {
			defer func() { recover() }()
			for _, x := range parse(file, s) {
				if x.id.kind == "id" {
					opts = append(opts, x.id.text)
				}
			}
		}()
		slices.Sort(opts)
		out := []object{}
		for _, v := range slices.Compact(opts) {
			out = append(out, object{"label": v})
		}
		reply(out)
		return
	}
	var key string
	for _, t := range scan(file, s) {
		if t.kind == "id" && r.Params.Position.Line == t.row-1 {
			start := offset(lines, t)
			if r.Params.Position.Character >= start && r.Params.Position.Character < start+units(t.text) {
				key = t.text
			}
		}
	}
	out := []object{}
	for _, n := range parse(file, s) {
		if n.id.kind != "id" || !slices.Contains([]string{"函数", "操作", "令", "单位", "枚举", "判表", "流程", "结构"}, n.kind) {
			continue
		}
		t := n.id
		start := offset(lines, t)
		area := segment(t.row-1, start, start+units(t.text))
		if t.text == key {
			if r.Method == "textDocument/definition" {
				reply(object{"uri": doc.URI, "range": area})
				return
			}
			if r.Method == "textDocument/hover" {
				reply(object{"contents": object{"kind": "plaintext", "value": strings.TrimSpace(lines[t.row-1])}})
				return
			}
		}
		out = append(out, object{"name": t.text, "kind": 12, "detail": n.kind, "range": area, "selectionRange": area})
	}
	switch r.Method {
	case "textDocument/documentSymbol":
		reply(out)
	case "textDocument/hover", "textDocument/definition":
		reply(nil)
	default:
		fail(-32601, "不支持的方法")
	}
}
func serveLanguage() int {
	reader := bufio.NewReader(os.Stdin)
	docs := map[string]string{}
	closed := false
	for {
		length := -1
		for {
			line, err := reader.ReadString('\n')
			if err == io.EOF {
				return 0
			}
			mustOK(err)
			if strings.TrimSpace(line) == "" {
				break
			}
			name, val, _ := strings.Cut(line, ":")
			if strings.EqualFold(name, "Content-Length") {
				length, err = strconv.Atoi(strings.TrimSpace(val))
				mustOK(err)
			}
		}
		if length < 0 || length > 16<<20 {
			problem("语言服务消息长度无效")
		}
		b := make([]byte, length)
		_, e := io.ReadFull(reader, b)
		mustOK(e)
		var req request
		if json.Unmarshal(b, &req) != nil {
			sendLSP(object{"id": nil, "error": object{"code": -32700, "message": "无效 JSON"}})
			continue
		}
		if req.Method == "exit" {
			if closed {
				return 0
			}
			return 1
		}
		handleLSP(req, docs, &closed)
	}
}
