package main

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"io/fs"
	"os"
	"runtime"
	"strings"
)

// Keep code generation in Qimo. Hosts only validate arguments and output
// headers. They never invoke a linker, assembler, shell, or the new program.
func nativeTarget() string {
	switch runtime.GOOS + "/" + runtime.GOARCH {
	case "linux/amd64":
		return "linux-x64"
	case "darwin/arm64":
		return "macos-arm64"
	default:
		return ""
	}
}

func nativeArgs(args []string) (string, bool, error) {
	target := nativeTarget()
	explicit, tests := false, false
	for i := 0; i < len(args); i++ {
		switch {
		case args[i] == "--目标" && !explicit && i+1 < len(args):
			explicit = true
			i++
			target = args[i]
		case args[i] == "--测试" && !tests:
			tests = true
		default:
			return "", false, fmt.Errorf("原编参数无效或重复 [E001]")
		}
	}
	if target != "linux-x64" && target != "macos-arm64" {
		return "", false, fmt.Errorf("请指定 --目标 linux-x64 或 --目标 macos-arm64。Windows EXE 请用 Windows 原生版 [E001]")
	}
	return target, tests, nil
}

func writeExecutable(path, target string, code []byte) error {
	var header []byte
	switch target {
	case "linux-x64":
		header = []byte("\x7fELF\x02\x01\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x03\x00\x3e\x00")
	case "macos-arm64":
		header = []byte("\xcf\xfa\xed\xfe\x0c\x00\x00\x01\x00\x00\x00\x00\x02\x00\x00\x00")
	}
	if len(header) == 0 || len(code) < 4096 || !bytes.HasPrefix(code, header) {
		return fmt.Errorf("原生映像与目标不符 [E510]")
	}
	// Exclusive creation. Do not make the output executable until every byte
	// is in place. Chmod the open handle, never a path that could be replaced.
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return fmt.Errorf("无法新建 %s，已有文件不会覆盖 [E002] %w", path, err)
	}
	if _, err = f.Write(code); err == nil {
		err = f.Sync()
	}
	if err == nil && runtime.GOOS != "windows" {
		err = f.Chmod(fs.FileMode(0700))
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	return closeErr
}

func (frontEnd compiler) buildNative(argv []string) error {
	if len(argv) < 3 || argv[2] == "" || strings.HasPrefix(argv[2], "--") {
		return fmt.Errorf("用法 qimo 原编 项目 新文件 [--目标 linux-x64|macos-arm64] [--测试] [E001]")
	}
	target, tests, err := nativeArgs(argv[3:])
	if err != nil {
		return err
	}
	args := []string{target}
	if tests {
		args = append(args, "--测试")
	}
	if _, err = os.Lstat(argv[2]); !os.IsNotExist(err) {
		return fmt.Errorf("无法新建 %s，已有文件不会覆盖 [E002]", argv[2])
	}
	input, err := frontEnd.project(argv[1])
	if err != nil {
		return err
	}
	data, err := frontEnd.compile("工程/原编", input, args)
	if err != nil {
		return err
	}
	code, err := base64.StdEncoding.Strict().DecodeString(strings.TrimSpace(string(data)))
	if err != nil {
		return fmt.Errorf("无效的原编产物 [E510]")
	}
	if err = writeExecutable(argv[2], target, code); err != nil {
		return err
	}
	_, err = fmt.Println("已构建", target, argv[2], len(code), "字节")
	return err
}
