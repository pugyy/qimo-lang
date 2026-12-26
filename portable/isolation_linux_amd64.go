//go:build linux && amd64

package main

import (
	"fmt"
	"runtime"
	"unsafe"

	"golang.org/x/sys/unix"
)

func isolation() string { return "WASI + Landlock + seccomp (linux/amd64)" }

// The guest has no preopened paths or inherited environment. Apply Landlock to the
// pinned execution thread and a deny-by-default seccomp policy to the entire process.
// There is no fallback if either policy cannot be installed.
func isolate() error {
	runtime.LockOSThread()
	abi, _, err := unix.Syscall(unix.SYS_LANDLOCK_CREATE_RULESET, 0, 0, unix.LANDLOCK_CREATE_RULESET_VERSION)
	if err != 0 {
		return fmt.Errorf("Landlock ABI: %w", err)
	}
	if abi < 3 {
		return fmt.Errorf("需要 Landlock ABI 3 以上，当前为 %d", abi)
	}
	if e := unix.Prctl(unix.PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0); e != nil {
		return fmt.Errorf("no_new_privs: %w", e)
	}
	// Version 3 introduced TRUNCATE. With no rules, all handled rights are denied.
	rights := uint64(unix.LANDLOCK_ACCESS_FS_EXECUTE | unix.LANDLOCK_ACCESS_FS_WRITE_FILE | unix.LANDLOCK_ACCESS_FS_READ_FILE |
		unix.LANDLOCK_ACCESS_FS_READ_DIR | unix.LANDLOCK_ACCESS_FS_REMOVE_DIR | unix.LANDLOCK_ACCESS_FS_REMOVE_FILE |
		unix.LANDLOCK_ACCESS_FS_MAKE_CHAR | unix.LANDLOCK_ACCESS_FS_MAKE_DIR | unix.LANDLOCK_ACCESS_FS_MAKE_REG |
		unix.LANDLOCK_ACCESS_FS_MAKE_SOCK | unix.LANDLOCK_ACCESS_FS_MAKE_FIFO | unix.LANDLOCK_ACCESS_FS_MAKE_BLOCK |
		unix.LANDLOCK_ACCESS_FS_MAKE_SYM | unix.LANDLOCK_ACCESS_FS_REFER | unix.LANDLOCK_ACCESS_FS_TRUNCATE)
	if abi >= 5 {
		rights |= unix.LANDLOCK_ACCESS_FS_IOCTL_DEV
	}
	fd, _, err := unix.Syscall(unix.SYS_LANDLOCK_CREATE_RULESET, uintptr(unsafe.Pointer(&rights)), unsafe.Sizeof(rights), 0)
	if err != 0 {
		return fmt.Errorf("Landlock ruleset: %w", err)
	}
	_, _, err = unix.Syscall(unix.SYS_LANDLOCK_RESTRICT_SELF, fd, 0, 0)
	unix.Close(int(fd))
	if err != 0 {
		return fmt.Errorf("Landlock restrict: %w", err)
	}

	const deny = unix.SECCOMP_RET_ERRNO | uint32(unix.EPERM)
	stmt := func(op uint16, k uint32) unix.SockFilter { return unix.SockFilter{Code: op, K: k} }
	jump := func(op uint16, k uint32, t, f uint8) unix.SockFilter {
		return unix.SockFilter{Code: op, K: k, Jt: t, Jf: f}
	}
	const load = unix.BPF_LD | unix.BPF_W | unix.BPF_ABS
	const eq = unix.BPF_JMP | unix.BPF_JEQ | unix.BPF_K
	const ret = unix.BPF_RET | unix.BPF_K
	allow := stmt(ret, unix.SECCOMP_RET_ALLOW)
	filter := []unix.SockFilter{
		stmt(load, 4), jump(eq, unix.AUDIT_ARCH_X86_64, 1, 0), stmt(ret, unix.SECCOMP_RET_KILL_PROCESS),
		stmt(load, 0),
		// The Go scheduler can add threads but the process cannot fork or exec.
		jump(eq, unix.SYS_CLONE, 0, 4), stmt(load, 16),
		jump(unix.BPF_JMP|unix.BPF_JSET|unix.BPF_K, unix.CLONE_THREAD, 0, 1), allow, stmt(ret, deny),
	}
	// Memory management, scheduling, signals, shutdown and standard streams only.
	for _, num := range []uint32{
		unix.SYS_READ, unix.SYS_WRITE, unix.SYS_READV, unix.SYS_WRITEV, unix.SYS_CLOSE,
		unix.SYS_FSTAT, unix.SYS_FCNTL, unix.SYS_LSEEK, unix.SYS_POLL, unix.SYS_PPOLL,
		unix.SYS_EPOLL_WAIT, unix.SYS_EPOLL_PWAIT, unix.SYS_EPOLL_CTL, unix.SYS_EPOLL_CREATE1, unix.SYS_EVENTFD2,
		unix.SYS_BRK, unix.SYS_MMAP, unix.SYS_MUNMAP, unix.SYS_MADVISE, unix.SYS_MPROTECT, unix.SYS_MREMAP,
		unix.SYS_FUTEX, unix.SYS_RT_SIGACTION, unix.SYS_RT_SIGRETURN, unix.SYS_RT_SIGPROCMASK,
		unix.SYS_SIGALTSTACK, unix.SYS_SCHED_YIELD, unix.SYS_SCHED_GETAFFINITY,
		unix.SYS_CLOCK_GETTIME, unix.SYS_GETTIMEOFDAY, unix.SYS_NANOSLEEP, unix.SYS_CLOCK_NANOSLEEP,
		unix.SYS_TGKILL, unix.SYS_GETPID, unix.SYS_GETTID, unix.SYS_GETRANDOM, unix.SYS_ARCH_PRCTL,
		unix.SYS_SET_ROBUST_LIST, unix.SYS_SET_TID_ADDRESS, unix.SYS_RSEQ, unix.SYS_RESTART_SYSCALL,
		unix.SYS_EXIT, unix.SYS_EXIT_GROUP,
	} {
		filter = append(filter, jump(eq, num, 0, 1), allow)
	}
	filter = append(filter, stmt(ret, deny))
	prog := unix.SockFprog{Len: uint16(len(filter)), Filter: &filter[0]}
	result, _, err := unix.Syscall(unix.SYS_SECCOMP, unix.SECCOMP_SET_MODE_FILTER, unix.SECCOMP_FILTER_FLAG_TSYNC, uintptr(unsafe.Pointer(&prog)))
	runtime.KeepAlive(filter)
	if err != 0 {
		return fmt.Errorf("seccomp: %w", err)
	}
	if result != 0 {
		return fmt.Errorf("seccomp 未同步线程 %d", result)
	}
	return nil
}
