package main

import (
	"fmt"
	"os"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

type diagEntry struct{ code, help string }

var diagTable = []diagEntry{
	{"E307", "把反例所属区域写进独立约定，再次执行严守。"},
	{"E306", "请核对独立约定及反例，修改实现后重新守约。"},
	{"E304", "检查入口、测试与操作的权限声明，包含间接调用及窗口回调。"},
	{"E305", "运行器拒绝了外部操作，请检查 QIMO_ALLOW 和工具授权。"},
	{"E501", "程序格式或版本不受支持，请用配套的运行器重新构建。"},
	{"E101", "检查引号是否成对、转义符和 UTF-8 编码。"},
	{"E201", "补上遗漏的输入。边界两侧必须连续，可用 反推 或 试判 复核。"},
	{"E202", "两行同时覆盖同一输入。检查任意、至及等号所在的一侧。"},
	{"E203", "检查判表上下界，组合过多时拆分规则。"},
	{"E204", "检查枚举成员、分支覆盖、状态可达性和终点。"},
	{"E301", "契约不可循环调用自身。核查输入要求和正常返回值。"},
	{"E302", "接收回执，并为失败分支明确返回、跳出或终止。"},
	{"E303", "纯函数不得执行读写等操作。并行阶段只能传入纯函数。"},
	{"E401", "核对本地包内容。确认变更后执行 qimo 锁定 项目目录。"},
	{"E402", "检查模块路径、别名、私有声明和引入环。"},
	{"E107", "检查参数类型及单位。元与分需要显式换算，赋值后不得改变类型。"},
	{"E108", "检查符号拼写、作用域和库的别名。"},
	{"E109", "在局部声明令 可变，或使用更新和改写产生新值。"},
	{"E110", "检查下标、64 位边界、浮点转换精度及除数。"},
	{"E500", "检查目标平台和输出目录权限。"},
	{"W201", "循环反复复制前缀可能导致平方级开销。先追加到文本列表，最后调用拼接。"},
	{"E100", "按文件、行、列定位错误，检查语句分隔、关键字、参数及输入文件。"},
}

var explicitCode = regexp.MustCompile(`\[(E[0-9]{3})\]$`)

func codeOf(s string) string {
	if m := explicitCode.FindStringSubmatch(s); m != nil {
		return m[1]
	}
	if strings.HasPrefix(s, "E401 ") {
		return "E401"
	}
	return "E100"
}
func tagged(s string) string {
	if explicitCode.MatchString(s) {
		return s
	}
	return s + "  [" + codeOf(s) + "]"
}
func explain(id string) {
	for _, d := range diagTable {
		if strings.EqualFold(d.code, id) {
			fmt.Println(d.code, d.help)
			return
		}
	}
	problem("未知诊断编号 %s", id)
}

var multiSpace = regexp.MustCompile("^[ \\t　]+")

func formatSource(name, raw string) string {
	bom := ""
	if strings.HasPrefix(raw, "\ufeff") {
		bom = "\ufeff"
	}
	text := strings.ReplaceAll(strings.ReplaceAll(strings.TrimPrefix(raw, bom), "\r\n", "\n"), "\r", "\n")
	parse(name, text)
	ts := scan(name, text)
	lines := strings.Split(text, "\n")
	rows := make([][]token, len(lines))
	for _, t := range ts {
		if t.kind != "nl" && t.kind != "end" {
			rows[t.row-1] = append(rows[t.row-1], t)
		}
	}
	depth := 0
	for i, items := range rows {
		chars := []rune(lines[i])
		indent := depth
		if len(items) > 0 && items[0].kind == "id" && (items[0].text == "要求" || items[0].text == "保证") {
			indent++
		}
		if len(items) > 0 && items[0].kind == "op" && strings.Contains("}])", items[0].text) {
			indent--
		}
		var out strings.Builder
		end := 0
		prev := ""
		unary := false
		for j, t := range items {
			start := t.col - 1
			original := t.text
			if t.kind == "str" {
				close := chars[start]
				if close == '“' {
					close = '”'
				} else if close == '‘' {
					close = '’'
				}
				k := start + 1
				for k < len(chars) {
					if chars[k] == '\\' {
						k += 2
						continue
					}
					k++
					if chars[k-1] == close {
						break
					}
				}
				original = string(chars[start:k])
			} else if t.kind == "op" {
				n := utf8.RuneCountInString(t.text)
				if sym(chars[start]) == t.text {
					n = 1
				}
				original = string(chars[start : start+n])
			}
			key := t.text
			if t.kind == "str" {
				key = "STRING"
			}
			space := j > 0 && !slices.Contains([]string{")", "]", ",", ";", ".", ":"}, key) && !slices.Contains([]string{"(", "[", ".", ",", ":"}, prev) && !unary
			if j > 0 && (key == "(" || key == "[") && items[j-1].kind == "id" && !slices.Contains([]string{"若", "当", "返回", "令", "保证", "要求", "且", "或", "非", "遍历", "在", "断言", "分辨"}, prev) {
				space = false
			}
			if j > 0 && t.kind == "id" && (items[j-1].kind == "int" || items[j-1].kind == "float") {
				space = start > end
			}
			if key == "%" && j > 0 && (items[j-1].kind == "int" || items[j-1].kind == "float") && (j+1 == len(items) || items[j+1].kind == "op" && strings.Contains(" , ) ] } ; * / == != > >= < <= ", " "+items[j+1].text+" ")) {
				space = false
			}
			if key == "}" && prev == "{" {
				space = false
			}
			if space {
				out.WriteByte(' ')
			}
			if t.kind == "op" {
				if strings.Contains("{[(", key) {
					depth++
				}
				if strings.Contains("}])", key) {
					depth--
				}
				if v, ok := map[string]string{"(": "（", ")": "）", ",": "，", ":": "：", ";": "；", "->": "→", ">=": "≥", "<=": "≤", "!=": "≠", "|>": "▷", "{": "{", "}": "}", "[": "[", "]": "]"}[key]; ok {
					out.WriteString(v)
				} else {
					out.WriteString(key)
				}
			} else {
				out.WriteString(original)
			}
			unary = key == "-" && (j == 0 || slices.Contains([]string{"(", "[", ",", "=", "+", "*", "/", "-", "<", ">", "<=", ">=", "返回", "至", "->"}, prev))
			end = start + utf8.RuneCountInString(original)
			prev = key
		}
		if rem := multiSpace.ReplaceAllString(string(chars[end:]), ""); rem != "" {
			if out.Len() > 0 {
				out.WriteString("  ")
			}
			out.WriteString(rem)
		}
		if out.Len() == 0 {
			lines[i] = ""
		} else {
			lines[i] = strings.Repeat("    ", max(0, indent)) + out.String()
		}
	}
	result := strings.Join(lines, "\n")
	verify := scan(name, result)
	if len(verify) != len(ts) {
		problem("格式化词法核对失败，保留原文件")
	}
	for i, v := range verify {
		if v.kind != ts[i].kind || v.text != ts[i].text {
			problem("格式化改变了词法，保留原文件")
		}
	}
	parse(name, result)
	if strings.Contains(raw, "\r\n") {
		result = strings.ReplaceAll(result, "\n", "\r\n")
	}
	return bom + result
}
func formatCommand(args []string) {
	f := args[1]
	if len(args) > 3 || len(args) == 3 && args[2] != "--写回" {
		problem("用法  qimo 格式 文件.qm [--写回]")
	}
	st, e := os.Lstat(f)
	mustOK(e)
	if !st.Mode().IsRegular() || !strings.HasSuffix(f, ".qm") {
		problem("格式需要 .qm 普通文件")
	}
	b, e := os.ReadFile(f)
	mustOK(e)
	out := formatSource(f, string(b))
	if len(args) == 2 {
		fmt.Print(out)
		return
	}
	if string(b) != out {
		latest, e := os.ReadFile(f)
		mustOK(e)
		if string(latest) != string(b) {
			problem("文件已变化，取消写回")
		}
		replaceFile(f, []byte(out), st.Mode())
	}
	fmt.Println("已格式化", f)
}
