package main

import (
	"slices"
	"strings"
)

type imports struct {
	aliases       map[string]map[string]string
	plain, scoped map[string]bool
}

func newImports() *imports {
	return &imports{map[string]map[string]string{}, map[string]bool{}, map[string]bool{}}
}
func (m *imports) add(from, to string, name token) {
	if name.text == "" {
		m.plain[to] = true
	} else {
		if m.aliases[from] == nil {
			m.aliases[from] = map[string]string{}
		}
		a := m.aliases[from]
		if a[name.text] != "" {
			name.failCode("E100", "重复的库别名「%s」", name.text)
		}
		a[name.text] = to
		m.scoped[to] = true
	}
	if m.plain[to] && m.scoped[to] {
		problem("同一文件不能同时按普通模块和具名库引入  %s", to)
	}
}

// 具名库仅导出函数与操作。局部符号仍由编译器的词法作用域处理。
func (m *imports) link(tree []*stmt) {
	names := map[string]map[string]string{}
	for _, d := range tree {
		file := d.t.file
		if !m.scoped[file] {
			continue
		}
		switch d.kind {
		case "测试", "穷举":
			continue
		case "操作", "函数":
		default:
			d.t.failCode("E402", "具名库只允许函数、操作与测试，共享类型请用普通引入")
		}
		if d.private {
			continue
		}
		if names[file] == nil {
			names[file] = map[string]string{}
		}
		n := d.id.text
		if slices.Contains(builtins, n) || names[file][n] != "" {
			d.id.failCode("E100", "库内名称冲突「%s」", n)
		}
		d.id.text = n + "@库:" + file
		names[file][n] = d.id.text
	}
	fix := func(t *token) {
		if prefix, fn, ok := strings.Cut(t.text, "."); ok && !strings.Contains(t.text, "@") {
			file := m.aliases[t.file][prefix]
			if file == "" {
				t.failCode("E402", "未引入具名库「%s」", prefix)
			}
			key := names[file][fn]
			if key == "" {
				t.failCode("E402", "库「%s」没有公开函数或操作「%s」", prefix, fn)
			}
			t.text = key
			return
		}
		if key := names[t.file][t.text]; key != "" {
			t.text = key
		}
	}
	var walk func(*expr)
	walk = func(x *expr) {
		if x == nil {
			return
		}
		if x.kind == "call" {
			if len(x.args) > 0 && (x.t.text == "映射" || x.t.text == "筛选" || x.t.text == "归并" || x.t.text == "并行映射" || x.t.text == "并行归并" || x.t.text == "开窗") {
				if x.t.text == "并行归并" && len(x.args) == 4 {
					m1 := x.args[2]
					if m1.kind == "field" && m1.args[0].kind == "id" && m.aliases[m1.t.file][m1.args[0].t.text] != "" {
						m1.t.text = m1.args[0].t.text + "." + m1.t.text
						m1.kind = "id"
						m1.args = nil
					}
					if m1.kind == "id" {
						fix(&m1.t)
					}
				}
				last := x.args[len(x.args)-1]
				if last.kind == "field" && last.args[0].kind == "id" && m.aliases[last.t.file][last.args[0].t.text] != "" {
					last.t.text = last.args[0].t.text + "." + last.t.text
					last.kind = "id"
					last.args = nil
				}
				if last.kind == "id" {
					fix(&last.t)
				}
			}
			fix(&x.t)
		}
		for _, v := range x.args {
			walk(v)
		}
	}
	var visit func([]*stmt)
	visit = func(nodes []*stmt) {
		for _, s := range nodes {
			if s.kind == "穷举" {
				fix(&s.id)
			}
			walk(s.x)
			for _, list := range [][]*expr{s.pre, s.post, s.args} {
				for _, x := range list {
					walk(x)
				}
			}
			visit(s.body)
			visit(s.alt)
		}
	}
	visit(tree)
}
