package main

import (
	"strings"
)

// 只有由字面量、前序常量和纯运算组成的只读标量才会提升。
// 在 main 的错误处理已装好后统一初始化，避免包初始化时直接崩溃。
func (c *compiler) constants(tree []*stmt) map[*stmt]bool {
	lifted := map[*stmt]bool{}
	names := map[string]bool{}
	var safe func(*expr) bool
	safe = func(x *expr) bool {
		switch x.kind {
		case "int", "float", "str":
			return true
		case "id":
			_, ok := c.scopes[0][x.t.text]
			return ok || x.t.text == "真" || x.t.text == "假"
		case "binary", "unary", "quantity":
		case "field":
			if x.args[0].kind != "id" {
				return false
			}
			d := c.defs[x.args[0].t.text]
			return d != nil && (d.flow != nil || len(d.variants) > 0)
		case "call":
			if !c.unit(x.t.text) {
				return false
			}
		default:
			return false
		}
		for _, a := range x.args {
			if !safe(a) {
				return false
			}
		}
		return true
	}

	for _, s := range tree {
		if s.kind != "令" && s.kind != "接" {
			continue
		}
		if names[s.id.text] {
			s.id.failCode("E100", "重复定义「%s」", s.id.text)
		}
		names[s.id.text] = true
		if s.kind == "令" && !s.mut && safe(s.x) {
			v := c.typed(s.x, s.typ)
			id := c.fresh()
			c.define(s.id, value{v.typ, id}, false)
			lifted[s] = true
		} else if s.imported {
			s.id.failCode("E107", "模块只支持由字面量、单位和前序常量组成的只读标量")
		}
	}

	return lifted
}

// 调用图包含函数体、契约以及筛选、映射使用的函数；普通业务递归仍然允许。
func (c *compiler) contractCycles(tree []*stmt) {
	calls := map[string][]token{}
	checks := map[string][]token{}
	var refs func(*expr, *[]token)
	refs = func(x *expr, dst *[]token) {
		if x == nil {
			return
		}
		if x.kind == "call" {
			*dst = append(*dst, x.t)
			if (x.t.text == "映射" || x.t.text == "筛选" || x.t.text == "归并" || x.t.text == "并行映射" || x.t.text == "并行归并") && len(x.args) >= 2 {
				*dst = append(*dst, x.args[len(x.args)-1].t)
				if x.t.text == "并行归并" && len(x.args) == 4 {
					*dst = append(*dst, x.args[2].t)
				}
			}
		}
		for _, a := range x.args {
			refs(a, dst)
		}
	}
	var scan func([]*stmt, *[]token)
	scan = func(nodes []*stmt, dst *[]token) {
		for _, s := range nodes {
			refs(s.x, dst)
			scan(s.body, dst)
			scan(s.alt, dst)
		}
	}
	for _, s := range tree {
		if s.kind != "函数" && s.kind != "操作" {
			continue
		}
		var all []token
		for _, xs := range [][]*expr{s.pre, s.post} {
			for _, x := range xs {
				refs(x, &all)
			}
		}
		checks[s.id.text] = all
		scan(s.body, &all)
		calls[s.id.text] = all
	}
	for _, s := range tree {
		root := s.id.text
		for _, first := range checks[root] {
			seen := map[string]bool{}
			path := []string{root}
			var visit func(string)
			visit = func(k string) {
				if k == root {
					first.failCode("E301", "契约不能调用函数自身  %s", strings.Join(append(path, k), " → "))
				}
				if seen[k] {
					return
				}
				seen[k] = true
				path = append(path, k)
				for _, t := range calls[k] {
					visit(t.text)
				}
				path = path[:len(path)-1]
			}
			visit(first.text)
		}
	}
}
