package main

import (
	"fmt"
	"math"
	"os"
	"slices"
	"strings"
)

// Generate a standalone C99 decision function, with no library ABI dependencies.
// Values and reasons are UTF-8. Avoid user text inside C identifiers or comments.
func cLiteral(s string) string {
	var b strings.Builder
	b.WriteByte('"')
	for _, v := range []byte(s) {
		fmt.Fprintf(&b, "\\%03o", v)
	}
	b.WriteByte('"')
	return b.String()
}
func cNum(n int64) string {
	if n == math.MinInt64 {
		return "INT64_MIN"
	}
	if n < 0 {
		return fmt.Sprintf("(-INT64_C(%d))", -n)
	}
	return fmt.Sprintf("INT64_C(%d)", n)
}
func cHeader(s *stmt) string {
	d := s.table
	var b strings.Builder
	fmt.Fprint(&b, "#ifndef QIMO_RULE_INCLUDED\n#define QIMO_RULE_INCLUDED\n#include <stdint.h>\n#include <stddef.h>\n")
	fmt.Fprint(&b, "typedef struct { const char *value; const char *reason; int line; } qimo_answer;\n")
	fmt.Fprintf(&b, "#define QIMO_ARITY %d\n", len(d.Axes))
	for i, a := range d.Axes {
		fmt.Fprintf(&b, "#define QIMO_COLUMN_%d %s\n", i, cLiteral(a.Name))
		fmt.Fprintf(&b, "#define QIMO_TYPE_%d %s\n", i, cLiteral(a.Type))
		for j, name := range a.Names {
			fmt.Fprintf(&b, "#define QIMO_MEMBER_%d_%d %s\n", i, j, cLiteral(name))
		}
	}
	fmt.Fprint(&b, "static inline int qimo_decide(const int64_t *x, size_t n, qimo_answer *out){\n if (!out || !x || n != QIMO_ARITY) return 0;\n")
	for i, a := range d.Axes {
		if len(a.Names) > 0 {
			fmt.Fprintf(&b, " if (x[%d]<0 || x[%d]>=%d) return 0;\n", i, i, len(a.Names))
		}
	}
	for _, r := range d.Rows {
		if strings.ContainsRune(r.Why, 0) {
			problem("C 字符串不支持内嵌零字符")
		}
		tests := []string{"1"}
		for i, sp := range r.Ranges {
			if sp.Lo != math.MinInt64 {
				tests = append(tests, fmt.Sprintf("x[%d]>=%s", i, cNum(sp.Lo)))
			}
			if sp.Hi != math.MaxInt64 {
				tests = append(tests, fmt.Sprintf("x[%d]<=%s", i, cNum(sp.Hi)))
			}
		}
		fmt.Fprintf(&b, " if (%s) {out->value=%s;out->reason=%s;out->line=%d;return 1;}\n", strings.Join(tests, " && "), cLiteral(r.Result), cLiteral(r.Why), r.Pos.row)
	}
	b.WriteString(" return 0;\n}\n#endif\n")
	return b.String()
}
func libraryBrowse(a []string) {
	if len(a) > 3 || strings.Contains(a[1], "://") {
		problem("逛包 本地索引 [关键词]")
	}
	var idx registry
	strictJSON(catalogRead(a[1], "index.json"), &idx)
	if idx.Format != 2 {
		problem("索引版本不支持")
	}
	count := 0
	for _, m := range idx.Packages {
		if len(a) == 3 && !strings.Contains(m.Name, a[2]) {
			continue
		}
		name := m.Name + "@" + m.Version
		if slices.Contains(idx.Withdrawn, name) {
			continue
		}
		fmt.Printf("%s　%s　最低版本 %s　依赖 %d 项\n", name, m.License, m.Minimum, len(m.Requires))
		count++
	}
	fmt.Printf("共 %d 项。列表只展示元数据，取包时请核对来源。\n", count)
}
func exportRule(a []string) {
	if len(a) != 4 || !strings.HasSuffix(a[3], ".h") {
		problem("导出C 项目 判表名 新文件.h")
	}
	entry, _ := resolveEntry(a[1])
	tree, _ := load(entry)
	generate(tree, false)
	h := cHeader(selectTable(tree, a[2]))
	writeNew(a[3], []byte(h))
	fmt.Fprintln(os.Stdout, "已导出 C99 判表", a[3])
}
