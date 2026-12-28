//go:build linux && (amd64 || arm64)

package main

import (
	"fmt"
	"runtime"
	"unsafe"

	"golang.org/x/sys/unix"
)

func isolation() string {
	return "WASI + Landlock + seccomp TSYNC (linux/" + runtime.GOARCH + ", no PROT_EXEC)"
}

// seccomp TSYNC is the process-wide boundary, including any threads Go
// created before this call. On Landlock ABI 3..7 only the pinned thread
// and its descendants also get the Landlock rules. Never resume guest
// execution if either policy failed (including a partial TSYNC failure).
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
	// Only send fields supported by the running kernel.
	rules := struct{ fs, net uint64 }{fs: rights}
	size := unsafe.Sizeof(rules.fs)
	if abi >= 4 {
		rules.net = unix.LANDLOCK_ACCESS_NET_BIND_TCP | unix.LANDLOCK_ACCESS_NET_CONNECT_TCP
		size = unsafe.Sizeof(rules)
	}
	fd, _, err := unix.Syscall(unix.SYS_LANDLOCK_CREATE_RULESET, uintptr(unsafe.Pointer(&rules)), size, 0)
	if err != 0 {
		return fmt.Errorf("Landlock ruleset: %w", err)
	}
	var flags uintptr
	if abi >= 8 {
		flags = unix.LANDLOCK_RESTRICT_SELF_TSYNC
	}
	_, _, err = unix.Syscall(unix.SYS_LANDLOCK_RESTRICT_SELF, fd, flags, 0)
	unix.Close(int(fd))
	if err != 0 {
		return fmt.Errorf("Landlock restrict: %w", err)
	}

	filter := syscallFilter(uint32(unix.Getpid()))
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

func syscallFilter(pid uint32) []unix.SockFilter {
	const deny = unix.SECCOMP_RET_ERRNO | uint32(unix.EPERM)
	stmt := func(op uint16, k uint32) unix.SockFilter { return unix.SockFilter{Code: op, K: k} }
	jump := func(op uint16, k uint32, t, f uint8) unix.SockFilter {
		return unix.SockFilter{Code: op, K: k, Jt: t, Jf: f}
	}
	const load = unix.BPF_LD | unix.BPF_W | unix.BPF_ABS
	const eq = unix.BPF_JMP | unix.BPF_JEQ | unix.BPF_K
	const has = unix.BPF_JMP | unix.BPF_JSET | unix.BPF_K
	const ret = unix.BPF_RET | unix.BPF_K
	allow := stmt(ret, unix.SECCOMP_RET_ALLOW)
	reject := stmt(ret, deny)
	// seccomp_data has nr, arch, ip, then six 64-bit arguments.
	// Both supported ABIs store the low word at the lower address.
	const arg0 = 16
	const prot = arg0 + 2*8
	filter := []unix.SockFilter{
		stmt(load, 4), jump(eq, auditArch, 1, 0), stmt(ret, unix.SECCOMP_RET_KILL_PROCESS),
		stmt(load, 0),
		// Go may add threads and send signals within this process.
		jump(eq, unix.SYS_CLONE, 0, 4), stmt(load, arg0),
		jump(has, unix.CLONE_THREAD, 0, 1), allow, reject,
		jump(eq, unix.SYS_TGKILL, 0, 4), stmt(load, arg0),
		jump(eq, pid, 0, 1), allow, reject,
		// No new executable mappings or upgrades. pkey_mprotect and
		// other unlisted syscalls fall through to the final rejection.
		jump(eq, unix.SYS_MMAP, 1, 0),
		jump(eq, unix.SYS_MPROTECT, 0, 4),
		stmt(load, prot), jump(has, unix.PROT_EXEC, 0, 1), reject, allow,
	}
	// Memory management, scheduling, signals, shutdown and standard streams only.
	allowed := []uint32{
		unix.SYS_READ, unix.SYS_WRITE, unix.SYS_READV, unix.SYS_WRITEV, unix.SYS_CLOSE,
		unix.SYS_FSTAT, unix.SYS_FCNTL, unix.SYS_LSEEK, unix.SYS_PPOLL,
		unix.SYS_EPOLL_PWAIT, unix.SYS_EPOLL_CTL, unix.SYS_EPOLL_CREATE1, unix.SYS_EVENTFD2,
		unix.SYS_BRK, unix.SYS_MUNMAP, unix.SYS_MADVISE,
		unix.SYS_FUTEX, unix.SYS_RT_SIGACTION, unix.SYS_RT_SIGRETURN, unix.SYS_RT_SIGPROCMASK,
		unix.SYS_SIGALTSTACK, unix.SYS_SCHED_YIELD, unix.SYS_SCHED_GETAFFINITY,
		unix.SYS_CLOCK_GETTIME, unix.SYS_GETTIMEOFDAY, unix.SYS_NANOSLEEP, unix.SYS_CLOCK_NANOSLEEP,
		unix.SYS_GETPID, unix.SYS_GETTID, unix.SYS_GETRANDOM,
		unix.SYS_SET_ROBUST_LIST, unix.SYS_SET_TID_ADDRESS, unix.SYS_RSEQ, unix.SYS_RESTART_SYSCALL,
		unix.SYS_EXIT, unix.SYS_EXIT_GROUP,
	}
	for _, num := range append(allowed, archSyscalls...) {
		filter = append(filter, jump(eq, num, 0, 1), allow)
	}
	return append(filter, reject)
}
