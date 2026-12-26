package main

import (
	"bytes"
	"math"
	"testing"
)

func TestSealExchange(t *testing.T) {
	f := &fileBox{}
	mem := make(testMemory, 256)
	key := int64(0)
	aad := int64(6<<32 | 32)
	copy(mem[32:], "契墨")
	copy(mem[48:], []byte("a\x00b"))
	if f.transfer(mem, 300, 0, 0, key, 32, 0) != 1 || bytes.Equal(mem[:32], make([]byte, 32)) {
		t.Fatal("随机返回长度无效")
	}
	if f.transfer(mem, 301, key, aad, 48, 3, 64) != 1 || f.transfer(mem, 302, key, aad, 64, 31, 128) != 1 || !bytes.Equal(mem[48:51], mem[128:131]) {
		t.Fatal("字节往返失败")
	}
	// Reject invalid ranges before touching any output memory.
	for _, v := range [][6]int64{
		{300, 0, 0, 0, 0, 0}, {300, 0, 0, 0, sealAux + 1, 0}, {300, 0, 0, math.MaxInt64, 2, 0},
		{300, 0, 0, 254, 3, 0}, {300, 0, 0, -1, 3, 0}, {300, 0, 0, 64, 3, 1},
		{301, 225, aad, 48, 3, 64}, {301, key, -1, 48, 3, 64}, {301, key, 1<<32 | 256, 48, 3, 64},
		{301, key, math.MaxInt64, 48, 3, 64}, {301, key, aad, 48, -1, 64}, {301, key, aad, 48, math.MaxInt64, 64},
		{301, key, aad, 48, 3, 226}, {301, key, aad, 48, 3, math.MaxInt64}, {302, key, aad, 64, 27, 128},
		{302, key, aad, 64, 31, 254}, {302, key, aad, -5, 31, 128}, {302, key, aad, 64, math.MinInt64, 128},
	} {
		before := bytes.Clone(mem)
		if f.transfer(mem, v[0], v[1], v[2], v[3], v[4], v[5]) != -1 || !bytes.Equal(before, mem) {
			t.Fatalf("未拒绝错误的内存范围 %v", v)
		}
	}
	for _, pos := range []int{0, 32, 64, 76, 94} {
		mem[pos] ^= 1
		before := bytes.Clone(mem)
		if f.transfer(mem, 302, key, aad, 64, 31, 128) != -1 || !bytes.Equal(before, mem) {
			t.Fatal("失败时泄漏了未认证的数据")
		}
		mem[pos] ^= 1
	}
	if f.transfer(mem, 301, key, 0, 256, 0, 64) != 1 || f.transfer(mem, 302, key, 0, 64, 28, 256) != 1 {
		t.Fatal("空消息失败")
	}
}
