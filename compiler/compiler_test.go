package main

import (
	"fmt"
	"math/rand"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func errorOf(fn func()) (msg string) {
	defer func() {
		if e := recover(); e != nil {
			d, ok := e.(diagnostic)
			if !ok {
				panic(e)
			}
			msg = string(d)
		}
	}()
	fn()
	return ""
}

func TestReject(t *testing.T) {
	bad := [][2]string{
		{"单位 元; 单位 件; 输出(3元 + 2件)", "不同单位"},
		{"单位 元; 输出(3元 + 3元 * 2元)", "不同单位"},
		{"令 钱=9角", "未知单位"},
		{"函数 甲(){写入(“a”,“b”)}", "纯计算"},
		{"操作 乙(){}; 函数 甲(){乙()}", "不能调用操作"},
		{"操作 乙() 要求 存在(“a”) {}", "纯计算"},
		{"函数 甲(值:整数) -> 整数 {若 值>0 {返回 值}}", "未返回"},
		{"函数 甲(值){返回 值}", "标明类型"},
		{"函数 甲() -> 文本 {返回 1}", "文本"},
		{"函数 甲(){}; 甲(2)", "参数"},
		{"函数 甲(值:整数,值:文本){}", "重复"},
		{"函数 甲(){返回 空; 输出(1)}", "无法执行"},
		{"若 1 {}", "布尔"},
		{"令 甲=1;甲=2", "只读"},
		{"令 甲=[1]; 追加(甲,2)", "可变"},
		{"令 甲=[1,“二”]", "整数"},
		{"令 甲=[]", "空列表"},
		{"令 甲:未知=1", "未知"},
		{"令 甲=1;令 甲=2", "重复"},
		{"令 甲=9223372036854775808", "64 位"},
		{"结构 点(横:整数); 输出(点(1).纵)", "字段"},
		{"结构 链(下:链)", "自身"},
		{"结构 点(横:整数);结构 点(纵:整数)", "占用"},
		{"输出(真 且 1)", "布尔"},
		{"输出(测试符)", "找不到"},
		{"输出(“a”[假])", "整数"},
		{"输出(“a”", "需要"},
		{"“缺引号", "结束引号"},
		{"穷举 甲([1])", "纯函数"},
		{"操作 甲() 保证 真 {}; 穷举 甲()", "纯函数"},
		{"跳出", "循环"},
		{"返回 1", "函数"},
		{"令 结果=1", "名称"},
		{"令 假=1", "名称"},
		{"若 真 {引入 “x.qm”}", "最外层"},
		{"测试 “a” {断言 未定义}", "找不到"},
		{"函数 文本(){}", "占用"},
		{"令 可变 值=1; 函数 甲() -> 整数 {返回 值}", "找不到"},
		{"输出(3元)", "未知单位"},
		{"输出(1.2%1.0)", "小数"},
		{"函数 甲() 保证 1 {}", "布尔"},
	}
	for i, p := range bad {
		t.Run(fmt.Sprint(i), func(t *testing.T) {
			msg := errorOf(func() { generate(parse("错误.qm", p[0]), false) })
			if !strings.Contains(msg, p[1]) || !strings.Contains(msg, "错误.qm:1:") {
				t.Fatalf("%q => %q", p[0], msg)
			}
		})
	}
}
func TestModules(t *testing.T) {
	d := t.TempDir()
	a, b := filepath.Join(d, "甲.qm"), filepath.Join(d, "乙.qm")
	write := func(p, s string) {
		if err := os.WriteFile(p, []byte(s), 0644); err != nil {
			t.Fatal(err)
		}
	}
	write(a, "引入 “乙.qm”\n引入 “乙.qm”")
	write(b, "引入 “甲.qm”")
	if !strings.Contains(errorOf(func() { load(a) }), "循环") {
		t.Fatal("cycle")
	}
	write(b, "输出(0)")
	if !strings.Contains(errorOf(func() { load(a) }), "最外层") && !strings.Contains(errorOf(func() { load(a) }), "模块") {
		t.Fatal("side effects")
	}
	write(b, "单位 秒")
	tree, _ := load(a)
	if len(tree) != 1 {
		t.Fatal("duplicate")
	}
}
func TestNoise(t *testing.T) {
	rng := rand.New(rand.NewSource(9))
	alphabet := []rune("(){}[]:.,;<>!=+-#令当在若函数「输出」甲乙真假0a1\" \n")
	for n := 0; n < 5000; n++ {
		buf := make([]rune, rng.Intn(40)+1)
		for i := range buf {
			buf[i] = alphabet[rng.Intn(len(alphabet))]
		}
		errorOf(func() { generate(parse("noise.qm", string(buf)), false) })
	}
}
func TestRangeLowering(t *testing.T) {
	code := string(generate(parse("test.qm", "遍历 甲 在 范围(0,100000000){输出(甲)}"), false))
	if strings.Contains(code, "range Qseq(") {
		t.Fatal("unnecessary allocation")
	}
}
