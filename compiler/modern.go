package main

import (
	"fmt"
	"math/big"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var dateSuffix = regexp.MustCompile("^年([0-9]{1,2})月([0-9]{1,2})日$")
var largeUnit = regexp.MustCompile("^(万|亿)(元|人|件|次|米|吨|份|个)$")

// Dates are UTC midnight timestamps, matching 日期格式. Scale decimal literals
// before type checking, without first rounding them through a binary float.
func (p *parser) number(t token) *expr {
	x := &expr{t: t, kind: t.kind}
	u := p.cur()
	if u.kind == "op" && u.text == "%" {
		next := p.ts[p.i+1]
		if (t.kind == "float" && next.kind == "op" && (next.text == "+" || next.text == "-")) || next.kind == "nl" || next.kind == "end" || next.kind == "op" && strings.Contains(" , ) ] } ; * / == != > >= < <= ", " "+next.text+" ") {
			p.take()
			t.text = scaledDecimal(t, -2)
			t.kind = "float"
			return &expr{t: t, kind: "float"}
		}
	}
	if u.kind != "id" || u.row != t.row || u.col != t.col+len([]rune(t.text)) || u.text == "且" || u.text == "或" {
		return x
	}
	p.take()
	if m := dateSuffix.FindStringSubmatch(u.text); m != nil {
		month, _ := strconv.Atoi(m[1])
		day, _ := strconv.Atoi(m[2])
		s := fmt.Sprintf("%s-%02d-%02d", t.text, month, day)
		dt, e := time.Parse("2006-01-02", s)
		if e != nil || dt.Year() < 1 {
			t.failCode("E110", "无效日期 %s", s)
		}
		x.t.text = strconv.FormatInt(dt.Unix(), 10)
		if dt.Unix() < 0 {
			x.t.text = strconv.FormatInt(-dt.Unix(), 10)
			t.text = "-"
			t.kind = "op"
			return &expr{t: t, kind: "unary", args: []*expr{x}}
		}
		return x
	}
	if m := largeUnit.FindStringSubmatch(u.text); m != nil && !p.declared(u.text) {
		scale := 4
		if m[1] == "亿" {
			scale = 8
		}
		x.t.text = scaledDecimal(t, scale)
		if !strings.Contains(x.t.text, ".") {
			x.kind = "int"
			x.t.kind = "int"
		}
		u.text = m[2]
	}
	return &expr{u, "quantity", []*expr{x}}
}
func (p *parser) declared(name string) bool {
	for i, u := range p.ts {
		if i > 0 && u.text == name && p.ts[i-1].kind == "id" && p.ts[i-1].text == "单位" {
			return true
		}
	}
	return false
}
func scaledDecimal(t token, shift int) string {
	if len(t.text) > 128 {
		t.failCode("E110", "数字过长")
	}
	digits := strings.TrimLeft(t.text, "0")
	if digits == "" {
		digits = "0"
	}
	if strings.HasPrefix(digits, ".") {
		digits = "0" + digits
	}
	s, ok := new(big.Rat).SetString(digits)
	if !ok {
		t.failCode("E110", "数字无效")
	}
	v := big.NewRat(10, 1)
	for ; shift > 0; shift-- {
		s.Mul(s, v)
	}
	for ; shift < 0; shift++ {
		s.Quo(s, v)
	}
	if s.IsInt() {
		return s.Num().String()
	}
	return strings.TrimRight(strings.TrimRight(s.FloatString(len(t.text)+2), "0"), ".")
}

// 从 表 中 筛选 “状态” 为 “完成” 按 “地区” 汇总 “金额” 降序
func (p *parser) summarize(t token) *expr {
	src := p.expression(12)
	p.want("中")
	key := &expr{kind: "str", t: token{kind: "str", file: t.file, row: t.row, col: t.col}}
	val := key
	if p.eat("筛选") {
		key = p.expression(12)
		p.want("为")
		val = p.expression(12)
	}
	p.want("按")
	group := p.expression(12)
	p.want("汇总")
	column := p.expression(12)
	order := p.take()
	if order.kind != "id" || order.text != "升序" && order.text != "降序" {
		order.failCode("E100", "汇总需要升序或降序")
	}
	order.text = map[bool]string{true: "真", false: "假"}[order.text == "降序"]
	t.text = "分组汇总"
	return &expr{t, "call", []*expr{src, key, val, group, column, {kind: "id", t: order}}}
}

func (p *parser) condition() *expr {
	b := &expr{t: p.cur(), kind: "="}
	if p.eat("任意") {
		b.kind = "*"
		return b
	}
	if p.at("<") || p.at("<=") || p.at(">") || p.at(">=") {
		b.kind = p.take().text
	}
	if p.cur().kind == "id" {
		if op, ok := map[string]string{"满": ">=", "未满": "<", "超过": ">", "至多": "<="}[p.cur().text]; ok && b.kind == "=" && (p.ts[p.i+1].kind == "int" || p.ts[p.i+1].text == "-") {
			p.take()
			b.kind = op
		}
	}
	b.args = []*expr{p.expression(8)}
	if b.kind == "=" && p.eat("至") {
		b.kind = "至"
		b.args = append(b.args, p.expression(8))
	}
	return b
}
