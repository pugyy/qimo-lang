package main

import (
	"fmt"
	"slices"
	"strings"
)

func (c *compiler) typeVar(t string) string {
	if c.fn != nil {
		for i, p := range c.fn.vars {
			if p.text == t {
				return fmt.Sprintf("T%d", i)
			}
		}
	}
	return ""
}
func typeBase(t string) string {
	for list(t) || dict(t) || resultType(t) {
		t = elem(t)
	}
	return t
}
func fill(t string, bind map[string]string) string {
	if list(t) || dict(t) || resultType(t) {
		return strings.SplitN(t, "[", 2)[0] + "[" + fill(elem(t), bind) + "]"
	}
	if bind[t] != "" {
		return bind[t]
	}
	return t
}
func (c *compiler) genericHead(f *stmt) string {
	if len(f.vars) == 0 {
		return ""
	}
	var head []string
	for i, t := range f.vars {
		for _, v := range f.vars[:i] {
			if t.text == v.text {
				t.failCode("E107", "重复类型参数")
			}
		}
		if c.defs[t.text] != nil || slices.Contains(builtins, t.text) || t.text == "列表" || t.text == "布尔" {
			t.failCode("E107", "类型参数「%s」与现有名称冲突", t.text)
		}
		if !slices.ContainsFunc(f.params, func(p param) bool { return typeBase(p.typ) == t.text }) {
			t.failCode("E107", "需要在输入参数中使用「%s」才能推断类型", t.text)
		}
		head = append(head, c.typeVar(t.text)+" any")
	}
	return "[" + strings.Join(head, ",") + "]"
}
func (c *compiler) genericCall(d *stmt, x *expr) value {
	known := map[string]string{}
	bind := map[string]string{}
	for _, p := range d.vars {
		known[p.text] = p.text
	}

	for i, p := range d.params {
		arg := x.args[i]
		base := typeBase(p.typ)
		if known[base] == "" || bind[base] != "" {
			c.typed(arg, fill(p.typ, bind))
			continue
		}
		v := c.eval(arg, "")
		outer, actual := p.typ, v.typ
		for outer != base {
			if !(list(outer) && list(actual) || dict(outer) && dict(actual)) {
				arg.t.failCode("E100", "不能从「%s」推断「%s」", v.typ, p.typ)
			}
			outer = elem(outer)
			actual = elem(actual)
		}
		if actual == "空" {
			arg.t.failCode("E107", "不能从空结果推断类型")
		}
		bind[base] = actual

	}

	for _, p := range d.vars {
		if bind[p.text] == "" {
			x.t.failCode("E107", "无法推断类型参数「%s」", p.text)
		}
		c.checkType(bind[p.text], x.t)
	}
	return typedValue(fill(d.typ, bind))
}
