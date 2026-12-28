//go:build darwin && !cgo

package main

import "errors"

func isolation() string { return "WASI（macOS Seatbelt 需要 CGO_ENABLED=1，已禁用执行）" }
func isolate() error    { return errors.New(isolation()) }
