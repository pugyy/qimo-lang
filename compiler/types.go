package main

import (
	"fmt"
	"slices"
	"strconv"
	"strings"
)

type value struct{ typ, code string }

type binding struct {
	value
	mutable bool
}
type compiler struct {
	scoped                            int
	channels                          []int
	entryEffects, testEffects, groups int
	types                             map[*expr]string
	proven                            map[*expr]bool
	facts
	derivedTypes map[string]string
	pinyin       bool
	defs         map[string]*stmt

	scopes        []map[string]binding
	serial, loops int

	fn   *stmt
	pure bool
}

func (c *compiler) fresh() string { c.serial++; return fmt.Sprintf("q%d", c.serial) }
func (c *compiler) push()         { c.scopes = append(c.scopes, map[string]binding{}) }
func (c *compiler) pop()          { c.scopes = c.scopes[:len(c.scopes)-1] }
func (c *compiler) define(t token, v value, mut bool) {
	s := c.scopes[len(c.scopes)-1]
	if _, ok := s[t.text]; ok {
		t.failCode("E100", "重复定义「%s」", t.text)
	}
	s[t.text] = binding{v, mut}
}
func (c *compiler) lookup(t token) binding {
	for i := len(c.scopes) - 1; i >= 0; i-- {
		if v, ok := c.scopes[i][t.text]; ok {
			return v
		}
	}
	t.failCode("E108", "找不到变量「%s」", t.text)
	return binding{}
}
func list(t string) bool   { return strings.HasPrefix(t, "列表[") }
func dict(t string) bool   { return strings.HasPrefix(t, "字典[") }
func elem(t string) string { return t[strings.IndexByte(t, '[')+1 : len(t)-1] }
func (c *compiler) unit(t string) bool {
	n := c.defs[t]
	return derived(t) || n != nil && n.kind == "单位"
}
func (c *compiler) checkType(t string, at token) {
	if c.typeVar(t) != "" {
		return
	}
	if resultType(t) || list(t) || dict(t) {
		c.checkType(elem(t), at)
		return
	}
	if derived(t) {
		c.derivedName(t, at)
		return
	}
	switch t {
	case "通道", "控件", "数据库", "连接", "监听器", "面板", "整数", "小数", "文本", "布尔", "空":
		return
	}
	if d := c.defs[t]; d != nil && (d.kind == "单位" || d.kind == "结构" || d.kind == "枚举" || d.kind == "流程") {
		return
	}
	at.failCode("E107", "未知类型「%s」", t)
}
func same(t token, want, got string) {
	if want != got {
		t.failCode("E107", "需要「%s」，得到「%s」。不同单位须显式换算", want, got)
	}
}
func (c *compiler) typed(x *expr, typ string) value {
	v := c.eval(x, typ)
	if typ != "" {
		same(x.t, typ, v.typ)
	}
	return v
}
func (c *compiler) eval(x *expr, hint string) value {
	v := c.core(x, hint)
	if resultType(v.typ) && !resultType(hint) {
		x.t.failCode("E302", "不能忽略回执。请用「接 值 = ... 否则 原因 { ... }」处理失败，或直接返回回执")
	}
	return v
}
func (c *compiler) core(x *expr, hint string) (out value) {
	defer func() {
		if c.types != nil {
			c.types[x] = out.typ
		}
	}()
	t := x.t
	k := t.text

	switch x.kind {
	case "int":
		_, e := strconv.ParseInt(k, 10, 64)
		if e != nil {
			t.failCode("E100", "整数超出 64 位有符号范围")
		}
		return typedValue("整数")
	case "float":
		_, e := strconv.ParseFloat(k, 64)
		if e != nil {
			t.failCode("E100", "小数超出范围")
		}
		return typedValue("小数")
	case "str":
		return typedValue("文本")
	case "id":
		switch k {
		case "真":
			return typedValue("布尔")
		case "假":
			return typedValue("布尔")
		case "空":
			return typedValue("空")
		}
		return c.lookup(t).value
	case "quantity":
		if !c.unit(k) {
			t.failCode("E107", "未知单位「%s」，可在文件顶层写「单位 %s」", k, k)
		}
		if x.args[0].kind == "float" {
			c.typed(x.args[0], "小数")
			return typedValue("小数[" + k + "]")
		}
		c.typed(x.args[0], "整数")
		return typedValue(k)
	case "unary":
		if k == "-" && x.args[0].kind == "int" && x.args[0].t.text == "9223372036854775808" {
			return typedValue("整数")
		}
		a := c.eval(x.args[0], "")
		if k == "~" {
			same(t, "整数", a.typ)
			return typedValue("整数")
		}
		if k != "-" {
			same(t, "布尔", a.typ)
			return typedValue("布尔")
		}
		if fractional(a.typ) {
			return typedValue(a.typ)
		}
		if !c.unit(a.typ) {
			same(t, "整数", a.typ)
		}
		return typedValue(a.typ)
	case "binary":
		return c.binary(x)
	case "call":
		out = c.call(x, hint)
		if k == "置" || k == "追加" || k == "记入" {
			c.fast[x] = c.unique[c.lookup(x.args[0].t).code]
		}
		return out
	case "list":
		ty := ""
		if list(hint) {
			ty = elem(hint)
		}

		for _, z := range x.args {
			v := c.typed(z, ty)
			ty = v.typ

		}
		if ty == "" {
			t.failCode("E107", "空列表需要标注类型，如 令 数：列表[整数] = []")
		}
		c.checkType(ty, t)
		return typedValue("列表[" + ty + "]")
	case "index":
		a := c.eval(x.args[0], "")
		c.typed(x.args[1], "整数")
		if a.typ == "文本" {
			return typedValue("文本")
		}
		if !list(a.typ) {
			t.failCode("E107", "下标只适用于列表或文本，字典请用取值")
		}
		return typedValue(elem(a.typ))
	case "field":
		if x.args[0].kind == "id" {
			if f := c.defs[x.args[0].t.text]; f != nil && len(f.variants) > 0 {
				if !slices.Contains(f.variants, k) {
					t.failCode("E204", "枚举「%s」没有成员「%s」", f.id.text, k)
				}
				return typedValue(f.id.text)
			} else if f != nil && f.flow != nil {
				if !f.flow.has(k) {
					t.failCode("E204", "流程「%s」没有状态「%s」", f.id.text, k)
				}
				return typedValue(f.id.text)
			}
		}
		a := c.eval(x.args[0], "")
		d := c.defs[a.typ]
		if d != nil && d.kind == "结构" {
			for _, f := range d.params {
				if f.id.text == k {
					return typedValue(f.typ)
				}
			}
		}
		t.failCode("E100", "「%s」没有字段「%s」", a.typ, k)
	}
	t.failCode("E100", "未知表达式")
	return value{}
}
func (c *compiler) binary(x *expr) value {
	t := x.t
	op := t.text
	a, b := c.eval(x.args[0], ""), c.eval(x.args[1], "")

	if strings.Contains(" & | ^ >> << ", " "+op+" ") {
		same(t, "整数", a.typ)
		same(t, "整数", b.typ)
		return typedValue("整数")
	}
	if op == "且" || op == "或" {
		same(t, "布尔", a.typ)
		same(t, "布尔", b.typ)
		return typedValue("布尔")
	}
	if c.unit(a.typ) || c.unit(b.typ) {
		return c.measureBinary(x, a, b)
	}
	same(t, a.typ, b.typ)
	if op == "==" || op == "!=" {
		if c.typeVar(a.typ) != "" || list(a.typ) || dict(a.typ) || a.typ == "面板" || (c.defs[a.typ] != nil && !c.unit(a.typ) && c.defs[a.typ].flow == nil && c.defs[a.typ].variants == nil) {
			t.failCode("E100", "请比较具体字段或元素")
		}
		return typedValue("布尔")
	}
	if op == "+" && a.typ == "文本" {
		return typedValue("文本")
	}
	if a.typ != "整数" && a.typ != "小数" && !c.unit(a.typ) {
		t.failCode("E100", "「%s」不支持 %s 运算", a.typ, op)
	}
	switch op {
	case "<", ">", "<=", ">=":
		return typedValue("布尔")
	}
	if op == "/" {
		return typedValue("小数")
	}
	if a.typ == "小数" {
		if op == "%" {
			t.failCode("E107", "小数不支持取余")
		}
	} else {
		c.arithmetic(x)
	}
	return typedValue(a.typ)
}
func (c *compiler) call(x *expr, hint string) value {
	t := x.t
	k := t.text
	b := builtinCall{c, t, hint, x.args}
	need, arg, sig := b.need, b.arg, b.sig
	if d := c.defs[k]; d != nil {
		if d.kind == "枚举" {
			t.failCode("E204", "枚举成员请写成「%s.%s」", k, d.variants[0])
		}
		if d.flow != nil {
			t.failCode("E204", "流程状态请写成「%s.%s」", k, d.flow.Start)
		}
		if d.kind == "操作" && c.pure {
			t.failCode("E303", "纯计算中不能调用操作「%s」", k)
		}
		if d.kind == "单位" {
			return sig(k, "整数")
		}
		need(len(d.params))
		if len(d.vars) > 0 {
			return c.genericCall(d, x)
		}
		for i, p := range d.params {
			arg(i, p.typ)
		}
		if d.kind == "结构" {
			return typedValue(k)
		}
		return typedValue(d.typ)
	}
	if handle, ok := builtinHandlers[k]; ok {
		return handle(b)
	}
	t.failCode("E107", "找不到函数或类型「%s」", k)
	return value{}
}
