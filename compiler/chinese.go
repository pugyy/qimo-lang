package main

import (
	_ "embed"
)

//go:embed pinyin/readings.gz
var readingData string

//go:embed pinyin/LICENSE
var pronunciationLicense string

func builtinChinese(b builtinCall) value {
	if b.t.text == "分词" {
		if len(b.a) == 1 {
			return b.sig("列表[文本]", "文本")
		}
		return b.sig("列表[文本]", "文本", "列表[文本]")
	}
	if b.t.text == "转拼音" {
		b.c.pinyin = true
	}
	return b.sig("文本", "文本")
}
func stringList(x *expr) bool {
	if x == nil || x.kind != "list" {
		return false
	}
	for _, v := range x.args {
		if v.kind != "str" {
			return false
		}
	}
	return true
}
