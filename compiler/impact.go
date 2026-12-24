package main

import (
	"encoding/csv"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
)

// CSV contains an id column followed by named decision inputs (any order).
// Only plain integral fields can inherit a unit from the declared schema.
func impact(before, after *stmt, source string) string {
	if len(source) > 4<<20 {
		problem("影响清单输入超过 4 MiB")
	}
	differences(before, after)
	rd := csv.NewReader(strings.NewReader(strings.TrimPrefix(source, "\ufeff")))
	header, e := rd.Read()
	mustOK(e)
	idx := map[string]int{}
	for i, n := range header {
		if _, ok := idx[n]; ok || n == "" {
			problem("表头重复或为空")
		}
		idx[n] = i
	}
	for _, a := range after.table.Axes {
		if idx[a.Name] == 0 {
			problem("首列应为记录编号，其余列须包含「%s」", a.Name)
		}
	}
	var out strings.Builder
	n, changed, reword := 0, 0, 0
	for {
		row, e := rd.Read()
		if e == io.EOF {
			break
		}
		mustOK(e)
		n++
		if n > 50000 {
			problem("单次上限为 50000 条")
		}
		args := []string{}
		for _, a := range after.table.Axes {
			s := strings.TrimSpace(row[idx[a.Name]])
			if s == "" || len(s) > 512 {
				problem("记录 %d 的 %s 为空或过长", n, a.Name)
			}
			if len(a.Names) == 0 && a.unit() != "" {
				if _, e := strconv.ParseInt(s, 10, 64); e == nil {
					s += a.unit()
				}
			}
			args = append(args, s)
		}
		a, b := trial(before, args), trial(after, args)
		if a.Value == b.Value && a.Why == b.Why {
			continue
		}
		if a.Value == b.Value {
			reword++
		} else {
			changed++
		}
		if out.Len() > 4<<20 {
			problem("报告超过 4 MiB，请分批处理")
		}
		fmt.Fprintf(&out, "%q   %s → %s   %q → %q\n", row[0], a.Value, b.Value, a.Why, b.Why)
	}
	return fmt.Sprintf("共 %d 条，结果变化 %d 条，仅依据变化 %d 条\n%s", n, changed, reword, out.String())
}
func impactCommand(a []string) {
	if len(a) != 5 {
		problem("影响 旧版.qm 新版.qm 判表名 明细.csv")
	}
	table := func(file string) *stmt {
		src, _ := resolveEntry(file)
		t, _ := load(src)
		generate(t, false)
		return selectTable(t, a[3])
	}
	data, e := os.ReadFile(a[4])
	mustOK(e)
	fmt.Print(impact(table(a[1]), table(a[2]), string(data)))
}
