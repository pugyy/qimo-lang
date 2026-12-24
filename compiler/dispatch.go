package main

import (
	"fmt"

	"slices"

	"strings"
)

func (c *compiler) tableQuery(s *stmt) *stmt {
	d := c.defs[s.id.text]
	if d == nil || d.table == nil {
		s.id.failCode("E100", "需要已定义的判表")
	}
	if len(s.args) != len(d.params) {
		s.id.failCode("E100", "每列需给出任意或具体值")
	}
	for i, x := range s.args {
		if x.kind != "id" || x.t.text != "任意" {
			d.table.Axes[i].parse(x)
		}
	}
	return d
}
func invert(s *stmt, x *expr, filter []*expr) string {
	d := s.table
	var result string
	if s.typ == "文本" {
		if x.kind != "str" {
			x.t.failCode("E100", "需要文本结果")
		}
		result = quote(x.t.text)
	} else {
		result = d.Output.lit(d.Output.parse(x))
	}
	var out strings.Builder
	fmt.Fprintf(&out, "反推 %s → %s\n", s.id.text, result)
	n := 0
outer:
	for _, r := range d.Rows {
		if result != r.Result {
			continue
		}
		rect := slices.Clone(r.Ranges)
		for i, p := range filter {
			if p.kind == "id" && p.t.text == "任意" {
				continue
			}
			val := d.Axes[i].parse(p)
			if val < rect[i].Lo || val > rect[i].Hi {
				continue outer
			}
			rect[i] = span{val, val}
		}
		fmt.Fprintf(&out, "  %s  ·  %s  （%s 第 %d 行）\n", d.limits(rect), r.Why, r.Pos.file, r.Pos.row)
		n++
	}
	if n == 0 {
		out.WriteString("没有匹配的输入\n")
	}
	return out.String()
}

// Reference check: only use the generated index to choose a candidate. Independently
// validate the original predicates for the representative of each disjoint cell.
