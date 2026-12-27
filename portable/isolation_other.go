//go:build (!linux && !darwin) || (linux && !amd64)

package main

func isolation() string { return "WASI（仅终端，无挂载）" }
func isolate() error    { return nil }
