package main

import (
	"sort"
	"strings"
)

func fractional(t string) bool { return t == "小数" || strings.HasPrefix(t, "小数[") }
func dimension(t string) string {
	if t == "整数" || t == "小数" {
		return ""
	}
	if fractional(t) {
		return elem(t)
	}
	return t
}
func derived(t string) bool {
	if list(t) || dict(t) || resultType(t) {
		return false
	}
	return strings.ContainsAny(t, "·/") || strings.HasPrefix(t, "小数[")
}
func addPowers(m map[string]int, s string, sign int) {
	if s == "" {
		return
	}
	for i, part := range strings.Split(s, "/") {
		if i == 1 {
			sign = -sign
		}
		for _, key := range strings.Split(part, "·") {
			if key != "1" {
				m[key] += sign
			}
		}
	}
}
func dimensional(m map[string]int, real bool) string {
	var a, b []string
	for k, n := range m {
		for ; n > 0; n-- {
			a = append(a, k)
		}
		for ; n < 0; n++ {
			b = append(b, k)
		}
	}
	if len(a)+len(b) == 0 {
		if real {
			return "小数"
		}
		return "整数"
	}
	sort.Strings(a)
	sort.Strings(b)
	s := strings.Join(a, "·")
	if s == "" {
		s = "1"
	}
	if len(b) > 0 {
		s += "/" + strings.Join(b, "/")
	}
	if real {
		return "小数[" + s + "]"
	}
	return s
}
func (p *parser) measure(start string) string {
	real := false
	if start == "小数" && p.eat("[") {
		real = true
		start = p.id().text
		defer p.want("]")
	}
	if !real && !p.at("*") && !p.at("/") {
		return start
	}
	m := map[string]int{start: 1}
	for p.at("*") || p.at("/") {
		op := p.take()
		unit := p.id()
		delta := 1
		if op.text == "/" {
			delta = -1
			real = true
		}
		if m[unit.text]*delta < 0 {
			unit.failCode("E107", "请在类型声明中先约去相同单位")
		}
		m[unit.text] += delta
	}
	return dimensional(m, real)
}
func (c *compiler) derivedName(t string, where token) string {
	if c.derivedTypes == nil {
		c.derivedTypes = map[string]string{}
	}
	if name := c.derivedTypes[t]; name != "" {
		return name
	}
	m := map[string]int{}
	addPowers(m, dimension(t), 1)
	for u := range m {
		d := c.defs[u]
		if d == nil || d.kind != "单位" {
			where.failCode("E107", "未声明单位「%s」", u)
		}
	}
	id := c.fresh()
	c.derivedTypes[t] = id
	return id
}
func (c *compiler) measureBinary(exprNode *expr, a, b value) value {
	t := exprNode.t
	op := t.text

	for _, v := range []value{a, b} {
		if !c.unit(v.typ) && v.typ != "小数" && v.typ != "整数" {
			t.failCode("E100", "不能对 %s 与 %s 进行量纲运算", a.typ, b.typ)
		}
	}
	real := fractional(a.typ) || fractional(b.typ) || op == "/"
	lhs, rhs := dimension(a.typ), dimension(b.typ)
	m := map[string]int{}
	addPowers(m, lhs, 1)
	if op == "*" {
		addPowers(m, rhs, 1)
	} else if op == "/" {
		addPowers(m, rhs, -1)
	} else if lhs != rhs {
		t.failCode("E107", "不同单位不能直接运算「%s」与「%s」", a.typ, b.typ)
	}
	typ := dimensional(m, real)
	if len(typ) > 1024 {
		t.failCode("E107", "复合单位过长")
	}
	switch op {
	case "<", ">", "<=", ">=", "==", "!=":
		return typedValue("布尔")
	}
	if real {
		if op == "%" {
			t.failCode("E107", "带小数的量不支持取余")
		}
	} else {
		c.arithmetic(exprNode)
	}
	c.checkType(typ, t)
	return typedValue(typ)
}
