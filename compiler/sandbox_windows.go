package main

import (
	"crypto/rand"
	"encoding/binary"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"unsafe"
)

type startupEx struct {
	syscall.StartupInfo
	attrs *byte
}
type caps struct {
	sid             *syscall.SID
	list            uintptr
	count, reserved uint32
}
type jobInfo struct {
	processTime, jobTime        int64
	flags                       uint32
	min, max                    uintptr
	active                      uint32
	affinity                    uintptr
	priority, scheduling        uint32
	io                          [6]uint64
	process, job, peak, peakJob uintptr
}

func ptr[T any](v *T) uintptr { return uintptr(unsafe.Pointer(v)) }
func wide(s string) *uint16   { p, e := syscall.UTF16PtrFromString(s); mustOK(e); return p }
func sandbox(src []byte, args []string) int {
	mask := int(binary.LittleEndian.Uint32(src[5:]))
	if src[0] != 0 || mask & ^(1|4|64|128) != 0 {
		problem("E305 沙箱仅允许文件、数据库、时钟和终端，所需 %s", names(mask))
	}
	tmp, e := os.MkdirTemp("", "qimo-box-")
	mustOK(e)
	defer os.RemoveAll(tmp)
	exe := filepath.Join(tmp, "app.exe")
	compileNative(tmp, exe, src)
	wd := filepath.Join(tmp, "work")
	mustOK(os.Mkdir(wd, 0700))
	var r [12]byte
	rand.Read(r[:])
	name := wide(fmt.Sprintf("Qimo.Box.%x", r))
	sys := filepath.Join(os.Getenv("SystemRoot"), "System32")
	user := syscall.NewLazyDLL(filepath.Join(sys, "userenv.dll"))
	k := syscall.NewLazyDLL("kernel32.dll")
	var pins runtime.Pinner
	defer pins.Unpin()
	pins.Pin(name)
	var cap caps
	pins.Pin(&cap)
	hr, _, _ := user.NewProc("CreateAppContainerProfile").Call(ptr(name), ptr(name), ptr(name), 0, 0, ptr(&cap.sid))
	if hr != 0 {
		problem("E305 AppContainer 创建失败 0x%x", hr)
	}
	defer func() {
		v, _, _ := user.NewProc("DeleteAppContainerProfile").Call(ptr(name))
		if v != 0 {
			fmt.Fprintf(os.Stderr, "清理 AppContainer 失败 0x%x\n", v)
		}
	}()
	defer syscall.NewLazyDLL("advapi32.dll").NewProc("FreeSid").Call(ptr(cap.sid))
	sid, e := cap.sid.String()
	mustOK(e)
	grant := func(path, perm string) {
		cmd := exec.Command(filepath.Join(sys, "icacls.exe"), path, "/grant", "*"+sid+":"+perm)
		cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
		if b, err := cmd.CombinedOutput(); err != nil {
			problem("E305 临时目录授权失败 %s %s", err, b)
		}
	}
	grant(tmp, "(RX)")
	grant(exe, "(RX)")
	grant(wd, "(OI)(CI)(M)")
	// Grant access only to disposable copies. No ACL on a source is changed.
	remaining := int64(16 << 20)
	for len(args) > 0 && args[0] == "--带入" {
		if len(args) < 2 {
			problem("E305 --带入 需要普通文件")
		}
		input := args[1]
		args = args[2:]
		base := filepath.Base(input)
		info, err := os.Lstat(input)
		if err != nil || !info.Mode().IsRegular() || !filepath.IsLocal(base) || strings.Contains(base, ":") || strings.TrimRight(base, " .") != base || info.Size() > remaining {
			problem("E305 仅可带入总计不超过 16 MiB 的普通文件")
		}
		f, err := os.Open(input)
		mustOK(err)
		data, err := io.ReadAll(io.LimitReader(f, remaining+1))
		f.Close()
		mustOK(err)
		remaining -= int64(len(data))
		if remaining < 0 {
			problem("E305 带入文件过大")
		}
		writeNew(filepath.Join(wd, base), data)
	}
	if len(args) > 0 && args[0] == "--" {
		args = args[1:]
	}
	call := func(fn string, a ...uintptr) uintptr {
		v, _, err := k.NewProc(fn).Call(a...)
		if v == 0 {
			problem("%s 失败 %s [E305]", fn, err)
		}
		return v
	}
	job := syscall.Handle(call("CreateJobObjectW", 0, 0))
	pins.Pin(&job)
	defer syscall.CloseHandle(job)
	j := jobInfo{flags: 0x2000 | 8 | 0x100 | 2, active: 1, process: 256 << 20, processTime: 10 * 10000000}
	pins.Pin(&j)
	call("SetInformationJobObject", uintptr(job), 9, ptr(&j), unsafe.Sizeof(j))
	var n uintptr
	pins.Pin(&n)
	k.NewProc("InitializeProcThreadAttributeList").Call(0, 3, 0, ptr(&n))
	if n == 0 {
		problem("E305 无法建立进程属性")
	}
	buf := make([]byte, n)
	pins.Pin(&buf[0])
	at := ptr(&buf[0])
	call("InitializeProcThreadAttributeList", at, 3, 0, ptr(&n))
	defer k.NewProc("DeleteProcThreadAttributeList").Call(at)
	input, w, e := os.Pipe()
	mustOK(e)
	w.Close()
	defer input.Close()
	output, pipe, e := os.Pipe()
	mustOK(e)
	defer output.Close()
	defer pipe.Close()
	h := [2]syscall.Handle{syscall.Handle(input.Fd()), syscall.Handle(pipe.Fd())}
	pins.Pin(&h)
	for _, v := range h {
		mustOK(syscall.SetHandleInformation(v, 1, 1))
	}
	call("UpdateProcThreadAttribute", at, 0, 0x20009, ptr(&cap), unsafe.Sizeof(cap), 0, 0)
	call("UpdateProcThreadAttribute", at, 0, 0x2000D, ptr(&job), unsafe.Sizeof(job), 0, 0)
	call("UpdateProcThreadAttribute", at, 0, 0x20002, ptr(&h), unsafe.Sizeof(h), 0, 0)
	si := startupEx{attrs: &buf[0]}
	si.Cb = uint32(unsafe.Sizeof(si))
	si.Flags = 0x100
	si.StdInput = h[0]
	si.StdOutput = h[1]
	si.StdErr = h[1]
	line := syscall.EscapeArg(exe)
	for _, arg := range args {
		line += " " + syscall.EscapeArg(arg)
	}
	var pi syscall.ProcessInformation
	env := []uint16{}
	for _, s := range []string{"APPDATA=" + os.Getenv("APPDATA"), "LOCALAPPDATA=" + os.Getenv("LOCALAPPDATA"), "QIMO_ALLOW=" + names(mask), "SystemRoot=" + os.Getenv("SystemRoot"), "TEMP=" + wd, "TMP=" + wd, "USERPROFILE=" + os.Getenv("USERPROFILE"), "WINDIR=" + os.Getenv("SystemRoot")} {
		env = append(env, syscall.StringToUTF16(s)...)
	}
	env = append(env, 0)
	if a, ok := os.LookupEnv("QIMO_ALLOW"); ok {
		for i, v := range capability {
			if mask&(1<<i) != 0 && !strings.Contains("、"+strings.NewReplacer(",", "、", "，", "、").Replace(a)+"、", "、"+v+"、") {
				problem("E305 未获授权 %s", v)
			}
		}
	}
	e = syscall.CreateProcess(wide(exe), wide(line), nil, nil, true, 0x08080404, &env[0], wide(wd), &si.StartupInfo, &pi)
	runtime.KeepAlive(cap)
	runtime.KeepAlive(h)
	runtime.KeepAlive(buf)
	runtime.KeepAlive(job)
	if e != nil {
		problem("E305 无法启动隔离进程 %s", e)
	}
	defer syscall.CloseHandle(pi.Thread)
	defer syscall.CloseHandle(pi.Process)
	pipe.Close()
	var token syscall.Token
	mustOK(syscall.OpenProcessToken(pi.Process, syscall.TOKEN_QUERY, &token))
	defer token.Close()
	var isContainer, nbytes uint32
	mustOK(syscall.GetTokenInformation(token, 29, (*byte)(unsafe.Pointer(&isContainer)), 4, &nbytes))
	if isContainer != 1 {
		problem("隔离令牌验证失败 [E305]")
	}
	if rc, _, _ := k.NewProc("ResumeThread").Call(uintptr(pi.Thread)); uint32(rc) != 1 {
		problem("无法恢复隔离进程 [E305]")
	}
	done := make(chan []byte, 1)
	go func() { b, _ := io.ReadAll(io.LimitReader(output, 4<<20+1)); done <- b }()
	status, e := syscall.WaitForSingleObject(pi.Process, 15000)
	mustOK(e)
	if status != 0 {
		syscall.TerminateProcess(pi.Process, 1)
		syscall.WaitForSingleObject(pi.Process, 2000)
		problem("沙箱超时 [E305]")
	}
	b := <-done
	if len(b) > 4<<20 {
		problem("E305 输出过多")
	}
	os.Stdout.Write(b)
	var code uint32
	mustOK(syscall.GetExitCodeProcess(pi.Process, &code))
	if code != 0 {
		fmt.Fprintf(os.Stderr, "沙箱进程退出 0x%x\n", code)
		return 1
	}
	return 0
}
