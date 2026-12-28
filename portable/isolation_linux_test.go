//go:build linux && (amd64 || arm64)

package main

import (
	"errors"
	"fmt"
	"os"
	"testing"

	"golang.org/x/sys/unix"
)

func TestLinuxPolicy(t *testing.T) {
	checkProcessPolicy(t, func() error {
		if err := checkPathDenials(); err != nil {
			return err
		}
		f, err := os.Open("/dev/null")
		if err == nil {
			f.Close()
		}
		if !denied(err) {
			return fmt.Errorf("访问 /dev/null 未被拒绝: %v", err)
		}
		fd, err := unix.Socket(unix.AF_INET, unix.SOCK_STREAM, 0)
		if err == nil {
			unix.Close(fd)
		}
		if !errors.Is(err, unix.EPERM) {
			return fmt.Errorf("socket 未被 seccomp 拒绝: %v", err)
		}
		const private = unix.MAP_PRIVATE | unix.MAP_ANON
		const rw = unix.PROT_READ | unix.PROT_WRITE
		page, err := unix.Mmap(-1, 0, os.Getpagesize(), rw, private)
		if err != nil {
			return err
		}
		defer unix.Munmap(page)
		if err := unix.Mprotect(page, unix.PROT_READ); err != nil {
			return err
		}
		for _, prot := range []int{unix.PROT_EXEC, unix.PROT_READ | unix.PROT_EXEC, rw | unix.PROT_EXEC} {
			b, err := unix.Mmap(-1, 0, os.Getpagesize(), prot, private)
			if err == nil {
				unix.Munmap(b)
			}
			if !errors.Is(err, unix.EPERM) {
				return fmt.Errorf("mmap prot=%d 未被拒绝: %v", prot, err)
			}
			if err = unix.Mprotect(page, prot); !errors.Is(err, unix.EPERM) {
				return fmt.Errorf("mprotect prot=%d 未被拒绝: %v", prot, err)
			}
		}
		return nil
	})
}
