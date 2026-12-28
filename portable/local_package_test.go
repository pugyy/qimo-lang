package main

import (
	"bytes"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLocalPackage(t *testing.T) {
	c := testEditorCompiler(t, t.Context())
	ok := func(t *testing.T, args ...string) string {
		t.Helper()
		var out bytes.Buffer
		if err := c.localPackageTo(args, &out); err != nil {
			t.Fatalf("%q failed: %v", args, err)
		}
		return out.String()
	}
	reject := func(t *testing.T, want string, args ...string) {
		t.Helper()
		var out bytes.Buffer
		if err := c.localPackageTo(args, &out); err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("%q expected %q, got %v, output %q", args, want, err, out.String())
		}
	}
	check := func(t *testing.T, dir, name, expected string) {
		t.Helper()
		actual, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil || string(actual) != expected {
			t.Fatalf("%s: expected %q, got %q, %v", name, expected, actual, err)
		}
	}
	missing := func(t *testing.T, path string) {
		t.Helper()
		if _, err := os.Lstat(path); !errors.Is(err, fs.ErrNotExist) {
			t.Fatalf("unexpected path %s, %v", path, err)
		}
	}
	project := func(t *testing.T) string {
		t.Helper()
		dir := t.TempDir()
		putFile(t, dir, "契墨.json", `{"名称":"单包","入口":"主程序.qm"}`+"\n")
		return dir
	}

	// The native JSON encoder preserves the BOM, literal Unicode, '<' and
	// '&', escapes CR and LF separately, and appends exactly one final LF.
	dir := t.TempDir()
	const version = "1.2.3-rc.2+local.011"
	const src = "\ufeff# <A&B> 🚴\r\n函数 运费（箱数：整数） → 整数 { 返回 箱数*12 }\r\n"
	const other = "引入 “@计费”\n函数 合计价（箱数：整数） → 整数 { 返回 运费（箱数）+1 }\n"
	sha := sumText([]byte(src))
	record := `{"Name":"计费","Version":"` + version + `","Source":"","SHA256":"` + sha + `","Format":"1.0"}` + "\n"
	archive := strings.Replace(record, `"Source":""`, `"Source":"`+strings.ReplaceAll(src, "\r\n", `\u000d\u000a`)+`"`, 1)
	putFile(t, dir, "计费.qm", src)
	putFile(t, dir, "合计.qm", other)
	source := filepath.Join(dir, "计费.qm")
	first, second := filepath.Join(dir, "first.qmp"), filepath.Join(dir, "second.qmp")
	if got := ok(t, "制包", source, version, first); got != "已制包 计费 "+version+" "+sha+"\n" {
		t.Fatal(got)
	}
	ok(t, "制包", filepath.Join(dir, "合计.qm"), "1.0.0", second)
	reject(t, "E401", "制包", source, "2.0.0", first)
	check(t, dir, "first.qmp", archive)
	t.Run("install and list", func(t *testing.T) {
		p := project(t)
		if got := ok(t, "列包", p); got != "尚未装入源码包\n" {
			t.Fatal(got)
		}
		if got := ok(t, "装包", p, first); got != "已装入 计费 "+version+" 审阅源码后执行 qimo 锁定\n" {
			t.Fatal(got)
		}
		pkgs := filepath.Join(p, "包")
		putFile(t, pkgs, "审阅/说明.txt", "保留")
		putFile(t, p, lockFile, "{}\n")
		ok(t, "装包", p, second)
		reject(t, "不能覆盖", "装包", p, first)
		check(t, p, lockFile, "{}\n")
		check(t, pkgs, "审阅/说明.txt", "保留")
		check(t, pkgs, "计费.qm", src)
		check(t, pkgs, "计费.qm.json", record)
		check(t, pkgs, "合计.qm", other)
		putFile(t, p, "主程序.qm", "引入 “@合计”\n输出（合计价（3））\n")
		if _, err := c.readProject(p, "锁定", false); err != nil {
			t.Fatal(err)
		}
		if _, err := c.readProject(p, "核包", false); err != nil {
			t.Fatal(err)
		}
		putFile(t, pkgs, "计费.qm", src+"# edit")
		putFile(t, pkgs, "A.qm", "# local\n")
		want := "A.qm 本地 " + sumText([]byte("# local\n")) + "\n合计.qm 1.0.0 " + sumText([]byte(other)) +
			"\n计费.qm " + version + "（已修改） " + sumText([]byte(src+"# edit")) + "\n"
		if got := ok(t, "列包", p); got != want {
			t.Fatalf("want %q, got %q", want, got)
		}
		if _, err := c.readProject(p, "核包", false); err == nil {
			t.Fatal("accepted changes to locked source")
		}
		putFile(t, pkgs, "计费.qm.json", `{"Name":"bad"}`)
		reject(t, "元数据错误", "列包", p)
	})
	t.Run("invalid input", func(t *testing.T) {
		p := project(t)
		bad := filepath.Join(dir, "bad.qmp")
		reject(t, "E001", "制包", source, version, "out.txt")
		reject(t, "E001", "装包")
		reject(t, "E001", "列包", p, "--json")
		reject(t, "E401", "列包", dir)
		reject(t, "E401", "制包", first, version, bad)
		reject(t, "E401", "制包", source, "01.2.3", bad)
		for _, invalid := range []string{"输出（1）\n", "引入 “旁边.qm”\n", "函数 错误值（） → 整数 { 返回 真 }\n", "\xff"} {
			putFile(t, dir, "错误.qm", invalid)
			reject(t, "E401", "制包", filepath.Join(dir, "错误.qm"), "1.0.0", bad)
			missing(t, bad)
		}
		for _, invalid := range []string{
			strings.Replace(archive, "计费", "../计费", 1),
			strings.Replace(archive, version, "1.0.0-01", 1),
			strings.Replace(archive, `"Format":"1.0"`, `"Format":"2"`, 1),
			strings.Replace(archive, "12 }", "14 }", 1),
			strings.Replace(archive, "{", `{"Name":"重复",`, 1),
			strings.Replace(strings.Replace(record, `"Source":""`, `"Source":"输出（1）"`, 1), sha, sumText([]byte("输出（1）")), 1),
			"\xff",
		} {
			putFile(t, dir, "bad.qmp", invalid)
			reject(t, "E401", "装包", p, bad)
			missing(t, filepath.Join(p, "包"))
		}
	})
	t.Run("preserve existing entries", func(t *testing.T) {
		for _, name := range []string{"计费.qm", "计费.qm.json", "计费.QM", "计费.QM.JSON", "依赖.lock"} {
			p := project(t)
			pkgs := filepath.Join(p, "包")
			putFile(t, pkgs, name, "keep")
			reject(t, "E401", "装包", p, first)
			check(t, pkgs, name, "keep")
			if files, err := os.ReadDir(pkgs); err != nil || len(files) != 1 {
				t.Fatalf("leftovers for %s: %v %v", name, files, err)
			}
		}
		for _, lock := range []string{"包.qimo-lock", lockFile + ".qimo-lock"} {
			p := project(t)
			putFile(t, p, lock, "busy")
			reject(t, "E401", "装包", p, first)
			check(t, p, lock, "busy")
			missing(t, filepath.Join(p, "包"))
			if files, err := os.ReadDir(p); err != nil || len(files) != 2 {
				t.Fatalf("leftovers for %s: %v %v", lock, files, err)
			}
		}
	})
	t.Run("list registry packages without mixing formats", func(t *testing.T) {
		p := project(t)
		pkgs := filepath.Join(p, "包")
		putFile(t, pkgs, "依赖.lock", "{}")
		putFile(t, pkgs, "计费.qm", src)
		putFile(t, pkgs, "计费.qm.json", strings.Replace(record, `"Format":"1.0"`, `"Format":"2"`, 1))
		if got := ok(t, "列包", p); got != "计费.qm "+version+" "+sha+"\n" {
			t.Fatal(got)
		}
		reject(t, "不能混装单包", "装包", p, second)
		missing(t, filepath.Join(pkgs, "合计.qm"))
		missing(t, filepath.Join(pkgs, "合计.qm.json"))
	})
	t.Run("non-directory", func(t *testing.T) {
		p := project(t)
		putFile(t, p, "包", "keep")
		reject(t, "E401", "装包", p, first)
		reject(t, "E401", "列包", p)
		check(t, p, "包", "keep")
	})
	t.Run("no redirects", func(t *testing.T) {
		p, elsewhere := project(t), t.TempDir()
		if err := os.Symlink(elsewhere, filepath.Join(p, "包")); err != nil {
			t.Skip(err)
		}
		reject(t, "E401", "装包", p, first)
		reject(t, "E401", "列包", p)
		if files, err := os.ReadDir(elsewhere); err != nil || len(files) != 0 {
			t.Fatal(files, err)
		}
	})
}
