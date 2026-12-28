//go:build windows && amd64

// 用标准库加载受信任的 Win64 刻印表。调用前只解析一次元数据。
package main

import (
	"bytes"
	"debug/pe"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"syscall"
	"unicode/utf8"
)

type item struct {
	Value  string `json:"value"`
	Reason string `json:"reason"`
}
type metadata struct {
	ABI    int               `json:"abi"`
	Inputs []json.RawMessage `json:"inputs"`
	Rows   []item            `json:"rows"`
}
type answer struct {
	Row int `json:"row"`
	item
}

// qimo_meta 是只读数据。用加载地址相减得到 RVA，按 PE 节边界读取至首个零字节。
func readMeta(file string, dll *syscall.DLL) (metadata, error) {
	var m metadata
	p, err := dll.FindProc("qimo_meta")
	if err != nil {
		return m, err
	}
	rva := p.Addr() - uintptr(dll.Handle)
	image, err := pe.Open(file)
	if err != nil {
		return m, err
	}
	defer image.Close()
	for _, s := range image.Sections {
		offset := rva - uintptr(s.VirtualAddress)
		if offset >= uintptr(s.Size) {
			continue
		}
		data, err := s.Data()
		if err != nil {
			return m, err
		}
		data = data[offset:]
		end := bytes.IndexByte(data, 0)
		if end < 1 || !utf8.Valid(data[:end]) {
			break
		}
		if err := json.Unmarshal(data[:end], &m); err != nil {
			return m, err
		}
		if m.ABI != 1 || len(m.Rows) == 0 {
			break
		}
		return m, nil
	}
	return m, errors.New("刻印元数据无效或 ABI 不符")
}

func decide(match *syscall.Proc, m metadata, cells []int64) (answer, error) {
	if len(cells) != len(m.Inputs) {
		return answer{}, errors.New("参数个数不匹配")
	}
	args := make([]uintptr, len(cells))
	for i, cell := range cells {
		args[i] = uintptr(cell)
	}
	// qimo_match 只用返回值表示状态，不读取 Windows 线程错误码。
	raw, _, _ := match.Call(args...)
	row := int(int32(raw))
	if row == 0 {
		return answer{}, errors.New("输入不合法")
	}
	if row < 1 || row > len(m.Rows) {
		return answer{}, errors.New("行号超出元数据")
	}
	return answer{row, m.Rows[row-1]}, nil
}

func run(args []string) error {
	if len(args) == 0 {
		return errors.New("请给出表的 DLL 路径和刻度值")
	}
	file, err := filepath.Abs(args[0])
	if err != nil {
		return err
	}
	dll, err := syscall.LoadDLL(file)
	if err != nil {
		return err
	}
	defer dll.Release()
	m, err := readMeta(file, dll)
	if err != nil {
		return err
	}
	match, err := dll.FindProc("qimo_match")
	if err != nil {
		return err
	}
	values := make([]int64, len(args)-1)
	for i, s := range args[1:] {
		n, err := strconv.ParseInt(s, 10, 64)
		if err != nil || s[0] == '+' {
			return errors.New("需要有符号 64 位十进制整数")
		}
		values[i] = n
	}
	result, err := decide(match, m, values)
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(result)
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
