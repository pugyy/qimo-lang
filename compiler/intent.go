package main

import (
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"slices"
	"strings"
)

// An independent acceptance file constrains ANY point of each region.
// Checking one row sample would miss an intent boundary inside that row.
func checkIntent(tree []*stmt, file, src string) string {
	return verifyIntent(tree, file, src, false)
}

func verifyIntent(tree []*stmt, file, src string, strict bool) string {
	promised := map[*stmt]*decision{}
	if len(src) > 256<<10 {
		problem("约定文件超过 256 KiB [E306]")
	}
	p := parser{ts: scan(file, src)}
	n, hits := 0, 0
	p.lines()
	for p.cur().kind != "end" {
		p.want("约定")
		name := p.id()
		s := selectTable(tree, name.text)
		d := s.table
		p.want("(")
		rect := make([]span, len(d.Axes))
		for i, a := range d.Axes {
			if i > 0 {
				p.want(",")
			}
			rect[i] = a.pattern(p.condition())
		}
		p.want(")")
		p.want("==")
		x := p.expression(1)
		want := ""
		if s.typ == "文本" {
			if x.kind != "str" {
				x.t.failCode("E306", "结果应为文本")
			}
			want = quote(x.t.text)
		} else {
			want = d.Output.lit(d.Output.parse(x))
		}
		why := ""
		if p.eat("因") {
			t := p.take()
			if t.kind != "str" || t.text == "" {
				t.failCode("E306", "需要非空依据")
			}
			why = t.text
		}
		if p.cur().kind != "end" && !p.at("\n") && !p.eat(";") {
			p.cur().failCode("E306", "请另起一行写约定")
		}
		p.lines()
		n++
		if n > 1000 {
			problem("约定最多 1000 条 [E306]")
		}
		if strict {
			if promised[s] == nil {
				promised[s] = &decision{Axes: d.Axes}
			}
			z := promised[s]
			z.Rows = append(z.Rows, &row{Ranges: rect})
		}
		for _, r := range d.Rows {
			sample := make([]int64, len(rect))
			ok := true
			for i, b := range rect {
				lo, hi := max(b.Lo, r.Ranges[i].Lo), min(b.Hi, r.Ranges[i].Hi)
				if lo > hi {
					ok = false
					break
				}
				sample[i] = max(lo, min(hi, 0))
			}
			if !ok {
				continue
			}
			hits++
			if r.Result != want || why != "" && r.Why != why {
				msg := ""
				if why != "" {
					msg = "，约定依据「" + why + "」"
				}
				name.failCode("E306", "违约  %s（%s）  约定 %s%s，实际 %s「%s」  命中 %s", name.text, d.witness(sample), want, msg, r.Result, r.Why, r.Pos.location())
			}
		}
	}
	if n == 0 {
		problem("约定文件为空 [E306]")
	}
	label := "守约通过"
	if strict {
		for _, s := range tree {
			if s.table == nil {
				continue
			}
			z := promised[s]
			if z == nil {
				z = &decision{Axes: s.table.Axes}
			}
			partition(s.id, []*decision{z}, func(_ []span, sample []int64) {
				if hit, _ := z.match(sample); hit == nil {
					s.id.failCode("E307", "约定漏写  %s（%s）", s.id.text, z.witness(sample))
				}
			})
		}
		label = "严守通过  全部规则的输入域均有结果约定\n守约通过"
	}
	return fmt.Sprintf("%s  %d 条约定，核对 %d 个相交区域\n\n约定 SHA-256  %s", label, n, hits, digest([]byte(src)))
}

type answer struct {
	Value  string
	Why    string
	Source string
}

func trial(s *stmt, args []string) answer {
	d := s.table
	if len(args) != len(d.Axes) {
		problem("%s 需要 %d 个输入", s.id.text, len(d.Axes))
	}
	v := make([]int64, len(args))
	for i, a := range d.Axes {
		p := parser{ts: scan(a.Name, args[i])}
		x := p.expression(1)
		if p.cur().kind != "end" {
			p.cur().failCode("E100", "每列只接受一个值")
		}
		v[i] = a.parse(x)
	}
	r, _ := d.match(v)
	return answer{r.Result, r.Why, r.Pos.location()}
}

func derivedTests(s *stmt) string { return snapshots(s, false) }
func snapshots(s *stmt, reasons bool) string {
	d := s.table
	seen := map[string]bool{}
	var out strings.Builder
	fmt.Fprintf(&out, "测试 “%s 边界快照” {\n", s.id.text)
	add := func(v []int64) {
		key := d.witness(v)
		if seen[key] {
			return
		}
		seen[key] = true
		if len(seen) > 4096 {
			problem("超过 4096 条样本，请拆分判表")
		}
		r, _ := d.match(v)
		fmt.Fprintf(&out, "    断言 %s（%s） == %s\n", s.id.text, key, r.Result)
		if reasons {
			fmt.Fprintf(&out, "    断言 依据（%s（%s）） == %s\n", s.id.text, key, quote(r.Why))
		}
	}
	for _, r := range d.Rows {
		v := slices.Clone(r.Sample)
		for i, b := range r.Ranges {
			v[i] = max(b.Lo, min(b.Hi, 0))
		}
		add(v)
		for i, b := range r.Ranges {
			keep := v[i]
			if b.Lo != math.MinInt64 {
				v[i] = b.Lo
				add(v)
				if b.Lo > d.Axes[i].domain().Lo {
					v[i]--
					add(v)
				}
			}
			if b.Hi != math.MaxInt64 {
				v[i] = b.Hi
				add(v)
				if b.Hi < d.Axes[i].domain().Hi {
					v[i]++
					add(v)
				}
			}
			v[i] = keep
		}
	}
	return out.String() + "}\n"
}

type delta struct{ Area, Before, After, OldReason, Reason string }

func differences(old, next *stmt) (int, []delta) {
	a, b := old.table, next.table
	if old.typ != next.typ || len(a.Axes) != len(b.Axes) || !slices.Equal(a.Output.Names, b.Output.Names) {
		problem("判表签名不一致")
	}
	for i, x := range a.Axes {
		y := b.Axes[i]
		if x.Name != y.Name || x.Type != y.Type || !slices.Equal(x.Names, y.Names) {
			problem("判表输入列或成员不一致")
		}
	}
	changes := []delta{}
	n := partition(next.id, []*decision{a, b}, func(rect []span, v []int64) {
		r, _ := a.match(v)
		z, _ := b.match(v)
		if r.Result == z.Result && r.Why == z.Why {
			return
		}
		if len(changes) == 4096 {
			problem("变更超过 4096 处，请拆分判表")
		}
		changes = append(changes, delta{a.limits(rect), r.Result, z.Result, r.Why, z.Why})
	})
	return n, changes
}

func ruleCommand(a []string) {
	entry, _ := resolveEntry(a[1])
	tree, _ := load(entry)
	generate(tree, false)
	switch a[0] {
	case "守约", "严守":
		if len(a) != 3 {
			problem("守约 项目 约定文件")
		}
		b, e := os.ReadFile(a[2])
		mustOK(e)
		fmt.Println(verifyIntent(tree, a[2], string(b), a[0] == "严守"))
	case "生成测试":
		if len(a) != 3 {
			problem("生成测试 项目 判表名")
		}
		fmt.Print(derivedTests(selectTable(tree, a[2])))
	case "批量判定":
		if len(a) != 3 {
			problem("批量判定 项目 判表名，从标准输入读取 JSON 二维字符串数组")
		}
		s := selectTable(tree, a[2])
		b, e := io.ReadAll(io.LimitReader(os.Stdin, (4<<20)+1))
		mustOK(e)
		if len(b) > 4<<20 {
			problem("JSON 输入超过 4 MiB")
		}
		var data [][]string
		strictJSON(b, &data)
		if data == nil || len(data) > 50000 {
			problem("需要至多 50000 行的 JSON 数组")
		}
		rows := make([]answer, len(data))
		for i, args := range data {
			rows[i] = trial(s, args)
		}
		mustOK(json.NewEncoder(os.Stdout).Encode(rows))
	}
}
