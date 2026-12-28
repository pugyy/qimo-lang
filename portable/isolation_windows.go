package main

import (
	"fmt"
	"unsafe"

	"golang.org/x/sys/windows"
)

func isolation() string {
	return "WASI + Windows ProhibitDynamicCode + NoChildProcessCreation（无宿主挂载，未使用 AppContainer）"
}

// The portable Windows host enforces WASI capabilities and prevents new
// executable pages and child processes. AppContainer is a separate
// feature of the native CLI.
func isolate() error {
	const processDynamicCodePolicy = 2 // PROCESS_MITIGATION_POLICY, winnt.h
	const processChildProcessPolicy = 13
	const prohibitDynamicCode = 1
	const allowThreadOptOut = 2
	const allowRemoteDowngrade = 4
	const noChildProcessCreation = 1
	const allowSecureProcessCreation = 4
	kernel := windows.NewLazySystemDLL("kernel32.dll")
	set := kernel.NewProc("SetProcessMitigationPolicy")
	get := kernel.NewProc("GetProcessMitigationPolicy")
	if err := set.Find(); err != nil {
		return err
	}
	if err := get.Find(); err != nil {
		return err
	}
	enforce := func(policy uintptr, require, forbid uint32) error {
		flags := require
		if ok, _, err := set.Call(policy, uintptr(unsafe.Pointer(&flags)), unsafe.Sizeof(flags)); ok == 0 {
			return fmt.Errorf("SetProcessMitigationPolicy(%d): %w", policy, err)
		}
		var active uint32
		if ok, _, err := get.Call(uintptr(windows.CurrentProcess()), policy, uintptr(unsafe.Pointer(&active)), unsafe.Sizeof(active)); ok == 0 {
			return fmt.Errorf("GetProcessMitigationPolicy(%d): %w", policy, err)
		}
		if active&(require|forbid) != require {
			return fmt.Errorf("Windows 进程限制 %d 未生效", policy)
		}
		return nil
	}
	if err := enforce(processDynamicCodePolicy, prohibitDynamicCode, allowThreadOptOut|allowRemoteDowngrade); err != nil {
		return err
	}
	return enforce(processChildProcessPolicy, noChildProcessCreation, allowSecureProcessCreation)
}
