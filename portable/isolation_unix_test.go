//go:build (darwin && cgo) || (linux && (amd64 || arm64))

package main

import (
	"errors"
	"fmt"
	"os"

	"golang.org/x/sys/unix"
)

func denied(err error) bool {
	return errors.Is(err, unix.EPERM) || errors.Is(err, unix.EACCES)
}

func checkPathDenials() error {
	for _, flags := range []int{os.O_RDONLY, os.O_WRONLY} {
		f, err := os.OpenFile("fixture", flags, 0)
		if err == nil {
			f.Close()
		}
		if !denied(err) {
			return fmt.Errorf("宿主文件访问未被拒绝，flags=%d: %v", flags, err)
		}
	}
	return nil
}
