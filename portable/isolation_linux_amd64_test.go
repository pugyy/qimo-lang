//go:build linux && amd64

package main

import (
	"errors"
	"golang.org/x/sys/unix"
	"os"
	"os/exec"
	"testing"
)

// Exercise the actual policy on a fresh process, so the test runner and its
// cleanup code keep their own filesystem access. No network traffic is sent.
func TestLinuxPolicy(t *testing.T) {
	if os.Getenv("QIMO_TEST_POLICY") != "1" {
		cmd := exec.Command(os.Args[0], "-test.run=^TestLinuxPolicy$")
		cmd.Env = append(os.Environ(), "QIMO_TEST_POLICY=1")
		if b, e := cmd.CombinedOutput(); e != nil {
			t.Fatalf("隔离检查 %s %v", b, e)
		}
		return
	}
	if e := isolate(); e != nil {
		t.Fatal(e)
	}
	if _, e := os.Open("/dev/null"); !errors.Is(e, unix.EPERM) && !errors.Is(e, unix.EACCES) {
		t.Fatalf("不应新开文件 %v", e)
	}
	if _, e := unix.Socket(unix.AF_INET, unix.SOCK_STREAM, 0); !errors.Is(e, unix.EPERM) {
		t.Fatalf("不应新开网络连接 %v", e)
	}
}
