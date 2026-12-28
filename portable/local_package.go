package main

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// Single-file .qmp archives use 源码包 1.0. Only decode the compiler's
// validated results here. In particular, raw JSON never supplies a path.
type localPackageRecord struct {
	Name, Version, SHA256, Format string
}

const localPackageLimit = 16 << 20

func (c compiler) localPackage(argv []string) error {
	return c.localPackageTo(argv, os.Stdout)
}

func (c compiler) localPackageTo(argv []string, out io.Writer) error {
	if len(argv) == 0 {
		return fmt.Errorf("需要制包、装包或列包 [E001]")
	}
	for _, arg := range argv[1:] {
		if arg == "" || strings.HasPrefix(arg, "--") {
			return fmt.Errorf("%s 参数无效 [E001]", argv[0])
		}
	}
	switch argv[0] {
	case "制包":
		if len(argv) != 4 || !strings.HasSuffix(argv[3], ".qmp") {
			return fmt.Errorf("用法 qimo 制包 组件.qm 1.0.0 组件.qmp [E001]")
		}
		return c.createLocalPackage(argv[1], argv[2], argv[3], out)
	case "装包":
		if len(argv) != 3 {
			return fmt.Errorf("用法 qimo 装包 项目 组件.qmp [E001]")
		}
	case "列包":
		if len(argv) != 2 {
			return fmt.Errorf("用法 qimo 列包 项目 [E001]")
		}
	default:
		return fmt.Errorf("没有此单包操作 [E001]")
	}
	root, err := openDirectory(argv[1])
	if err != nil {
		return fmt.Errorf("无法打开项目目录 [E401] %w", err)
	}
	defer root.Close()
	manifest, err := regular(root, "契墨.json", 1<<20)
	if err != nil {
		return fmt.Errorf("需要含契墨.json 的项目目录 [E401] %w", err)
	}
	if argv[0] == "列包" {
		return c.listLocalPackages(root, out)
	}
	return c.installLocalPackage(root, manifest, argv[2], out)
}

func (c compiler) createLocalPackage(path, version, target string, out io.Writer) error {
	if !strings.HasSuffix(path, ".qm") {
		return fmt.Errorf("需要 .qm 源码 [E401]")
	}
	name := strings.TrimSuffix(filepath.Base(path), ".qm")
	source, err := readTextFile(path, maxArchive)
	if err != nil {
		return fmt.Errorf("读取制包源码失败 [E401] %w", err)
	}
	archive, err := c.registryQuery("制包", source, name, version)
	if err != nil {
		return err
	}
	var meta localPackageRecord
	if len(archive) > localPackageLimit || json.Unmarshal(archive, &meta) != nil || meta.Format != "1.0" ||
		meta.Name != name || meta.Version != version || meta.SHA256 != sumText(source) {
		return fmt.Errorf("单包格式或长度错误，每份最多 16 MiB [E401]")
	}
	dir, file := filepath.Split(target)
	if !leaf(file) {
		return fmt.Errorf("目标包名无效 [E401]")
	}
	root, err := openDirectory(filepath.Clean(dir))
	if err != nil {
		return fmt.Errorf("无法打开输出目录 [E401] %w", err)
	}
	defer root.Close()
	if err = replaceRegistryFile(root, file, archive, true); err != nil {
		return fmt.Errorf("制包失败，请确认目标可写且不存在 %s [E401] %w", target, err)
	}
	_, err = fmt.Fprintln(out, "已制包", name, version, meta.SHA256)
	return err
}

// Pin the opened directory to the entry checked with Lstat, including for
// listing. A missing directory is distinct from a link or other invalid entry.
func localPackageDir(root *os.Root) (*os.Root, error) {
	info, err := root.Lstat("包")
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, fmt.Errorf("包目录不能重定向 [E401]")
	}
	dir, err := root.OpenRoot("包")
	if err != nil {
		return nil, err
	}
	if current, err := dir.Stat("."); err != nil || !os.SameFile(current, info) {
		dir.Close()
		return nil, fmt.Errorf("包目录已变化 [E401]")
	}
	return dir, nil
}

func (c compiler) installLocalPackage(root *os.Root, manifest []byte, path string, out io.Writer) error {
	archive, err := readTextFile(path, localPackageLimit)
	if err != nil {
		return fmt.Errorf("读取单包失败 [E401] %w", err)
	}
	verified, err := c.registryQuery("装包", archive)
	if err != nil {
		return err
	}
	var item installData
	var meta localPackageRecord
	if json.Unmarshal(verified, &item) != nil || json.Unmarshal([]byte(item.Record), &meta) != nil ||
		!leaf(meta.Name) || meta.Format != "1.0" || meta.SHA256 != sumText([]byte(item.Code)) {
		return fmt.Errorf("单包核验结果不一致 [E401]")
	}
	file := meta.Name + ".qm"
	err = withRegistryLock(root, "包", func() error {
		return withRegistryLock(root, lockFile, func() error {
			if err := sameContent(root, "契墨.json", manifest); err != nil {
				return err
			}
			dir, err := localPackageDir(root)
			if err != nil {
				return err
			}
			if dir == nil {
				return installFiles(root, map[string][]byte{file: []byte(item.Code), file + ".json": []byte(item.Record)})
			}
			defer dir.Close()
			return appendLocalPackage(dir, file, []byte(item.Code), []byte(item.Record))
		})
	})
	if err != nil {
		return fmt.Errorf("装入 %s 失败 [E401] %w", meta.Name, err)
	}
	_, err = fmt.Fprintln(out, "已装入", meta.Name, meta.Version, "审阅源码后执行 qimo 锁定")
	return err
}

// Leave unrelated files, permissions and subdirectories intact. Stage both
// files, publish metadata first and expose the importable source last. If
// publication fails, only roll back our own unchanged metadata.
func appendLocalPackage(dir *os.Root, file string, code, record []byte) (err error) {
	meta := file + ".json"
	// Also reject case collisions on case-sensitive filesystems. The
	// compiler uses case-insensitive source keys on all three platforms.
	entries, err := fs.ReadDir(dir.FS(), ".")
	if err != nil {
		return err
	}
	for _, entry := range entries {
		name := entry.Name()
		if strings.EqualFold(name, "依赖.lock") {
			return fmt.Errorf("当前项目使用锁定的版本图，不能混装单包 [E401]")
		}
		if strings.EqualFold(name, file) || strings.EqualFold(name, meta) {
			return fmt.Errorf("目标已存在，不能覆盖 %s [E401]", name)
		}
	}
	tmp := ".qimo-" + rand.Text()
	if err = fresh(dir, tmp, code); err != nil {
		return err
	}
	defer func() {
		if tmp != "" {
			err = errors.Join(err, dir.Remove(tmp))
		}
	}()
	stage := tmp + ".json"
	if err = fresh(dir, stage, record); err != nil {
		return err
	}
	info, err := dir.Lstat(stage)
	if err != nil {
		return errors.Join(err, dir.Remove(stage))
	}
	if err = renameNew(dir, stage, meta); err != nil {
		return errors.Join(err, dir.Remove(stage))
	}
	if err = renameNew(dir, tmp, file); err != nil {
		current, e := dir.Lstat(meta)
		if e != nil || !os.SameFile(info, current) || compareRegistryFile(dir, meta, record, int64(len(record))) != nil {
			return errors.Join(err, fmt.Errorf("元数据发生变化，请核对 %s [E401]", meta))
		}
		return errors.Join(err, dir.Remove(meta))
	}
	tmp = ""
	return syncRegistryDirectory(dir)
}

func (c compiler) listLocalPackages(root *os.Root, out io.Writer) error {
	dir, err := localPackageDir(root)
	if err != nil {
		return err
	}
	if dir == nil {
		_, err = fmt.Fprintln(out, "尚未装入源码包")
		return err
	}
	defer dir.Close()
	entries, err := fs.ReadDir(dir.FS(), ".")
	if err != nil {
		return err
	}
	for _, entry := range entries {
		file := entry.Name()
		if !strings.HasSuffix(file, ".qm") {
			continue
		}
		src, err := regular(dir, file, localPackageLimit)
		if err != nil {
			return fmt.Errorf("无法读取 %s [E401] %w", file, err)
		}
		digest, version := sumText(src), "本地"
		record, err := optional(dir, file+".json", localPackageLimit)
		if err != nil {
			return fmt.Errorf("无法读取 %s 元数据 [E401] %w", file, err)
		}
		if record != nil {
			raw, err := c.registryQuery("列包", record)
			if err != nil {
				return fmt.Errorf("%s 元数据错误 [E401] %w", file, err)
			}
			var meta localPackageRecord
			if json.Unmarshal(raw, &meta) != nil {
				return fmt.Errorf("%s 元数据错误 [E401]", file)
			}
			version = meta.Version
			if digest != meta.SHA256 {
				version += "（已修改）"
			}
		}
		if _, err := fmt.Fprintln(out, file, version, digest); err != nil {
			return err
		}
	}
	return nil
}
