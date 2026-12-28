package main

import (
	"errors"
	"fmt"
	"unsafe"

	"golang.org/x/sys/windows"
)

func isolation() string {
	return "WASI + Windows ProhibitDynamicCode（无宿主挂载，未使用 AppContainer）"
}

// The portable Windows host enforces WASI capabilities and prevents new
// executable pages. AppContainer is a separate feature of the native CLI.
func isolate() error {
	const processDynamicCodePolicy = 2 // PROCESS_MITIGATION_POLICY, winnt.h
	const prohibitDynamicCode = 1
	const allowThreadOptOut = 2
	const allowRemoteDowngrade = 4
	kernel := windows.NewLazySystemDLL("kernel32.dll")
	set := kernel.NewProc("SetProcessMitigationPolicy")
	get := kernel.NewProc("GetProcessMitigationPolicy")
	if err := set.Find(); err != nil {
		return err
	}
	if err := get.Find(); err != nil {
		return err
	}
	flags := uint32(prohibitDynamicCode)
	if ok, _, err := set.Call(processDynamicCodePolicy, uintptr(unsafe.Pointer(&flags)), unsafe.Sizeof(flags)); ok == 0 {
		return fmt.Errorf("SetProcessMitigationPolicy: %w", err)
	}
	var active uint32
	if ok, _, err := get.Call(uintptr(windows.CurrentProcess()), processDynamicCodePolicy, uintptr(unsafe.Pointer(&active)), unsafe.Sizeof(active)); ok == 0 {
		return fmt.Errorf("GetProcessMitigationPolicy: %w", err)
	}
	if active&(prohibitDynamicCode|allowThreadOptOut|allowRemoteDowngrade) != prohibitDynamicCode {
		return errors.New("Windows 进程动态代码限制未生效")
	}
	return nil
}
