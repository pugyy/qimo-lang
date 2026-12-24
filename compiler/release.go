package main

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/binary"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"
)

//go:embed host.exe
var consoleHost []byte

//go:embed forms.exe
var formsHost []byte

func compileNative(tmp, dest string, source []byte) {
	host := consoleHost
	if len(source) > 0 && source[0] == 2 {
		host = formsHost
	}
	image := make([]byte, 0, len(host)+len(source)+8)
	image = append(image, host...)
	image = append(image, source...)
	image = binary.LittleEndian.AppendUint32(image, uint32(len(source)))
	image = append(image, "QVM1"...)
	replaceFile(dest, image, 0755)
}

// 只使用初次载入的语法树。测试过程中即使磁盘内容变化，构建也不会重新读入它。
func release(tree []*stmt, sources map[string][]string, program []byte, tmp, dest, keyFile, cwd string, pack, isNative bool, coreEntry, proof string, intent []byte, strictIntent bool) {
	receipt := strings.TrimSuffix(dest, filepath.Ext(dest)) + ".契单.md"
	for _, path := range []string{dest, receipt} {
		if _, e := os.Stat(path); !os.IsNotExist(e) {
			problem("验收不覆盖已有文件，请换一个输出名  %s", path)
		}
	}
	tests := filepath.Join(tmp, "tests.exe")
	compileNative(tmp, tests, generate(tree, true))
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	testCmd := exec.CommandContext(ctx, tests)
	testCmd.Dir = cwd
	output, err := testCmd.CombinedOutput()
	if ctx.Err() != nil {
		problem("验收测试超过 60 秒，未交付")
	}
	if err != nil {
		problem("测试未通过，未交付\n%s", output)
	}
	var coreProof string
	app := filepath.Join(tmp, "product.exe")
	if coreEntry != "" {
		audit := metalBuild(tmp, app, coreEntry, sources, intent, strictIntent)
		coreProof = coreVerify(tmp, coreEntry, tree, sources)
		if len(intent) > 0 {
			mark := "守约通过"
			if strictIntent {
				mark = "严守通过"
			}
			if !strings.HasPrefix(audit, mark) {
				problem("自主约定未核验")
			}
			coreProof += "\n\n自主前端复核  " + audit
		}
		fmt.Println(coreProof)
	} else if isNative {
		compileAOT(tmp, app, program)
	} else {
		compileNative(tmp, app, program)
	}
	binary, e := os.ReadFile(app)
	mustOK(e)
	var doc strings.Builder
	fmt.Fprintf(&doc, "# %s · 验收记录\n\n契墨 %s · %s/%s\n\n", filepath.Base(dest), version, runtime.GOOS, runtime.GOARCH)
	fmt.Fprintf(&doc, "程序 SHA-256  %x\n\n", sha256.Sum256(binary))
	fmt.Fprintln(&doc, "## 源码 SHA-256（换行统一为 LF）")
	names := []string{}
	for name := range sources {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		fmt.Fprintf(&doc, "\n- %s  %x\n", name, sha256.Sum256([]byte(strings.Join(sources[name], "\n"))))
	}
	fmt.Fprintf(&doc, "\n## 测试输出\n\n    %s\n\n", strings.ReplaceAll(strings.TrimSpace(string(output)), "\n", "\n    "))
	fmt.Fprintln(&doc, "仅表示同一份源码的测试入口通过。程序入口未运行，记录不构成形式化证明。")
	if proof != "" {
		fmt.Fprintln(&doc, "\n## 独立意图约定\n\n"+proof+"\n\n仅验证指定判表的约定区域。")
	}
	if keyFile == "" {
		fmt.Fprintln(&doc, "未签名。")
	}
	fmt.Fprintln(&doc, "\n"+manifest(tree, sources))
	if coreEntry != "" {
		fmt.Fprintf(&doc, "\n## 自主内核 · Windows x64\n\n首轮测试使用 QVM 1.%d。自主编译器 SHA-256  %s。成品使用独立回收器。\n\n%s\n", program[4], digest(selfCompiler), coreProof)
	} else if isNative {
		fmt.Fprintf(&doc, "\n## NativeAOT · Windows x64\n\n测试使用 QVM 1.%d。成品使用机器码，需另行做成品验证。\n", program[4])
	} else {
		fmt.Fprintf(&doc, "\n## 契墨 QVM 1.%d · Windows x64\n", program[4])
	}
	if len(skipped) == 0 {
		fmt.Fprintln(&doc, "所有保证均保留。")
	} else {
		fmt.Fprintln(&doc, "按 --证明跳过 省略的保证（测试时仍检查）")
		for _, s := range skipped {
			fmt.Fprintln(&doc, "- "+s)
		}
	}
	body := []byte(doc.String())
	if keyFile != "" {
		body = signReceipt(body, keyFile)
	}
	writeNew(dest, binary)
	ok := false
	defer func() {
		if !ok {
			os.Remove(dest)
		}
	}()
	writeNew(receipt, body)
	ok = true
	if pack {
		fmt.Print(string(output))
		return
	}
	fmt.Printf("%s已交付  %s\n契单  %s\n", output, dest, receipt)
}
func writeNew(path string, content []byte) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0755)
	mustOK(err)
	_, e := f.Write(content)
	closed := f.Close()
	if e != nil || closed != nil {
		os.Remove(path)
		mustOK(e)
		mustOK(closed)
	}
}
