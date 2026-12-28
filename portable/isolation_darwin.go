//go:build darwin && cgo

package main

/*
#include <dlfcn.h>
#include <stddef.h>
#include <stdint.h>

// sandbox_init(3) is deprecated. Resolve both symbols in the system
// library so a future OS removal is an explicit refusal, not a fallback.
// The fixed policy never interpolates a path or any input from the guest.
static int qimo_apply_seatbelt(void) {
	void *system = dlopen("/usr/lib/libSystem.B.dylib", RTLD_LOCAL | RTLD_LAZY);
	if (!system) return -1;
	int (*apply)(const char *, uint64_t, char **) = dlsym(system, "sandbox_init");
	void (*release)(char *) = dlsym(system, "sandbox_free_error");
	if (!apply || !release) {
		dlclose(system);
		return -1;
	}
	const char policy[] =
		"(version 1)\n"
		"(deny default)\n"
		"(allow signal (target self))\n";
	char *message = NULL;
	int result = apply(policy, 0, &message);
	if (message) release(message);
	dlclose(system);
	return result == 0 ? 0 : -2;
}
*/
import "C"

import (
	"errors"
	"os"
	"syscall"
)

func isolation() string { return "WASI + macOS Seatbelt (sandbox_init, deprecated)" }

func isolate() error {
	switch C.qimo_apply_seatbelt() {
	case -1:
		return errors.New("macOS 已弃用的 sandbox_init 接口不可用")
	case 0:
	default:
		return errors.New("macOS Seatbelt 拒绝安装隔离策略")
	}
	// Require a real kernel denial before any guest code can run. Merely
	// succeeding at profile compilation, or ENOENT, is not enough.
	f, err := os.Open("/usr/bin/true")
	if err == nil {
		f.Close()
	}
	if !errors.Is(err, syscall.EPERM) && !errors.Is(err, syscall.EACCES) {
		return errors.New("macOS Seatbelt 未通过文件访问拒绝检查")
	}
	return nil
}
