package main

import "strings"

func init() {
	builtins = append(builtins, "等待")
	builtinHandlers["等待"] = func(b builtinCall) value {
		b.need(1)
		t := b.c.eval(b.a[0], "").typ
		if b.c.pure || !strings.HasPrefix(t, "任务[") {
			b.t.failCode("E107", "等待需要任务")
		}
		return typedValue(elem(t))
	}
}
func (c *compiler) transfer(t string, seen map[string]bool) bool {
	if list(t) || dict(t) || resultType(t) {
		return c.transfer(elem(t), seen)
	}
	if seen[t] {
		return true
	}
	seen[t] = true
	switch t {
	case "整数", "小数", "布尔", "空", "文本":
		return true
	}
	if c.unit(t) || fractional(t) {
		return true
	}
	if d := c.defs[t]; d != nil {
		if d.kind == "流程" || d.kind == "枚举" {
			return true
		}
		if d.kind == "结构" {
			for _, p := range d.params {
				if !c.transfer(p.typ, seen) {
					return false
				}
			}
			return true
		}
	}
	return false
}

func resourceAudit(body []*stmt) {
	for _, s := range body {
		var walk func(*expr)
		walk = func(x *expr) {
			if x == nil {
				return
			}
			if x.kind == "call" && (x.t.text == "通道" || x.t.text == "打开库" || x.t.text == "连接到" || x.t.text == "本机监听" || x.t.text == "接受连接") && (s.kind != "使用" || s.x != x) {
				x.t.failCode("E302", "资源检查要求使用「使用 名 = %s(...) { ... }」", x.t.text)
			}
			for _, a := range x.args {
				walk(a)
			}
		}
		walk(s.x)
		resourceAudit(s.body)
		resourceAudit(s.alt)
	}
}

func resourceType(t string) bool {
	for list(t) || dict(t) || resultType(t) {
		t = elem(t)
	}
	switch t {
	case "数据库", "连接", "监听器", "通道", "任务组":
		return true
	}
	return strings.HasPrefix(t, "任务[")
}
func (c *compiler) auditResources(tree []*stmt) {
	resourceAudit(tree)
	var visit func([]*stmt)
	visit = func(body []*stmt) {
		for _, s := range body {
			if s.kind == "结构" {
				for _, p := range s.params {
					if resourceType(p.typ) {
						p.id.failCode("E302", "资源不能进入结构字段")
					}
				}
			}
			if (s.kind == "函数" || s.kind == "操作") && resourceType(s.typ) {
				s.id.failCode("E302", "禁止返回资源")
			}
			if (s.kind == "令" || s.kind == "set" || s.kind == "返回" || s.kind == "接") && resourceType(c.types[s.x]) {
				s.t.failCode("E302", "资源只能在使用块借用，不可复制或返回")
			}
			var check func(*expr)
			check = func(x *expr) {
				if x == nil {
					return
				}
				k := x.t.text
				if x.kind == "call" && (k == "关库" || k == "断开" || k == "停止监听") {
					x.t.failCode("E302", "交给使用块关闭，不能提前释放")
				}
				for _, a := range x.args {
					if resourceType(c.types[a]) && (x.kind == "list" || x.kind == "call" && (k == "追加" || k == "记入" || k == "置" || k == "成功" || k == "更新" || k == "改写" || c.defs[k] != nil && c.defs[k].kind == "结构")) {
						x.t.failCode("E302", "资源不能存入容器或结构")
					}
					check(a)
				}
			}
			check(s.x)
			visit(s.body)
			visit(s.alt)
		}
	}
	visit(tree)
}
