package main

import (
	"bytes"
	"debug/elf"
	"debug/macho"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestNativeArgs(t *testing.T) {
	host := runtime.GOOS + "/" + runtime.GOARCH
	local := map[string]string{"linux/amd64": "linux-x64", "linux/arm64": "linux-arm64", "darwin/arm64": "macos-arm64"}[host]
	got, tests, err := nativeArgs(nil)
	if got != local || tests || (err == nil) != (local != "") {
		t.Fatalf("本机原编目标 %s 得到 %q %v %v", host, got, tests, err)
	}
	if local == "" {
		for _, hint := range []string{"linux-x64", "linux-arm64", "macos-arm64", "Windows 原生版", "E001"} {
			if !strings.Contains(err.Error(), hint) {
				t.Fatalf("交叉编译缺少目标提示 %v", err)
			}
		}
	}
	for _, target := range []string{"linux-x64", "linux-arm64", "macos-arm64"} {
		for _, args := range [][]string{{"--测试", "--目标", target}, {"--目标", target, "--测试"}} {
			if got, test, err := nativeArgs(args); got != target || !test || err != nil {
				t.Fatal("参数", args, got, test, err)
			}
		}
	}
	for _, args := range [][]string{{"--目标"}, {"--目标", ""}, {"--目标", "linux"}, {"--目标", "linux-amd64"}, {"--目标", "linux-x64", "--目标", "linux-arm64"}, {"--测试", "--测试"}, {"--受信"}} {
		if _, _, err := nativeArgs(args); err == nil {
			t.Fatalf("无效原编参数 %q", args)
		}
	}
}

// Exercise the real command path and the embedded compiler on every host.
// Foreign binaries are parsed as data. Execution belongs to the matching host.
func TestNativeCLI(t *testing.T) {
	dir := t.TempDir()
	putFile(t, dir, "主程序.qm", "权限（终端）\n输出（“终端”，7）\n测试 “示例” { 断言 3 + 4 == 7 }\n")
	for _, target := range []string{"linux-x64", "linux-arm64", "macos-arm64"} {
		path := filepath.Join(dir, target)
		if err := command([]string{"原编", dir, path, "--目标", target}); err != nil {
			t.Fatalf("原编 %s %v", target, err)
		}
		checkNativeFile(t, path, target)
	}
	// A non-Wasm build is an alias of 原编, with the same default target.
	path := filepath.Join(dir, "本机")
	err := command([]string{"构建", dir, path})
	if local := nativeTarget(); local != "" {
		if err != nil {
			t.Fatal(err)
		}
		got, e1 := os.ReadFile(path)
		want, e2 := os.ReadFile(filepath.Join(dir, local))
		if e1 != nil || e2 != nil || !bytes.Equal(got, want) {
			t.Fatalf("本机构建与显式目标 %s 不一致 %v %v", local, e1, e2)
		}
	} else if _, e := os.Lstat(path); err == nil || !strings.Contains(err.Error(), "E001") || !os.IsNotExist(e) {
		t.Fatalf("没有对应本机目标时须明确指定 --目标 %v %v", err, e)
	}
	tests := filepath.Join(dir, "交叉测试")
	if err := command([]string{"构建", dir, tests, "--测试", "--目标", "linux-arm64"}); err != nil {
		t.Fatal(err)
	}
	checkNativeFile(t, tests, "linux-arm64")
}

func checkNativeFile(t *testing.T, path, target string) {
	t.Helper()
	if target == "macos-arm64" {
		f, err := macho.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if f.Cpu != macho.CpuArm64 || f.Type != macho.TypeExec {
			t.Fatalf("Mach-O 目标错误 %v", f.FileHeader)
		}
		return
	}
	machine, page := elf.EM_X86_64, uint64(4096)
	if target == "linux-arm64" {
		machine, page = elf.EM_AARCH64, 65536
	}
	f, err := elf.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if f.Class != elf.ELFCLASS64 || f.Data != elf.ELFDATA2LSB || f.Type != elf.ET_DYN ||
		f.Machine != machine || f.Entry != page || len(f.Progs) != 4 {
		t.Fatalf("%s ELF 头或段数不符 %v %d", target, f.FileHeader, len(f.Progs))
	}
	const r, rw, rx = elf.PF_R, elf.PF_R | elf.PF_W, elf.PF_R | elf.PF_X
	for i, flags := range []elf.ProgFlag{rx, r, rw, rw} {
		p := f.Progs[i]
		kind := elf.PT_LOAD
		if i == 3 {
			kind = elf.PT_GNU_STACK
		}
		if p.Type != kind || p.Flags != flags || kind == elf.PT_LOAD &&
			(p.Align != page || p.Off%page != p.Vaddr%page || p.Filesz > p.Memsz) {
			t.Fatalf("%s 第 %d 段权限或对齐不符 %v", target, i, p.ProgHeader)
		}
	}
}

func TestNativeHelpTargets(t *testing.T) {
	c := testEditorCompiler(t, t.Context())
	for _, name := range []string{"构建", "原编"} {
		out, err := c.compile("随行帮助", nil, []string{name, "--json"})
		if err != nil {
			t.Fatal(err)
		}
		var help struct{ Usage string }
		if json.Unmarshal(out, &help) != nil {
			t.Fatalf("帮助 %s 需要 JSON", name)
		}
		for _, target := range []string{"linux-x64", "linux-arm64", "macos-arm64"} {
			if !strings.Contains(help.Usage, target) {
				t.Fatalf("帮助 %s 缺少 %s %s", name, target, help.Usage)
			}
		}
	}
}

func TestNativeExclusive(t *testing.T) {
	base := t.TempDir()
	dest := filepath.Join(base, "成品")
	code := make([]byte, 4096)
	copy(code, []byte("\x7fELF\x02\x01\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x03\x00\x3e\x00"))
	for _, target := range []string{"linux-arm64", "macos-arm64", "bad"} {
		if err := writeExecutable(dest, target, code); err == nil {
			t.Fatal("错误目标", target)
		}
	}
	if err := writeExecutable(dest, "linux-x64", code[:20]); err == nil {
		t.Fatal("截断")
	}
	if err := writeExecutable(dest, "linux-x64", code); err != nil {
		t.Fatal(err)
	}
	fi, err := os.Stat(dest)
	if err != nil || runtime.GOOS != "windows" && fi.Mode().Perm() != 0700 {
		t.Fatal("成品权限", fi, err)
	}
	newCode := bytes.Clone(code)
	newCode[44] = 1
	if err := writeExecutable(dest, "linux-x64", newCode); err == nil {
		t.Fatal("不应覆盖已存在文件")
	}
	link := filepath.Join(base, "链接")
	if err := os.Symlink(dest, link); err == nil && writeExecutable(link, "linux-x64", newCode) == nil {
		t.Fatal("不应跟随输出位置的链接")
	}
	got, err := os.ReadFile(dest)
	if err != nil || !bytes.Equal(got, code) {
		t.Fatal("破坏已有成品")
	}
}
