package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestV11Reject(t *testing.T) {
	cases := [][2]string{
		{"函数 甲(数:整数)->整数 保证 甲(数)==结果 {返回 数}", "契约不能调用函数自身"},
		{"函数 甲()->整数 要求 乙() {返回 1};函数 乙()->布尔 {返回 甲()==1}", "甲 → 乙 → 甲"},
		{"函数 甲(数:整数)->整数 保证 长度(映射([数],甲))>0 {返回 数}", "自身"},
		{"令 税率=0.13;函数 改(){税率=0.14}", "只读"},
		{"令 外部=输入();函数 甲()->文本 {返回 外部}", "找不到"},
		{"令 表=[1];表[0]=2", "可变"},
		{"令 可变 表=[1];表[0]=真", "整数"},
		{"令 可变 表=[[1]];表[0][0]=2", "下标赋值"},
		{"当 真 {跳出 0}", "层数"},
		{"遍历 甲 在 [1]{继续 2}", "层数"},
		{"流程 单{起点 甲;甲 经 开 → 乙;甲 经 开 → 丙;终点 丙}", "冲突"},
		{"流程 单{起点 甲;甲 经 开 → 乙;乙 经 停 → 乙;甲 经 走 → 丙;终点 丙}", "无法抵达"},
		{"流程 单{起点 甲;甲 经 开 → 乙;丙 经 走 → 乙;终点 乙}", "无法到达"},
		{"流程 单{起点 甲;甲 经 开 → 乙;乙 经 停 → 甲;终点 乙}", "不能再发出"},
		{"流程 单{起点 甲;甲 经 开 → 乙;终点 乙};输出(单.不存在)", "没有状态"},
		{"流程 单{起点 甲;甲 经 开 → 乙;终点 乙};推进(单.甲, “关”)", "没有动作"},
		{"流程 单{起点 甲;甲 经 开 → 乙;终点 乙};推进(单.甲, “开”)", "忽略回执"},
		{"令 读=试读(“x”)", "忽略回执"},
		{"函数 读(){试读(“x”)}", "纯计算"},
		{"函数 读(){试存(“x”,“1”)}", "纯计算"},
		{"接 值=试整数(“x”) 否则 错 {输出(错)}", "失败分支必须"},
		{"接 值=1 否则 错 {终止(错)}", "需要回执"},
		{"函数 算()->回执[整数]{返回 成功(“x”)}", "整数"},
		{"函数 算()->回执[整数]{返回 失败(1)}", "文本"},
		{"操作 显示(值:整数)->整数{返回 值};筛选([1],显示)", "纯函数"},
		{"函数 显示(值:整数)->整数{返回 值};筛选([1],显示)", "布尔"},
		{"开窗(“例”,“提示”,假)", "响应"},
		{"结构 点(横:整数);令 点集=[点(1)]; 点集[0].横=2", "下标赋值"},
	}
	for i, x := range cases {
		t.Run(fmt.Sprint(i), func(t *testing.T) {
			msg := errorOf(func() { generate(parse("v11.qm", x[0]), false) })
			if !strings.Contains(msg, x[1]) {
				t.Fatalf("%s => %s", x[0], msg)
			}
		})
	}
}
func TestMultiErrors(t *testing.T) {
	msg := errorOf(func() { parse("词.qm", "@\n“未闭合\n$\n") })
	for _, s := range []string{"词.qm:1:1", "词.qm:2:1", "词.qm:3:1"} {
		if !strings.Contains(msg, s) {
			t.Fatal(msg)
		}
	}
}
func TestPrivateAndGlobal(t *testing.T) {
	dir := t.TempDir()
	put := func(path, src string) string {
		f := filepath.Join(dir, path)
		if e := os.WriteFile(f, []byte(src), 0600); e != nil {
			t.Fatal(e)
		}
		return f
	}
	put("库.qm", "令 基数 = 2;私有 函数 算()->整数 {返回 基数};函数 值()->整数 {返回 算()}")
	f := put("入口.qm", "引入 “库.qm”;输出(算())")
	msg := errorOf(func() { tree, _ := load(f); generate(tree, false) })
	if !strings.Contains(msg, "找不到函数") {
		t.Fatal(msg)
	}
	put("入口.qm", "引入 “库.qm”;输出(值()+基数)")
	tree, _ := load(f)
	generate(tree, false)
	put("库.qm", "令 基数 = 读取(“1”)")
	if !strings.Contains(errorOf(func() { tree, _ := load(f); generate(tree, false) }), "模块") {
		t.Fatal("module IO")
	}
}
func TestShortestPath(t *testing.T) {
	f := parse("流程.qm", "流程 单{起点 一; 一 经 走 → 二;二 经 走 → 三; 一 经 直达 → 三; 终点 三}")[0].flow
	if strings.Join(f.paths["三"], ",") != "直达" {
		t.Fatal(f.paths)
	}
}
