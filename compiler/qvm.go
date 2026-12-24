package main

import (
	"bytes"
	"encoding/binary"
	"strconv"
	"strings"
)

var skipVerified bool
var skipped []string

// QVM1 用定长小端计数，UTF-8 文本和前缀指令。每条语句、表达式带来源位置。
type encoder struct {
	bytes.Buffer
	*compiler
	tests    bool
	extended bool
}

func (w *encoder) n(i int)      { w.Write(binary.LittleEndian.AppendUint32(nil, uint32(i))) }
func (w *encoder) i(i int64)    { w.Write(binary.LittleEndian.AppendUint64(nil, uint64(i))) }
func (w *encoder) str(s string) { w.n(len(s)); w.WriteString(s) }
func (w *encoder) strs(a []string) {
	w.n(len(a))
	for _, s := range a {
		w.str(s)
	}
}
func (w *encoder) xs(a []*expr) {
	w.n(len(a))
	for _, x := range a {
		w.x(x)
	}
}

var ops = map[string]byte{"int": 1, "float": 2, "str": 3, "id": 4, "quantity": 5, "unary": 6, "binary": 7, "call": 8, "list": 9, "field": 10, "index": 11, "why": 12,
	"令": 20, "set": 21, "expr": 22, "若": 23, "返回": 24, "遍历": 25, "当": 26, "跳出": 27, "继续": 28, "断言": 29, "接": 30, "分辨": 31, "反推": 32, "测试": 33, "穷举": 34, "穷举分区": 35, "arm": 36, "使用": 37, "任务组": 38, "发起": 39,
	"函数": 40, "操作": 41, "结构": 42, "单位": 43, "枚举": 44, "流程": 45, "判表": 46}

func (w *encoder) x(x *expr) {
	if x == nil {
		w.WriteByte(0)
		return
	}
	k, v, a, t := x.kind, x.t.text, x.args, w.types[x]
	if k == "call" && v == "依据" {
		k = "why"
		v = a[0].t.text
		a = a[0].args
	}
	if k == "call" && v == "解码" {
		a = a[:1]
	}
	if k == "field" && a[0].kind == "id" {
		if d := w.defs[a[0].t.text]; d != nil && (d.flow != nil || len(d.variants) > 0) {
			k = "str"
			a = nil
		}
	}
	if k == "unary" && v == "-" && a[0].kind == "int" && a[0].t.text == "9223372036854775808" {
		k = "int"
		v = "-9223372036854775808"
		a = nil
	}
	if ops[k] == 0 {
		x.t.failCode("E100", "QVM 不支持表达式 %s", k)
	}
	if k == "binary" && strings.Contains(" & | ^ >> << ", " "+v+" ") || k == "unary" && v == "~" || k == "call" && strings.Contains(" 内存统计 通道 通道发送 通道接收 关闭通道 等待 暂停 取消 ", " "+v+" ") {
		w.extended = true
	}
	op := ops[k]
	if k == "binary" && w.checks[x] {
		op = 13
	}
	if k == "call" && w.fast[x] {
		op = 14
	}
	if k == "list" && stringList(x) && len(a) > 0 {
		op = 15
	}
	w.WriteByte(op)
	w.str(v)
	w.str(t)
	w.str(x.t.location())
	w.n(len(a))
	for j, y := range a {
		if k == "call" && ((j == 0 && (v == "成员" || v == "试枚举")) || (j == 1 && strings.Contains(" 改写 映射 筛选 并行映射 ", " "+v+" ")) || (j == 2 && (v == "归并" || v == "并行归并" || v == "开窗")) || (j == 3 && v == "并行归并") || (j == 4 && v == "原生窗口")) {
			w.x(&expr{kind: "str", t: y.t})
		} else {
			w.x(y)
		}
	}
}
func (w *encoder) block(a []*stmt) {
	w.n(len(a))
	for _, s := range a {
		w.stmt(s, false)
	}
}
func (w *encoder) stmt(s *stmt, arm bool) {
	k := s.kind
	if arm {
		k = "arm"
	}
	if ops[k] == 0 {
		s.t.failCode("E100", "QVM 不支持语句 %s", k)
	}
	if ops[k] >= 37 && ops[k] <= 39 {
		w.extended = true
	}
	w.WriteByte(ops[k])
	w.str(s.id.text)
	w.str(s.typ)
	w.str(s.t.location())
	w.str(s.errName.text)
	if s.mut {
		w.WriteByte(1)
	} else {
		w.WriteByte(0)
	}
	switch k {
	case "反推":
		w.str(strings.TrimSpace(invert(w.defs[s.id.text], s.x, s.args)))
		return
	case "穷举分区":
		d := w.defs[s.id.text].table
		w.n(len(s.args))
		for j, x := range s.args {
			if x.kind == "id" && x.t.text == "任意" {
				w.n(len(d.Cuts[j]))
				for _, lo := range d.Cuts[j] {
					w.i(lo)
				}
			} else {
				w.n(1)
				w.i(d.Axes[j].parse(x))
			}
		}
		return
	case "穷举":
		w.xs(s.args)
		return
	case "函数", "操作", "结构", "流程", "枚举", "判表", "单位":
		w.n(len(s.params))
		for _, p := range s.params {
			w.str(p.id.text)
			w.str(p.typ)
		}
		w.xs(s.pre)
		post := s.post
		if skipVerified && !w.tests {
			post = nil
			for _, x := range s.post {
				if w.proven[x] {
					skipped = append(skipped, s.id.text+"  "+x.t.location())
				} else {
					post = append(post, x)
				}
			}
		}
		w.xs(post)
		if s.flow != nil {
			w.strs(s.flow.States)
			w.strs(s.flow.Ends)
			w.n(len(s.flow.Edges))
			for _, e := range s.flow.Edges {
				w.str(e.From)
				w.str(e.Action)
				w.str(e.To)
			}
			return
		}
		w.strs(s.variants)
		if k == "判表" {
			d := s.table
			for j, a := range d.Axes {
				w.strs(a.Names)
				w.n(len(d.Cuts[j]))
				for _, v := range d.Cuts[j] {
					w.i(v)
				}
			}
			w.n(len(d.Grid))
			for _, n := range d.Grid {
				w.n(n)
			}
			w.n(len(d.Rows))
			for j, r := range d.Rows {
				w.str(r.Why)
				for _, p := range r.Ranges {
					w.i(p.Lo)
					w.i(p.Hi)
				}
				if s.typ == "文本" {
					w.str(s.body[j].x.t.text)
				} else {
					n := d.Output.parse(s.body[j].x)
					if len(d.Output.Names) > 0 {
						w.str(d.Output.Names[n])
					} else {
						w.str(strconv.FormatInt(n, 10))
					}
				}
			}
			return
		}
		w.block(s.body)
		return
	}
	w.x(s.x)
	if k == "分辨" {
		w.n(len(s.body))
		for _, a := range s.body {
			w.stmt(a, true)
		}
	} else {
		w.block(s.body)
	}
	w.block(s.alt)
}
func (c *compiler) encodeProgram(tree []*stmt, lifted map[*stmt]bool, tests bool) []byte {
	w := &encoder{compiler: c, tests: tests}
	var defs, globals, entry, suite []*stmt
	for _, s := range tree {
		switch s.kind {
		case "权限", "测试权限":
			continue
		case "函数", "操作", "结构", "流程", "判表", "单位", "枚举":
			defs = append(defs, s)
		case "测试", "穷举", "穷举分区":
			suite = append(suite, s)
		default:
			if lifted[s] {
				globals = append(globals, s)
			} else {
				entry = append(entry, s)
			}
		}
	}
	if tests {
		w.WriteByte(1)
		entry = suite
	} else {
		var mode byte
		for _, s := range entry {
			if s.kind == "expr" && s.x.kind == "call" && (s.x.t.text == "开窗" || s.x.t.text == "原生窗口") {
				mode = 2
			}
		}
		w.WriteByte(mode)
	}
	w.WriteString("QM")
	w.WriteByte(1)
	w.WriteByte(1)
	if tests {
		w.n(c.testEffects)
	} else {
		w.n(c.entryEffects)
	}
	w.block(defs)
	w.block(globals)
	w.block(entry)
	if c.pinyin {
		w.str(readingData)
		w.str(pronunciationLicense)
	} else {
		w.n(0)
		w.n(0)
	}
	if w.extended {
		w.Bytes()[4] = 2
	}
	return w.Bytes()
}
