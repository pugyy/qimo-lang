package main

import (
	"bytes"
	"context"
	"debug/pe"
	_ "embed"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

//go:embed qmcc.exe
var selfCompiler []byte

func coreInvoke(tool, input, out string, flags ...string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	c := exec.CommandContext(ctx, tool, append([]string{input, out}, flags...)...)
	// The build tool needs file access. This process never executes the application.
	c.Env = append(os.Environ(), "QIMO_ALLOW=文件、终端")
	msg, err := c.CombinedOutput()
	if err != nil {
		problem("自主编译失败 %s %s [E501]", msg, err)
	}
	f, e := pe.Open(out)
	mustOK(e)
	defer f.Close()
	h, ok := f.OptionalHeader.(*pe.OptionalHeader64)
	if !ok || f.Machine != pe.IMAGE_FILE_MACHINE_AMD64 || h.DataDirectory[14].Size != 0 || f.Section(".text") == nil {
		problem("不是有效的 x64 内核产物 [E501]")
	}
	return strings.TrimSpace(string(msg))
}
func metalBuild(tmp, dest, entry string, sources map[string][]string, intent []byte, strictIntent bool) string {
	// Link the same checked source snapshot, including relative modules.
	src := filepath.Join(tmp, "src")
	for name, lines := range sources {
		if !filepath.IsLocal(name) {
			problem("自主路径只允许项目内相对模块 [E501]")
		}
		path := filepath.Join(src, name)
		mustOK(os.MkdirAll(filepath.Dir(path), 0700))
		writeNew(path, []byte(strings.Join(lines, "\n")))
	}
	tool := filepath.Join(tmp, "qmcc.exe")
	writeNew(tool, selfCompiler)
	out := filepath.Join(tmp, "core-product.exe")
	var flags []string
	if len(intent) > 0 {
		path := filepath.Join(tmp, "accept.qmc")
		writeNew(path, intent)
		flags = []string{"--约定", path}
		if strictIntent {
			flags[0] = "--严约"
		}
	}
	audit := coreInvoke(tool, filepath.Join(src, filepath.Base(entry)), out, flags...)
	data, e := os.ReadFile(out)
	mustOK(e)
	replaceFile(dest, data, 0755)
	fmt.Printf("契墨自主 x64 · %d 字节 · 独立回收器\n", len(data))
	return audit
}
func selfHost(dir string) {
	exe, e := os.Executable()
	mustOK(e)
	base := filepath.Dir(exe)
	path := filepath.Join(base, "内核", "编译器.qm")
	tree, _ := load(path)
	source := generate(tree, false)
	if dir == "检查" {
		fmt.Println("独立编译器源码通过完整前端静态检查")
		return
	}
	target, e := filepath.Abs(dir)
	mustOK(e)
	mustOK(os.Mkdir(target, 0755))
	seed := filepath.Join(target, "stage0.exe")
	compileNative(target, seed, source)
	var prev []byte
	for i := 1; i <= 3; i++ {
		out := filepath.Join(target, fmt.Sprintf("stage%d.exe", i))
		coreInvoke(seed, path, out)
		b, e := os.ReadFile(out)
		mustOK(e)
		if i > 1 && !bytes.Equal(prev, b) {
			problem("第 %d 代自举不一致", i)
		}
		fmt.Printf("stage%d  %d 字节  %s\n", i, len(b), digest(b))
		prev = b
		seed = out
	}
	if !bytes.Equal(prev, selfCompiler) {
		fmt.Println("提示  新生成的内核与工具内置快照不同")
	}
	app := filepath.Join(target, "寄单.exe")
	sample := filepath.Join(base, "示例", "寄单")
	coreInvoke(seed, filepath.Join(sample, "主程序.qm"), app)
	csv, e := os.ReadFile(filepath.Join(sample, "订单.csv"))
	mustOK(e)
	writeNew(filepath.Join(target, "订单.csv"), csv)
	check := func(name string) []byte {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		c := exec.CommandContext(ctx, name)
		c.Dir = target
		out, e := c.Output()
		mustOK(e)
		return out
	}
	t, _ := load(filepath.Join(sample, "主程序.qm"))
	reference := filepath.Join(target, "对照.exe")
	compileNative(target, reference, generate(t, false))
	normal := func(b []byte) string { return strings.ReplaceAll(string(b), "\r\n", "\n") }
	if normal(check(app)) != normal(check(reference)) {
		problem("寄单成品对照失败")
	}
	fmt.Println("自主内核自举通过，三代机器码一致，寄单结果一致（统一换行）")
}
