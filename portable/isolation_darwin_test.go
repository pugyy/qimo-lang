//go:build darwin && cgo

package main

import (
	"fmt"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

func TestDarwinIsolation(t *testing.T) {
	if !strings.Contains(isolation(), "Seatbelt") || !strings.Contains(isolation(), "deprecated") {
		t.Fatalf("隔离级别未明确：%s", isolation())
	}
	checkProcessPolicy(t, func() error {
		if err := checkPathDenials(); err != nil {
			return err
		}
		// Some kernels defer the network check until bind. Port zero on
		// loopback never contacts another process or sends any packets.
		fd, err := unix.Socket(unix.AF_INET, unix.SOCK_STREAM, 0)
		if err == nil {
			defer unix.Close(fd)
			err = unix.Bind(fd, &unix.SockaddrInet4{Addr: [4]byte{127, 0, 0, 1}})
		}
		if !denied(err) {
			return fmt.Errorf("Seatbelt 未拒绝网络绑定: %v", err)
		}
		return nil
	})
}
