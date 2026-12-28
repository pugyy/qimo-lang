package main

import (
	"fmt"
	"strings"
	"testing"

	"github.com/tetratelabs/wazero/sys"
)

func TestWasmCommandDiagnostics(t *testing.T) {
	var out strings.Builder
	exit := sys.NewExitError(7)
	if code := reportCommandError(exit, &out); code != 7 || out.Len() != 0 {
		t.Fatalf("直接退出重复输出或丢失状态码 %d %q", code, out.String())
	}
	wrapped := fmt.Errorf("包验测失败 [E401] 断言失败 %w", exit)
	if code := reportCommandError(wrapped, &out); code != 7 || !strings.Contains(out.String(), "[E401] 断言失败") {
		t.Fatalf("工作进程的诊断或状态码丢失 %d %q", code, out.String())
	}
}

func TestWasmBuildTargetRequired(t *testing.T) {
	for _, flags := range [][]string{
		nil, {""}, {"", "--测试"}, {"--测试"}, {"--目标.wasm"}, {"无后缀"},
		{"输出.wasm", ""}, {"输出.wasm", "--测试", "--测试"},
	} {
		path, cmd, err := wasmBuildArgs(flags)
		if err == nil || !strings.Contains(err.Error(), "E001") || path != "" || cmd != "" {
			t.Fatalf("无效导出请求 %q 被接受或改为执行 %q %q %v", flags, path, cmd, err)
		}
	}
	for _, flags := range [][]string{{"程序.wasm"}, {"程序.wasm", "--测试"}} {
		path, cmd, err := wasmBuildArgs(flags)
		if err != nil || path != flags[0] || cmd != []string{"运行", "测试"}[len(flags)-1] {
			t.Fatalf("有效导出请求 %q 返回 %q %q %v", flags, path, cmd, err)
		}
	}
}
