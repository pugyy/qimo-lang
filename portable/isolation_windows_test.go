package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"testing"

	"golang.org/x/sys/windows"
)

func TestWindowsIsolation(t *testing.T) {
	checkProcessPolicy(t, func() error {
		const allocation = windows.MEM_RESERVE | windows.MEM_COMMIT
		size := uintptr(os.Getpagesize())
		page, err := windows.VirtualAlloc(0, size, allocation, windows.PAGE_READWRITE)
		if err != nil {
			return err
		}
		defer windows.VirtualFree(page, 0, windows.MEM_RELEASE)
		var old uint32
		if err = windows.VirtualProtect(page, size, windows.PAGE_READONLY, &old); err != nil {
			return err
		}
		blocked := func(err error) bool {
			return errors.Is(err, windows.ERROR_DYNAMIC_CODE_BLOCKED) || errors.Is(err, windows.ERROR_ACCESS_DENIED)
		}
		if err = windows.VirtualProtect(page, size, windows.PAGE_EXECUTE_READ, &old); !blocked(err) {
			return fmt.Errorf("VirtualProtect 未拒绝执行权限: %v", err)
		}
		fresh, err := windows.VirtualAlloc(0, size, allocation, windows.PAGE_EXECUTE_READ)
		if err == nil {
			windows.VirtualFree(fresh, 0, windows.MEM_RELEASE)
		}
		if !blocked(err) {
			return fmt.Errorf("VirtualAlloc 未拒绝执行权限: %v", err)
		}
		self, err := os.Executable()
		if err != nil {
			return err
		}
		if err := exec.Command(self, "-test.run=^$").Run(); !errors.Is(err, windows.ERROR_CHILD_PROCESS_BLOCKED) {
			return fmt.Errorf("启动子进程未被拒绝: %v", err)
		}
		return nil
	})
}
