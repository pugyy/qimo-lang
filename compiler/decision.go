package main

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"slices"
	"strconv"
	"strings"
)

type span struct{ Lo, Hi int64 }
type axis struct {
	Name, Type string
	Names      []string
}
type row struct {
	Pos         token
	Ranges      []span
	Result, Why string
	Sample      []int64
}
type decision struct {
	Axes   []axis
	Rows   []*row
	Cells  int
	Cuts   [][]int64
	Grid   []int
	Output axis
}

func (p *parser) separator() {
	if !p.at("}") && !p.at("\n") && !p.eat(";") {
		p.cur().failCode("E100", "每项请另起一行")
	}
	p.lines()
}
func (p *parser) enumDecl() []string {
	p.lines()
	p.want("{")
	p.lines()
	var vals []string
	for !p.at("}") {
		t := p.id()
		if t.text == "任意" || slices.Contains(vals, t.text) {
			t.failCode("E204", "枚举项重复或与「任意」冲突")
		}
		vals = append(vals, t.text)
		if !p.eat(",") && !p.at("}") && !p.at("\n") {
			p.cur().failCode("E204", "枚举项之间需要逗号或换行")
		}
		p.lines()
	}
	if len(vals) == 0 {
		p.cur().failCode("E204", "枚举不能为空")
	}
	p.want("}")
	return vals
}
func (p *parser) readTable(s *stmt) {
	if len(s.params) == 0 || s.typ == "空" || resultType(s.typ) {
		s.id.failCode("E107", "判表需要参数和明确的标量结果类型")
	}
	p.lines()
	p.want("{")
	p.lines()
	for !p.at("}") {
		arm := &stmt{t: p.cur(), kind: "判行"}
		modern := s.t.text == "规则"
		if modern {
			p.want("当")
		}
		for i := range s.params {
			if i > 0 {
				p.want(",")
			}
			arm.args = append(arm.args, p.condition())
		}
		if modern {
			p.want("则")
		} else {
			p.want("->")
		}
		arm.x = p.expression(1)
		if modern {
			p.want("因")
		} else {
			p.want("据")
		}
		arm.id = p.take()
		if arm.id.kind != "str" || strings.TrimSpace(arm.id.text) == "" {
			arm.id.failCode("E100", "请在「据」后写明判定理由")
		}
		s.body = append(s.body, arm)
		p.separator()
	}
	p.want("}")
	if len(s.body) == 0 {
		s.id.failCode("E100", "判表不能为空")
	}
}
func (c *compiler) choices(ty string) []string {
	if ty == "布尔" {
		return []string{"假", "真"}
	}
	if d := c.defs[ty]; d != nil {
		if d.flow != nil {
			return d.flow.States
		}
		return d.variants
	}
	return nil
}
func (c *compiler) axis(p param) axis {
	a := axis{p.id.text, p.typ, c.choices(p.typ)}
	if len(a.Names) == 0 && p.typ != "整数" && (!c.unit(p.typ) || fractional(p.typ)) {
		p.id.failCode("E204", "判表参数只接受枚举、流程、布尔、整数和整数单位，得到「%s」", p.typ)
	}
	return a
}
func (a axis) domain() span {
	if len(a.Names) > 0 {
		return span{0, int64(len(a.Names) - 1)}
	}
	return span{math.MinInt64, math.MaxInt64}
}
func (a axis) unit() string {
	if a.Type == "整数" {
		return ""
	}
	return a.Type
}
func (a axis) display(n int64) string {
	if len(a.Names) > 0 {
		return a.Names[n]
	}
	return strconv.FormatInt(n, 10) + a.unit()
}
func (a axis) lit(n int64) string {
	if len(a.Names) > 0 && a.Type != "布尔" {
		return a.Type + "." + a.display(n)
	}
	return a.display(n)
}
func (a axis) parse(x *expr) int64 {
	if len(a.Names) > 0 {
		if x.kind == "field" && a.Type == "布尔" {
			x.t.failCode("E100", "布尔请使用真或假")
		}
		if x.kind != "id" && !(x.kind == "field" && x.args[0].kind == "id" && x.args[0].t.text == a.Type) {
			x.t.failCode("E100", "需要「%s」的成员", a.Type)
		}
		i := slices.Index(a.Names, x.t.text)
		if i < 0 {
			x.t.failCode("E100", "「%s」没有成员「%s」，可选 %s", a.Type, x.t.text, strings.Join(a.Names, "、"))
		}
		return int64(i)
	}
	sign := ""
	if x.kind == "unary" && x.t.text == "-" {
		sign = "-"
		x = x.args[0]
	}
	if a.Type != "整数" {
		if x.kind != "quantity" || x.t.text != a.Type {
			x.t.failCode("E107", "判表需要「%s」单位的整数常量", a.Type)
		}
		x = x.args[0]
	}
	if x.kind != "int" {
		x.t.failCode("E100", "需要「%s」整数常量", a.Type)
	}
	n, err := strconv.ParseInt(sign+x.t.text, 10, 64)
	if err != nil {
		x.t.failCode("E100", "判表边界超出整数范围")
	}
	return n
}
func (a axis) pattern(b *expr) span {
	r := a.domain()
	if b.kind == "*" {
		return r
	}
	if len(a.Names) > 0 && b.kind != "=" {
		b.t.failCode("E204", "枚举、流程和布尔只能按成员或任意匹配")
	}
	n := a.parse(b.args[0])
	switch b.kind {
	case "=":
		r = span{n, n}
	case "至":
		r = span{n, a.parse(b.args[1])}
	case "<":
		if n == math.MinInt64 {
			b.t.failCode("E203", "判表区间为空")
		}
		r.Hi = n - 1
	case ">":
		if n == math.MaxInt64 {
			b.t.failCode("E203", "判表区间为空")
		}
		r.Lo = n + 1
	case ">=":
		r.Lo = n
	case "<=":
		r.Hi = n
	}
	if r.Lo > r.Hi {
		b.t.failCode("E203", "判表区间为空")
	}
	return r
}
func (d *decision) witness(v []int64) string {
	out := []string{}
	for i, a := range d.Axes {
		out = append(out, a.lit(v[i]))
	}
	return strings.Join(out, "，")
}
func (d *decision) match(v []int64) (hit, other *row) {
outer:
	for _, r := range d.Rows {
		for i, b := range r.Ranges {
			if v[i] < b.Lo || v[i] > b.Hi {
				continue outer
			}
		}
		if hit != nil {
			return hit, r
		}
		hit = r
	}
	return
}

// 各列按全部规则的闭区间起点与终点后一位切分。每个笛卡尔积内命中集合不变。
func partition(t token, tables []*decision, visit func([]span, []int64)) int {
	axes := tables[0].Axes
	cuts := make([][]int64, len(axes))
	count := 1
	cost := 0
	for _, d := range tables {
		cost += len(d.Rows)
	}
	for i, a := range axes {
		points := []int64{a.domain().Lo}
		for _, d := range tables {
			for _, r := range d.Rows {
				b := r.Ranges[i]
				points = append(points, b.Lo)
				if b.Hi < a.domain().Hi {
					points = append(points, b.Hi+1)
				}
			}
		}
		slices.Sort(points)
		cuts[i] = slices.Compact(points)
		if len(cuts[i]) > 100000/count {
			t.failCode("E203", "判表分区超过十万，请拆分判表")
		}
		count *= len(cuts[i])
	}
	if len(axes) > 64 || cost > 30000000/count/len(axes) {
		t.failCode("E203", "判表过大，请拆分规则")
	}
	rect := make([]span, len(axes))
	v := make([]int64, len(axes))
	var walk func(int)
	walk = func(i int) {
		if i == len(axes) {
			visit(rect, v)
			return
		}
		for j, lo := range cuts[i] {
			hi := axes[i].domain().Hi
			if j+1 < len(cuts[i]) {
				hi = cuts[i][j+1] - 1
			}
			rect[i] = span{lo, hi}
			v[i] = max(lo, min(int64(0), hi))
			walk(i + 1)
		}
	}
	walk(0)
	return count
}
func (c *compiler) analyzeTable(s *stmt) *decision {
	d := &decision{}
	for _, p := range s.params {
		d.Axes = append(d.Axes, c.axis(p))
	}
	for _, arm := range s.body {
		r := &row{Pos: arm.t, Why: arm.id.text}
		for i, b := range arm.args {
			r.Ranges = append(r.Ranges, d.Axes[i].pattern(b))
		}
		if s.typ == "文本" {
			if arm.x.kind != "str" {
				arm.x.t.failCode("E100", "判表文本结果需要文本字面量")
			}
			r.Result = quote(arm.x.t.text)

		} else {
			a := c.axis(param{s.id, s.typ})
			n := a.parse(arm.x)
			r.Result = a.lit(n)

		}
		d.Rows = append(d.Rows, r)
	}
	if s.typ != "文本" {
		d.Output = c.axis(param{s.id, s.typ})
	}
	d.Cuts = make([][]int64, len(d.Axes))
	ids := map[*row]int{}
	for i, r := range d.Rows {
		ids[r] = i
	}
	d.Cells = partition(s.id, []*decision{d}, func(rect []span, v []int64) {
		for i, b := range rect {
			if len(d.Cuts[i]) == 0 || b.Lo > d.Cuts[i][len(d.Cuts[i])-1] {
				d.Cuts[i] = append(d.Cuts[i], b.Lo)
			}
		}
		r, other := d.match(v)
		if r == nil {
			s.id.failCode("E201", "判表漏判  %s（%s）没有对应规则", s.id.text, d.witness(v))
		}
		if other != nil {
			other.Pos.failCode("E202", "判表冲突  %s（%s）同时命中第 %d 行和第 %d 行", s.id.text, d.witness(v), r.Pos.row, other.Pos.row)
		}
		d.Grid = append(d.Grid, ids[r])
		if r.Sample == nil {
			r.Sample = slices.Clone(v)
		}
	})
	s.table = d
	return d
}
func (d *decision) summary(name string) string {
	return fmt.Sprintf("判表「%s」覆盖 %d 个分区，%d 条规则，无遗漏、无重叠", name, d.Cells, len(d.Rows))
}
func (d *decision) describe(name string) string {
	var b strings.Builder
	fmt.Fprintln(&b, d.summary(name))
	for _, r := range d.Rows {
		fmt.Fprintf(&b, "  第 %d 行  %s（%s） → %s   %s\n", r.Pos.row, name, d.witness(r.Sample), r.Result, r.Why)
	}
	return b.String()
}
func selectTable(tree []*stmt, name string) *stmt {
	for _, s := range tree {
		if s.table != nil && s.id.text == name {
			return s
		}
	}
	problem("找不到判表「%s」", name)
	return nil
}
func tryTable(tree []*stmt, args []string) {
	if len(args) == 0 {
		problem("试判需要判表名及各列的值")
	}
	s := selectTable(tree, args[0])
	d := s.table
	if len(args) != len(d.Axes)+1 {
		s.id.failCode("E100", "试判需要 %d 个输入", len(d.Axes))
	}
	var v []int64
	for i, a := range d.Axes {
		p := parser{ts: scan(a.Name, args[i+1])}
		x := p.expression(1)
		if p.cur().kind != "end" {
			p.cur().failCode("E100", "试判每列只接受一个值")
		}
		v = append(v, a.parse(x))
	}
	r, _ := d.match(v)
	fmt.Printf("%s（%s） → %s\n依据  %s\n命中  %s\n", s.id.text, d.witness(v), r.Result, r.Why, r.Pos.location())
}
func compareTables(old, next *stmt) {
	a, b := old.table, next.table
	if old.typ != next.typ || len(a.Axes) != len(b.Axes) {
		next.id.failCode("E100", "判表签名不一致")
	}
	for i, x := range a.Axes {
		y := b.Axes[i]
		if x.Name != y.Name || x.Type != y.Type || !slices.Equal(x.Names, y.Names) {
			next.id.failCode("E100", "判表输入列或成员不一致")
		}
	}
	changed, reword := 0, 0
	total := partition(next.id, []*decision{a, b}, func(rect []span, v []int64) {
		r, _ := a.match(v)
		z, _ := b.match(v)
		if r.Result == z.Result && r.Why == z.Why {
			return
		}
		if r.Result == z.Result {
			reword++
		} else {
			changed++
		}
		if changed+reword > 100 {
			return
		}
		fmt.Printf("%s  %s → %s\n  %s → %s\n", a.limits(rect), r.Result, z.Result, r.Why, z.Why)
	})
	fmt.Printf("判表「%s」对照 %d 个分区，结果变化 %d，仅依据变化 %d。最多列出前 100 处。\n", old.id.text, total, changed, reword)
}

// 供工作台读取，64 位边界以字符串传输，避免 JSON 数字精度损失。
func atlas(tree []*stmt) {
	tables := []any{}
	for _, s := range tree {
		if s.table == nil {
			continue
		}
		d := s.table
		rows := []any{}
		for _, r := range d.Rows {
			bounds := [][2]string{}
			samples := []string{}
			for i, b := range r.Ranges {
				bounds = append(bounds, [2]string{fmt.Sprint(b.Lo), fmt.Sprint(b.Hi)})
				samples = append(samples, d.Axes[i].display(r.Sample[i]))
			}
			rows = append(rows, map[string]any{"line": r.Pos.row, "bounds": bounds, "example": samples, "limits": d.limits(r.Ranges), "result": r.Result, "why": r.Why})
		}
		tables = append(tables, map[string]any{"name": s.id.text, "file": s.id.file, "cells": d.Cells, "axes": d.Axes, "rows": rows})
	}
	if len(tables) == 0 {
		problem("没有找到判表")
	}
	mustOK(json.NewEncoder(os.Stdout).Encode(tables))
}

func (c *compiler) choose(s *stmt) bool {
	v := c.eval(s.x, "")
	opts := c.choices(v.typ)
	if len(opts) == 0 {
		s.x.t.failCode("E204", "分辨需要枚举、流程或布尔")
	}
	used := map[string]bool{}
	end := true
	for _, arm := range s.body {
		key := arm.id.text
		if !slices.Contains(opts, key) {
			arm.id.failCode("E100", "「%s」没有成员「%s」", v.typ, key)
		}
		if used[key] {
			arm.id.failCode("E100", "重复分支「%s」", key)
		}
		used[key] = true
		if !c.block(arm.body) {
			end = false
		}
	}
	for _, key := range opts {
		if !used[key] {
			s.t.failCode("E204", "分辨遗漏「%s」", key)
		}
	}

	return end
}

func (a *decision) limits(rect []span) string {
	var limits []string
	for i, x := range a.Axes {
		h := rect[i]
		label := x.display(h.Lo)
		switch {
		case h == x.domain():
			label = "任意"
		case h.Lo == h.Hi:
		case len(x.Names) > 0:
			label = strings.Join(x.Names[h.Lo:h.Hi+1], "或")
		case h.Lo == math.MinInt64:
			label = "≤" + x.display(h.Hi)
		case h.Hi == math.MaxInt64:
			label = "≥" + x.display(h.Lo)
		default:
			label += " 至 " + x.display(h.Hi)
		}
		limits = append(limits, x.Name+"="+label)
	}
	return strings.Join(limits, "，")
}
