package rules_test

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/pugyy/qimo-lang/portable/rules"
)

// TestCompiler 使用指定的本机或随行工具生成真实刻印，不在仓库保留二进制文件。
func TestCompiler(t *testing.T) {
	tool := os.Getenv("QIMO_IMPRINT_TOOL")
	if tool == "" {
		t.Skip("设置 QIMO_IMPRINT_TOOL 为 qimo 绝对路径，启用真实刻印对照")
	}
	dir := filepath.Join(t.TempDir(), "刻印 对照🙂")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	source := func(name, text string) string {
		path := filepath.Join(dir, name+".qm")
		if err := os.WriteFile(path, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	load := func(path, name string, options ...string) *rules.Table {
		t.Helper()
		out := filepath.Join(dir, name+".wasm")
		args := append([]string{"刻印", path, name, out}, options...)
		if log, err := exec.CommandContext(t.Context(), tool, args...).CombinedOutput(); err != nil {
			t.Fatalf("刻印 %s: %v\n%s", name, err, log)
		}
		data, err := os.ReadFile(out)
		if err != nil {
			t.Fatal(err)
		}
		table, err := rules.OpenSHA256(t.Context(), data, fmt.Sprintf("%X", sha256.Sum256(data)))
		if err != nil {
			t.Fatalf("打开 %s: %v", name, err)
		}
		t.Cleanup(func() {
			if err := table.Close(); err != nil {
				t.Error(err)
			}
		})
		if m := table.Metadata(); m.ABI != 1 || m.Name != name {
			t.Fatalf("刻印元数据不一致: %+v", m)
		}
		return table
	}
	check := func(table *rules.Table, want rules.Decision, raw []int64, text ...string) {
		t.Helper()
		if got, err := table.Decide(t.Context(), raw...); err != nil || got != want {
			t.Fatalf("原始刻度 %v: %+v %v，预期 %+v", raw, got, err, want)
		}
		if got, err := table.DecideText(t.Context(), text...); err != nil || got != want {
			t.Fatalf("十进制文本 %v: %+v %v，预期 %+v", text, got, err, want)
		}
	}

	loan := load("../../docs/借期.qm", "借期", "--严约", "../../docs/借期.qmc")
	check(loan, rules.Decision{Row: 1, Value: "7天", Reason: "工具书限借一周"}, []int64{1, 1}, "教师", "工具书")
	check(loan, rules.Decision{Row: 2, Value: "30天", Reason: "学生借阅"}, []int64{0, 0}, "学生", "普通书")
	check(loan, rules.Decision{Row: 3, Value: "60天", Reason: "教学备课"}, []int64{1, 0}, "教师", "普通书")
	if _, err := loan.DecideText(t.Context(), "新读者", "工具书"); !errors.Is(err, rules.ErrInput) {
		t.Fatal("未知枚举", err)
	}

	price := load("../../示例/精确计费.qm", "寄费")
	m := price.Metadata()
	if m.Output != "定点[元]" || m.OutputScale == nil || *m.OutputScale != 2 ||
		len(m.Inputs) != 2 || m.Inputs[1].Scale == nil || *m.Inputs[1].Scale != 2 {
		t.Fatalf("精度丢失: %+v", m)
	}
	m.Inputs[0].Items[1] = "篡改副本"
	*m.Inputs[1].Scale = 0
	*m.OutputScale = 0
	fee := rules.Decision{Row: 2, Value: "4.50元", Reason: "未满 49.99 元，收取寄费"}
	free := rules.Decision{Row: 3, Value: "0.00元", Reason: "书款满 49.99 元免邮"}
	check(price, rules.Decision{Row: 1, Value: "0.00元", Reason: "到馆自取"}, []int64{0, -1}, "自取", "-0.01")
	check(price, fee, []int64{1, 4990}, "邮寄", "49.9")
	check(price, fee, []int64{1, 4998}, "邮寄", "49.98")
	check(price, free, []int64{1, 4999}, "邮寄", "49.99")
	check(price, fee, []int64{1, math.MinInt64}, "邮寄", "-92233720368547758.08")
	check(price, free, []int64{1, math.MaxInt64}, "邮寄", "92233720368547758.07")
	for _, s := range []string{"49.999", "49.99元", "1e2", "-92233720368547758.09", "92233720368547758.08"} {
		if _, err := price.DecideText(t.Context(), "邮寄", s); !errors.Is(err, rules.ErrInput) {
			t.Fatalf("接受了错误书款 %q: %v", s, err)
		}
	}

	// 同时检查布尔列、最后一列、超出 float64 连续精确区间的边界和带转义的元数据。
	var cols []string
	for i := 2; i <= 64; i++ {
		cols = append(cols, fmt.Sprintf("列%d：整数", i))
	}
	middle := strings.Repeat("任意，", 62)
	wide := load(source("末列", "规则 末列（启用：布尔，"+strings.Join(cols, "，")+"） → 文本 {\n"+
		"    当 假，"+middle+"任意 则 “未启用” 因 “开关关闭”\n"+
		"    当 真，"+middle+"未满 -9007199254740992 则 “负侧” 因 “低于边界”\n"+
		"    当 真，"+middle+"-9007199254740992 至 9007199254740992 则 “中间” 因 “包含两端”\n"+
		"    当 真，"+middle+"满 9007199254740993 则 \"高\\\"侧\" 因 \"🙂换行\\n第二行\"\n}\n"), "末列")
	raw := make([]int64, 64)
	text := make([]string, 64)
	for i := range text {
		text[i] = "0"
	}
	text[0] = "假"
	check(wide, rules.Decision{Row: 1, Value: "未启用", Reason: "开关关闭"}, raw, text...)
	raw[0], text[0] = 1, "真"
	for _, tc := range []struct {
		num  int64
		want rules.Decision
	}{
		{math.MinInt64, rules.Decision{Row: 2, Value: "负侧", Reason: "低于边界"}},
		{-9007199254740992, rules.Decision{Row: 3, Value: "中间", Reason: "包含两端"}},
		{9007199254740992, rules.Decision{Row: 3, Value: "中间", Reason: "包含两端"}},
		{9007199254740993, rules.Decision{Row: 4, Value: "高\"侧", Reason: "🙂换行\n第二行"}},
	} {
		raw[63], text[63] = tc.num, fmt.Sprint(tc.num)
		check(wide, tc.want, raw, text...)
	}
	raw[0] = 2
	if _, err := wide.Decide(t.Context(), raw...); !errors.Is(err, rules.ErrInput) {
		t.Fatal("越界的布尔值", err)
	}

	// 第 64 行的有符号 LEB128 编码首次需要额外的符号字节。
	var rows strings.Builder
	rows.WriteString("规则 序号（数：整数） → 整数 {\n    当 未满 1 则 0 因 “低”\n")
	for i := 1; i <= 63; i++ {
		fmt.Fprintf(&rows, "    当 %d 则 %d 因 “正中”\n", i, i)
	}
	rows.WriteString("    当 满 64 则 64 因 “高”\n}\n")
	sequence := load(source("序号", rows.String()), "序号")
	check(sequence, rules.Decision{Row: 64, Value: "63", Reason: "正中"}, []int64{63}, "63")
	check(sequence, rules.Decision{Row: 65, Value: "64", Reason: "高"}, []int64{64}, "64")
}
