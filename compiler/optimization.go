package main

import "strings"

func freshValue(x *expr) bool {
	if x.kind == "list" {
		return true
	}
	return x.kind == "call" && strings.Contains(" 字典 更新 范围 排序 筛选 映射 分行 分割 键集 可做 分词 ", " "+x.t.text+" ")
}
