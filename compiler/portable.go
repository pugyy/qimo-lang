package main

import (
	"bytes"
	"crypto/sha256"
	_ "embed"
	"encoding/binary"
	"fmt"
	"io"
	"os"
	"path/filepath"
)

//go:embed portable.dll
var portable []byte

func portableBuild(src []byte, dir string) {
	if src[0] == 2 || binary.LittleEndian.Uint32(src[5:9])&8 != 0 {
		problem("跨平台控制台不支持窗口程序 [E501]")
	}
	mustOK(os.Mkdir(dir, 0755))
	image := append(append([]byte{}, portable...), src...)
	image = binary.LittleEndian.AppendUint32(image, uint32(len(src)))
	image = append(image, "QVM1"...)
	writeNew(filepath.Join(dir, "QimoApp.dll"), image)
	writeNew(filepath.Join(dir, "QimoApp.runtimeconfig.json"), []byte("{\"runtimeOptions\":{\"tfm\":\"net8.0\",\"rollForward\":\"Major\",\"framework\":{\"name\":\"Microsoft.NETCore.App\",\"version\":\"8.0.0\"}}}\n"))
	fmt.Println("已生成控制台程序。请在目标目录运行 dotnet QimoApp.dll，另行复制所需数据文件。")
}

// 读取本机产物时只读文件字节，不加载、不运行宿主。
func inspectImage(path string) {
	f, e := os.Open(path)
	mustOK(e)
	defer f.Close()
	info, e := f.Stat()
	mustOK(e)
	if info.Size() < 17 || info.Size() > 512<<20 {
		problem("程序长度无效 [E501]")
	}
	var end [8]byte
	_, e = f.ReadAt(end[:], info.Size()-8)
	mustOK(e)
	n := int64(binary.LittleEndian.Uint32(end[:4]))
	start := info.Size() - n - 8
	if string(end[4:]) != "QVM1" || start < 0 || n < 9 {
		problem("没有有效的 QVM1 尾标 [E501]")
	}
	var h [9]byte
	_, e = f.ReadAt(h[:], start)
	mustOK(e)
	if string(h[1:3]) != "QM" || h[3] != 1 || (h[4] != 1 && h[4] != 2) || h[0] > 2 {
		problem("需要 QVM 1.1 产物 [E501]")
	}
	mask := int(binary.LittleEndian.Uint32(h[5:]))
	if mask&^255 != 0 {
		problem("权限位无效 [E501]")
	}
	label := "未匹配当前编译器内置宿主"
	for _, v := range []struct {
		name string
		code []byte
	}{{"Windows 控制台", consoleHost}, {"Windows 窗口", formsHost}, {"跨平台控制台", portable}} {
		if int64(len(v.code)) != start {
			continue
		}
		b := make([]byte, start)
		_, e = f.ReadAt(b, 0)
		mustOK(e)
		if bytes.Equal(v.code, b) {
			label = v.name
			break
		}
	}
	sum := sha256.New()
	_, e = io.Copy(sum, f)
	mustOK(e)
	fmt.Printf("QVM 1.%d  %s\n声明使用  %s\n程序 SHA-256  %x\n仅检查格式与声明，未执行程序，审阅不代表来源认证，请另行验签。\n", h[4], label, names(mask), sum.Sum(nil))
}
