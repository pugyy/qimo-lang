package main

import (
	"fmt"
	"maps"
	"os"
	"slices"
	"strings"
)

type surface struct {
	Format   int
	Language string
	Exports  map[string]string
}

func describeExpr(x *expr) string {
	var a []string
	for _, arg := range x.args {
		a = append(a, describeExpr(arg))
	}
	return fmt.Sprintf("%s:%q(%s)", x.kind, x.t.text, strings.Join(a, ","))
}
func publicSurface(tree []*stmt) surface {
	result := surface{1, version, map[string]string{}}
	effects := map[string]string{}
	if len(tree) != 0 {
		for _, line := range strings.Split(tree[0].access, "\n") {
			if strings.HasPrefix(line, "操作 ") {
				name, tail, _ := strings.Cut(line[len("操作 "):], "  ")
				effects[name], _, _ = strings.Cut(tail, "  ")
			}
		}
	}
	for _, s := range tree {
		if s.private {
			continue
		}
		switch s.kind {
		case "函数", "操作", "结构", "枚举", "单位", "判表", "流程":
		default:
			continue
		}
		var parts []string
		for _, v := range s.vars {
			parts = append(parts, "["+v.text+"]")
		}
		for _, p := range s.params {
			parts = append(parts, p.id.text+" "+p.typ)
		}
		parts = append(parts, "-> "+s.typ)
		for _, e := range s.pre {
			parts = append(parts, "要求 "+describeExpr(e))
		}
		for _, e := range s.post {
			parts = append(parts, "保证 "+describeExpr(e))
		}
		if s.kind == "操作" {
			parts = append(parts, "需要 "+effects[s.id.text])
		}
		parts = append(parts, s.variants...)
		if s.flow != nil {
			parts = append(parts, string(encodeJSON(s.flow)))
		}
		result.Exports[s.kind+" "+s.id.text] = strings.Join(parts, " | ")
	}
	return result
}
func compatibility(a []string, file string) {
	if len(a) != 3 {
		problem("接口快照 / 兼容 项目 接口.json")
	}
	tree, _ := load(file)
	generate(tree, false)
	now := publicSurface(tree)
	if a[0] == "接口快照" {
		writeNew(a[2], encodeJSON(now))
		fmt.Println("记录公开声明", len(now.Exports))
		return
	}
	b, e := os.ReadFile(a[2])
	mustOK(e)
	var old surface
	strictJSON(b, &old)
	if old.Format != 1 || old.Exports == nil || sem(old.Language)[0] != sem(version)[0] {
		problem("不支持该接口版本 [E501]")
	}
	bad := 0
	for _, n := range slices.Sorted(maps.Keys(old.Exports)) {
		sig, ok := now.Exports[n]
		if !ok || sig != old.Exports[n] {
			bad++
			fmt.Println("接口变化", n, "\n  原有", old.Exports[n], "\n  当前", sig)
		}
	}
	if bad != 0 {
		problem("发现 %d 处接口变化 [E501]", bad)
	}
	fmt.Println("公开声明兼容", len(old.Exports))
}
