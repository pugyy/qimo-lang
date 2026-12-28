package rules

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"strings"
	"sync"
	"testing"
	"time"
)

const testMeta = `{"abi":1,"name":"符号","inputs":[{"name":"数","type":"定点[元]","items":[],"scale":2}],"output":"文本","rows":[{"value":"","reason":"非正"},{"value":"有值","reason":"正"}]}`

// 离线夹具只组装两行小表。真实编译器对照另见 TestCompiler。
func fixture(meta string, body []byte) []byte {
	sized := func(b []byte) []byte {
		return append(binary.AppendUvarint(nil, uint64(len(b))), b...)
	}
	wasm := []byte("\x00asm\x01\x00\x00\x00")
	for _, part := range []struct {
		id   byte
		data []byte
	}{
		{1, []byte{1, 0x60, 1, 0x7e, 1, 0x7f}},
		{3, []byte{1, 0}},
		{7, []byte("\x01\x0aqimo_match\x00\x00")},
		{10, append([]byte{1}, sized(body)...)},
		{0, append([]byte("\x04qimo"), meta...)},
	} {
		wasm = append(wasm, part.id)
		wasm = append(wasm, sized(part.data)...)
	}
	return wasm
}

func testBody() []byte {
	return []byte{0,
		0x20, 0, 0x42, 0, 0x57, 0x04, 0x40, 0x41, 1, 0x0f, 0x0b, // <= 0
		0x20, 0, 0x42, 1, 0x59, 0x04, 0x40, 0x41, 2, 0x0f, 0x0b, // >= 1
		0x41, 0, 0x0b}
}

func TestLifecycle(t *testing.T) {
	data := fixture(testMeta, testBody())
	ctx := t.Context()
	for _, hex := range []string{"", "00", strings.Repeat("z", 64), strings.Repeat("0", 64)} {
		if _, err := OpenSHA256(ctx, data, hex); !errors.Is(err, ErrDigestMismatch) {
			t.Fatalf("摘要 %q: %v", hex, err)
		}
	}
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := Open(canceled, data); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	digest := fmt.Sprintf("%x", sha256.Sum256(data))
	tab, err := OpenSHA256(ctx, data, digest)
	if err != nil {
		t.Fatal(err)
	}
	defer tab.Close()
	clear(data)
	if _, err := tab.Decide(canceled, 1); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if _, err := tab.Decide(ctx); !errors.Is(err, ErrInput) {
		t.Fatal("缺少列", err)
	}
	if _, err := tab.DecideText(ctx, "0", "1"); !errors.Is(err, ErrInput) {
		t.Fatal("多余列", err)
	}
	if got, err := tab.DecideText(ctx, "0.00"); err != nil || got != (Decision{Row: 1, Value: "", Reason: "非正"}) {
		t.Fatal(got, err)
	}
	if got, err := tab.Decide(ctx, 1); err != nil || got != (Decision{Row: 2, Value: "有值", Reason: "正"}) {
		t.Fatal(got, err)
	}
	if len(tab.idle) != 1 {
		t.Fatal("顺序查询应复用同一个实例")
	}
	for range 2 {
		if err := tab.Close(); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := tab.Decide(ctx, 1); !errors.Is(err, ErrClosed) {
		t.Fatal(err)
	}
}

func TestText(t *testing.T) {
	two, high := 2, 18
	money := Input{Scale: &two}
	tiny := Input{Scale: &high}
	for _, tc := range []struct {
		col  Input
		s    string
		want int64
	}{
		{Input{}, "-9223372036854775808", math.MinInt64},
		{Input{}, "9007199254740993", 9007199254740993},
		{money, "000049.9", 4990},
		{money, "-0.01", -1},
		{money, "-92233720368547758.08", math.MinInt64},
		{money, "92233720368547758.07", math.MaxInt64},
		{tiny, "-9.223372036854775808", math.MinInt64},
		{tiny, "9.223372036854775807", math.MaxInt64},
		{tiny, "0.000000000000000001", 1},
		{Input{Items: []string{"假", "真"}}, "真", 1},
		{Input{Items: []string{"学生", "教师"}}, "学生", 0},
	} {
		if got, ok := tc.col.parse(tc.s); !ok || got != tc.want {
			t.Errorf("%q 得到 %d %v，期望 %d", tc.s, got, ok, tc.want)
		}
	}
	for _, s := range []string{"", "-", "--1", "+1", "１", " 2", "2 ", "1.0.0", "1.", ".5", "-.5", "1e0", "0x12", "0.0-", "1.230", "1元", "-92233720368547758.09", "92233720368547758.08"} {
		if _, ok := money.parse(s); ok {
			t.Errorf("接受了 %q", s)
		}
	}
	for _, col := range []Input{{}, {Items: []string{"假", "真"}}} {
		if _, ok := col.parse("1.0"); ok {
			t.Fatal("整数和布尔不能传小数")
		}
	}
}

func TestRejectInvalidImprint(t *testing.T) {
	reject := func(where string, data []byte) {
		t.Helper()
		tab, err := Open(t.Context(), data)
		if tab != nil {
			_ = tab.Close()
		}
		if !errors.Is(err, ErrInvalidModule) {
			t.Errorf("%s: %v", where, err)
		}
	}
	data := fixture(testMeta, testBody())
	for i := range len(data) {
		reject(fmt.Sprintf("截断位置 %d", i), data[:i])
	}
	for _, bad := range []struct{ from, to string }{
		{"\x00asm", "oops"},
		{"\x01\x60\x01\x7e", "\x01\x60\x01\x7f"},
		{"\x7e\x01\x7f", "\x7e\x01\x7e"},
		{"qimo_match", "qimo_other"},
		{"\x04qimo", "\x04other"},
	} {
		reject(bad.to, bytes.Replace(data, []byte(bad.from), []byte(bad.to), 1))
	}
	// 放入无导出的额外区段。单查函数签名无法发现空导入段、隐藏内存或启动段。
	for _, extra := range []struct {
		offset int
		part   []byte
	}{
		{16, []byte{2, 1, 0}},
		{20, []byte{5, 3, 1, 0, 1}},
		{36, []byte{8, 1, 0}},
		{36, []byte{0, 5, 4, 'q', 'i', 'm', 'o'}},
	} {
		mutant := append(bytes.Clone(data[:extra.offset]), extra.part...)
		reject(fmt.Sprintf("额外区段 %d", extra.part[0]), append(mutant, data[extra.offset:]...))
	}
	reject("重复自定义区段", append(bytes.Clone(data), 0, 5, 4, 'q', 'i', 'm', 'o'))
	for _, change := range []struct{ from, to string }{
		{`"abi":1`, `"abi":2`},
		{`"abi":1`, `"abi":1,"unknown":1`},
		{`"type":"定点[元]"`, `"type":"整数"`},
		{`"type":"定点[元]"`, `"type":"定点[]"`},
		{`"type":"定点[元]"`, `"type":""`},
		{`"items":[]`, `"items":null`},
		{`"items":[],"scale":2`, `"items":["甲","甲"]`},
		{`"type":"定点[元]","items":[],"scale":2`, `"type":"身份","items":["甲","甲"]`},
		{`"type":"定点[元]","items":[],"scale":2`, `"type":"布尔","items":["真","假"]`},
		{`"scale":2`, `"scale":19`},
		{`"scale":2`, `"scale":-1`},
		{`"output":"文本"`, `"output":"定点"`},
		{`"reason":"非正"`, `"reason":null`},
		{`"value":"",`, ""},
		{`"符号"`, "\"\xff\""},
	} {
		reject(change.to, fixture(strings.Replace(testMeta, change.from, change.to, 1), testBody()))
	}
	for _, at := range []int{0, 1, 2, 5, 6, 9, 10, 20, 24} {
		body := testBody()
		body[at] = 0x03 // 非刻印的操作码、列号或行号
		reject(fmt.Sprintf("指令 %d", at), fixture(testMeta, body))
	}
	// ABI 的 0 不可取元数据第 0 行。用不覆盖 0 的测试函数验证该路径。
	body := testBody()
	body[5] = 0x51
	body[4] = 0x7f // -1
	tab, err := Open(t.Context(), fixture(testMeta, body))
	if err != nil {
		t.Fatal(err)
	}
	defer tab.Close()
	if _, err := tab.Decide(t.Context(), 0); !errors.Is(err, ErrInput) {
		t.Fatal("行号 0", err)
	}
}

func TestConcurrentUse(t *testing.T) {
	table, err := Open(t.Context(), fixture(testMeta, testBody()))
	if err != nil {
		t.Fatal(err)
	}
	defer table.Close()
	// 占满空槽，排队的查询也必须能及时响应截止时间。
	for range cap(table.active) {
		table.active <- struct{}{}
	}
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Millisecond)
	defer cancel()
	if _, err := table.Decide(ctx, 1); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal("排队超时", err)
	}
	for range cap(table.active) {
		<-table.active
	}
	var wg sync.WaitGroup
	run := func(closing bool) {
		for i := range 24 {
			wg.Go(func() {
				for j := range 100 {
					v := int64((i + j) % 2)
					got, err := table.Decide(t.Context(), v)
					if closing && errors.Is(err, ErrClosed) {
						return
					}
					if err != nil || got.Row != int(v)+1 {
						t.Errorf("并发 %d: %+v %v", v, got, err)
						return
					}
				}
			})
		}
	}
	run(false)
	wg.Wait()
	run(true)
	if err := table.Close(); err != nil {
		t.Error(err)
	}
	wg.Wait()
}
