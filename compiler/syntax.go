package main

import (
	"fmt"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

type token struct {
	kind, text, file string
	row, col         int
}

func (t token) location() string { return fmt.Sprintf("%s:%d:%d", t.file, t.row, t.col) }

type diagnostic string

func (t token) failCode(code, f string, args ...any) {
	panic(diagnostic(t.location() + "  " + fmt.Sprintf(f, args...) + "  [" + code + "]"))
}

var punct = map[rune]string{'（': "(", '）': ")", '，': ",", '：': ":", '；': ";", '【': "[", '】': "]", '｛': "{", '｝': "}", '→': "->", '≤': "<=", '≥': ">=", '≠': "!=", '×': "*", '÷': "/", '。': ".", '▷': "|>", '·': "*"}

func sym(r rune) string {
	if v, ok := punct[r]; ok {
		return v
	}
	if r >= 0xff01 && r <= 0xff5e {
		return string(r - 0xfee0)
	}
	return string(r)
}
func digit(r rune) bool  { return r >= '0' && r <= '9' || r >= '０' && r <= '９' }
func letter(r rune) bool { return r == '_' || unicode.IsLetter(r) }
func scan(file, source string) []token {
	if !utf8.ValidString(source) {
		token{file: file, row: 1, col: 1}.failCode("E101", "源码需要 UTF-8 编码")
	}
	s := []rune(strings.ReplaceAll(strings.ReplaceAll(strings.TrimPrefix(source, "\ufeff"), "\r\n", "\n"), "\r", "\n"))
	var ts []token
	var issues []string
	record := func(t token, msg string) {
		issues = append(issues, t.location()+"  "+msg+"  [E101]")
		if len(issues) >= 12 {
			panic(diagnostic(strings.Join(issues, "\n")))
		}
	}
	row, start, i := 1, 0, 0
	ch := func(i int) rune {
		if i >= len(s) {
			return 0
		}
		return s[i]
	}
	for i < len(s) {
		r := s[i]
		t := token{file: file, row: row, col: i - start + 1}
		switch {
		case r == '\n':
			t.kind = "nl"
			t.text = "\n"
			i++
			row++
			start = i
		case unicode.IsSpace(r):
			i++
			continue
		case r == '#' || r == '＃' || r == '/' && ch(i+1) == '/':
			for i < len(s) && s[i] != '\n' {
				i++
			}
			continue
		case r == '"' || r == '\'' || r == '“' || r == '‘':
			close := r
			if r == '“' {
				close = '”'
			}
			if r == '‘' {
				close = '’'
			}
			i++
			var b strings.Builder
			for i < len(s) && s[i] != close && s[i] != '\n' {
				c := s[i]
				i++
				if c == '\\' {
					if i >= len(s) || s[i] == '\n' {
						break
					}
					c = ch(i)
					i++
					switch c {
					case 'n':
						c = '\n'
					case 't':
						c = '\t'
					case 'r':
						c = '\r'
					case '\\', '"', '\'', '”', '’':
					default:
						record(t, "无法识别的转义符")
					}
				}
				b.WriteRune(c)
			}
			if i >= len(s) || s[i] != close {
				record(t, fmt.Sprintf("缺少结束引号「%c」", close))
				continue
			}
			i++
			t.kind = "str"
			t.text = b.String()
		case letter(r):
			a := i
			for letter(ch(i)) || digit(ch(i)) {
				i++
			}
			t.kind = "id"
			t.text = string(s[a:i])
		case digit(r):
			t.kind = "int"
			var b strings.Builder
			for digit(ch(i)) {
				b.WriteString(sym(s[i]))
				i++
			}
			if sym(ch(i)) == "." && digit(ch(i+1)) {
				t.kind = "float"
				b.WriteByte('.')
				i++
				for digit(ch(i)) {
					b.WriteString(sym(s[i]))
					i++
				}
			}
			t.text = b.String()
		default:
			op := sym(r)
			i++
			switch op + sym(ch(i)) {
			case "->", "==", "!=", "<=", ">=", "|>", "<<", ">>":
				op += sym(ch(i))
				i++
			}
			switch op {
			case "->", "==", "!=", "<=", ">=", "|>", "<<", ">>":
			default:
				if !strings.Contains("(){}[]:;,.+-*/%<>!=~^&|", op) {
					record(t, fmt.Sprintf("无法识别「%c」", r))
					continue
				}
			}
			t.kind = "op"
			t.text = op
		}
		ts = append(ts, t)
	}
	if len(issues) > 0 {
		panic(diagnostic(strings.Join(issues, "\n")))
	}
	return append(ts, token{"end", "〈结尾〉", file, row, i - start + 1})
}

type expr struct {
	t    token
	kind string
	args []*expr
}
type param struct {
	id  token
	typ string
}
type stmt struct {
	allowed         int
	explicit        bool
	access          string
	audit           string
	imported        bool
	t, id           token
	kind, typ       string
	mut             bool
	params          []param
	x               *expr
	pre, post, args []*expr
	body, alt       []*stmt
	flow            *flowSpec
	vars            []token
	variants        []string
	table           *decision
	errName         token
	private         bool
}
type parser struct {
	ts []token
	i  int
}

func (p *parser) cur() token { return p.ts[p.i] }
func (p *parser) take() token {
	t := p.cur()
	if t.kind == "end" {
		t.failCode("E100", "意外到达文件末尾")
	}
	p.i++
	return t
}
func (p *parser) at(s string) bool { t := p.cur(); return t.kind != "str" && t.text == s }
func (p *parser) eat(s string) bool {
	if p.at(s) {
		p.take()
		return true
	}
	return false
}
func (p *parser) want(s string) {
	if !p.eat(s) {
		p.cur().failCode("E100", "此处需要「%s」，读到「%s」", s, p.cur().text)
	}
}
func (p *parser) lines() {
	for p.eat("\n") {
	}
}
func (p *parser) id() token {
	t := p.take()
	if t.kind != "id" || strings.Contains(" 令 可变 函数 操作 单位 结构 若 否则 返回 当 遍历 在 真 假 或 且 非 断言 要求 保证 结果 穷举 引入 测试 跳出 继续 空 流程 接 回执 私有 判表 枚举 分辨 使用 任务组 发起 ", " "+t.text+" ") {
		t.failCode("E100", "「%s」不能用作名称", t.text)
	}
	return t
}
func (p *parser) typ() string {
	s := p.id().text
	if s == "列表" || s == "字典" {
		p.want("[")
		s += "[" + p.typ() + "]"
		p.want("]")
		return s
	}
	return p.measure(s)
}

var priority = map[string]int{"|>": 1, "或": 2, "且": 3, "==": 4, "!=": 4, "<": 5, ">": 5, "<=": 5, ">=": 5, "|": 6, "^": 7, "&": 8, "<<": 9, ">>": 9, "+": 10, "-": 10, "*": 11, "/": 11, "%": 11}

func (p *parser) args(end string) []*expr {
	var a []*expr
	p.lines()
	for !p.at(end) {
		a = append(a, p.expression(1))
		p.lines()
		if !p.eat(",") {
			break
		}
		p.lines()
	}
	p.want(end)
	return a
}
func (p *parser) expression(min int) *expr {
	t := p.take()
	x := &expr{t: t, kind: t.kind}
	switch {
	case t.kind == "str":
	case t.kind == "int" || t.kind == "float":
		x = p.number(t)
	case t.text == "从" && p.i+1 < len(p.ts) && p.ts[p.i+1].text == "中" && p.cur().kind == "id":
		x = p.summarize(t)
	case t.text == "~" || t.text == "-" || t.text == "非" || t.text == "!":
		x.kind = "unary"
		x.args = []*expr{p.expression(12)}
		// Preserve MinInt64 as a signed literal inside the quantity. Its
		// positive magnitude is not separately representable as an int64.
		if q := x.args[0]; t.text == "-" && q.kind == "quantity" && q.args[0].kind == "int" && q.args[0].t.text == "9223372036854775808" {
			q.args[0].t.text = "-9223372036854775808"
			x = q
		}
	case t.text == "(":
		p.lines()
		x = p.expression(1)
		p.lines()
		p.want(")")
	case t.text == "[":
		x.kind = "list"
		x.args = p.args("]")
	case t.kind == "id":
		if p.eat("(") {
			x.kind = "call"
			x.args = p.args(")")
		}
	default:
		t.failCode("E100", "这里需要一个表达式")
	}
	for {
		op := p.cur()
		if p.eat("[") {
			a := p.expression(1)
			p.want("]")
			x = &expr{op, "index", []*expr{x, a}}
			continue
		}
		if p.eat(".") {
			member := p.id()
			if p.at("(") && x.kind == "id" {
				p.take()
				member.text = x.t.text + "." + member.text
				x = &expr{member, "call", p.args(")")}
			} else {
				x = &expr{member, "field", []*expr{x}}
			}
			continue
		}
		pr := priority[op.text]
		if op.kind == "str" || pr < min {
			break
		}
		p.take()
		p.lines()
		if op.text == "|>" {
			f := p.id()
			if p.eat(".") {
				f.text += "." + p.id().text
			}
			args := []*expr{x}
			if p.eat("(") {
				args = append(args, p.args(")")...)
			}
			x = &expr{f, "call", args}
		} else {
			x = &expr{op, "binary", []*expr{x, p.expression(pr + 1)}}
		}
	}
	return x
}
func (p *parser) block() []*stmt {
	p.lines()
	p.want("{")
	b := p.statements(false)
	p.want("}")
	return b
}
func (p *parser) statement(top bool) *stmt {
	t := p.cur()
	s := &stmt{t: t, kind: t.text}
	if t.kind != "id" {
		s.kind = "expr"
	}
	if s.kind == "规则" && p.ts[p.i+1].kind == "id" {
		s.kind = "判表"
	}
	switch s.kind {
	case "权限", "测试权限":
		if !top {
			t.failCode("E304", "权限只能在入口文件顶层声明")
		}
		p.take()
		s.allowed = p.requires()
		s.explicit = true
		return s
	case "私有":
		p.take()
		if !top || !(p.at("函数") || p.at("操作")) {
			t.failCode("E100", "私有只修饰顶层函数或操作")
		}
		s = p.statement(true)
		s.private = true
		return s
	case "枚举":
		if !top {
			t.failCode("E204", "枚举只能定义在最外层")
		}
		p.take()
		s.id = p.id()
		s.variants = p.enumDecl()
		return s
	case "分辨":
		p.take()
		s.x = p.expression(1)
		p.lines()
		p.want("{")
		p.lines()
		for !p.at("}") {
			id := p.take()
			if id.kind != "id" {
				id.failCode("E204", "分辨需要成员名")
			}
			p.want("->")
			arm := &stmt{kind: "分支", t: id, id: id, body: p.block()}
			s.body = append(s.body, arm)
			p.separator()
		}
		p.want("}")
	case "流程":
		if !top {
			t.failCode("E204", "流程只能定义在最外层")
		}
		p.take()
		s.id = p.id()
		s.flow = p.flow()
		return s
	case "使用", "任务组", "发起":
		p.take()
		s.id = p.id()
		if s.kind != "任务组" {
			p.want("=")
			s.x = p.expression(1)
		}
		if s.kind != "发起" {
			s.body = p.block()
		}
	case "接":
		p.take()
		s.id = p.id()
		p.want("=")
		s.x = p.expression(1)
		p.lines()
		p.want("否则")
		s.errName = p.id()
		s.alt = p.block()
	case "反推", "穷举分区":
		if !top {
			t.failCode("E100", "判表查询只能写在最外层")
		}
		p.take()
		s.id = p.id()
		p.want("(")
		s.args = p.args(")")
		if s.kind == "反推" {
			p.want("==")
			s.x = p.expression(1)
		}
		return s
	case "判表", "函数", "操作", "结构", "单位", "引入", "穷举", "测试":
		if !top {
			t.failCode("E100", "「%s」只能写在文件最外层", s.kind)
		}
		p.take()
		if s.kind == "引入" || s.kind == "测试" {
			s.id = p.take()
			if s.id.kind != "str" || s.id.text == "" {
				s.id.failCode("E100", "需要非空文本")
			}
			if s.kind == "引入" && p.eat("为") {
				s.errName = p.id()
			}
			if s.kind == "测试" {
				s.body = p.block()
			}
			return s
		}
		s.id = p.id()
		if s.kind == "单位" {
			return s
		}
		if (s.kind == "函数" || s.kind == "操作") && p.eat("[") {
			for {
				s.vars = append(s.vars, p.id())
				if !p.eat(",") {
					break
				}
			}
			p.want("]")
		}
		p.want("(")
		if s.kind == "穷举" {
			s.args = p.args(")")
			return s
		}
		p.lines()
		seen := map[string]bool{}
		for !p.at(")") {
			id := p.id()
			if seen[id.text] {
				id.failCode("E100", "重复参数或字段「%s」", id.text)
			}
			seen[id.text] = true
			if !p.eat(":") {
				id.failCode("E107", "请标明类型，例如 %s：整数", id.text)
			}
			s.params = append(s.params, param{id, p.typ()})
			p.lines()
			if !p.eat(",") {
				break
			}
			p.lines()
		}
		p.want(")")
		if s.kind == "结构" {
			return s
		}
		s.typ = "空"
		if p.eat("->") {
			if p.eat("回执") {
				p.want("[")
				s.typ = "回执[" + p.typ() + "]"
				p.want("]")
			} else if !p.eat("空") {
				s.typ = p.typ()
			}
		}
		p.lines()
		if s.kind == "操作" && p.eat("需要") {
			s.allowed = p.requires()
			s.explicit = true
			p.lines()
		}
		if s.kind == "判表" {
			p.readTable(s)
			return s
		}
		for p.at("要求") || p.at("保证") {
			c := p.take()
			e := p.expression(1)
			if c.text == "要求" {
				s.pre = append(s.pre, e)
			} else {
				s.post = append(s.post, e)
			}
			p.lines()
		}
		s.body = p.block()
	case "令":
		p.take()
		s.mut = p.eat("可变")
		s.id = p.id()
		if p.eat(":") {
			s.typ = p.typ()
		}
		p.want("=")
		s.x = p.expression(1)
	case "若", "当":
		p.take()
		s.x = p.expression(1)
		s.body = p.block()
		if s.kind == "若" {
			a := p.i
			p.lines()
			if p.eat("否则") {
				p.lines()
				if p.at("若") {
					s.alt = []*stmt{p.statement(false)}
				} else {
					s.alt = p.block()
				}
			} else {
				p.i = a
			}
		}
	case "遍历":
		p.take()
		s.id = p.id()
		p.want("在")
		s.x = p.expression(1)
		s.body = p.block()
	case "返回", "断言":
		p.take()
		s.x = p.expression(1)
	case "跳出", "继续":
		p.take()
		if p.cur().kind == "int" {
			s.id = p.take()
		}
	default:
		if t.kind == "id" && p.ts[p.i+1].kind == "op" && p.ts[p.i+1].text == "=" {
			s.kind = "set"
			s.id = p.id()
			p.take()
		} else {
			s.kind = "expr"
		}
		s.x = p.expression(1)
		if s.kind == "expr" && p.eat("=") {
			if s.x.kind != "index" || s.x.args[0].kind != "id" {
				t.failCode("E109", "下标赋值需要可变列表变量")
			}
			s.x = &expr{token{"id", "置", t.file, t.row, t.col}, "call", []*expr{s.x.args[0], s.x.args[1], p.expression(1)}}
		}
	}
	return s
}
func (p *parser) statements(top bool) []*stmt {
	p.lines()
	var b []*stmt
	for p.cur().kind != "end" && (top || !p.at("}")) {
		b = append(b, p.statement(top))
		if !p.eat(";") && !p.at("\n") && p.cur().kind != "end" && (top || !p.at("}")) {
			p.cur().failCode("E100", "语句之间需要换行或分号")
		}
		p.lines()
	}
	return b
}
func parse(file, source string) []*stmt {
	p := parser{ts: scan(file, source)}
	return p.statements(true)
}
func quote(s string) string { return strconv.Quote(s) }
