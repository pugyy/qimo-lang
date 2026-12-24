package main

import (
	"fmt"
	"slices"
	"strings"
)

// 顺序为 QVM 1.1 权限位编号，只能在尾部扩展。
var capability = []string{"文件", "网络", "数据库", "窗口", "进程", "删除", "时钟", "终端"}
var callsByCapability = []string{
	"试读 试存 试建 数据目录 读取 写入 存在 列目录 建目录 临时文件 改名 写字节 读工作簿 写工作簿 合并工作簿",
	"网页读取 网页提交 本机监听 监听端口 接受连接 停止监听 连接到 发送行 接收行 断开",
	"打开库 执行SQL 查询SQL 关库 开始事务 提交事务 回滚事务",
	"开窗 原生窗口 取控件 设控件 启用控件 关闭窗口",
	"运行工具", "删除文件", "当前时间 计时 时间戳 暂停", "输入 输出 参数",
}
var effects = func() map[string]int {
	m := map[string]int{}
	for i, line := range callsByCapability {
		for _, name := range strings.Fields(line) {
			m[name] |= 1 << i
		}
	}
	m["打开库"] |= 1
	m["删除文件"] |= 1
	return m
}()

func names(mask int) string {
	var a []string
	for i, k := range capability {
		if mask&(1<<i) != 0 {
			a = append(a, k)
		}
	}
	if len(a) == 0 {
		return "无"
	}
	return strings.Join(a, "、")
}
func (p *parser) requires() int {
	p.want("(")
	var mask int
	if p.eat(")") {
		return 0
	}
	for {
		t := p.id()
		i := slices.Index(capability, t.text)
		if i < 0 {
			t.failCode("E304", "未知权限「%s」", t.text)
		}
		if mask&(1<<i) != 0 {
			t.failCode("E304", "重复权限「%s」", t.text)
		}
		mask |= 1 << i
		if !p.eat(",") {
			break
		}
	}
	p.want(")")
	return mask
}

type effectNode struct {
	mask  int
	edges map[string]bool
}

func (n *effectNode) scanExpr(x *expr) {
	if x == nil {
		return
	}
	if x.kind == "call" {
		k := x.t.text
		n.mask |= effects[k]
		n.edges[k] = true
		if k == "开窗" || k == "原生窗口" {
			n.edges[x.args[len(x.args)-1].t.text] = true
		}
	}
	for _, a := range x.args {
		n.scanExpr(a)
	}
}
func (n *effectNode) scan(s *stmt) {
	n.scanExpr(s.x)
	if s.kind == "反推" {
		n.mask |= 1 << 7
	}
	for _, a := range s.args {
		n.scanExpr(a)
	}
	for _, body := range [][]*stmt{s.body, s.alt} {
		for _, z := range body {
			n.scan(z)
		}
	}
}
func (c *compiler) permissions(tree []*stmt, strict bool) string {
	nodes := map[string]*effectNode{}
	node := func(k string) *effectNode { n := &effectNode{edges: map[string]bool{}}; nodes[k] = n; return n }
	app, tests := node("$app"), node("$test")
	var limit, testLimit *stmt
	for _, s := range tree {
		switch s.kind {
		case "权限", "测试权限":
			p := &limit
			if s.kind == "测试权限" {
				p = &testLimit
			}
			if *p != nil {
				s.t.failCode("E304", "重复的%s声明", s.kind)
			}
			*p = s
		case "操作":
			node(s.id.text).scan(s)
		case "函数", "结构", "单位", "流程", "判表", "枚举":
		case "测试", "穷举", "穷举分区":
			tests.scan(s)
		default:
			app.scan(s)
		}
	}
	// 将直接与间接调用（包括窗口回调）的能力传递到固定点。
	for changed := true; changed; {
		changed = false
		for _, n := range nodes {
			before := n.mask
			for name := range n.edges {
				if callee := nodes[name]; callee != nil {
					n.mask |= callee.mask
				}
			}
			if n.mask != before {
				changed = true
			}
		}
	}
	var out strings.Builder
	check := func(label string, n *effectNode, s *stmt) {
		mode := "自动推断"
		if s != nil && s.explicit {
			mode = "声明上限 " + names(s.allowed)
			if extra := n.mask &^ s.allowed; extra != 0 {
				s.t.failCode("E304", "%s 未声明权限「%s」", label, names(extra))
			}
		} else if (strict && n.mask != 0) || (s == nil && n.mask&(1<<4|1<<5) != 0) {
			at := tree[0].t
			if s != nil {
				at = s.t
			}
			at.failCode("E304", "%s 需要显式声明权限「%s」", label, names(n.mask))
		}
		fmt.Fprintf(&out, "%s  %s  （%s）\n", label, names(n.mask), mode)
	}
	check("入口", app, limit)
	check("测试", tests, testLimit)
	for _, s := range tree {
		if s.kind == "操作" {
			check("操作 "+s.id.text, nodes[s.id.text], s)
		}
	}
	c.entryEffects = app.mask
	c.testEffects = tests.mask
	return out.String()
}
