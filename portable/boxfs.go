package main

import (
	"bytes"
	"context"
	"fmt"
	"math"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/tetratelabs/wazero/api"
)

// Local names are a small, flat namespace. No operation in this file opens
// a host path. Imported files are copies and every stream is private to one run.
const (
	boxInput     = 16 << 20
	boxBudget    = 32 << 20
	boxFileLimit = 16 << 20
	boxNames     = 256
	boxHandles   = 256
)

type boxStream struct {
	name   string
	write  bool
	pos    int
	staged []byte
}
type fileBox struct {
	files   map[string][]byte
	streams map[int64]*boxStream
	next    int64
	used    int
}

func boxLeaf(s string) bool {
	if len(s) == 0 || len(s) > 228 || !utf8.ValidString(s) || s == "." || s == ".." || strings.ContainsAny(s, "\\/:*?\"<>|") ||
		strings.Trim(s, " ") != s || strings.HasSuffix(s, ".") || strings.IndexFunc(s, func(r rune) bool { return unicode.IsControl(r) || unicode.In(r, unicode.Cf) }) >= 0 {
		return false
	}
	stem, _, _ := strings.Cut(s, ".")
	stem = strings.ToUpper(strings.TrimRight(stem, " "))
	switch stem {
	case "CON", "NUL", "AUX", "PRN", "CONIN$", "CONOUT$":
		return false
	}
	if strings.HasPrefix(stem, "LPT") || strings.HasPrefix(stem, "COM") {
		n := []rune(stem[3:])
		if len(n) == 1 && strings.ContainsRune("0123456789¹²³", n[0]) {
			return false
		}
	}
	return true
}

func newFileBox(initial map[string][]byte) (*fileBox, error) {
	if len(initial) > 64 {
		return nil, fmt.Errorf("一次最多带入 64 份文件 [E305]")
	}
	f := &fileBox{files: make(map[string][]byte), streams: make(map[int64]*boxStream)}
	for name, data := range initial {
		if !boxLeaf(name) || f.collides(name) || f.used+len(data) > boxInput {
			return nil, fmt.Errorf("带入文件名冲突、无效或总量超过 16 MiB [E305]")
		}
		f.files[name] = bytes.Clone(data)
		f.used += len(data)
	}
	return f, nil
}
func (f *fileBox) collides(name string) bool {
	for n := range f.files {
		if strings.EqualFold(n, name) {
			return true
		}
	}
	for _, s := range f.streams {
		if s.write && strings.EqualFold(name, s.name) {
			return true
		}
	}
	return false
}
func (f *fileBox) busy(name string) bool {
	for _, s := range f.streams {
		if strings.EqualFold(s.name, name) {
			return true
		}
	}
	return false
}
func (f *fileBox) room() bool {
	n := len(f.files)
	for _, s := range f.streams {
		if s.write {
			n++
		}
	}
	return n < boxNames
}

// exchange is bound only inside the private file sandbox. No slice into guest
// memory survives a call. Check full-width arguments before narrowing to wasm32.
func (f *fileBox) exchange(ctx context.Context, m api.Module, k, p, n, b, z, id int64) int64 {
	if ctx.Err() != nil {
		return -1
	}
	return f.transfer(m.Memory(), k, p, n, b, z, id)
}

type memoryWindow interface {
	Read(uint32, uint32) ([]byte, bool)
}

func (f *fileBox) transfer(mem memoryWindow, k, p, n, b, z, id int64) int64 {
	if k == 0 {
		return 1
	}
	if k >= 300 && k <= 302 {
		return sealExchange(mem, k, p, n, b, z, id)
	}
	// An oversized chunk is a failed write. Do not allow committing a prefix.
	if k == 211 && z > boxFileLimit {
		f.stream(213, nil, 0, id)
		return -1
	}
	if k < 0 || p < 0 || n < 0 || n > 230 || b < 0 || z < 0 || z > boxFileLimit || p > math.MaxUint32-n || b > math.MaxUint32-z {
		return -1
	}
	var data []byte
	if z > 0 && k != 208 {
		var ok bool
		data, ok = mem.Read(uint32(b), uint32(z))
		if !ok {
			return -1
		}
	}
	if k >= 206 && k <= 213 && k != 210 {
		return f.stream(k, data, z, id)
	}
	buf, ok := mem.Read(uint32(p), uint32(n))
	if !ok {
		return -1
	}
	name := string(buf)
	if name == "." || name == "./" || name == ".\\" {
		switch k {
		case 1:
			return -2
		case 5:
			names := make([]string, 0, len(f.files))
			for key := range f.files {
				names = append(names, key)
			}
			slices.Sort(names)
			list := strings.Join(names, "\n")
			if len(data) > 0 {
				if len(data) != len(list) {
					return -1
				}
				copy(data, list)
			}
			return int64(len(list))
		}
	}
	if strings.HasPrefix(name, "./") || strings.HasPrefix(name, ".\\") {
		name = name[2:]
	}
	if !boxLeaf(name) {
		return -1
	}
	old, present := f.files[name]
	switch k {
	case 1:
		if present {
			return int64(len(old))
		}
	case 2:
		if present && len(data) == len(old) {
			copy(data, old)
			return int64(len(old))
		}
	case 3, 4:
		if present && (k == 3 || f.busy(name)) || !present && (!f.room() || f.collides(name)) || f.used+len(data)-len(old) > boxBudget {
			return -1
		}
		f.files[name] = bytes.Clone(data)
		f.used += len(data) - len(old)
		return 1
	case 6:
		if len(data) > 228 {
			return -1
		}
		dest := string(data)
		if present && !f.busy(name) && boxLeaf(dest) && !f.collides(dest) {
			f.files[dest] = old
			delete(f.files, name)
			return 1
		}
	case 205, 210:
		if len(f.streams) >= boxHandles || f.next == math.MaxInt64 || k == 205 && !present || k == 210 && (!f.room() || f.collides(name)) {
			return -1
		}
		f.next++
		f.streams[f.next] = &boxStream{name: name, write: k == 210}
		return f.next
	}
	return -1
}

func (f *fileBox) stream(k int64, data []byte, z, id int64) int64 {
	s := f.streams[id]
	if s == nil || s.write != (k >= 211) {
		return -1
	}
	switch k {
	case 206:
		if len(data) == 0 {
			return -1
		}
		n := copy(data, f.files[s.name][s.pos:])
		s.pos += n
		return int64(n)
	case 207:
		return int64(len(f.files[s.name]))
	case 208:
		if z > int64(len(f.files[s.name])) {
			return -1
		}
		s.pos = int(z)
		return 1
	case 209:
		delete(f.streams, id)
		return 1
	case 211:
		if len(s.staged)+len(data) > boxFileLimit || f.used+len(data) > boxBudget {
			f.used -= len(s.staged)
			delete(f.streams, id)
			return -1
		}
		s.staged = append(s.staged, data...)
		f.used += len(data)
		return int64(len(data))
	case 212:
		if _, ok := f.files[s.name]; ok {
			return -1
		}
		f.files[s.name] = s.staged
		delete(f.streams, id)
		return 1
	case 213:
		f.used -= len(s.staged)
		delete(f.streams, id)
		return 1
	}
	return -1
}
