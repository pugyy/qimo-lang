package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPublishing(t *testing.T) {
	dir := t.TempDir()
	root, err := openDirectory(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	// A failed stage must not publish anything or damage adjacent files.
	putFile(t, dir, "保留.qm", "原样")
	if err = installFiles(root, map[string][]byte{"a.qm": nil, "../保留.qm": nil}); err == nil {
		t.Fatal("非平面路径")
	}
	if err = sameContent(root, "保留.qm", []byte("原样")); err != nil {
		t.Fatal(err)
	}
	if err = root.Mkdir("包", 0700); err != nil {
		t.Fatal(err)
	}
	if err = installFiles(root, map[string][]byte{"a.qm": nil}); err == nil {
		t.Fatal("替换了空目录")
	}
	if err = root.Remove("包"); err != nil {
		t.Fatal(err)
	}
	files := map[string][]byte{"a.qm": []byte("原文"), "a.qm.json": []byte("{}"), "依赖.lock": []byte("{}")}
	if err = installFiles(root, files); err != nil {
		t.Fatal(err)
	}
	if err = installFiles(root, map[string][]byte{"a.qm": nil}); err == nil {
		t.Fatal("覆盖了已安装的包")
	}
	if err = sameContent(root, "包/a.qm", files["a.qm"]); err != nil {
		t.Fatal(err)
	}
	if err = writeLock(root, nil, []byte("A")); err != nil {
		t.Fatal(err)
	}
	for _, wrong := range [][]byte{nil, {}, []byte("B")} {
		if err = writeLock(root, wrong, []byte("Z")); err == nil {
			t.Fatal("并发更改未检出")
		}
	}
	if err = writeLock(root, []byte("A"), []byte("C")); err != nil {
		t.Fatal(err)
	}
	if err = sameContent(root, lockFile, []byte("C")); err != nil {
		t.Fatal(err)
	}
	if names, err := os.ReadDir(dir); err != nil || len(names) != 3 {
		t.Fatalf("有暂存残留 %v %v", names, err)
	}
}

func TestRegistryInput(t *testing.T) {
	for _, s := range []string{"..", ".", "a/b", "a\\b", "a\x00b", "a:b", ""} {
		if leaf(s) {
			t.Fatalf("接受了非法文件名 %q", s)
		}
	}
	for _, s := range []string{"http://example.org", "http://127.0.0.1", "https://example.org", "https://a:b@example.org", "https://example.org/?token=1"} {
		if r, err := openRepo(t.Context(), s, ""); err == nil {
			r.close()
			t.Fatalf("未拒绝 %q", s)
		}
	}
	dir := t.TempDir()
	putFile(t, dir, "index.json", "{}")
	if err := os.Symlink(filepath.Join(dir, "index.json"), filepath.Join(dir, "index.qsig")); err == nil {
		if _, err = readTextFile(filepath.Join(dir, "index.qsig"), 4096); err == nil {
			t.Fatal("不应跟随链接")
		}
	}
}

func TestRemoteIndexRequiresFreshnessPin(t *testing.T) {
	if err := requireIndexPin(true, ""); err == nil {
		t.Fatal("远程索引未拒绝空摘要")
	}
	if err := requireIndexPin(true, strings.Repeat("0", 64)); err != nil {
		t.Fatal(err)
	}
	if err := requireIndexPin(false, ""); err != nil {
		t.Fatal(err)
	}
}

func TestSeenIndexDigestRejectsRollback(t *testing.T) {
	old := strings.Repeat("a", 64)
	newer := strings.Repeat("b", 64)
	appendDigest, err := advanceSeenIndex(nil, old)
	if err != nil || !appendDigest {
		t.Fatalf("首次摘要未记录 %v %v", appendDigest, err)
	}
	appendDigest, err = advanceSeenIndex([]string{old}, old)
	if err != nil || appendDigest {
		t.Fatalf("当前摘要不应重复记录 %v %v", appendDigest, err)
	}
	appendDigest, err = advanceSeenIndex([]string{old}, newer)
	if err != nil || !appendDigest {
		t.Fatalf("新摘要未记录 %v %v", appendDigest, err)
	}
	if _, err = advanceSeenIndex([]string{old, newer}, old); err == nil {
		t.Fatal("已见旧摘要未拒绝")
	}
}
