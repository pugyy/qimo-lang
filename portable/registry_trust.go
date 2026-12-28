package main

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math/big"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// Only the common Qimo validator interprets raw JSON. Its response has already
// passed the exact schema, canonical encoding, version and withdrawal checks.
type indexChange struct {
	Revision  int64  `json:"revision"`
	Key       string `json:"key"`
	Signature string `json:"signature"`
}

type indexMeta struct {
	Format    int
	Revision  int64         `json:"revision"`
	IssuedAt  int64         `json:"issuedAt"`
	ExpiresAt int64         `json:"expiresAt"`
	Rotations []indexChange `json:"rotations"`
	Root      string        `json:"root"`
}

func (c compiler) indexMetadata(index []byte) (indexMeta, error) {
	var m indexMeta
	b, err := c.registryQuery("索引", index)
	if err != nil {
		return m, err
	}
	if json.Unmarshal(b, &m) != nil || (m.Format != 2 && m.Format != 3) || m.Rotations == nil {
		return m, fmt.Errorf("仓库索引时序无效 [E401]")
	}
	return m, nil
}

func (m indexMeta) validAt(now int64) error {
	if m.Format == 2 {
		return nil
	}
	if now < m.IssuedAt {
		return fmt.Errorf("索引尚未生效，请核对系统时间 [E401]")
	}
	if now >= m.ExpiresAt {
		return fmt.Errorf("索引已过期，请获取新索引并核对系统时间 [E401]")
	}
	return nil
}

func rotationBody(revision int64, next string) []byte {
	return []byte(fmt.Sprintf("qimo/index-key/1\n%d\n%s\n", revision, next))
}

func indexHash(body []byte, format int) []byte {
	h := sha256.New()
	io.WriteString(h, "QIMO-RECEIPT-P256-SHA256-v1\n")
	if format != 0 {
		fmt.Fprintf(h, "qimo/index/%d\n", format)
	}
	h.Write(body)
	return h.Sum(nil)
}

func publicIndexKey(raw []byte) (*ecdsa.PublicKey, error) {
	// Windows BCRYPT_ECCPUBLIC_BLOB, ECDSA P-256 with 32-byte coordinates.
	if len(raw) != 72 || string(raw[:8]) != "ECS1\x20\x00\x00\x00" {
		return nil, fmt.Errorf("公钥类型不符 [E401]")
	}
	pub, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), append([]byte{4}, raw[8:]...))
	if err != nil {
		return nil, fmt.Errorf("公钥无效 [E401]")
	}
	return pub, nil
}

func verifyIndexSignature(key *ecdsa.PublicKey, digest, sig []byte) bool {
	return len(sig) == 64 && ecdsa.Verify(key, digest, new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:]))
}

func verifyIndex(index, signature, root []byte, m indexMeta) error {
	if m.Format == 3 && m.Root != fmt.Sprintf("%X", root) {
		return fmt.Errorf("索引根公钥与指定的信任根不符 [E401]")
	}
	key, err := publicIndexKey(root)
	if err != nil {
		return err
	}
	for _, step := range m.Rotations {
		raw, err := hex.DecodeString(step.Key)
		if err != nil || bytes.Equal(raw, root) {
			return fmt.Errorf("交接不能重新启用根公钥 [E401]")
		}
		next, err := publicIndexKey(raw)
		if err != nil {
			return err
		}
		sig, err := hex.DecodeString(step.Signature)
		if err != nil || !verifyIndexSignature(key, indexHash(rotationBody(step.Revision, step.Key), 0), sig) {
			return fmt.Errorf("公钥交接签名无效 [E401]")
		}
		if step.Revision <= m.Revision {
			key = next
		}
	}
	sig, err := signedRecord(signature, "index", 64)
	if err != nil {
		return err
	}
	if !verifyIndexSignature(key, indexHash(index, m.Format), sig) {
		return fmt.Errorf("索引签名无效 [E401]")
	}
	return nil
}

func (c compiler) checkIndex(r *repository) error {
	b, err := r.load(c.ctx, "index.json", maxArchive)
	if err != nil {
		return err
	}
	digest := sumText(b)
	if r.pin != "" && digest != r.pin {
		return fmt.Errorf("索引与指定的摘要不一致 [E401]")
	}
	meta, err := c.indexMetadata(b)
	if err != nil {
		return err
	}
	if err = requireIndexPin(r.url != "" && meta.Format == 2, r.pin); err != nil {
		return err
	}
	if err = meta.validAt(time.Now().Unix()); err != nil {
		return err
	}
	if r.key != nil {
		root, err := signedRecord(r.key, "public", 72)
		if err != nil {
			return err
		}
		sig, err := r.load(c.ctx, "index.qsig", 32768)
		if err != nil {
			return err
		}
		if err = verifyIndex(b, sig, root, meta); err != nil {
			return err
		}
		if err = c.rememberIndex(r, root, meta, digest); err != nil {
			return fmt.Errorf("核对索引历史失败 [E401] %w", err)
		}
	} else if r.url != "" {
		return fmt.Errorf("远程仓库必须指定可信公钥 [E401]")
	}
	if r.index != nil && !bytes.Equal(b, r.index) {
		return fmt.Errorf("核验期间索引发生变化 [E401]")
	}
	if err = meta.validAt(time.Now().Unix()); err != nil {
		return err
	}
	r.index = b
	return nil
}

func indexIdentity(r *repository, key []byte) string {
	scope := "remote"
	if r.local != nil {
		name := filepath.ToSlash(r.local.Name())
		if runtime.GOOS == "windows" {
			name = strings.ToLower(name)
		}
		scope = "local\n" + strings.TrimRight(name, "/") + "/"
	}
	return sumText([]byte(fmt.Sprintf("qimo/index-trust/1\n%s\n%X", scope, key)))
}

func trustDirectory() (*os.Root, error) {
	var base string
	var err error
	if runtime.GOOS == "windows" {
		// Matches 数据目录("index-trust"), including when both hosts run.
		base, err = os.UserCacheDir()
	} else {
		base, err = os.UserConfigDir()
	}
	if err != nil || !filepath.IsAbs(base) {
		return nil, fmt.Errorf("无法定位用户索引历史目录 [E401]")
	}
	if err = os.MkdirAll(base, 0700); err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(base)
	if err != nil {
		return nil, err
	}
	for _, name := range []string{"Qimo", "index-trust"} {
		if e := root.Mkdir(name, 0700); e != nil && !errors.Is(e, fs.ErrExist) {
			root.Close()
			return nil, e
		}
		info, e := root.Lstat(name)
		if e != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			root.Close()
			return nil, fmt.Errorf("索引历史目录不可用或有重定向 [E401]")
		}
		next, e := root.OpenRoot(name)
		root.Close()
		if e != nil {
			return nil, e
		}
		root = next
	}
	return root, nil
}

// The old portable log was URL-specific and append-only. Consult it for
// Format 2 until a signed revision supersedes that log in the shared state.
func checkLegacyLog(r *repository, digest string) error {
	path, err := seenIndexPath(r.url, r.key)
	if err != nil {
		return err
	}
	seen, err := readSeenIndex(path)
	if err != nil {
		return err
	}
	_, err = advanceSeenIndex(seen, digest)
	return err
}

func (c compiler) rememberIndex(r *repository, key []byte, meta indexMeta, digest string) error {
	if r.url != "" && meta.Format == 2 {
		if err := checkLegacyLog(r, digest); err != nil {
			return err
		}
	}
	identity := indexIdentity(r, key)
	file := identity + ".json"
	dir, err := trustDirectory()
	if err != nil {
		return err
	}
	defer dir.Close()
	previous, err := optional(dir, file, 2<<20)
	if err != nil {
		return err
	}
	if previous != nil && len(previous) == 0 {
		return fmt.Errorf("索引历史为空，拒绝重置 [E401]")
	}
	next, err := c.registryQuery("历史", map[string]any{
		"identity": identity, "digest": digest, "previous": string(previous), "meta": meta,
	})
	if err != nil {
		return err
	}
	if len(next) == 0 || len(next) > 2<<20 {
		return fmt.Errorf("索引历史长度异常 [E401]")
	}
	if err = meta.validAt(time.Now().Unix()); err != nil {
		return err
	}
	if !bytes.Equal(previous, next) {
		err = withRegistryLock(dir, file, func() error {
			if err := compareRegistryFile(dir, file, previous, 2<<20); err != nil {
				return err
			}
			return replaceRegistryFile(dir, file, next, previous == nil)
		})
		if err != nil {
			return err
		}
	}
	return compareRegistryFile(dir, file, next, 2<<20)
}

func compareRegistryFile(root *os.Root, name string, expected []byte, limit int64) error {
	current, err := optional(root, name, limit)
	if err != nil {
		return err
	}
	if (current == nil) != (expected == nil) || !bytes.Equal(current, expected) {
		return fmt.Errorf("%s 在核对期间发生变化 [E401]", name)
	}
	return nil
}

// Same exclusive-create convention as Windows 比较保存. Never clean up an
// unowned lock, including a lock left behind after an interrupted command.
func withRegistryLock(root *os.Root, name string, fn func() error) (err error) {
	lock := name + ".qimo-lock"
	f, err := root.OpenFile(lock, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	if err != nil {
		return fmt.Errorf("其他任务正在写入或无写权限 [E401] %w", err)
	}
	info, err := f.Stat()
	defer func() {
		e := f.Close()
		current, statErr := root.Lstat(lock)
		if statErr != nil || info == nil || !os.SameFile(current, info) {
			err = errors.Join(err, e, fmt.Errorf("互斥文件发生变化 [E401]"))
			return
		}
		err = errors.Join(err, e, root.Remove(lock))
	}()
	if err != nil {
		return err
	}
	return fn()
}

func syncRegistryDirectory(root *os.Root) error {
	if runtime.GOOS == "windows" {
		return nil
	}
	d, err := root.Open(".")
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

func replaceRegistryFile(root *os.Root, name string, contents []byte, create bool) error {
	tmp := ".qimo-" + rand.Text()
	if err := fresh(root, tmp, contents); err != nil {
		return err
	}
	var err error
	if create {
		err = renameNew(root, tmp, name)
	} else {
		err = root.Rename(tmp, name)
	}
	if err != nil {
		return errors.Join(err, root.Remove(tmp))
	}
	return syncRegistryDirectory(root)
}
