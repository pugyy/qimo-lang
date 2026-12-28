//go:build darwin && !cgo

package main

import (
	"strings"
	"testing"
)

func TestDarwinIsolationUnavailable(t *testing.T) {
	if !strings.Contains(isolation(), "CGO_ENABLED=1") || isolate() == nil {
		t.Fatalf("无 cgo 构建不得宣称已隔离：%s", isolation())
	}
	dir := t.TempDir()
	putFile(t, dir, "主程序.qm", "输出（7）\n")
	for _, args := range [][]string{{"自检"}, {"沙箱", dir}} {
		err := command(args)
		if err == nil || !strings.Contains(err.Error(), "E305") || !strings.Contains(err.Error(), "CGO_ENABLED=1") {
			t.Errorf("%q 应在执行前拒绝: %v", args, err)
		}
	}
}
