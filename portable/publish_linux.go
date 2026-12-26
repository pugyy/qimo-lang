package main

import (
	"golang.org/x/sys/unix"
	"io/fs"
	"os"
)

func renameNew(root *os.Root, from, to string) error {
	if !leaf(from) || !leaf(to) {
		return fs.ErrInvalid
	}
	dir, err := root.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	fd := int(dir.Fd())
	return unix.Renameat2(fd, from, fd, to, unix.RENAME_NOREPLACE)
}
