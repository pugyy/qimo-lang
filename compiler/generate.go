package main

import (
	"maps"
	"strconv"
)

func newCompiler(tree []*stmt) *compiler {
	c := &compiler{facts: initFacts(tree), defs: map[string]*stmt{}}
	seen := map[string]bool{}
	for _, k := range builtins {
		seen[k] = true
	}
	for _, t := range []string{"布尔", "数据库", "连接", "监听器", "回执"} {
		seen[t] = true
	}
	seen["列表"] = true
	for _, n := range tree {
		switch n.kind {
		case "判表", "枚举", "结构", "单位", "操作", "函数", "流程":
			id := n.id.text
			if seen[id] {
				n.id.failCode("E100", "名称「%s」已被占用", id)
			}
			seen[id] = true
			c.defs[id] = n

		}
	}
	// 直接递归结构没有有限大小，容器可以中断递归。
	path, done := map[string]bool{}, map[string]bool{}
	var visit func(*stmt)
	visit = func(s *stmt) {
		if s == nil || s.kind != "结构" || done[s.id.text] {
			return
		}
		if path[s.id.text] {
			s.id.failCode("E100", "结构不能直接包含自身")
		}
		path[s.id.text] = true
		for _, p := range s.params {
			visit(c.defs[p.typ])
		}
		done[s.id.text] = true
		delete(path, s.id.text)
	}
	for _, s := range tree {
		visit(s)
	}
	return c
}
func (c *compiler) definition(n *stmt) {
	switch n.kind {
	case "判表":
		c.analyzeTable(n)
	case "结构":
		for _, p := range n.params {
			c.checkType(p.typ, p.id)
		}
	case "函数", "操作":
		c.hasReturn = false
		c.unbounded = false
		c.fn = n
		c.genericHead(n)
		c.push()
		for _, p := range n.params {
			c.checkType(p.typ, p.id)
			c.define(p.id, value{p.typ, c.fresh()}, false)
		}
		c.checkType(n.typ, n.id)
		c.pure = true
		for _, x := range n.pre {
			c.typed(x, "布尔")
			c.assume(x)
		}
		c.pure = n.kind == "函数"
		if !c.block(n.body) && n.typ != "空" {
			n.id.failCode("E100", "「%s」有分支未返回「%s」", n.id.text, n.typ)
		}
		if len(n.post) > 0 {
			c.push()
			typ := n.typ
			if resultType(typ) {
				typ = elem(typ)
			}
			c.define(token{text: "结果"}, value{typ, "result"}, false)
			c.pure = true
			delete(c.bounds, "result")
			if c.hasReturn && !c.unbounded && c.isIntegral(n.typ) {
				c.bounds["result"] = c.returned
			}
			for _, x := range n.post {
				c.typed(x, "布尔")
				label := n.id.text + "  " + x.t.location()
				if c.isIntegral(n.typ) && c.prove(x) {
					c.proven[x] = true
					c.guaranteed = append(c.guaranteed, label)
				} else {
					c.unknown = append(c.unknown, label)
				}
			}
			c.pop()
		}
		c.pop()
		c.fn = nil
		c.pure = false
	}
}
func (c *compiler) block(body []*stmt) bool {
	c.push()
	defer c.pop()
	ended := false
	for _, s := range body {
		if ended {
			s.t.failCode("E100", "无法执行到这里")
		}
		ended = c.statement(s)
	}
	return ended
}
func (c *compiler) statement(s *stmt) bool {
	t := s.t
	switch s.kind {
	case "反推":
		d := c.tableQuery(s)
		invert(d, s.x, s.args)

	case "分辨":
		return c.choose(s)
	case "使用":
		v := c.core(s.x, "")
		if !resultType(v.typ) || !(elem(v.typ) == "数据库" || elem(v.typ) == "连接" || elem(v.typ) == "监听器" || elem(v.typ) == "通道") {
			t.failCode("E302", "使用需要资源回执")
		}
		c.push()
		defer c.pop()
		c.scoped++
		defer func() { c.scoped-- }()
		if elem(v.typ) == "通道" {
			c.channels = append(c.channels, c.groups)
			defer func() { c.channels = c.channels[:len(c.channels)-1] }()
		}
		c.define(s.id, value{elem(v.typ), c.fresh()}, false)
		return c.block(s.body)
	case "任务组":
		if c.pure {
			t.failCode("E303", "任务组限操作或入口")
		}
		c.push()
		defer c.pop()
		c.groups++
		defer func() { c.groups-- }()
		c.define(s.id, value{"任务组", c.fresh()}, false)
		return c.block(s.body)
	case "发起":
		if c.groups == 0 || s.x.kind != "call" {
			t.failCode("E107", "请在任务组中发起函数或操作调用")
		}
		d := c.defs[s.x.t.text]
		if d == nil || d.kind != "操作" && d.kind != "函数" {
			t.failCode("E107", "发起需要具名函数或操作")
		}
		v := c.core(s.x, "")
		if !c.transfer(v.typ, map[string]bool{}) || v.typ == "通道" || resultType(v.typ) {
			t.failCode("E107", "任务不能返回资源、任务或未处理的回执")
		}
		for _, a := range s.x.args {
			typ := c.types[a]
			if typ == "通道" && len(c.channels) > 0 && c.channels[len(c.channels)-1] >= c.groups {
				t.failCode("E302", "使用通道的块须包围任务组，确保所有任务先结束")
			}
			if typ != "通道" && !c.transfer(typ, map[string]bool{}) {
				t.failCode("E107", "任务间只可传值或文本通道")
			}
		}
		c.define(s.id, value{"任务[" + v.typ + "]", c.fresh()}, false)
	case "接":
		v := c.core(s.x, "")
		if !resultType(v.typ) {
			s.x.t.failCode("E302", "「接」的右侧需要回执，得到「%s」", v.typ)
		}
		id := c.fresh()

		c.push()
		c.define(s.errName, value{"文本", id + ".Problem"}, false)
		if !c.block(s.alt) {
			s.errName.failCode("E302", "失败分支必须明确返回、继续或跳出，不能带着无效值向下执行")
		}
		c.pop()

		c.define(s.id, value{elem(v.typ), id + ".Value"}, false)
	case "令":
		v := c.typed(s.x, s.typ)
		id := c.fresh()
		if !s.mut && c.isIntegral(v.typ) {
			if iv, ok := c.interval(s.x); ok {
				c.bounds[id] = iv
			}
		}
		if s.mut && (dict(v.typ) || list(v.typ)) && freshValue(s.x) && !c.escapes[s] {
			c.unique[id] = true
		}
		c.define(s.id, value{v.typ, id}, s.mut)
	case "set":
		b := c.lookup(s.id)
		if !b.mutable {
			t.failCode("E109", "「%s」只读。需要修改时请用「令 可变」", s.id.text)
		}
		if b.typ == "文本" && c.loops > 0 && s.x.kind == "binary" && s.x.t.text == "+" {
			for _, e := range s.x.args {
				if e.kind == "id" && e.t.text == s.id.text {
					c.lint = append(c.lint, t.location()+"  W201  循环反复拼接文本，请考虑先追加到列表再用拼接")
					break
				}
			}
		}
		c.typed(s.x, b.typ)
	case "expr":
		c.eval(s.x, "")
		if s.x.kind == "call" && s.x.t.text == "终止" {

			return true
		}
	case "断言":
		c.typed(s.x, "布尔")
	case "返回":
		if c.fn == nil {
			t.failCode("E100", "返回只能写在函数或操作内")
		}
		if c.scoped > 0 && !c.transfer(c.fn.typ, map[string]bool{}) {
			t.failCode("E302", "使用块不能返回资源或未确定所有权的值")
		}
		v := c.typed(s.x, c.fn.typ)
		if c.isIntegral(v.typ) {
			c.resultRange(s.x)
		}
		return true
	case "若":
		c.typed(s.x, "布尔")
		outer := c.bounds
		c.bounds = maps.Clone(outer)
		c.assume(s.x)
		a := c.block(s.body)
		c.bounds = outer
		if len(s.alt) > 0 {

			c.bounds = maps.Clone(outer)
			if s.x.kind == "binary" {
				if op, ok := map[string]string{"<": ">=", "<=": ">", ">": "<=", ">=": "<"}[s.x.t.text]; ok {
					neg := *s.x
					neg.t.text = op
					c.assume(&neg)
				}
			}
			b := c.block(s.alt)
			c.bounds = outer

			return a && b
		}

	case "当":

		c.typed(s.x, "布尔")
		c.loops++
		c.block(s.body)
		c.loops--

	case "遍历":
		v := c.eval(s.x, "")
		id := c.fresh()
		ty := "文本"
		if list(v.typ) {
			ty = elem(v.typ)
		} else if v.typ != "文本" {
			t.failCode("E100", "遍历需要列表或文本，字典请遍历键集")
		}
		c.push()
		c.define(s.id, value{ty, id}, false)
		c.loops++
		c.block(s.body)
		c.loops--
		c.pop()

	case "跳出", "继续":
		if c.loops == 0 {
			t.failCode("E100", "「%s」必须写在循环内", s.kind)
		}
		depth := 1
		if s.id.kind == "int" {
			depth, _ = strconv.Atoi(s.id.text)
		}
		if depth < 1 || depth > c.loops {
			t.failCode("E100", "没有这么多层循环，当前有 %d 层，层数须为正整数", c.loops)
		}
		return true
	case "穷举":
		c.verify(s)
	}
	return false
}
func (c *compiler) verify(s *stmt) {
	d := c.defs[s.id.text]
	if d == nil || len(d.vars) > 0 || d.kind != "函数" || len(d.post) == 0 || resultType(d.typ) {
		s.id.failCode("E303", "穷举对象必须是带保证的纯函数")
	}
	if len(d.params) != len(s.args) {
		s.id.failCode("E100", "每个参数需要一个输入域")
	}
	old := c.pure
	c.pure = true
	for i, x := range s.args {
		ty := d.params[i].typ
		if !testable(c, ty) {
			x.t.failCode("E100", "穷举支持标量和一维标量列表")
		}
		c.testDomain(x, ty)
	}
	c.pure = old
}
func generate(tree []*stmt, testing bool) []byte { return generateMode(tree, testing, false) }
func generateMode(tree []*stmt, testing, resources bool) []byte {
	return generateChecked(tree, testing, resources, nil)
}
func generateChecked(tree []*stmt, testing, resources bool, result **compiler) []byte {
	c := newCompiler(tree)
	if result != nil {
		*result = c
	}
	c.contractCycles(tree)
	c.types = map[*expr]string{}
	c.proven = map[*expr]bool{}
	c.push()
	lifted := c.constants(tree)
	for _, s := range tree {
		c.definition(s)
	}
	c.push()
	for _, s := range tree {
		if s.kind != "穷举" && !lifted[s] {
			c.statement(s)
		}
	}
	c.pop()
	for _, s := range tree {
		switch s.kind {
		case "穷举分区":
			c.tableQuery(s)
		case "测试":
			c.block(s.body)
		case "穷举":
			c.push()
			c.verify(s)
			c.pop()
		}
	}
	if resources {
		c.auditResources(tree)
	}
	access := c.permissions(tree, false)
	if len(tree) > 0 {
		tree[0].access = access
		tree[0].audit = c.report()
	}
	return c.encodeProgram(tree, lifted, testing)
}
