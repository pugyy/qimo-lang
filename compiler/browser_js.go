package main

import "syscall/js"

func main() {
	js.Global().Set("qimoLab", js.FuncOf(func(this js.Value, a []js.Value) any { return labJSON(a[0].String()) }))
	select {}
}
