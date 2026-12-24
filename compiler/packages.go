package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"strings"
)

func suffix() string {
	if runtime.GOOS == "windows" {
		return ".exe"
	}
	return ""
}

type packages struct {
	root, lock     string
	record         bool
	seen, expected map[string]string
	files          map[string]string
}

func packageIndex(root string, record bool) *packages {
	for current := root; ; current = filepath.Dir(current) {
		if _, e := os.Stat(filepath.Join(current, "契墨.json")); e == nil {
			root = current
			break
		}
		if filepath.Dir(current) == current {
			break
		}
	}
	return &packages{root: root, lock: filepath.Join(root, "契墨.lock"), record: record, seen: map[string]string{}, files: map[string]string{}}
}
func (p *packages) resolve(from string, t token) string {
	name := strings.TrimPrefix(t.text, "@")
	if !flat(name) || strings.ContainsAny(name, ".@") {
		t.failCode("E401", "无效包名「%s」", name)
	}
	path := filepath.Join(p.root, "包", name+".qm")
	p.files[path] = name
	st, e := os.Lstat(path)
	if e != nil || !st.Mode().IsRegular() {
		t.failCode("E401", "缺少本地包「%s」，请检查 包/%s.qm", name, name)
	}
	rel, e := filepath.Rel(filepath.Dir(from), path)
	mustOK(e)
	return rel
}
func (p *packages) member(path string) bool {
	if p.files[path] != "" {
		return true
	}
	dir := filepath.Join(p.root, "包")
	if runtime.GOOS == "windows" {
		return strings.EqualFold(filepath.Dir(path), dir)
	}
	return filepath.Dir(path) == dir
}
func (p *packages) check(path string, data []byte) {
	if !p.member(path) {
		return
	}
	name := p.files[path]
	if name == "" {
		name = strings.TrimSuffix(filepath.Base(path), ".qm")
	}
	hash := fmt.Sprintf("%x", sha256.Sum256(data))
	p.seen[name] = hash
	if p.record {
		return
	}
	if p.expected == nil {
		b, e := os.ReadFile(p.lock)
		if e != nil || json.Unmarshal(b, &p.expected) != nil {
			problem("E401 缺少有效的契墨.lock，请先核对源码再运行 锁定")
		}
	}
	if p.expected[name] != hash {
		problem("E401 本地包「%s」内容与锁定记录不符，检查变更后重新锁定", name)
	}
}
func (p *packages) save() {
	b, e := json.MarshalIndent(p.seen, "", "  ")
	mustOK(e)
	replaceFile(p.lock, append(b, '\n'), 0644)
	fmt.Printf("已锁定 %d 个本地包  %s\n", len(p.seen), p.lock)
}
func replaceFile(path string, b []byte, mode os.FileMode) {
	f, e := os.CreateTemp(filepath.Dir(path), ".qimo-*")
	mustOK(e)
	tmp := f.Name()
	defer os.Remove(tmp)
	_, e = f.Write(b)
	closed := f.Close()
	mustOK(e)
	mustOK(closed)
	mustOK(os.Chmod(tmp, mode.Perm()))
	// Windows can briefly keep a just-exited image mapped. Never unlink the old output.
	for i := 0; ; i++ {
		e = os.Rename(tmp, path)
		if e == nil {
			return
		}
		if runtime.GOOS != "windows" || i == 7 {
			mustOK(e)
		}
		time.Sleep(time.Duration(10<<i) * time.Millisecond)
	}
}
