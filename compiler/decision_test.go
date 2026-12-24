package main

import (
	"fmt"
	"math"
	"math/rand"
	"strings"
	"testing"
)

func TestAllPartitions(t *testing.T) {
	rng := rand.New(rand.NewSource(2026))
	for trial := 0; trial < 1000; trial++ {
		d := &decision{Axes: []axis{{Name: "数", Type: "整数"}, {Name: "有效", Type: "布尔", Names: []string{"假", "真"}}}}
		for j := 0; j < 6; j++ {
			lo, hi := int64(rng.Intn(21)-10), int64(rng.Intn(21)-10)
			if lo > hi {
				lo, hi = hi, lo
			}
			if j == 0 {
				lo = math.MinInt64
			}
			if j == 5 {
				hi = math.MaxInt64
			}
			bin := int64(rng.Intn(2))
			d.Rows = append(d.Rows, &row{Ranges: []span{{lo, hi}, {bin, max(bin, int64(rng.Intn(2)))}}})
		}
		var grid [23][2]int
		partition(token{}, []*decision{d}, func(r []span, v []int64) {
			first, second := d.match(v)
			code := 1
			if first != nil {
				code = 2
			}
			if second != nil {
				code = 3
			}
			for i := max(r[0].Lo, int64(-11)); i <= min(r[0].Hi, int64(11)); i++ {
				for k := r[1].Lo; k <= r[1].Hi; k++ {
					grid[i+11][k] += code
				}
			}
		})
		for i, v := range grid {
			for k, got := range v {
				n := 1
				for _, r := range d.Rows {
					if i-11 >= int(max(r.Ranges[0].Lo, -12)) && i-11 <= int(min(r.Ranges[0].Hi, 12)) && k >= int(r.Ranges[1].Lo) && k <= int(r.Ranges[1].Hi) {
						n++
					}
				}
				if min(n, 3) != got {
					t.Fatal(trial, i, k, n, got)
				}
			}
		}
	}
}
func TestDecisionDiagnostics(t *testing.T) {
	bad := [][2]string{
		{"判表 运费(金额:整数)->整数 {<50→5 据 '低';>50→0 据 '高'}", "漏判  运费（50）"},
		{"判表 运费(金额:整数)->整数 {≤50→5 据 '低';≥50→0 据 '高'}", "冲突  运费（50）"},
		{"判表 表(项:整数)->整数 {>9223372036854775807→0 据 '多'}", "区间为空"},
		{"判表 表(项:整数)->整数 {<-9223372036854775808→0 据 '少'}", "区间为空"},
		{"判表 表(项:整数)->整数 {5 至 0→0 据 '空'}", "区间为空"},
		{"枚举 色{红,红}", "重复"},
		{"枚举 色{红,蓝};判表 表(项:色)->整数 {红→0 据 '红'}", "色.蓝"},
		{"枚举 色{红,蓝};分辨 色.红{红→{输出(0)}}", "遗漏"},
		{"枚举 色{红,蓝};分辨 色.红{红→{};红→{};蓝→{}}", "重复分支"},
		{"判表 表(项:布尔)->整数 {任意→0 据 ''}", "理由"},
		{"单位 元;单位 秒;判表 表(值:元)->整数 {0秒→0 据 '误'}", "需要「元」"},
		{"判表 表(值:小数)->整数 {任意→0 据 '误'}", "只接受"},
		{"判表 表(值:整数)->整数 {任意→输出(42) 据 '误'}", "整数常量"},
		{"函数 首个[T](值:T,另:T)->T{返回 值};首个(1,真)", "需要「整数」"},
		{"函数 首个[T](值:整数)->整数{返回 值}", "推断类型"},
		{"函数 首个[T](值:T)->T{输出(值);返回 值}", "纯计算"},
		{"函数 总(数:整数)->整数 保证 归并([1],0,累)==数{返回 数};函数 累(和:整数,项:整数)->整数{返回 总(和)}", "契约不能调用"},
		{"结构 书(名:文本);改写(书('甲'),名,2)", "文本"},
		{"枚举 色{红,蓝};令 错=色.绿", "没有成员"},
	}
	for i, b := range bad {
		t.Run(fmt.Sprint(i), func(t *testing.T) {
			msg := errorOf(func() { generate(parse("判表.qm", b[0]), false) })
			if !strings.Contains(msg, b[1]) {
				t.Errorf("%s => %s", b[0], msg)
			}
		})
	}
}
