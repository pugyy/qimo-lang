//go:build darwin

package main

// macOS does not expose a supported no-CGO sandbox API to this static binary.
// Keep ordinary terminal execution available, while sandbox file-box commands
// refuse to run in sandbox.go instead of silently claiming OS isolation.
func isolation() string { return "WASI（macOS 无内核沙箱，仅终端，无挂载）" }
func isolate() error    { return nil }
