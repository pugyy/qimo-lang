//go:build darwin

package main

import "testing"

func TestDarwinIsolationIsExplicit(t *testing.T) {
	if isolation() != "WASI（macOS 无内核沙箱，仅终端，无挂载）" {
		t.Fatalf("隔离级别未明确：%s", isolation())
	}
}
