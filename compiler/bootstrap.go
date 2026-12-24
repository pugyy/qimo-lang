package main

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
)

func bootstrap(dir string) {
	exe, e := os.Executable()
	mustOK(e)
	lib := filepath.Join(filepath.Dir(exe), "自举")
	input := filepath.Join(lib, "种子.qm")
	tree, _ := load(input)
	if dir == "检查" {
		generate(tree, false)
		fmt.Println("种子编译器检查通过")
		return
	}
	dest, e := filepath.Abs(dir)
	mustOK(e)
	mustOK(os.Mkdir(dest, 0755))
	read := func(path string) []byte { data, e := os.ReadFile(path); mustOK(e); return data }
	writeNew(filepath.Join(dest, "Base.cs"), read(filepath.Join(lib, "基础.cs")))
	tmp, e := os.MkdirTemp("", "qimo-bootstrap-")
	mustOK(e)
	defer os.RemoveAll(tmp)
	prev := filepath.Join(dest, "stage0.exe")
	compileAOT(tmp, prev, generate(tree, false))
	source := filepath.Join(dest, "Program.cs")
	build := func() {
		aotRun(dest, aotTool(), "build", "Program.cs", "Base.cs", "-o", "seed.exe", "--no-debug-info", "--deterministic", "--no-stacktrace-data")
	}
	var first []byte
	for i := 1; i <= 3; i++ {
		aotRun(dest, prev, input, source)
		code := read(source)
		if i == 1 {
			first = code
		} else if !bytes.Equal(first, code) {
			problem("第 %d 代源码不一致", i)
		}
		build()
		next := filepath.Join(dest, fmt.Sprintf("stage%d.exe", i))
		data := read(filepath.Join(dest, "seed.exe"))
		if i == 3 && !bytes.Equal(data, read(prev)) {
			problem("第 2、3 代机器码不一致")
		}
		writeNew(next, data)
		fmt.Printf("stage%d  %x\n", i, sha256.Sum256(data))
		prev = next
	}
	writeNew(filepath.Join(dest, "种子生成.cs"), first)
	aotRun(dest, prev, filepath.Join(lib, "校验.qm"), source)
	build()
	out, e := exec.Command(filepath.Join(dest, "seed.exe")).Output()
	mustOK(e)
	if string(bytes.TrimSpace(out)) != "契墨 6765" {
		problem("种子应用输出错误 %s", out)
	}
	fmt.Printf("种子子集自举通过  %s", out)
}
