package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

func assist(a []string) {
	if len(a) != 4 && len(a) != 6 {
		problem("助写 需求.txt 约定.qmc 提示.txt 或 草稿.qm --本机 模型名")
	}
	request, e := os.ReadFile(a[1])
	mustOK(e)
	rules, e := os.ReadFile(a[2])
	mustOK(e)
	if len(request)+len(rules) > 100000 || len(rules) == 0 || len(request) == 0 {
		problem("需要非空的需求和约定，合计限 100000 字节")
	}
	prompt := draftPrompt(string(request), string(rules))
	if len(a) == 4 {
		if !strings.HasSuffix(a[3], ".txt") {
			problem("离线写出提示词请指定新文件.txt。直接生成请附加 --本机 模型名")
		}
		writeNew(a[3], []byte(prompt))
		fmt.Println("已生成提示词。请将模型给出的纯规则源码保存后执行 守约。")
		return
	}
	if a[4] != "--本机" || a[5] == "" || !strings.HasSuffix(a[3], ".qm") {
		problem("请指定 .qm 新文件和 --本机 模型名")
	}
	payload, e := json.Marshal(map[string]any{"model": a[5], "prompt": prompt, "stream": false})
	mustOK(e)
	client := http.Client{Transport: &http.Transport{Proxy: nil}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }, Timeout: 120 * time.Second}
	r, e := client.Post("http://127.0.0.1:11434/api/generate", "application/json", bytes.NewReader(payload))
	mustOK(e)
	defer r.Body.Close()
	if r.StatusCode != 200 {
		problem("本机模型未成功响应 %d", r.StatusCode)
	}
	b, e := io.ReadAll(io.LimitReader(r.Body, (512<<10)+1))
	mustOK(e)
	if len(b) > 512<<10 {
		problem("响应过长")
	}
	var result struct{ Response string }
	mustOK(json.Unmarshal(b, &result))
	src := strings.TrimSpace(result.Response)
	if strings.HasPrefix(src, "```") {
		_, src, _ = strings.Cut(src, "\n")
		src = strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(src), "```"))
	}
	tree := parse(a[3], src)
	for _, s := range tree {
		switch s.kind {
		case "单位", "判表", "枚举":
		default:
			s.t.failCode("E306", "AI 草稿仅接受单位、枚举和规则，禁止入口或外部操作")
		}
	}
	generate(tree, false)
	proof := checkIntent(tree, a[2], string(rules))
	writeNew(a[3], []byte(src+"\n"))
	fmt.Println(proof)
	fmt.Println("已保存草稿，未执行。请人工审查约定未覆盖的区域。")
}
func draftPrompt(request, rules string) string {
	return "请为契墨 Qimo 1.0.0 写一份可静态审核的中文规则。只输出 .qm 源码，仅允许单位、枚举、规则。每条规则单独一行，输入组合须全覆盖、无重叠，整数包含负数。不可改动独立约定，若有冲突请说明而不要猜。示例语法如下\n单位 元\n枚举 身份 { 普通，会员 }\n规则 运费（客户：身份，金额：元） → 元 {\n    当 任意，未满 0元 则 0元 因 “退款”\n    当 会员，满 0元 则 0元 因 “会员”\n    当 普通，满 0元 则 8元 因 “基础价”\n}\n区间写作 0元 至 49元，包含两端。按需求自行定义类型和成员。\n需求\n" + request + "\n必须满足的外部约定\n" + rules
}
