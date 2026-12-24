package main

import (
	_ "embed"
	"encoding/binary"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

//go:embed emit.exe
var emitHost []byte

//go:embed runtime.src
var runtimeSource string

func aotTool() string {
	path := os.Getenv("QIMO_BFLAT")
	if path == "" {
		exe, e := os.Executable()
		mustOK(e)
		path = filepath.Join(filepath.Dir(exe), "工具", "bflat", "bflat.exe")
	}
	if st, e := os.Stat(path); !filepath.IsAbs(path) || e != nil || !st.Mode().IsRegular() {
		problem("E501 原生编译需要 bflat 8.0.2，使用随附工具或设置 QIMO_BFLAT 为其绝对路径")
	}
	return path
}
func aotRun(dir, name string, args ...string) {
	cmd := exec.Command(name, args...)
	cmd.Dir = dir
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	cmd.Env = append(os.Environ(), "QIMO_ALLOW=文件、网络、数据库、窗口、进程、删除、时钟、终端")
	if e := cmd.Run(); e != nil {
		problem("E501 原生构建失败 %s", e)
	}
}
func compileAOT(tmp, dest string, src []byte) {
	tool := aotTool()
	path := filepath.Join(tmp, "emit.exe")
	image := append(append([]byte{}, emitHost...), src...)
	image = binary.LittleEndian.AppendUint32(image, uint32(len(src)))
	mustOK(os.WriteFile(path, append(image, "QVM1"...), 0700))
	aotRun(tmp, path, "App.cs")
	args := []string{"build", "-d", "AOT", "--deterministic", "--no-debug-info", "--no-stacktrace-data", "-Ot", "-o", "app.exe", "App.cs"}
	for _, part := range strings.Split(runtimeSource, "@@@")[1:] {
		file, body, _ := strings.Cut(part, "\n")
		mustOK(os.WriteFile(filepath.Join(tmp, file), []byte("#pragma warning disable\n"+body), 0600))
		args = append(args, file)
	}
	if src[0] == 2 {
		args = append(args, "-d", "NATIVEUI", "--target", "WinExe")
	}
	aotRun(tmp, tool, args...)
	b, e := os.ReadFile(filepath.Join(tmp, "app.exe"))
	mustOK(e)
	if len(b) < 256 || string(b[:2]) != "MZ" {
		problem("E501 非 Windows 可执行文件")
	}
	replaceFile(dest, b, 0755)
	fmt.Println("原生编译 Windows x64", len(b), "字节")
}
