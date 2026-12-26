//go:build !linux && !darwin && !windows

package main

import (
	"errors"
	"os"
)

func renameNew(_ *os.Root, _, _ string) error { return errors.ErrUnsupported }
