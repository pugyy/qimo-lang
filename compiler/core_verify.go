package main

import (
	"context"
	"fmt"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// Run the native test entry only. Never repeat tests with observed external
// effects. Generated assertions derive from the full frontend's decision model.
// This checks lowering and code generation separately from business intent.
func coreVerify(tmp, entry string, tree []*stmt, sources map[string][]string) string {
	checker := new(compiler)
	checker.permissions(tree, false)
	if checker.testEffects != 0 {
		return "显式测试涉及外部权限（" + names(checker.testEffects) + "）。为避免重复执行，本次只在 QVM 运行测试，未运行自主测试入口。"
	}
	var extra strings.Builder
	count, samples := 0, 0
	for _, s := range tree {
		if s.kind == "测试" {
			count++
		}
		if s.table != nil {
			block := snapshots(s, true)
			samples += strings.Count(block, "\n    断言 依据")
			extra.WriteString("\n" + block)
		}
	}
	if count+samples == 0 {
		return "没有显式测试或规则快照。穷举由 QVM 执行。"
	}
	base := filepath.Base(entry)
	lines, ok := sources[base]
	if !ok {
		problem("找不到自主测试入口快照 %s", base)
	}
	// Use a sibling entry so relative imports see the same immutable sources.
	src := filepath.Join(tmp, "src", "__qimo_native_qa_"+digest([]byte(base))[:16]+".qm")
	data := []byte(strings.Join(lines, "\n") + extra.String())
	writeNew(src, data)
	exe := filepath.Join(tmp, "qa-native.exe")
	coreInvoke(filepath.Join(tmp, "qmcc.exe"), src, exe, "--测试")
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	c := exec.CommandContext(ctx, exe)
	c.Dir = tmp
	out, err := c.CombinedOutput()
	if ctx.Err() != nil {
		problem("自主测试超时，未交付")
	}
	if err != nil {
		problem("自主测试未通过，未交付\n%s", out)
	}
	return fmt.Sprintf("自主机器码测试通过  %d 个显式测试，%d 组规则结果及依据快照。\n\n自主测试源码入口 SHA-256  %s\n\n自主测试输出\n\n    %s", count, samples, digest(data), strings.ReplaceAll(strings.TrimSpace(string(out)), "\n", "\n    "))
}
