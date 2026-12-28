package main

import (
	"bytes"
	"crypto/ecdsa"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type signOptions struct {
	days int
	next string
	test bool
}

func parseSignOptions(args []string) (signOptions, error) {
	var o signOptions
	usage := fmt.Errorf("用法 qimo 签库 本地仓库 文件.qkey --口令输入 [--验测] [--有效天数 1..366] [--交接 下任.qpub] [E001]")
	if len(args) < 4 || strings.Contains(args[1], "://") || args[1] == "" || args[2] == "" || strings.HasPrefix(args[1], "--") || strings.HasPrefix(args[2], "--") {
		return o, usage
	}
	pipe := false
	for i := 3; i < len(args); i++ {
		switch {
		case args[i] == "--口令输入" && !pipe:
			pipe = true
		case args[i] == "--验测" && !o.test:
			o.test = true
		case args[i] == "--有效天数" && o.days == 0 && i+1 < len(args):
			i++
			days, err := strconv.Atoi(args[i])
			if err != nil || days < 1 || days > 366 || strconv.Itoa(days) != args[i] {
				return o, usage
			}
			o.days = days
		case args[i] == "--交接" && o.next == "" && i+1 < len(args):
			i++
			if args[i] == "" || strings.HasPrefix(args[i], "--") {
				return o, usage
			}
			o.next = args[i]
		default:
			return o, usage
		}
	}
	if !pipe {
		return o, usage
	}
	if o.days == 0 {
		o.days = 90
	}
	return o, nil
}

func (c compiler) prepareIndex(original []byte, key *ecdsa.PrivateKey, o signOptions) ([]byte, error) {
	old, err := c.indexMetadata(original)
	if err != nil {
		return nil, err
	}
	pub, err := registryPublicBlob(&key.PublicKey)
	if err != nil {
		return nil, err
	}
	next, proof := "", ""
	if o.next != "" {
		record, err := readTextFile(o.next, 32768)
		if err != nil {
			return nil, err
		}
		raw, err := signedRecord(record, "public", 72)
		if err != nil {
			return nil, err
		}
		if _, err = publicIndexKey(raw); err != nil {
			return nil, err
		}
		if bytes.Equal(pub, raw) {
			return nil, fmt.Errorf("下任须使用不同的公钥 [E401]")
		}
		next = fmt.Sprintf("%X", raw)
		sig, err := signIndexHash(key, indexHash(rotationBody(old.Revision+2, next), 0))
		if err != nil {
			return nil, err
		}
		proof = fmt.Sprintf("%X", sig)
	}
	return c.registryQuery("定稿", original, strconv.FormatInt(time.Now().Unix(), 10), strconv.Itoa(o.days), next, proof, fmt.Sprintf("%X", pub))
}

// Only the staged public snapshot is available to the verifier. The child
// receives neither the passphrase pipe nor a copy of the signing environment.
func (c compiler) testSigningSnapshot(dir string, index []byte) error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	cmd := exec.CommandContext(c.ctx, self, "验库", dir, "--索引摘要", sumText(index))
	cmd.Env = []string{}
	cmd.Dir = dir
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	if err = cmd.Run(); err != nil {
		return fmt.Errorf("待签索引的独立验测未通过 [E401] %w", err)
	}
	return nil
}

func (c compiler) inspectSigningSnapshot(root *os.Root, index []byte, test bool) ([]string, error) {
	var catalog struct{ Packages []json.RawMessage }
	if json.Unmarshal(index, &catalog) != nil || catalog.Packages == nil {
		return nil, fmt.Errorf("待签索引无效 [E401]")
	}
	var dir string
	if test {
		if len(catalog.Packages) > 512 {
			return nil, fmt.Errorf("全库验证最多 512 份归档，请拆分索引 [E401]")
		}
		var err error
		dir, err = os.MkdirTemp("", "qimo-sign-*")
		if err != nil {
			return nil, err
		}
		defer os.RemoveAll(dir)
		if err = os.WriteFile(filepath.Join(dir, "index.json"), index, 0600); err != nil {
			return nil, err
		}
	}
	names := make([]string, 0, len(catalog.Packages))
	for _, raw := range catalog.Packages {
		m, err := metadata(raw)
		if err != nil {
			return nil, err
		}
		name := m.BlobSHA + ".qmp"
		content, err := regular(root, name, maxArchive)
		if err != nil {
			return nil, err
		}
		if _, err = c.verifyArchive(raw, m, content); err != nil {
			return nil, err
		}
		names = append(names, name)
		if test {
			if err = os.WriteFile(filepath.Join(dir, name), content, 0600); err != nil {
				return nil, err
			}
		}
	}
	if test {
		if err := c.testSigningSnapshot(dir, index); err != nil {
			return nil, err
		}
	}
	return names, nil
}

// Both locks are interoperable with native 比较保存. Commit the index last.
// A reader spanning the two renames can only see a valid snapshot or a
// signature mismatch. Detect conflicts before modifying either target.
func publishIndex(root *os.Root, previous, previousSig, index, sig []byte, names []string) error {
	return withRegistryLock(root, "index.json", func() error {
		return withRegistryLock(root, "index.qsig", func() error {
			if err := compareRegistryFile(root, "index.json", previous, maxArchive); err != nil {
				return err
			}
			if err := compareRegistryFile(root, "index.qsig", previousSig, 32768); err != nil {
				return err
			}
			for _, name := range names {
				b, err := regular(root, name, maxArchive)
				if err != nil || sumText(b)+".qmp" != name {
					return fmt.Errorf("签库期间归档发生变化 %s [E401]", name)
				}
			}
			if err := replaceRegistryFile(root, "index.qsig", sig, previousSig == nil); err != nil {
				return err
			}
			if err := replaceRegistryFile(root, "index.json", index, false); err != nil {
				// A directory Sync failure after a successful rename must not
				// roll the signature back underneath the already-new index.
				if compareRegistryFile(root, "index.json", previous, maxArchive) == nil && compareRegistryFile(root, "index.qsig", sig, 32768) == nil {
					if previousSig == nil {
						return errors.Join(err, root.Remove("index.qsig"))
					}
					return errors.Join(err, replaceRegistryFile(root, "index.qsig", previousSig, false))
				}
				return err
			}
			if err := compareRegistryFile(root, "index.json", index, maxArchive); err != nil {
				return err
			}
			return compareRegistryFile(root, "index.qsig", sig, 32768)
		})
	})
}

func (c compiler) signRepository(args []string) error {
	opts, err := parseSignOptions(args)
	if err != nil {
		return err
	}
	root, err := openDirectory(args[1])
	if err != nil {
		return err
	}
	defer root.Close()
	original, err := regular(root, "index.json", maxArchive)
	if err != nil {
		return err
	}
	previousSig, err := optional(root, "index.qsig", 32768)
	if err != nil {
		return err
	}
	record, err := readTextFile(args[2], 32768)
	if err != nil {
		return err
	}
	pass, err := keyPassphrase(os.Stdin)
	if err != nil {
		return err
	}
	key, err := unsealRegistryKey(record, pass)
	clear(pass)
	if err != nil {
		return err
	}
	candidate, err := c.prepareIndex(original, key, opts)
	if err != nil {
		return err
	}
	meta, err := c.indexMetadata(candidate)
	if err != nil {
		return err
	}
	names, err := c.inspectSigningSnapshot(root, candidate, opts.test)
	if err != nil {
		return fmt.Errorf("核对待签归档失败 [E401] %w", err)
	}
	if err = meta.validAt(time.Now().Unix()); err != nil {
		return err
	}
	sig, err := signIndexHash(key, indexHash(candidate, 3))
	if err != nil {
		return err
	}
	rootKey, err := hex.DecodeString(meta.Root)
	if err != nil {
		return fmt.Errorf("待签根公钥无效 [E401]")
	}
	proof := registryRecord("index", sig)
	if err = verifyIndex(candidate, proof, rootKey, meta); err != nil {
		return err
	}
	if err = publishIndex(root, original, previousSig, candidate, proof, names); err != nil {
		return fmt.Errorf("签库提交失败 [E401] %w", err)
	}
	fmt.Println("已签库", len(names), "份归档", filepath.Join(root.Name(), "index.qsig"), "修订", meta.Revision, "到期", meta.ExpiresAt)
	fmt.Println("索引 SHA256", sumText(candidate))
	return nil
}
