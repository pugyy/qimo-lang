package main

import (
	"bytes"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestNativeArgs(t *testing.T) {
	for _, target := range []string{"linux-x64", "macos-arm64"} {
		for _, args := range [][]string{{"--测试", "--目标", target}, {"--目标", target, "--测试"}} {
			if got, test, err := nativeArgs(args); got != target || !test || err != nil {
				t.Fatal("参数", args, got, test, err)
			}
		}
	}
	for _, args := range [][]string{{"--目标"}, {"--目标", ""}, {"--目标", "linux"}, {"--目标", "linux-x64", "--目标", "linux-x64"}, {"--测试", "--测试"}, {"--受信"}} {
		if _, _, err := nativeArgs(args); err == nil {
			t.Fatalf("无效原编参数 %q", args)
		}
	}
}

func TestNativeExclusive(t *testing.T) {
	base := t.TempDir()
	dest := filepath.Join(base, "成品")
	code := make([]byte, 4096)
	copy(code, []byte("\x7fELF\x02\x01\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x03\x00\x3e\x00"))
	for _, target := range []string{"macos-arm64", "bad"} {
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
