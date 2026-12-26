package main

import (
	"io/fs"
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Explicit no-replace rename, relative to the already opened project. Passing
// a path based on root.Name() to MoveFile would reopen the parent by name.
func renameNew(root *os.Root, from, to string) error {
	if !leaf(from) || !leaf(to) {
		return fs.ErrInvalid
	}
	dir, err := root.Open(".")
	if err != nil {
		return err
	}
	defer dir.Close()
	name, err := windows.NewNTUnicodeString(from)
	if err != nil {
		return err
	}
	dst, err := windows.UTF16FromString(to)
	if err != nil || len(dst) > 256 {
		return fs.ErrInvalid
	}
	attrs := windows.OBJECT_ATTRIBUTES{RootDirectory: windows.Handle(dir.Fd()), ObjectName: name}
	attrs.Length = uint32(unsafe.Sizeof(attrs))
	var obj windows.Handle
	var status windows.IO_STATUS_BLOCK
	err = windows.NtCreateFile(&obj, windows.SYNCHRONIZE|windows.DELETE, &attrs, &status, nil, 0,
		windows.FILE_SHARE_DELETE|windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, windows.FILE_OPEN,
		windows.FILE_OPEN_REPARSE_POINT|windows.FILE_OPEN_FOR_BACKUP_INTENT|windows.FILE_SYNCHRONOUS_IO_NONALERT, 0, 0)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(obj)
	var info struct {
		replace uint32
		parent  windows.Handle
		length  uint32
		text    [256]uint16
	}
	info.parent = attrs.RootDirectory
	info.length = uint32((len(dst) - 1) * 2)
	copy(info.text[:], dst)
	// Keep the ABI padding for short names such as 包.
	size := uint32(unsafe.Sizeof(info))
	return windows.NtSetInformationFile(obj, &status, (*byte)(unsafe.Pointer(&info)), size, windows.FileRenameInformation)
}
