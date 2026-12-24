package main

// Browser and portable preview share the frontend. Only pure scalar operations
// listed here are executable. No files, networking, dynamic eval or subprocess.
import (
	"encoding/json"
	"fmt"
	"math"
	"math/big"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type labRequest struct {
	Source, Contract, Baseline, Op, Table, Question string
	Inputs                                          [][]string
}
type labResponse struct {
	Error, Log, Tests, Signature, Prompt string
	Tables                               []string
	Params                               []axis
	Cases                                []answer
	Changes                              []delta
	Partitions                           int
}

func labParse(source string) ([]*stmt, *compiler) {
	if len(source) > 100000 {
		problem("单文件体验上限为 100000 字节")
	}
	tree := parse("当前.qm", source)
	for _, s := range tree {
		if s.kind == "引入" {
			problem("体验版只载入单一文件，请在桌面版打开多文件项目")
		}
	}
	var c *compiler
	generateChecked(tree, false, false, &c)
	return tree, c
}
func lab(req labRequest) (out labResponse) {
	defer func() {
		if e := recover(); e != nil {
			out.Error = fmt.Sprint(e)
		}
	}()
	if req.Op == "提示词" {
		out.Prompt = draftPrompt(req.Question, req.Contract)
		return
	}
	tree, c := labParse(req.Source)
	out.Signature = digest([]byte(req.Source))
	var first *stmt
	for _, s := range tree {
		if s.table != nil {
			out.Tables = append(out.Tables, s.id.text)
			if first == nil || s.id.text == req.Table {
				first = s
			}
		}
	}
	if first != nil {
		out.Params = first.table.Axes
		out.Log = first.table.summary(first.id.text)
	} else {
		out.Log = "静态检查通过"
	}
	if req.Table != "" && (first == nil || first.id.text != req.Table) {
		problem("找不到判表 %s", req.Table)
	}
	switch req.Op {
	case "检查":
	case "守约", "严守":
		out.Log = verifyIntent(tree, "独立约定.qmc", req.Contract, req.Op == "严守")
	case "运行", "测试":
		v := preview{c: c, globals: map[string]scalar{}}
		for _, s := range tree {
			if s.kind == "令" && !s.mut && req.Op == "测试" && constScalar(s.x) {
				v.globals[s.id.text] = v.eval(s.x, v.globals)
			}
			if req.Op == "运行" {
				v.block([]*stmt{s}, v.globals)
			}
		}
		if req.Op == "测试" {
			n := 0
			for _, s := range tree {
				if s.kind == "测试" {
					v.block(s.body, map[string]scalar{})
					v.line("通过  " + s.id.text)
					n++
				}
				if s.kind == "穷举" || s.kind == "穷举分区" {
					problem("穷举请使用桌面版测试命令")
				}
			}
			if n == 0 {
				problem("没有测试块，可先生成边界测试")
			}
		}
		out.Log = strings.TrimSpace(v.buf.String())
		if out.Log == "" {
			out.Log = "运行完成，无输出"
		}
	default:
		if first == nil {
			problem("请先定义规则或判表")
		}
		switch req.Op {
		case "试判":
			if len(req.Inputs) == 0 || len(req.Inputs) > 2000 {
				problem("试判需要 1 到 2000 行输入")
			}
			for _, a := range req.Inputs {
				out.Cases = append(out.Cases, trial(first, a))
			}
		case "反推":
			p := parser{ts: scan("目标", req.Question)}
			x := p.expression(1)
			if p.cur().kind != "end" {
				problem("目标只接受一个结果字面量")
			}
			out.Log = invert(first, x, nil)
		case "生成测试":
			out.Tests = derivedTests(first)
		case "影响":
			old, _ := labParse(req.Baseline)
			out.Log = impact(selectTable(old, first.id.text), first, req.Question)
		case "对照":
			old, _ := labParse(req.Baseline)
			out.Partitions, out.Changes = differences(selectTable(old, first.id.text), first)
			out.Log = fmt.Sprintf("对照 %d 个分区，发现 %d 处变化", out.Partitions, len(out.Changes))
		default:
			problem("未知操作")
		}
	}
	return
}
func constScalar(x *expr) bool {
	switch x.kind {
	case "str", "int", "float", "id", "field", "quantity", "unary", "binary":
	default:
		return false
	}
	for _, a := range x.args {
		if !constScalar(a) {
			return false
		}
	}
	return true
}
func labJSON(input string) string {
	var req labRequest
	var res labResponse
	if e := json.Unmarshal([]byte(input), &req); e != nil {
		res.Error = e.Error()
	} else {
		res = lab(req)
	}
	b, _ := json.Marshal(res)
	return string(b)
}

type scalar struct{ raw, unit, why string }
type envValues = map[string]scalar

func plain(s string) scalar { return scalar{raw: s} }
func flag(b bool) scalar {
	if b {
		return plain("真")
	}
	return plain("假")
}
func (a scalar) show() string { return a.raw + a.unit }

type preview struct {
	c            *compiler
	globals      envValues
	buf          strings.Builder
	steps, depth int
}

func (v *preview) tick() {
	v.steps++
	if v.steps > 50000 || v.depth > 100 {
		problem("超出浏览器体验执行上限")
	}
}
func (v *preview) line(s string) {
	if v.buf.Len()+len(s) > 64000 {
		problem("输出过长")
	}
	fmt.Fprintln(&v.buf, s)
}
func (v *preview) block(body []*stmt, env envValues) (scalar, bool) {
	for _, s := range body {
		v.tick()
		switch s.kind {
		case "单位", "函数", "操作", "判表", "枚举", "结构", "测试", "穷举", "穷举分区", "权限", "测试权限", "流程":
		case "令", "set":
			env[s.id.text] = v.eval(s.x, env)
		case "expr":
			v.eval(s.x, env)
		case "断言":
			if v.eval(s.x, env).raw != "真" {
				s.t.failCode("E301", "断言失败")
			}
		case "返回":
			return v.eval(s.x, env), true
		case "若":
			branch := s.alt
			if v.eval(s.x, env).raw == "真" {
				branch = s.body
			}
			child := envValues{}
			for k, a := range env {
				child[k] = a
			}
			for _, local := range branch {
				if local.kind == "令" {
					if _, exists := env[local.id.text]; exists {
						local.id.failCode("E501", "变量遮蔽请使用桌面版")
					}
				}
			}
			if val, ok := v.block(branch, child); ok {
				return val, true
			}
			for k := range env {
				env[k] = child[k]
			}
		default:
			s.t.failCode("E501", "体验运行暂不支持「%s」，请用桌面版", s.kind)
		}
	}
	return scalar{}, false
}
func (v *preview) eval(x *expr, env envValues) scalar {
	v.tick()
	k := x.t.text
	typ := v.c.types[x]
	at := func(i int) scalar { return v.eval(x.args[i], env) }
	switch x.kind {
	case "int":
		s := strings.TrimLeft(k, "0")
		if s == "" {
			s = "0"
		}
		return plain(s)
	case "float":
		n, e := strconv.ParseFloat(k, 64)
		if e != nil {
			x.t.failCode("E110", "小数溢出")
		}
		return plain(strconv.FormatFloat(n, 'g', -1, 64))
	case "str":
		return plain(k)
	case "id":
		if k == "真" || k == "假" {
			return plain(k)
		}
		if a, ok := env[k]; ok {
			return a
		}
		if a, ok := v.globals[k]; ok {
			return a
		}
	case "field":
		if x.args[0].kind == "id" && v.c.defs[x.args[0].t.text] != nil && len(v.c.defs[x.args[0].t.text].variants) > 0 {
			return plain(k)
		}
	case "quantity":
		a := at(0)
		a.unit = k
		return a
	case "unary":
		a := at(0)
		if k == "非" || k == "!" {
			return flag(a.raw != "真")
		}
		if k == "-" {
			if strings.HasPrefix(a.raw, "-") {
				a.raw = strings.TrimPrefix(a.raw, "-")
			} else {
				a.raw = "-" + a.raw
			}
			if !fractional(typ) {
				if _, e := strconv.ParseInt(a.raw, 10, 64); e != nil {
					x.t.failCode("E110", "整数溢出")
				}
			}
			if a.raw == "-0" {
				a.raw = "0"
			}
			return a
		}
	case "binary":
		a := at(0)
		if k == "且" && a.raw == "假" || k == "或" && a.raw == "真" {
			return a
		}
		b := at(1)
		if k == "且" || k == "或" {
			return b
		}
		if k == "+" && typ == "文本" {
			if len(a.raw)+len(b.raw) > 65536 {
				problem("文本超出体验上限")
			}
			return plain(a.raw + b.raw)
		}
		cmp := strings.Compare(a.raw, b.raw)
		if v.c.types[x.args[0]] == "文本" {
			switch k {
			case "==":
				return flag(cmp == 0)
			case "!=":
				return flag(cmp != 0)
			case "<":
				return flag(cmp < 0)
			case "<=":
				return flag(cmp <= 0)
			case ">":
				return flag(cmp > 0)
			case ">=":
				return flag(cmp >= 0)
			}
		}
		if fractional(typ) || fractional(v.c.types[x.args[0]]) || fractional(v.c.types[x.args[1]]) {
			value := func(text string, index int) float64 {
				f, e := strconv.ParseFloat(text, 64)
				if e != nil || math.IsNaN(f) || math.IsInf(f, 0) {
					x.t.failCode("E110", "小数超出范围")
				}
				if !fractional(v.c.types[x.args[index]]) {
					n, e := strconv.ParseInt(text, 10, 64)
					if e != nil || f >= 9223372036854775808.0 || int64(f) != n {
						x.t.failCode("E110", "整数转小数会丢失精度")
					}
				}
				return f
			}
			l, r := value(a.raw, 0), value(b.raw, 1)
			var f float64
			switch k {
			case "==":
				return flag(l == r)
			case "!=":
				return flag(l != r)
			case "<":
				return flag(l < r)
			case "<=":
				return flag(l <= r)
			case ">":
				return flag(l > r)
			case ">=":
				return flag(l >= r)
			case "+":
				f = l + r
			case "-":
				f = l - r
			case "*":
				f = l * r
			case "/":
				if r == 0 {
					x.t.failCode("E110", "除数不能为零")
				}
				f = l / r
			default:
				x.t.failCode("E501", "不支持的小数运算")
			}
			if math.IsNaN(f) || math.IsInf(f, 0) {
				x.t.failCode("E110", "小数溢出")
			}
			return scalar{raw: strconv.FormatFloat(f, 'g', -1, 64), unit: dimension(typ)}
		}
		x1, ok1 := new(big.Rat).SetString(a.raw)
		x2, ok2 := new(big.Rat).SetString(b.raw)
		if ok1 && ok2 && v.c.types[x.args[0]] != "文本" {
			cmp = x1.Cmp(x2)
		}
		switch k {
		case "==":
			return flag(cmp == 0)
		case "!=":
			return flag(cmp != 0)
		case "<":
			return flag(cmp < 0)
		case ">":
			return flag(cmp > 0)
		case "<=":
			return flag(cmp <= 0)
		case ">=":
			return flag(cmp >= 0)
		}
		if ok1 && ok2 {
			z := new(big.Rat)
			switch k {
			case "+":
				z.Add(x1, x2)
			case "-":
				z.Sub(x1, x2)
			case "*":
				z.Mul(x1, x2)
			case "/", "%":
				if x2.Sign() == 0 {
					x.t.failCode("E110", "除数不能为零")
				}
				if k == "%" {
					z.SetInt(new(big.Int).Rem(x1.Num(), x2.Num()))
				} else {
					z.Quo(x1, x2)
				}
			default:
				x.t.failCode("E501", "请用桌面版进行该运算")
			}
			r := scalar{unit: dimension(typ)}
			if !z.IsInt() || !z.Num().IsInt64() {
				x.t.failCode("E110", "整数溢出")
			}
			r.raw = z.Num().String()
			return r
		}
	case "call":
		vals := []scalar{}
		args := []string{}
		for _, e := range x.args {
			a := v.eval(e, env)
			args = append(args, a.show())
			vals = append(vals, a)
		}
		switch k {
		case "输出":
			v.line(strings.Join(args, " "))
			return scalar{}
		case "文本":
			return plain(args[0])
		case "长度":
			if v.c.types[x.args[0]] == "文本" {
				return plain(strconv.Itoa(utf8.RuneCountInString(args[0])))
			}
		case "依据":
			return plain(vals[0].why)
		case "数量":
			return plain(vals[0].raw)
		case "中文日期":
			n, _ := strconv.ParseInt(args[0], 10, 64)
			return plain(time.Unix(n, 0).UTC().Format("2006年1月2日"))
		}
		d := v.c.defs[k]
		if d != nil && d.table != nil {
			hit := trial(d, args)
			r := scalar{raw: hit.Value, why: hit.Why}
			if d.typ == "文本" {
				r.raw, _ = strconv.Unquote(r.raw)
			} else if len(d.table.Output.Names) > 0 {
				r.raw = strings.TrimPrefix(r.raw, d.typ+".")
			} else {
				r.unit = d.table.Output.unit()
				r.raw = strings.TrimSuffix(r.raw, r.unit)
			}
			return r
		}
		if d != nil && d.kind == "函数" && len(d.vars) == 0 {
			v.depth++
			defer func() { v.depth-- }()
			local := envValues{}
			for i, p := range d.params {
				local[p.id.text] = vals[i]
			}
			for _, e := range d.pre {
				if v.eval(e, local).raw != "真" {
					e.t.failCode("E301", "%s 未满足要求", k)
				}
			}
			r, _ := v.block(d.body, local)
			local["结果"] = r
			for _, e := range d.post {
				if v.eval(e, local).raw != "真" {
					e.t.failCode("E301", "%s 未满足保证，结果 %s", k, r.show())
				}
			}
			return r
		}
	}
	x.t.failCode("E501", "体验运行暂不支持「%s」，完整操作请用桌面版", k)
	return scalar{}
}
