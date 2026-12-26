package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/imports/wasi_snapshot_preview1"
)

type testMemory []byte

func (m testMemory) Read(addr, n uint32) ([]byte, bool) {
	if uint64(addr)+uint64(n) > uint64(len(m)) {
		return nil, false
	}
	return m[addr : addr+n], true
}

func TestBoxNamespace(t *testing.T) {
	for _, name := range []string{".", "..", "./", "/x", "foo/bar", `foo\bar`, `C:\temp`, "a:b", "COM1.dat", "com9", "Lpt².zip", "con .txt", "nul", "conin$", "a.", " x", "x ", "\xff", "a\r\nb", "t\x00", "方向\u202e.txt", strings.Repeat("汉", 77)} {
		if boxLeaf(name) {
			t.Fatalf("接受了无效文件名 %q", name)
		}
		if _, err := newFileBox(map[string][]byte{name: nil}); err == nil {
			t.Fatalf("未拒绝 %q", name)
		}
	}
	for _, name := range []string{"A", "空白 表.xlsx", "账本", "清单🙂.csv", "a..b", strings.Repeat("文", 76)} {
		if !boxLeaf(name) {
			t.Fatalf("拒绝了普通文件名 %q", name)
		}
	}
	if _, err := newFileBox(map[string][]byte{"Case": nil, "case": nil}); err == nil {
		t.Fatal("名称折叠冲突")
	}
	if _, err := newFileBox(map[string][]byte{"A": make([]byte, boxInput+1)}); err == nil {
		t.Fatal("带入总量")
	}
}

func TestBoxIO(t *testing.T) {
	taken := []byte{9, 8, 0, 255}
	f, err := newFileBox(map[string][]byte{"A": taken})
	if err != nil {
		t.Fatal(err)
	}
	taken[0] = 128
	mem := testMemory(make([]byte, 256))
	call := func(k int64, name string, size, id, want int64) {
		t.Helper()
		copy(mem, name)
		if r := f.transfer(mem, k, 0, int64(len(name)), 128, size, id); r != want {
			t.Fatalf("%d %q %d @%d got %d want %d", k, name, size, id, r, want)
		}
	}
	call(1, ".", 0, 0, -2)
	call(1, "./A", 0, 0, 4)
	call(1, "../A", 0, 0, -1)
	call(1, "a", 0, 0, -1)
	call(2, "A", 3, 0, -1)
	call(2, "A", 4, 0, 4)
	if !bytes.Equal(mem[128:132], []byte{9, 8, 0, 255}) {
		t.Fatal("带入后仍共享数据")
	}
	call(3, "A", 2, 0, -1)
	call(3, "a", 2, 0, -1)
	call(205, "A", 0, 0, 1)
	call(207, "", 0, 1, 4)
	call(208, "", 5, 1, -1)
	call(208, "", 2, 1, 1)
	call(206, "", 8, 1, 2)
	if !bytes.Equal(mem[128:130], []byte{0, 255}) {
		t.Fatal("读取位置有误")
	}
	call(206, "", 8, 1, 0)
	call(211, "", 2, 1, -1)
	call(4, "A", 2, 0, -1)
	call(209, "", 0, 1, 1)
	call(206, "", 2, 1, -1)
	call(210, "B", 0, 0, 2)
	call(210, "b", 0, 0, -1)
	call(211, "", 2, 2, 2)
	call(1, "B", 0, 0, -1)
	call(213, "", 0, 2, 1)
	call(212, "", 0, 2, -1)
	if f.used != 4 {
		t.Fatal("放弃写入没有释放空间")
	}
	call(210, "B", 0, 0, 3)
	call(211, "", 2, 3, 2)
	clear(mem[128:132])
	call(212, "", 0, 3, 1)
	call(212, "", 0, 3, -1)
	call(2, "B", 2, 0, 2)
	if !bytes.Equal(mem[128:130], []byte{0, 255}) {
		t.Fatal("保存了 guest 内存的引用")
	}
	mem[128] = 'C'
	call(6, "A", 1, 0, 1)
	call(5, ".", 3, 0, 3)
	if string(mem[128:131]) != "B\nC" {
		t.Fatal("列表顺序错误")
	}
	if f.used != 6 || len(f.streams) != 0 {
		t.Fatal("文件或句柄计数不符")
	}
	f.next = math.MaxInt64
	call(205, "C", 0, 0, -1)
}

func TestBoxQuotasAndWindows(t *testing.T) {
	mem := testMemory("NameData")
	f, err := newFileBox(nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range [][4]int64{{-1, 2, 4, 2}, {0, -1, 4, 2}, {0, 2, -1, 4}, {0, 2, 4, -1}, {0, 2, 4, 5}, {4, 5, 4, 2}, {1 << 32, 2, 4, 1}, {0, 2, 1 << 32, 1}, {0, 2, math.MaxInt64, 10}, {0, math.MaxUint32, 4, 1}, {0, 3, 2, boxFileLimit + 1}} {
		if f.transfer(mem, 3, v[0], v[1], v[2], v[3], 0) != -1 {
			t.Fatalf("未拒绝 %v", v)
		}
	}
	if len(f.files) > 0 || f.used != 0 {
		t.Fatal("无效窗口改变了状态")
	}
	if r := f.transfer(mem, 210, 0, 4, 0, 0, 0); r != 1 {
		t.Fatal(r)
	}
	full := make([]byte, boxFileLimit)
	if r := f.stream(211, full, boxFileLimit, 1); r != boxFileLimit {
		t.Fatal(r)
	}
	if f.stream(211, []byte{1}, 1, 1) != -1 || f.used != 0 || len(f.streams) != 0 || f.stream(212, nil, 0, 1) != -1 {
		t.Fatal("超额写入应放弃流")
	}
	if f.transfer(mem, 210, 0, 4, 0, 0, 0) != 2 || f.stream(211, []byte{7}, 1, 2) != 1 ||
		f.transfer(mem, 211, 0, 0, 0, boxFileLimit+1, 2) != -1 || f.stream(212, nil, 0, 2) != -1 || f.used != 0 {
		t.Fatal("不应提交超大分块之前的前缀")
	}
	for i := 0; i < boxNames; i++ {
		name := []byte("样本" + string(rune(0x4e00+i)))
		if f.transfer(testMemory(name), 3, 0, int64(len(name)), 0, 0, 0) != 1 {
			t.Fatal(i)
		}
	}
	if f.transfer(mem, 3, 0, 4, 0, 0, 0) != -1 || f.transfer(mem, 210, 0, 4, 0, 0, 0) != -1 {
		t.Fatal("文件数上限")
	}
}

func TestBoxCommit(t *testing.T) {
	dir := t.TempDir()
	dest := filepath.Join(dir, "输出.bin")
	if err := publishBox(dest, []byte{0, 255}); err != nil {
		t.Fatal(err)
	}
	if err := publishBox(dest, []byte("不能覆盖")); err == nil {
		t.Fatal("目标已存在")
	}
	b, err := os.ReadFile(dest)
	if err != nil || !bytes.Equal(b, []byte{0, 255}) {
		t.Fatal("覆盖了原件")
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 1 {
		t.Fatal("残留临时文件")
	}
}

func TestBoxImports(t *testing.T) {
	ctx := context.Background()
	rt := wazero.NewRuntimeWithConfig(ctx, wazero.NewRuntimeConfig().WithMemoryLimitPages(4096))
	defer rt.Close(ctx)
	if _, err := wasi_snapshot_preview1.Instantiate(ctx, rt); err != nil {
		t.Fatal(err)
	}
	primary, err := rt.CompileModule(ctx, front)
	if err != nil {
		t.Fatal(err)
	}
	defer primary.Close(ctx)
	if verifyModule(primary, true) == nil {
		t.Fatal("普通模块被当成文件区模块")
	}
	c := compiler{ctx, rt, primary}
	d := t.TempDir()
	putFile(t, d, "主程序.qm", "权限（文件）\n写入（“结果”，“内容”）\n")
	src, err := c.project(d)
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := c.compile("工程/盒运行", src, nil)
	if err != nil {
		t.Fatal(err)
	}
	body, err := base64.StdEncoding.Strict().DecodeString(strings.TrimSpace(string(encoded)))
	if err != nil {
		t.Fatal(err)
	}
	boxed, err := rt.CompileModule(ctx, body)
	if err != nil {
		t.Fatal(err)
	}
	defer boxed.Close(ctx)
	if err = verifyModule(boxed, true); err != nil {
		t.Fatal(err)
	}
	if verify(boxed) == nil {
		t.Fatal("普通 WASI 接受了额外导入")
	}
	changed := bytes.Replace(body, []byte("qimo_memory_v1"), []byte("qimo_memory_v2"), 1)
	altered, err := rt.CompileModule(ctx, changed)
	if err != nil {
		t.Fatal(err)
	}
	defer altered.Close(ctx)
	if verifyModule(altered, true) == nil {
		t.Fatal("接受未知协议")
	}
}
