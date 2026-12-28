package main

import "golang.org/x/sys/unix"

const auditArch = unix.AUDIT_ARCH_AARCH64

// Linux arm64 only has ppoll and epoll_pwait.
var archSyscalls []uint32
