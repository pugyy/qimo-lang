package main

import (
	"fmt"
	"slices"
	"strings"
)

type arc struct{ From, Action, To string }
type flowSpec struct {
	Start                string
	Ends, States, Events []string
	Edges                []arc
	places               map[string]token
	paths                map[string][]string
}

func (f *flowSpec) has(k string) bool   { _, ok := f.places[k]; return ok }
func (f *flowSpec) event(k string) bool { return slices.Contains(f.Events, k) }
func (p *parser) flow() *flowSpec {
	f := &flowSpec{places: map[string]token{}}
	state := func() token {
		t := p.id()
		if !f.has(t.text) {
			f.places[t.text] = t
			f.States = append(f.States, t.text)
		}
		return t
	}
	p.lines()
	p.want("{")
	p.lines()
	pos := p.cur()
	seen := map[[2]string]token{}
	for !p.at("}") {
		if p.eat("起点") {
			if f.Start != "" {
				p.cur().failCode("E204", "流程只能有一个起点")
			}
			f.Start = state().text
		} else if p.eat("终点") {
			end := state()
			if slices.Contains(f.Ends, end.text) {
				end.failCode("E100", "重复终点")
			}
			f.Ends = append(f.Ends, end.text)
		} else {
			from := state()
			p.want("经")
			event := p.id()
			p.want("->")
			to := state()
			key := [2]string{from.text, event.text}
			if prev, ok := seen[key]; ok {
				event.failCode("E100", "动作冲突。「%s」经「%s」在第 %d 行已定义", from.text, event.text, prev.row)
			}
			seen[key] = event
			if !f.event(event.text) {
				f.Events = append(f.Events, event.text)
			}
			f.Edges = append(f.Edges, arc{from.text, event.text, to.text})
		}
		if !p.at("}") && !p.at("\n") && !p.eat(";") {
			p.cur().failCode("E204", "流程规则请逐行书写")
		}
		p.lines()
	}
	p.want("}")
	if f.Start == "" || len(f.Ends) == 0 || len(f.Edges) == 0 {
		pos.failCode("E204", "流程需要一个起点、至少一个终点和一条转换")
	}
	if len(f.States) > 512 || len(f.Events) > 512 {
		pos.failCode("E204", "单个流程最多 512 个状态及 512 种动作")
	}
	f.analyze()
	return f
}

// 正向搜索记录最短重放步骤，逆向搜索排除没有出口的环。
func (f *flowSpec) analyze() {
	outgoing := map[string][]arc{}
	incoming := map[string][]string{}
	for _, e := range f.Edges {
		if slices.Contains(f.Ends, e.From) {
			f.places[e.From].failCode("E100", "终点「%s」不能再发出动作", e.From)
		}
		outgoing[e.From] = append(outgoing[e.From], e)
		incoming[e.To] = append(incoming[e.To], e.From)
	}
	q := []string{f.Start}
	f.paths = map[string][]string{f.Start: {}}
	for i := 0; i < len(q); i++ {
		for _, e := range outgoing[q[i]] {
			if _, ok := f.paths[e.To]; ok {
				continue
			}
			f.paths[e.To] = append(slices.Clone(f.paths[e.From]), e.Action)
			q = append(q, e.To)
		}
	}
	endable := map[string]bool{}
	q = slices.Clone(f.Ends)
	for _, k := range q {
		endable[k] = true
	}
	for i := 0; i < len(q); i++ {
		for _, src := range incoming[q[i]] {
			if !endable[src] {
				endable[src] = true
				q = append(q, src)
			}
		}
	}
	for _, s := range f.States {
		if _, ok := f.paths[s]; !ok {
			f.places[s].failCode("E100", "从「%s」无法到达「%s」", f.Start, s)
		}
	}
	for _, s := range f.States {
		if !endable[s] {
			f.places[s].failCode("E100", "状态「%s」无法抵达任何终点，重放动作 %s", s, strings.Join(f.paths[s], " → "))
		}
	}
}
func (f *flowSpec) describe() string {
	var b strings.Builder
	fmt.Fprintf(&b, "起点 %s · 终点 %s · %d 个状态 · %d 条转换\n\n", f.Start, strings.Join(f.Ends, "、"), len(f.States), len(f.Edges))
	for _, e := range f.Edges {
		fmt.Fprintf(&b, "    %s 经 %s → %s\n", e.From, e.Action, e.To)
	}
	b.WriteString("\n从起点出发的最短动作序列\n\n")
	for _, s := range f.States {
		if s != f.Start {
			fmt.Fprintf(&b, "    %s   %s\n", s, strings.Join(f.paths[s], " → "))
		}
	}
	return b.String()
}
func resultType(t string) bool { return strings.HasPrefix(t, "回执[") }
func typeExpr(x *expr) string {
	if x.kind == "id" && x.t.text != "面板" && x.t.text != "空" {
		return x.t.text
	}
	if x.kind == "index" && x.args[0].kind == "id" {
		k := x.args[0].t.text
		if k == "列表" || k == "字典" {
			return k + "[" + typeExpr(x.args[1]) + "]"
		}
	}
	x.t.failCode("E107", "解码的第二个参数需要类型，如 列表[任务]")
	return ""
}

// 文件私有的函数通过不可由用户键入的符号区分。仅改写调用及函数引用，不修改局部变量。
func linkPrivate(tree []*stmt) {
	type key struct{ file, name string }
	symbols := map[key]string{}
	for _, s := range tree {
		if s.private {
			k := key{s.id.file, s.id.text}
			if _, ok := symbols[k]; ok {
				s.id.failCode("E100", "同一文件中私有名称重复")
			}
			if slices.Contains(builtins, s.id.text) {
				s.id.failCode("E100", "私有名称与内置函数冲突")
			}
			symbols[k] = s.id.text + "@" + s.id.file
			s.id.text = symbols[k]
		}
	}
	fix := func(t *token) {
		if x, ok := symbols[key{t.file, t.text}]; ok {
			t.text = x
		}
	}
	var walk func(*expr)
	walk = func(x *expr) {
		if x == nil {
			return
		}
		if x.kind == "call" {
			if (x.t.text == "筛选" || x.t.text == "映射" || x.t.text == "开窗" || x.t.text == "归并" || x.t.text == "并行映射" || x.t.text == "并行归并") && len(x.args) > 0 {
				if x.t.text == "并行归并" && len(x.args) == 4 && x.args[2].kind == "id" {
					fix(&x.args[2].t)
				}
				f := x.args[len(x.args)-1]
				if f.kind == "id" {
					fix(&f.t)
				}
			}
			fix(&x.t)
		}
		for _, a := range x.args {
			walk(a)
		}
	}
	var visit func([]*stmt)
	visit = func(ss []*stmt) {
		for _, s := range ss {
			if s.kind == "穷举" {
				fix(&s.id)
			}
			walk(s.x)
			for _, xs := range [][]*expr{s.pre, s.post, s.args} {
				for _, x := range xs {
					walk(x)
				}
			}
			visit(s.body)
			visit(s.alt)
		}
	}
	visit(tree)
}
