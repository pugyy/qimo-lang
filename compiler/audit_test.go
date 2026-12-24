package main

import (
	"math"
	"math/big"
	"strings"
	"testing"
)

func TestIntervalArithmeticBoundaries(t *testing.T) {
	values := []int64{math.MinInt64, math.MinInt64 + 1, -3037000500, -2, -1, 0, 1, 2, 3037000500, math.MaxInt64 - 1, math.MaxInt64}
	for _, op := range []string{"+", "-", "*", "%"} {
		for i, lo := range values {
			for _, hi := range values[i:] {
				for j, left := range values {
					for _, right := range values[j:] {
						out, ok := combineInterval(op, span{lo, hi}, span{left, right})
						if !ok {
							continue
						}
						for _, x := range values {
							if x < lo || x > hi {
								continue
							}
							for _, y := range values {
								if y < left || y > right {
									continue
								}
								a, b := big.NewInt(x), big.NewInt(y)
								switch op {
								case "+":
									a.Add(a, b)
								case "-":
									a.Sub(a, b)
								case "*":
									a.Mul(a, b)
								case "%":
									if y == 0 {
										t.Fatal("zero")
									}
									a.Rem(a, b)
								}
								if !a.IsInt64() || a.Int64() < out.Lo || a.Int64() > out.Hi {
									t.Fatalf("%d %s %d not in %v", x, op, y, out)
								}
							}
						}
					}
				}
			}
		}
	}
}
func TestGeneratedHotPaths(t *testing.T) {
	for _, z := range []struct{ source, expect string }{
		{"函数 双(x:整数)->整数 要求 x>=0 且 x<=200 {返回 x*2}", "静态消除 1 处"},
		{"函数 双(x:整数)->整数 要求 x>=0 或 x<=200 {返回 x*2}", "保留运行检查 1 处"},
		{"令 可变 表=[1];追加(表,1);输出(长度(表))", "免共享检查 1 处"},
		{"令 可变 表=[1];令 副本=表;追加(表,1)", "免共享检查 0 处"},
		{"函数 甲(){令 可变 表=[1];令 副=表};操作 乙(){令 可变 表=[1];输出(表);追加(表,3)}", "免共享检查 1 处"},
		{"函数 双(x:整数)->整数 保证 结果>=0 {若 x<0 {返回 0} 否则 {返回 x}}", "区间已证 1 条"},
		{"函数 双(x:整数)->整数 保证 结果>=0 {令 可变 a=x;若 a>=0 {a=-1;返回 a};返回 1}", "区间已证 0 条"},
	} {
		tree := parse("check.qm", z.source)
		code := generate(tree, false)
		if len(code) < 13 || code[0] != 0 || !strings.Contains(tree[0].audit, z.expect) {
			t.Errorf("%s %s", z.source, tree[0].audit)
		}
	}
}
