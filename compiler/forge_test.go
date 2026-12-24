package main

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestRegistryConstraints(t *testing.T) {
	for _, row := range []struct {
		v, q string
		want bool
	}{
		{"1.2.3", "1.2.3", true}, {"1.2.4", "1.2.3", false}, {"0.0.2", "^0.0.1", false}, {"0.2.1", "^0.2.0", true}, {"0.3.0", "^0.2.0", false}, {"1.11.1", "^1.8.0", true}, {"2.0.0", "^1.0.0", false}, {"1.1.0", "~1.0.1", false}, {"1.0.1", "~1.0.0", true},
	} {
		if accepts(row.v, row.q) != row.want {
			t.Fatal(row)
		}
	}
	dep := func(n, v string, requires ...string) releaseInfo {
		return releaseInfo{Name: n, Version: v, Minimum: version, Requires: requested(requires)}
	}
	idx := registry{Format: 2, Packages: []releaseInfo{dep("B", "1.0.0", "A@^1.2.0"), dep("A", "1.0.0"), dep("A", "1.2.0")}}
	got := resolveVersions(idx, requested([]string{"A@^1.0.0", "B@1.0.0"}))
	if got["A"].Version != "1.2.0" {
		t.Fatal(got)
	}
}
func TestCatalogAndAPI(t *testing.T) {
	d := t.TempDir()
	p := filepath.Join(d, "a")
	f := filepath.Join(d, "A.qm")
	lib := filepath.Join(d, "lib")
	key := filepath.Join(d, "k")
	api := filepath.Join(d, "api.json")
	os.WriteFile(f, []byte("函数 加(n:整数)->整数{返回 n+1}"), 0600)
	for _, a := range [][]string{{"新建", p}, {"入库", f, "1.0.0", lib, "示例"}, {"密钥", key}, {"签库", lib, key + ".key.pem"}, {"取包", p, lib, "A@1.0.0", "--pub", key + ".pub.pem"}, {"核包", p}, {"接口快照", f, api}, {"兼容", f, api}} {

		if cli(a) != 0 {
			t.Fatal(a)
		}
	}
	os.WriteFile(f, []byte("函数 加(n:文本)->文本{返回 n}"), 0600)
	if cli([]string{"兼容", f, api}) == 0 {
		t.Fatal("missed break")
	}
}
func TestFeatureLevel(t *testing.T) {
	for i, s := range []string{"输出(1)", "输出(1<<1)", "任务组 一{}", "使用 甲=通道(2){}", "函数 值()->整数{返回 0};任务组 名{发起 一=值();等待(一)}"} {
		tree := parse("a.qm", s)
		b := generate(tree, false)
		want := byte(2)
		if i == 0 {
			want = 1
		}
		if b[4] != want {
			t.Fatal(fmt.Sprint(i))
		}
		resourceAudit(tree)
	}
}
