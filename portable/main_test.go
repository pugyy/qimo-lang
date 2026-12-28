package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/imports/wasi_snapshot_preview1"
)

func putFile(t *testing.T, dir, name, v string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(filepath.Join(dir, name)), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, name), []byte(v), 0644); err != nil {
		t.Fatal(err)
	}
}
func TestInputs(t *testing.T) {
	ctx := context.Background()
	rt := wazero.NewRuntime(ctx)
	defer rt.Close(ctx)
	if _, err := wasi_snapshot_preview1.Instantiate(ctx, rt); err != nil {
		t.Fatal(err)
	}
	compiled, err := rt.CompileModule(ctx, front)
	if err != nil {
		t.Fatal(err)
	}
	defer compiled.Close(ctx)
	project := (compiler{ctx, rt, compiled}).project
	dir := t.TempDir()
	putFile(t, dir, "主程序.qm", "引入 “读数.qm”\n输出（读数（））\n# 引入 “秘密.qm”\n")
	putFile(t, dir, "读数.qm", "函数 读数（） → 整数 { 返回 7 }")
	putFile(t, dir, ".git/私稿.qm", "不可达")
	putFile(t, dir, "无关.qm", "不可达")
	putFile(t, dir, "秘密.qm", "不可达")
	putFile(t, dir, "秘密.txt", "不可达")
	b, e := project(dir)
	var s sources
	if e != nil || json.Unmarshal(b, &s) != nil || s.Main != "主程序.qm" || len(s.Files) != 2 || bytes.Contains(b, []byte("不可达")) {
		t.Fatalf("文件范围 %v", e)
	}
	r, e := os.OpenRoot(dir)
	if e != nil {
		t.Fatal(e)
	}
	defer r.Close()
	for _, name := range []string{"", ".", "/a", "../越界", "a/../b", "a//b", "C:/abc", "a:b", "a\\b", "a\x00b"} {
		if _, e := regular(r, name, 16); e == nil || !strings.Contains(e.Error(), "E402") {
			t.Fatalf("未拒绝无效路径 %q", name)
		}
	}
	if _, e := regular(r, "读数.qm", 1); e == nil {
		t.Fatal("大小限制")
	}
	if e := os.Symlink("读数.qm", filepath.Join(dir, "链接.qm")); e == nil {
		if _, e := regular(r, "链接.qm", 1024); e == nil {
			t.Fatal("不跟随链接")
		}
		if _, e := project(filepath.Join(dir, "链接.qm")); e == nil {
			t.Fatal("入口不能是链接")
		}
	}
	putFile(t, dir, "契墨.json", "{\"入口\":\"../主程序.qm\"}")
	if _, e := project(dir); e == nil {
		t.Fatal("入口必须在工程内")
	}
	putFile(t, dir, "契墨.json", "{\"入口\":\"主程序.qm\"}")
	putFile(t, dir, "主程序.qm", "引入 “@包名” 为 库\n")
	putFile(t, dir, "包/包名.qm", "函数 读数（） → 整数 { 返回 0 }")
	putFile(t, dir, "契墨.lock", "{\"包名\":\"不可信\"}")
	putFile(t, dir, "包/依赖.lock", "{}")
	if _, e := project(dir); e == nil || !strings.Contains(e.Error(), "E401") {
		t.Fatal("包图漏检")
	}
}
func TestProjectFileRoots(t *testing.T) {
	ctx, stop := context.WithTimeout(t.Context(), 30*time.Second)
	defer stop()
	c := testEditorCompiler(t, ctx)
	dir := t.TempDir()
	const main = "代码/主程序.qm"
	const lib = "函数 取数（） → 整数 { 返回 7 }\n"
	putFile(t, dir, "契墨.json", `{"入口":"./代码/./主程序.qm"}`)
	putFile(t, dir, main, "引入 “@读数包” 为 库\n引入 “同级.qm” 为 辅\n输出（库.取数（），辅.示范（））\n")
	putFile(t, dir, "代码/同级.qm", "函数 示范（） → 整数 { 返回 2 }\n")
	putFile(t, dir, "包/读数包.qm", lib)
	putFile(t, dir, lockFile, `{"读数包":"`+sumText([]byte(lib))+`"}`)
	var previous []byte
	for _, entry := range []string{dir, filepath.Join(dir, "契墨.json"), filepath.Join(dir, main)} {
		data, err := c.project(entry)
		var s sources
		if err != nil || json.Unmarshal(data, &s) != nil || s.Main != main || len(s.Files) != 3 || s.Locks["读数包"] != sumText([]byte(lib)) {
			t.Fatalf("工程根或锁定包错误 %s %s %v", entry, data, err)
		}
		if previous != nil && !bytes.Equal(data, previous) {
			t.Fatalf("目录、清单、子目录入口得到不同的工程 %s", entry)
		}
		previous = data
	}
	// An explicit file always selects itself, including a non-entry module.
	helper := filepath.Join(dir, "代码", "同级.qm")
	for _, expected := range []string{"代码/同级.qm", "同级.qm"} {
		entry, err := locateSource(helper, nil)
		if err != nil || entry.main != expected {
			t.Fatalf("没有采用最近工程的相对路径 %v %v", entry, err)
		}
		putFile(t, dir, "代码/契墨.json", `{"入口":"主程序.qm"}`)
	}
	if _, err := c.project(filepath.Join(dir, main)); err == nil {
		t.Fatal("子工程不得借用外层包目录或锁")
	}
	for _, bad := range []string{"代码/../代码/主程序.qm", "/代码/主程序.qm", "代码//主程序.qm", "代码/主程序.qm/."} {
		putFile(t, dir, "契墨.json", `{"入口":"`+bad+`"}`)
		if _, err := c.project(dir); err == nil || !strings.Contains(err.Error(), "E402") {
			t.Fatalf("接受了非法入口 %q %v", bad, err)
		}
	}
}

func TestLimits(t *testing.T) {
	p := filepath.Join(t.TempDir(), "结果.wasm")
	if e := writeNew(p, []byte("old")); e != nil {
		t.Fatal(e)
	}
	if e := writeNew(p, []byte("new")); e == nil {
		t.Fatal("覆盖已有文件")
	}
	if b, _ := os.ReadFile(p); string(b) != "old" {
		t.Fatal("破坏原文件")
	}
	if e := writeNew(p+".txt", nil); e == nil {
		t.Fatal("后缀限制")
	}
	l := &limitWriter{w: io.Discard, left: 4}
	if n, e := l.Write([]byte("1234")); n != 4 || e != nil {
		t.Fatal(n, e)
	}
	if _, e := l.Write([]byte("5")); e == nil || !l.exceeded {
		t.Fatal("输出上限")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	r, w := io.Pipe()
	defer r.Close()
	defer w.Close()
	if _, e := (deadlineInput{ctx, r}).Read(make([]byte, 64)); !errors.Is(e, context.DeadlineExceeded) {
		t.Fatal("标准输入超时", e)
	}
}
func TestImports(t *testing.T) {
	ctx := context.Background()
	rt := wazero.NewRuntimeWithConfig(ctx, wazero.NewRuntimeConfigInterpreter().WithMemoryLimitPages(4096))
	defer rt.Close(ctx)
	compiled, err := rt.CompileModule(ctx, front)
	if err != nil {
		t.Fatal(err)
	}
	defer compiled.Close(ctx)
	if err := verify(compiled); err != nil {
		t.Fatal(err)
	}
	if len(compiled.ImportedFunctions()) != 6 {
		t.Fatal("意外的编译器导入数量")
	}
	entropy := bytes.Replace(front, []byte("random_get"), []byte("random_bad"), 1)
	wrong, err := rt.CompileModule(ctx, entropy)
	if err != nil {
		t.Fatal(err)
	}
	defer wrong.Close(ctx)
	if err := verify(wrong); err == nil {
		t.Fatal("未声明的随机源通过检查")
	}
	// A valid module with a harmless but unrecognized host import must still be rejected.
	modified := bytes.Replace(front, []byte("fd_write"), []byte("anything"), 1)
	altered, err := rt.CompileModule(ctx, modified)
	if err != nil {
		t.Fatal(err)
	}
	defer altered.Close(ctx)
	if err := verify(altered); err == nil {
		t.Fatal("意外导入通过检查")
	}
}
