//go:build (!linux && !darwin && !windows) || (linux && !amd64 && !arm64)

package main

import "errors"

func isolation() string { return "WASI（此目标没有运行隔离，已禁用执行）" }
func isolate() error    { return errors.New(isolation()) }
