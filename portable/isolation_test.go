//go:build windows || (darwin && cgo) || (linux && (amd64 || arm64))

package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"io"
	"os"
	"os/exec"
	"runtime"
	"sync/atomic"
	"testing"
	"time"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/imports/wasi_snapshot_preview1"
)

// Keep the test runner and its temporary directory cleanup outside the policy.
func policyChild(t *testing.T) bool {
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
		return false
	}
	if b, err := os.ReadFile("fixture"); err != nil || string(b) != "present" {
		t.Fatalf("隔离前无法读取测试文件 %v", err)
	}
	return true
}

// A thread already running before lockdown must have the same restrictions
// as the calling thread. Neither test thread attempts any network traffic.
func checkProcessPolicy(t *testing.T, probe func() error) {
	t.Helper()
	if !policyChild(t) {
		return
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

type randomProbe struct {
	io.Reader
	count atomic.Int64
}

func (p *randomProbe) Read(buf []byte) (int, error) {
	n, err := p.Reader.Read(buf)
	p.count.Add(int64(n))
	return n, err
}

func TestIsolationWASIRandom(t *testing.T) {
	if !policyChild(t) {
		return
	}
	ctx := t.Context()
	rt := wazero.NewRuntimeWithConfig(ctx, wazero.NewRuntimeConfig().WithMemoryLimitPages(4096).WithCloseOnContextDone(true))
	defer rt.Close(ctx)
	if _, err := wasi_snapshot_preview1.Instantiate(ctx, rt); err != nil {
		t.Fatal(err)
	}
	primary, err := rt.CompileModule(ctx, front)
	if err != nil {
		t.Fatal(err)
	}
	defer primary.Close(ctx)
	// In this child only, count bytes read from the actual OS reader.
	// Never capture or replace the random bytes supplied to the modules.
	probe := &randomProbe{Reader: rand.Reader}
	rand.Reader = probe
	defer func() { rand.Reader = probe.Reader }()
	c := compiler{ctx, rt, primary}
	encoded, err := c.compile("运行", []byte("输出（7）\n"), nil)
	if err != nil || probe.count.Load() == 0 {
		t.Fatalf("编译器没有使用 WASI 系统随机源: %v", err)
	}
	body, err := base64.StdEncoding.Strict().DecodeString(string(bytes.TrimSpace(encoded)))
	if err != nil {
		t.Fatal(err)
	}
	mod, err := rt.CompileModule(ctx, body)
	if err != nil {
		t.Fatal(err)
	}
	defer mod.Close(ctx)
	if err = verify(mod); err != nil {
		t.Fatal(err)
	}
	if err = isolate(); err != nil {
		t.Fatal(err)
	}
	probe.count.Store(0)
	var out bytes.Buffer
	if err = run(ctx, rt, mod, nil, bytes.NewReader(nil), &out, io.Discard, 1024); err != nil || out.String() != "7\n" || probe.count.Load() == 0 {
		t.Fatalf("隔离后 WASI 程序没有正常输出并使用系统随机源: %v", err)
	}
}
