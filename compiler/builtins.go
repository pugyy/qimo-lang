package main

import (
	"strings"
)

type builtinCall struct {
	c    *compiler
	t    token
	hint string
	a    []*expr
}

func (b builtinCall) need(n int) {
	if len(b.a) != n {
		b.t.failCode("E100", "「%s」需要 %d 个参数，给了 %d 个", b.t.text, n, len(b.a))
	}
}
func (b builtinCall) arg(i int, want string) value { return b.c.typed(b.a[i], want) }
func typedValue(t string) value                    { return value{typ: t} }
func (b builtinCall) sig(t string, args ...string) value {
	b.need(len(args))
	for i, want := range args {
		b.arg(i, want)
	}
	return typedValue(t)
}

var builtinHandlers = map[string]func(builtinCall) value{}
var builtins []string

func init() {
	for _, k := range strings.Fields("分词 转拼音 转简体 转繁体") {
		builtinHandlers[k] = builtinChinese
		builtins = append(builtins, k)
	}
	for _, name := range strings.Fields("试建 试读 试存 当前时间 数据目录 输出 参数 输入 读取 写入 存在 计时 终止") {
		builtins = append(builtins, name)
		builtinHandlers[name] = builtinIO
	}
	for _, name := range strings.Fields("成功 失败 试整数 解码 JSON 边界 随机 依据 成员 试枚举 读表 制表") {
		builtins = append(builtins, name)
		builtinHandlers[name] = builtinReply
	}
	for _, name := range strings.Fields("推进 可做 已结束") {
		builtins = append(builtins, name)
		builtinHandlers[name] = builtinFlow
	}
	for _, name := range strings.Fields("面板 开窗") {
		builtins = append(builtins, name)
		builtinHandlers[name] = builtinWindow
	}
	for _, name := range strings.Fields("数量 整数 是整数 小数 绝对值 整除 范围") {
		builtins = append(builtins, name)
		builtinHandlers[name] = builtinMath
	}
	for _, name := range strings.Fields("文本 分行 分割 拼接 去空白 替换 包含 开头 结尾 大写 小写") {
		builtins = append(builtins, name)
		builtinHandlers[name] = builtinText
	}
	for _, name := range strings.Fields("并行映射 并行归并 归并 改写 筛选 映射 更新 长度 排序 字典 取值 键集 记入 追加 置") {
		builtins = append(builtins, name)
		builtinHandlers[name] = builtinColl
	}
}

func builtinIO(b builtinCall) value {
	if b.c.pure {
		b.t.failCode("E303", "纯计算中不能使用「%s」，请将副作用放到「操作」或入口", b.t.text)
	}
	switch b.t.text {
	case "试读":
		return b.sig("回执[文本]", "文本")
	case "试建", "试存":
		return b.sig("回执[布尔]", "文本", "文本")
	case "当前时间", "输入":
		return b.sig("文本")
	case "读取", "数据目录":
		return b.sig("文本", "文本")
	case "参数":
		return b.sig("列表[文本]")
	case "计时":
		return b.sig("整数")
	case "存在":
		return b.sig("布尔", "文本")
	case "写入":
		return b.sig("空", "文本", "文本")
	case "终止":
		return b.sig("空", "文本")
	case "输出":
		for j := range b.a {
			b.arg(j, "")
		}
		return typedValue("空")
	}
	panic("unknown io")
}
func builtinReply(b builtinCall) value {
	t, k, c, a := b.t, b.t.text, b.c, b.a
	switch k {
	case "依据":
		b.need(1)
		d := c.defs[a[0].t.text]
		if a[0].kind != "call" || d == nil || d.kind != "判表" {
			t.failCode("E100", "依据需要判表调用，如 依据（运费（顾客，金额））")
		}
		b.arg(0, "")
		return typedValue("文本")
	case "试枚举", "成员":
		if k == "成员" {
			b.need(1)
		} else {
			b.need(2)
		}
		ty := typeExpr(a[0])
		if len(c.choices(ty)) == 0 || ty == "布尔" {
			t.failCode("E204", "需要枚举或流程类型")
		}
		if k == "成员" {
			return typedValue("列表[" + ty + "]")
		}
		b.arg(1, "文本")
		return typedValue("回执[" + ty + "]")
	case "读表":
		return b.sig("回执[列表[列表[文本]]]", "文本")
	case "制表":
		return b.sig("回执[文本]", "列表[列表[文本]]")
	case "边界", "随机":
		t.failCode("E100", "域生成器只能用于穷举参数")
	case "成功", "失败":
		b.need(1)
		if !resultType(b.hint) {
			t.failCode("E302", "成功和失败只能用于返回回执")
		}
		if k == "成功" {
			b.arg(0, elem(b.hint))
		} else {
			b.arg(0, "文本")
		}
		return typedValue(b.hint)
	case "试整数":
		return b.sig("回执[整数]", "文本")
	case "解码":
		b.need(2)
		ty := typeExpr(a[1])
		c.checkType(ty, t)
		b.arg(0, "文本")
		return typedValue("回执[" + ty + "]")
	case "JSON":
		return b.sig("文本", "")
	}
	panic("unknown result")
}
func builtinFlow(b builtinCall) value {
	k := b.t.text
	if k == "推进" {
		b.need(2)
	} else {
		b.need(1)
	}
	v := b.arg(0, "")
	d := b.c.defs[v.typ]
	if d == nil || d.flow == nil {
		b.t.failCode("E204", "需要流程状态")
	}
	if k == "可做" {
		return typedValue("列表[文本]")
	}
	if k == "已结束" {
		return typedValue("布尔")
	}
	if a := b.a[1]; a.kind == "str" && !d.flow.event(a.t.text) {
		a.t.failCode("E204", "流程「%s」没有动作「%s」", d.id.text, a.t.text)
	}
	b.arg(1, "文本")
	return typedValue("回执[" + v.typ + "]")
}
func builtinWindow(b builtinCall) value {
	if b.t.text == "面板" {
		return b.sig("面板", "文本", "列表[文本]", "列表[文本]", "列表[文本]")
	}
	if b.c.pure {
		b.t.failCode("E303", "纯计算中不能开窗")
	}
	b.need(3)
	f := b.c.defs[b.a[2].t.text]
	if b.a[2].kind != "id" || f == nil || f.kind != "操作" || f.typ != "面板" || len(f.params) != 3 || f.params[0].typ != "文本" || f.params[1].typ != "整数" || f.params[2].typ != "文本" {
		b.t.failCode("E107", "开窗需要 操作 响应(动作:文本,索引:整数,输入值:文本) → 面板")
	}
	b.arg(0, "文本")
	b.arg(1, "文本")
	return typedValue("空")
}
func builtinMath(b builtinCall) value {
	switch b.t.text {
	case "整数":
		return b.sig("整数", "文本")
	case "是整数":
		return b.sig("布尔", "文本")
	case "整除":
		return b.sig("整数", "整数", "整数")
	case "范围":
		b.need(2)
		v := b.arg(0, "")
		b.arg(1, v.typ)
		if !b.c.isIntegral(v.typ) {
			b.t.failCode("E107", "范围需要整数单位")
		}
		return typedValue("列表[" + v.typ + "]")
	}
	b.need(1)
	v := b.arg(0, "")
	switch b.t.text {
	case "数量":
		if !b.c.unit(v.typ) {
			b.t.failCode("E107", "数量需要带单位的值")
		}
		if fractional(v.typ) {
			return typedValue("小数")
		}
		return typedValue("整数")
	case "绝对值":
		if !fractional(v.typ) && !b.c.unit(v.typ) {
			same(b.t, "整数", v.typ)
		}
		return typedValue(v.typ)
	case "小数":
		if v.typ != "整数" {
			same(b.t, "文本", v.typ)
		}
		return typedValue("小数")
	}
	panic("unknown math")
}
func builtinText(b builtinCall) value {
	switch b.t.text {
	case "文本":
		return b.sig("文本", "")
	case "分行":
		return b.sig("列表[文本]", "文本")
	case "分割":
		return b.sig("列表[文本]", "文本", "文本")
	case "拼接":
		return b.sig("文本", "列表[文本]", "文本")
	case "去空白", "大写", "小写":
		return b.sig("文本", "文本")
	case "替换":
		return b.sig("文本", "文本", "文本", "文本")
	case "包含", "开头", "结尾":
		return b.sig("布尔", "文本", "文本")
	}
	panic("unknown text")
}
func builtinColl(b builtinCall) value {
	t := b.t
	k := b.t.text
	c := b.c
	a := b.a
	hint := b.hint

	arg := b.arg
	need := b.need
	switch b.t.text {
	case "改写":
		need(3)
		v := arg(0, "")
		d := c.defs[v.typ]
		if d == nil || d.kind != "结构" || a[1].kind != "id" {
			t.failCode("E100", "改写需要结构值、字段名和新值")
		}
		for _, p := range d.params {
			if p.id.text == a[1].t.text {
				arg(2, p.typ)
				return typedValue(v.typ)
			}
		}
		a[1].t.failCode("E100", "结构「%s」没有字段「%s」", v.typ, a[1].t.text)
	case "并行归并":
		need(4)
		v, initial := arg(0, ""), arg(1, "")
		f, g := c.defs[a[2].t.text], c.defs[a[3].t.text]
		if !list(v.typ) || a[2].kind != "id" || a[3].kind != "id" || f == nil || g == nil || f.kind != "函数" || g.kind != "函数" || len(f.vars)+len(g.vars) != 0 || len(f.params) != 1 || len(g.params) != 2 || f.params[0].typ != elem(v.typ) || f.typ == "空" || resultType(f.typ) || g.params[0].typ != initial.typ || g.params[1].typ != f.typ || g.typ != initial.typ || g.typ == "空" {
			t.failCode("E303", "并行归并需要列表、初值、一元纯映射函数及二元纯归并函数")
		}
		return typedValue(initial.typ)
	case "归并":
		need(3)
		v, initial := arg(0, ""), arg(1, "")
		f := c.defs[a[2].t.text]
		if !list(v.typ) || a[2].kind != "id" || f == nil || f.kind != "函数" || len(f.vars) > 0 || len(f.params) != 2 || f.params[0].typ != initial.typ || f.params[1].typ != elem(v.typ) || f.typ != initial.typ || f.typ == "空" {
			t.failCode("E303", "归并需要列表、初值和（累计值，元素）返回累计值的纯函数")
		}
		return typedValue(initial.typ)
	case "筛选", "映射", "并行映射":
		need(2)
		v := arg(0, "")
		f := c.defs[a[1].t.text]
		if !list(v.typ) || a[1].kind != "id" || f == nil || f.kind != "函数" || len(f.vars) > 0 || len(f.params) != 1 || f.params[0].typ != elem(v.typ) || resultType(f.typ) || f.typ == "空" {
			t.failCode("E303", "需要列表及参数类型匹配的一元纯函数")
		}
		if k == "筛选" {
			same(t, "布尔", f.typ)
			return typedValue(v.typ)
		}
		if k == "并行映射" {
			return typedValue("列表[" + f.typ + "]")
		}
		return typedValue("列表[" + f.typ + "]")

	case "更新":
		need(3)
		v := arg(0, "")
		if !list(v.typ) {
			t.failCode("E107", "更新需要列表")
		}
		arg(1, "整数")
		arg(2, elem(v.typ))
		return typedValue(v.typ)
	case "长度":
		need(1)
		v := arg(0, "")
		if !list(v.typ) && !dict(v.typ) && v.typ != "文本" {
			t.failCode("E107", "长度需要文本、列表或字典")
		}
		return typedValue("整数")
	case "排序":
		need(1)
		v := arg(0, "")
		if !list(v.typ) {
			t.failCode("E100", "排序需要列表")
		}
		ty := elem(v.typ)
		if ty != "整数" && ty != "文本" && ty != "小数" && !c.unit(ty) {
			t.failCode("E107", "此元素类型不支持排序")
		}
		return typedValue(v.typ)

	case "字典":
		need(0)
		if !dict(hint) {
			t.failCode("E107", "请在声明时标注字典类型，如 字典[整数]")
		}
		c.checkType(hint, t)
		return typedValue(hint)

	case "取值", "键集":
		if k == "键集" {
			need(1)
		} else {
			need(3)
		}
		v := arg(0, "")
		if !dict(v.typ) {
			t.failCode("E100", "首个参数需要字典")
		}
		if k == "键集" {
			return typedValue("列表[文本]")
		}
		arg(1, "文本")
		arg(2, elem(v.typ))
		return typedValue(elem(v.typ))

	case "记入", "追加", "置":
		if k != "追加" {
			need(3)
		} else {
			need(2)
		}
		if a[0].kind != "id" {
			t.failCode("E109", "首个参数必须是可变变量")
		}
		b := c.lookup(a[0].t)
		if !b.mutable {
			t.failCode("E109", "只能修改「令 可变」声明的变量")
		}
		if k == "记入" {
			if !dict(b.typ) {
				t.failCode("E100", "记入需要字典")
			}
			arg(1, "文本")
			arg(2, elem(b.typ))
			return typedValue("空")
		}
		if !list(b.typ) {
			t.failCode("E109", "%s需要可变列表", k)
		}
		if k == "置" {
			arg(1, "整数")
			arg(2, elem(b.typ))
		} else {
			arg(1, elem(b.typ))
		}
		return typedValue("空")
	}
	panic("unknown collection")
}
