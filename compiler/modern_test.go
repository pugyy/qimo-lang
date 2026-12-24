package main

import (
	"os"
	"strings"
	"testing"
)

func TestInkPreview(t *testing.T) {
	for _, tc := range []struct{ src, want, err string }{
		{"单位 元\n输出(1.2万元, 12.5%, 10%3)", "12000元 0.125 1", ""},
		{"输出(中文日期(2028年2月29日))", "2028年2月29日", ""},
		{"输出(2027年2月29日)", "", "E110"},
		{"输出(9007199254740992/1)", "9.007199254740992e+15", ""},
		{"输出(9007199254740993/1)", "", "E110"},
		{"输出(0.1+0.2==0.3)", "假", ""},
		{"输出(1/0)", "", "E110"},
		{"输出(9223372036854775807+1)", "", "E110"},
		{"输出(读取(\"a\"))", "", "E501"},
	} {
		got := lab(labRequest{Source: tc.src, Op: "运行"})
		if tc.err != "" {
			if !strings.Contains(got.Error, tc.err) {
				t.Errorf("%s: %s", tc.src, got.Error)
			}
		} else if got.Error != "" || got.Log != tc.want {
			t.Errorf("%s: %q %q", tc.src, got.Log, got.Error)
		}
	}
}
func TestRuleWorkflow(t *testing.T) {
	read := func(file string) string {
		b, e := os.ReadFile("../示例/" + file)
		if e != nil {
			t.Fatal(e)
		}
		return string(b)
	}
	rule := read("中文规则.qm")
	q := labRequest{Source: rule, Contract: read("免邮约定.qmc"), Op: "守约"}
	if r := lab(q); r.Error != "" {
		t.Fatal(r.Error)
	}
	q.Source = strings.NewReplacer("至 49元", "至 50元", "满 50元", "满 51元").Replace(rule)
	if r := lab(q); !strings.Contains(r.Error, "50元") {
		t.Fatal(r.Error)
	}
	q.Baseline = rule
	q.Op = "对照"
	if r := lab(q); r.Error != "" || len(r.Changes) != 1 {
		t.Fatal(r)
	}
	q.Op = "影响"
	q.Question = read("寄单/订单.csv")
	if r := lab(q); r.Error != "" || !strings.Contains(r.Log, "A002") {
		t.Fatal(r)
	}
	q.Source = rule
	q.Op = "生成测试"
	r := lab(q)
	if r.Error != "" {
		t.Fatal(r.Error)
	}
	q.Source += "\n" + r.Tests
	q.Op = "测试"
	if r := lab(q); r.Error != "" || !strings.Contains(r.Log, "边界快照") {
		t.Fatal(r.Error)
	}
	q.Op = "试判"
	q.Inputs = [][]string{{"会员", "50元"}, {"会员", "49元"}}
	if r := lab(q); r.Error != "" || r.Cases[1].Value != "5元" {
		t.Fatal(r)
	}
}

func TestStrictCoverage(t *testing.T) {
	const src = "规则 分级（数：整数） → 整数 {\n 当 任意 则 0 因 “默认”\n}"
	const complete = "约定 分级（未满 1） == 0\n约定 分级（满 0） == 0"
	req := labRequest{Source: src, Op: "严守", Contract: complete}
	if r := lab(req); r.Error != "" || !strings.Contains(r.Log, "严守通过") {
		t.Fatal(r)
	}
	req.Contract = "约定 分级（未满 0） == 0\n约定 分级（超过 0） == 0"
	if r := lab(req); !strings.Contains(r.Error, "E307") || !strings.Contains(r.Error, "分级（0）") {
		t.Fatal(r)
	}
	req.Op = "守约"
	if r := lab(req); r.Error != "" {
		t.Fatal(r)
	}
	req.Op = "严守"
	req.Contract = complete + "\n约定 分级（0） == 1"
	if r := lab(req); !strings.Contains(r.Error, "E306") {
		t.Fatal(r)
	}
}

func TestMinQuantity(t *testing.T) {
	q := labRequest{Source: "单位 元\n输出(-9223372036854775808元)", Op: "运行"}
	if r := lab(q); r.Error != "" || r.Log != "-9223372036854775808元" {
		t.Fatal(r)
	}
	q.Source = "单位 元\n输出(9223372036854775808元)"
	if r := lab(q); r.Error == "" {
		t.Fatal("accepted positive overflow")
	}
}
