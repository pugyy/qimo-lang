//go:build windows || (darwin && cgo) || (linux && (amd64 || arm64))

package main

import (
	"context"
	"crypto/rand"
	"os"
	"os/exec"
	"runtime"
	"testing"
	"time"
)

// Keep the test runner and its temporary directory cleanup outside the policy.
// A thread already running before lockdown must have the same restrictions
// as the calling thread. Neither test thread attempts any network traffic.
func checkProcessPolicy(t *testing.T, probe func() error) {
	t.Helper()
	if os.Getenv("QIMO_TEST_POLICY_CHILD") != t.Name() {
		dir := t.TempDir()
		putFile(t, dir, "fixture", "present")
		self, err := os.Executable()
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, self, "-test.run=^"+t.Name()+"$")
		cmd.Dir = dir
		cmd.Env = []string{"QIMO_TEST_POLICY_CHILD=" + t.Name()}
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("隔离检查 %s %v", out, err)
		}
		return
	}
	if b, err := os.ReadFile("fixture"); err != nil || string(b) != "present" {
		t.Fatalf("隔离前无法读取测试文件 %v", err)
	}
	var before, after [32]byte
	if _, err := rand.Read(before[:]); err != nil {
		t.Fatal(err)
	}
	ready, start := make(chan struct{}), make(chan struct{})
	result := make(chan error, 1)
	go func() {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		close(ready)
		<-start
		result <- probe()
	}()
	<-ready
	if err := isolate(); err != nil {
		t.Fatal(err)
	}
	close(start)
	if err := probe(); err != nil {
		t.Errorf("调用线程 %v", err)
	}
	if err := <-result; err != nil {
		t.Errorf("已有线程 %v", err)
	}
	if _, err := rand.Read(after[:]); err != nil || before == after {
		t.Fatalf("隔离后系统随机源异常 %v", err)
	}
}
