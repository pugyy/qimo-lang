package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode/utf8"
)

// Keep line offsets in bytes for slicing, but convert compiler locations (one
// based Unicode scalar values) to UTF-16 code units at the protocol boundary.
type sourceLine struct {
	start int
	text  string
}

// A diagnostic or cursor lookup touches just one line. Avoid allocating
// a complete line table for a document full of short or empty lines.
func sourceLineAt(text string, line int) (sourceLine, bool) {
	zero := 0
	start, ok := editOffset(text, editPosition{&line, &zero})
	if !ok {
		return sourceLine{}, false
	}
	row := text[start:]
	if end := strings.IndexAny(row, "\r\n"); end >= 0 {
		row = row[:end]
	}
	return sourceLine{start, row}, true
}

func sourceLocation(text string, line, column, width int) (editorRange, int, int) {
	row, ok := sourceLineAt(text, line-1)
	if !ok {
		return editorRange{}, -1, -1
	}
	return row.span(line, column, width)
}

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

func (row sourceLine) span(line, column, width int) (editorRange, int, int) {
	if column < 1 {
		return editorRange{}, -1, -1
	}
	at, n, units := 0, 1, 0
	var start editorPosition
	first := -1
	for {
		if n == column {
			start = editorPosition{line - 1, units}
			first = at + row.start
		}
		if n >= column+width || at == len(row.text) {
			break
		}
		r, size := utf8.DecodeRuneInString(row.text[at:])
		at += size
		n++
		units++
		if r > 0xffff {
			units++
		}
	}
	end := editorPosition{line - 1, units}
	if first < 0 {
		start = end
	}
	return editorRange{start, end}, first, at + row.start
}

// Consecutive references usually come in source order. Resume at the last
// end position on that line, and fall back to an independent lookup for
// overlapping or out-of-order entries.
type sourceSpanCursor struct {
	line, column, offset, units int
}

func (c *sourceSpanCursor) next(lines []sourceLine, line, column, width int) (span editorRange, first, last int) {
	if c.line == line && line > 0 && column >= c.column {
		row := lines[line-1]
		row.text = row.text[c.offset:]
		row.start += c.offset
		span, first, last = row.span(line, column-c.column+1, width)
		span.Start.Character += c.units
		span.End.Character += c.units
	} else {
		span, first, last = sourceRange(lines, line, column, width)
	}
	if first >= 0 {
		row := lines[line-1]
		consumed := utf8.RuneCountInString(row.text[first-row.start : last-row.start])
		*c = sourceSpanCursor{line, column + consumed, last - row.start, span.End.Character}
	}
	return
}

func (s *editorSession) workspace(strict bool) ([]editorDocument, error) {
	seen := map[string]bool{}
	var files []editorDocument
	bytes, entries, dirs := 0, 0, 0
	full := errors.New("工作区过大，请缩小范围")
	for key, d := range s.docs {
		files = append(files, *d)
		seen[key] = true
		bytes += len(d.text)
	}
	roots := make([]string, 0, len(s.roots))
	for _, root := range s.roots {
		roots = append(roots, root)
	}
	sort.Strings(roots)
	for _, root := range roots {
		if err := s.c.ctx.Err(); err != nil {
			return nil, err
		}
		info, e := os.Lstat(root)
		if e != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			if strict {
				return nil, errors.New("工作区根不是可读本地目录")
			}
			continue
		}
		dir, e := os.OpenRoot(root)
		if e != nil {
			if strict {
				return nil, e
			}
			continue
		}
		e = fs.WalkDir(dir.FS(), ".", func(path string, d fs.DirEntry, err error) error {
			entries++
			if entries > 16384 || dirs > 512 || len(files) >= 2048 || bytes > 16<<20 {
				return full
			}
			if e := s.c.ctx.Err(); e != nil {
				return e
			}
			if err != nil {
				if strict {
					return err
				}
				return nil
			}
			if path == "." {
				return nil
			}
			name := d.Name()
			if d.Type()&os.ModeSymlink != 0 {
				return nil
			}
			skip := strings.HasPrefix(name, ".")
			switch strings.ToLower(name) {
			case "node_modules", "rebuild", "target", "toolchain", "包":
				skip = true
			}
			if d.IsDir() {
				if skip {
					return fs.SkipDir
				}
				dirs++
				return nil
			}
			if skip || !d.Type().IsRegular() || !strings.HasSuffix(name, ".qm") {
				return nil
			}
			abs := filepath.Join(root, filepath.FromSlash(path))
			key := editorKey(abs)
			if seen[key] {
				return nil
			}
			seen[key] = true
			b, e := regular(dir, path, 4<<20)
			if e != nil {
				if strict {
					return e
				}
				return nil
			}
			bytes += len(b)
			if bytes > 16<<20 {
				return full
			}
			files = append(files, editorDocument{uri: editorURI(abs), path: abs, text: string(b)})
			return nil
		})
		dir.Close()
		if e != nil {
			if strict || !errors.Is(e, full) {
				return nil, e
			}
			break
		}
	}
	sort.Slice(files, func(i, j int) bool { return files[i].uri < files[j].uri })
	return files, nil
}

func (s *editorSession) symbols(query string) ([]json.RawMessage, error) {
	files, e := s.workspace(false)
	if e != nil {
		return nil, e
	}
	result := []json.RawMessage{}
	var batch []rpcObject
	size := 0
	flush := func() error {
		if len(batch) == 0 {
			return nil
		}
		data, e := s.ask("工作区", rpcObject{"query": query, "files": batch})
		if e != nil {
			return e
		}
		var items []json.RawMessage
		if e = json.Unmarshal(data, &items); e != nil {
			return e
		}
		if len(result)+len(items) > 2048 {
			items = items[:2048-len(result)]
		}
		result = append(result, items...)
		batch = nil
		size = 0
		return nil
	}
	for _, d := range files {
		if err := s.c.ctx.Err(); err != nil {
			return nil, err
		}
		if size+len(d.text) > 2<<20 || len(batch) >= 128 {
			if e := flush(); e != nil {
				return nil, e
			}
		}
		if len(result) >= 2048 {
			break
		}
		batch = append(batch, rpcObject{"uri": d.uri, "name": filepath.Base(d.path), "text": d.text})
		size += len(d.text)
	}
	e = flush()
	return result, e
}

// The internal module identifiers are local to one compilation. Only match
// declarations by resolved physical path, position, name and kind.
type symbolSite struct {
	File   string `json:"文件"`
	Line   int    `json:"行"`
	Column int    `json:"列"`
}
type editorSymbol struct {
	Kind string     `json:"类"`
	Name string     `json:"名"`
	ID   string     `json:"内名"`
	Site symbolSite `json:"位置"`
}
type symbolUse struct {
	Line   int    `json:"行"`
	Column int    `json:"列"`
	ID     string `json:"名"`
}
type editorIndex struct {
	Items []editorSymbol `json:"项目"`
	Uses  []symbolUse    `json:"引用"`
}

func (a analysis) index(path string) (editorIndex, error) {
	var idx editorIndex
	if err := json.Unmarshal(a.idx, &idx); err != nil {
		return idx, err
	}
	if len(idx.Uses) >= 10000 {
		return idx, errors.New("引用索引不完整，请拆分文稿")
	}
	for i, sym := range idx.Items {
		name, ok := strings.CutPrefix(sym.Site.File, ":工程/")
		if !ok || !fs.ValidPath(name) {
			continue
		}
		idx.Items[i].Site.File = editorKey(filepath.Join(filepath.Dir(path), filepath.FromSlash(name)))
	}
	return idx, nil
}
func (idx editorIndex) lookup(ctx context.Context, d *editorDocument, at *editorPosition) (editorSymbol, editorRange, bool) {
	if ctx.Err() != nil || at == nil || at.Line < 0 || at.Character < 0 {
		return editorSymbol{}, editorRange{}, false
	}
	row, ok := sourceLineAt(d.text, at.Line)
	if !ok {
		return editorSymbol{}, editorRange{}, false
	}
	// Convert the cursor once. Only a possible match needs a full UTF-16
	// span, even when thousands of references share a single source line.
	zero := 0
	cursor, ok := editOffset(row.text, editPosition{&zero, &at.Character})
	if !ok {
		return editorSymbol{}, editorRange{}, false
	}
	column := utf8.RuneCountInString(row.text[:cursor]) + 1
	names := make(map[string][]editorSymbol, len(idx.Items))
	for _, sym := range idx.Items {
		if ctx.Err() != nil {
			return editorSymbol{}, editorRange{}, false
		}
		names[sym.ID] = append(names[sym.ID], sym)
	}
	for _, u := range idx.Uses {
		if ctx.Err() != nil {
			return editorSymbol{}, editorRange{}, false
		}
		if u.Line-1 != at.Line || u.Column < 1 || u.Column > column {
			continue
		}
		for _, sym := range names[u.ID] {
			width := utf8.RuneCountInString(sym.Name)
			if column-u.Column >= width {
				continue
			}
			span, first, last := row.span(u.Line, u.Column, width)
			if first >= 0 && d.text[first:last] == sym.Name && span.Start.Character <= at.Character && at.Character < span.End.Character {
				return sym, span, true
			}
		}
	}
	return editorSymbol{}, editorRange{}, false
}
func (idx editorIndex) match(sym editorSymbol) string {
	for _, item := range idx.Items {
		if item.Site == sym.Site && item.Kind == sym.Kind && item.Name == sym.Name {
			return item.ID
		}
	}
	return ""
}

type editorEdit struct {
	Range editorRange `json:"range"`
	Text  string      `json:"newText"`
}

func (s *editorSession) crossQuery(method string, d *editorDocument, p editorParams, a analysis, overlay map[string]string) (any, error) {
	idx, e := a.index(d.path)
	if e != nil {
		return nil, e
	}
	sym, span, found := idx.lookup(s.c.ctx, d, p.Position)
	if !found {
		return nil, s.c.ctx.Err()
	}
	rename := method != "textDocument/references"
	if rename {
		switch sym.Kind {
		case "函数", "操作", "规则", "判表":
		default:
			return nil, nil
		}
		if strings.Contains(filepath.ToSlash(sym.Site.File), "/包/") {
			return nil, errors.New("不可直接修改锁定包")
		}
		if method == "textDocument/prepareRename" {
			return span, nil
		}
		ok, e := s.call("文稿/验名", []byte(p.NewName), nil)
		if e != nil || string(ok) != "true" || p.NewName == sym.Name {
			return nil, errors.New("请选择一个不同且有效的新名称")
		}
	}
	files, e := s.workspace(rename)
	if e != nil {
		return nil, e
	}
	references := []rpcObject{}
	changes := map[string][]editorEdit{}
	revised := map[string]string{}
	sites := map[string][]symbolUse{}
	declaration := false
	total, count := 0, 0
	for _, file := range files {
		if err := s.c.ctx.Err(); err != nil {
			return nil, err
		}
		if !strings.Contains(file.text, sym.Name) {
			continue
		}
		total += len(file.text)
		count++
		if count > 128 || total > 4<<20 {
			return nil, errors.New("候选文件超过 128 份或 4 MiB，请缩小范围")
		}
		overlay[editorKey(file.path)] = file.text
	}
	for _, file := range files {
		if err := s.c.ctx.Err(); err != nil {
			return nil, err
		}
		if !strings.Contains(file.text, sym.Name) {
			continue
		}
		ix := idx
		if file.uri != d.uri {
			other, e := s.analyze(file.path, overlay)
			if e != nil {
				if rename {
					return nil, fmt.Errorf("无法校验 %s，%w", filepath.Base(file.path), e)
				}
				continue
			}
			if ix, e = other.index(file.path); e != nil {
				return nil, e
			}
		}
		id := ix.match(sym)
		if id == "" {
			continue
		}
		if rename {
			for _, candidate := range ix.Items {
				if candidate.Name == p.NewName {
					return nil, errors.New("新名称与已有声明冲突 " + p.NewName)
				}
			}
		}
		lines := sourceLines(file.text)
		var positions sourceSpanCursor
		width := utf8.RuneCountInString(sym.Name)
		var body strings.Builder
		cursor, previousLine, delta := 0, 0, 0
		for _, u := range ix.Uses {
			if err := s.c.ctx.Err(); err != nil {
				return nil, err
			}
			if u.ID != id {
				continue
			}
			loc, start, end := positions.next(lines, u.Line, u.Column, width)
			if start < cursor || file.text[start:end] != sym.Name {
				return nil, errors.New("引用位置已变化，请重新检查")
			}
			decl := editorKey(file.path) == sym.Site.File && sym.Site.Line == u.Line && sym.Site.Column == u.Column
			declaration = declaration || decl
			if !rename {
				if !decl || p.Context.IncludeDeclaration {
					references = append(references, rpcObject{"uri": file.uri, "range": loc})
				}
				continue
			}
			changes[file.uri] = append(changes[file.uri], editorEdit{loc, p.NewName})
			body.WriteString(file.text[cursor:start])
			body.WriteString(p.NewName)
			cursor = end
			if u.Line != previousLine {
				previousLine = u.Line
				delta = 0
			}
			sites[file.uri] = append(sites[file.uri], symbolUse{Line: u.Line, Column: u.Column + delta})
			delta += utf8.RuneCountInString(p.NewName) - utf8.RuneCountInString(sym.Name)
		}
		if cursor > 0 {
			body.WriteString(file.text[cursor:])
			revised[editorKey(file.path)] = body.String()
		}
	}
	if !rename {
		if p.Context.IncludeDeclaration && !declaration {
			for name, text := range a.src.Files {
				file := filepath.Join(filepath.Dir(d.path), filepath.FromSlash(name))
				if editorKey(file) == sym.Site.File {
					loc, start, end := sourceLocation(text, sym.Site.Line, sym.Site.Column, utf8.RuneCountInString(sym.Name))
					if start >= 0 && text[start:end] == sym.Name {
						references = append(references, rpcObject{"uri": editorURI(file), "range": loc})
					}
					break
				}
			}
		}
		return references, nil
	}
	if !declaration {
		return nil, errors.New("请把声明文件加入工作区，或打开该文件")
	}
	for key, body := range revised {
		overlay[key] = body
	}
	// Recompile the complete proposed change before returning any edit. Also
	// reject success when another binding captured a call at one of the edited sites.
	sym.Name = p.NewName
	for _, file := range files {
		if err := s.c.ctx.Err(); err != nil {
			return nil, err
		}
		if len(changes[file.uri]) == 0 {
			continue
		}
		after, e := s.analyze(file.path, overlay)
		if e != nil {
			return nil, fmt.Errorf("改名后 %s 未通过检查，%w", filepath.Base(file.path), e)
		}
		ix, e := after.index(file.path)
		if e != nil {
			return nil, e
		}
		id := ix.match(sym)
		expected := sites[file.uri]
		mismatch := errors.New("改名会改变已有调用所指的声明")
		if id == "" {
			return nil, mismatch
		}
		for _, u := range ix.Uses {
			if u.ID != id {
				continue
			}
			if len(expected) == 0 || expected[0].Line != u.Line || expected[0].Column != u.Column {
				return nil, mismatch
			}
			expected = expected[1:]
		}
		if len(expected) != 0 {
			return nil, mismatch
		}
	}
	return rpcObject{"changes": changes}, nil
}
