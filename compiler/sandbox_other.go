//go:build !windows

package main

func sandbox([]byte, []string) int { problem("E305 需要 Windows AppContainer"); return 1 }
