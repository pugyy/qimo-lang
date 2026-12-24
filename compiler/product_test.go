package main

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func TestPermissionClosure(t *testing.T) {
	cases := []struct {
		s          string
		app, tests uint32
	}{
		{"权限(文件,终端);操作 甲(){乙()};操作 乙(){若 假{甲()};读取(\"x\")};甲();输出(1)", 129, 0},
		{"权限();测试权限(网络);测试 \"x\"{接 x=本机监听(0) 否则 错{终止(错)};停止监听(x)}", 0, 2},
		{"操作 处理(a:文本,b:文本){写入(\"x\",\"y\")};原生窗口(\"窗\",420,220,[],处理)", 9, 0},
		{"操作 未使用(){发送()};操作 发送(){接 x=网页读取(\"x\") 否则 e{终止(e)}}", 0, 0},
	}
	for _, tc := range cases {
		tree := parse("a.qm", tc.s)
		for mode, want := range []uint32{tc.app, tc.tests} {
			src := generate(tree, mode == 1)
			if !bytes.Equal(src[1:5], []byte{'Q', 'M', 1, 1}) || binary.LittleEndian.Uint32(src[5:]) != want {
				t.Fatalf("%s header %v", tc.s, src[:9])
			}
		}
	}
}
func TestCodesAndRuntimePolicy(t *testing.T) {
	files, _ := filepath.Glob("*.go")
	seen := map[string]bool{}
	for _, d := range diagTable {
		if seen[d.code] || d.help == "" {
			t.Fatal(d.code)
		}
		seen[d.code] = true
	}
	re := regexp.MustCompile("failCode\\(\\x22(E[0-9]{3})")
	for _, file := range files {
		data, _ := os.ReadFile(file)
		for _, m := range re.FindAllSubmatch(data, -1) {
			if !seen[string(m[1])] {
				t.Errorf("%s 未定义 %s", file, m[1])
			}
		}
	}
	policy, e := os.ReadFile("../vm/Permissions.cs")
	if e != nil {
		t.Fatal(e)
	}
	for i, group := range callsByCapability {
		for _, name := range strings.Fields(group) {
			if !bytes.Contains(policy, []byte(name)) || effects[name]&(1<<i) == 0 {
				t.Error("缺少权限检查", name)
			}
		}
	}
}
func FuzzRoundtrip(f *testing.F) {
	for _, sample := range []string{"令 a=3;输出(a)", "权限(文件);读取('甲')", "函数 双(n:整数)->整数{返回 n*2}", "若 真{断言 真}", "遍历 x 在 范围(0,3){输出(x)}", "判表 价(数:整数)->整数 {任意→0 据 '固定'}", "接 p=试读('') 否则 e{终止(e)}"} {
		f.Add(sample)
	}
	f.Fuzz(func(t *testing.T, src string) {
		if len(src) > 4096 {
			return
		}
		valid := false
		defer func() {
			if r := recover(); r != nil {
				if _, ok := r.(diagnostic); !ok || valid {
					t.Fatalf("前端异常 %q %v", src, r)
				}
			}
		}()
		code := generate(parse("a.qm", src), false)
		if len(code) < 9 {
			t.Fatal("empty")
		}
		valid = true
		if !bytes.Equal(code, generate(parse("a.qm", src), false)) {
			t.Fatal("同一源码生成不同指令")
		}
	})
}
func TestTemplateContracts(t *testing.T) {
	for _, template := range []string{starter, nativeStarter, windowStarter, tableStarter} {
		for _, mode := range []bool{true, false} {
			tree := parse("starter.qm", template)
			generate(tree, mode)
			if !strings.Contains(fmt.Sprint(tree[0].access), "入口") {
				t.Error("缺少权限报告")
			}
		}
	}
}
