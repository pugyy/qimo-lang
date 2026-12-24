package main

import (
	"fmt"
	"maps"
	"math"
	"math/big"
	"strconv"
	"strings"
)

// Facts are bound to unique backend IDs, never to shadowable source names.
type facts struct {
	bounds                    map[string]span
	mem                       map[*expr]span
	checks                    map[*expr]bool
	unique                    map[string]bool
	escapes                   map[*stmt]bool
	fast                      map[*expr]bool
	guaranteed, unknown, lint []string
	returned                  span
	hasReturn, unbounded      bool
}

func (c *compiler) isIntegral(ty string) bool { return ty == "整数" || c.unit(ty) && !fractional(ty) }
func literalInt(e *expr) (int64, bool) {
	if e == nil {
		return 0, false
	}
	neg := ""
	if e.kind == "unary" && e.t.text == "-" {
		neg = "-"
		e = e.args[0]
	}
	if e.kind == "quantity" {
		e = e.args[0]
	}
	if e.kind != "int" {
		return 0, false
	}
	n, err := strconv.ParseInt(neg+e.t.text, 10, 64)
	return n, err == nil
}
func (c *compiler) assume(e *expr) {
	if e.kind != "binary" {
		return
	}
	a, b := e.args[0], e.args[1]
	op := e.t.text
	if op == "且" {
		c.assume(a)
		c.assume(b)
		return
	}
	if a.kind != "id" {
		a, b = b, a
		op = map[string]string{"<": ">", "<=": ">=", ">": "<", ">=": "<=", "==": "=="}[op]
	}
	n, ok := literalInt(b)
	if a.kind != "id" || !ok || a.t.text == "真" || a.t.text == "假" || a.t.text == "空" {
		return
	}
	bind := c.lookup(a.t)
	if bind.mutable || !c.isIntegral(bind.typ) {
		return
	}
	v := span{math.MinInt64, math.MaxInt64}
	if old, ok := c.bounds[bind.code]; ok {
		v = old
	}
	switch op {
	case ">=":
		v.Lo = max(v.Lo, n)
	case ">":
		if n == math.MaxInt64 {
			return
		}
		v.Lo = max(v.Lo, n+1)
	case "<=":
		v.Hi = min(v.Hi, n)
	case "<":
		if n == math.MinInt64 {
			return
		}
		v.Hi = min(v.Hi, n-1)
	case "==":
		v.Lo = max(v.Lo, n)
		v.Hi = min(v.Hi, n)
	default:
		return
	}
	if v.Lo <= v.Hi {
		c.bounds[bind.code] = v
	}
}
func combineInterval(op string, a, b span) (span, bool) {
	if op == "%" {
		if b.Lo <= 0 && b.Hi >= 0 {
			return span{}, false
		}
		if b.Lo == math.MinInt64 {
			return span{}, false
		}
		m := max(-b.Lo, b.Hi) - 1
		return span{max(-m, min(a.Lo, int64(0))), min(m, max(a.Hi, int64(0)))}, true
	}
	out := span{math.MaxInt64, math.MinInt64}
	for _, x := range []int64{a.Lo, a.Hi} {
		for _, y := range []int64{b.Lo, b.Hi} {
			l, r := big.NewInt(x), big.NewInt(y)
			switch op {
			case "+":
				l.Add(l, r)
			case "-":
				l.Sub(l, r)
			case "*":
				l.Mul(l, r)
			default:
				return span{}, false
			}
			if !l.IsInt64() {
				return span{}, false
			}
			out.Lo = min(out.Lo, l.Int64())
			out.Hi = max(out.Hi, l.Int64())
		}
	}
	return out, true
}
func (c *compiler) interval(x *expr) (span, bool) {
	if iv, ok := c.mem[x]; ok {
		return iv, true
	}
	if n, ok := literalInt(x); ok {
		return span{n, n}, true
	}
	if x.kind == "id" {
		for i := len(c.scopes) - 1; i >= 0; i-- {
			if b, ok := c.scopes[i][x.t.text]; ok {
				if b.mutable || !c.isIntegral(b.typ) {
					return span{}, false
				}
				if v, ok := c.bounds[b.code]; ok {
					return v, true
				}
				return span{math.MinInt64, math.MaxInt64}, true
			}
		}
	}
	return span{}, false
}
func (c *compiler) arithmetic(x *expr) {
	a, ok := c.interval(x.args[0])
	b, yes := c.interval(x.args[1])
	if ok && yes {
		if iv, safe := combineInterval(x.t.text, a, b); safe {
			c.mem[x] = iv
			c.checks[x] = true
			return
		}
	}
	c.checks[x] = false

}
func (c *compiler) resultRange(x *expr) {
	iv, ok := c.interval(x)
	if !ok {
		c.unbounded = true
		return
	}
	if !c.hasReturn {
		c.returned = iv
		c.hasReturn = true
		return
	}
	c.returned = span{min(c.returned.Lo, iv.Lo), max(c.returned.Hi, iv.Hi)}
}
func (c *compiler) prove(x *expr) bool {
	if x.kind != "binary" {
		return false
	}
	l, r := x.args[0], x.args[1]
	if x.t.text == "且" {
		return c.prove(l) && c.prove(r)
	}
	a, ok := c.interval(l)
	b, yes := c.interval(r)
	if !ok || !yes {
		return false
	}
	switch x.t.text {
	case ">=":
		return a.Lo >= b.Hi
	case ">":
		return a.Lo > b.Hi
	case "<":
		return a.Hi < b.Lo
	case "<=":
		return a.Hi <= b.Lo
	case "==":
		return a.Lo == a.Hi && a == b
	case "!=":
		return a.Hi < b.Lo || b.Hi < a.Lo
	}
	return false
}
func (c *compiler) report() string {
	yes := 0
	for _, ok := range c.checks {
		if ok {
			yes++
		}
	}
	var out strings.Builder
	fmt.Fprintf(&out, "整数二元运算  静态消除 %d 处，保留运行检查 %d 处\n局部容器  免共享检查 %d 处\n保证  区间已证 %d 条，保留运行验证 %d 条（默认构建）\n", yes, len(c.checks)-yes, len(c.unique), len(c.guaranteed), len(c.guaranteed)+len(c.unknown))
	for _, line := range c.guaranteed {
		fmt.Fprintln(&out, "  区间已证  "+line)
	}
	for _, line := range c.unknown {
		fmt.Fprintln(&out, "  仅运行验证  "+line)
	}
	for _, line := range c.lint {
		fmt.Fprintln(&out, line)
	}
	return out.String()
}
func initFacts(tree []*stmt) facts {
	f := facts{bounds: map[string]span{}, mem: map[*expr]span{}, checks: map[*expr]bool{}, unique: map[string]bool{}, escapes: map[*stmt]bool{}, fast: map[*expr]bool{}}
	type scope = map[string]*stmt
	var visit func([]*stmt, scope)
	visit = func(ss []*stmt, outer scope) {
		env := maps.Clone(outer)
		var use func(*expr, bool)
		use = func(x *expr, borrow bool) {
			if x == nil {
				return
			}
			if x.kind == "id" && !borrow {
				if d := env[x.t.text]; d != nil {
					f.escapes[d] = true
				}
			}
			for i, a := range x.args {
				safe := x.kind == "index" && i == 0
				if x.kind == "call" {
					switch x.t.text {
					case "记入", "追加", "置", "取值", "键集", "长度", "映射", "并行映射", "筛选", "归并", "并行归并", "排序", "分词", "拼接":
						safe = i == 0
					case "输出", "文本", "JSON":
						safe = true
					}
				}
				use(a, safe)
			}
		}
		for _, s := range ss {
			use(s.x, false)
			for _, x := range s.args {
				use(x, false)
			}
			if s.kind == "set" && env[s.id.text] != nil {
				f.escapes[env[s.id.text]] = true
			}
			child := maps.Clone(env)
			if s.kind == "函数" || s.kind == "操作" || s.kind == "测试" {
				child = scope{}
			}
			if s.kind == "遍历" {
				delete(child, s.id.text)
			}
			visit(s.body, child)
			other := maps.Clone(env)
			if s.kind == "接" {
				delete(other, s.errName.text)
			}
			visit(s.alt, other)
			if s.kind == "令" || s.kind == "接" {
				env[s.id.text] = s
			}
		}
	}
	visit(tree, scope{})
	return f
}
