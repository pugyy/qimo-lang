package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sort"
	"strings"
)

type archiveMember struct {
	Path, SHA256, Code string
}

type registrySource struct {
	Name, Source string
	Files        []archiveMember
}

// No directory walk. Resolve only the files requested by the validated
// manifest, preserving their declared order and original UTF-8 bytes.
func (c compiler) registrySource(path string) (registrySource, error) {
	src := registrySource{Files: []archiveMember{}}
	abs, err := filepath.Abs(path)
	if err != nil {
		return src, err
	}
	info, err := os.Lstat(abs)
	if err != nil || info.Mode()&os.ModeSymlink != 0 {
		return src, fmt.Errorf("入库需要普通源码文件或包目录 [E401]")
	}
	if !info.IsDir() {
		if !info.Mode().IsRegular() || !strings.HasSuffix(abs, ".qm") {
			return src, fmt.Errorf("需要 .qm 源码 [E401]")
		}
		data, err := readTextFile(abs, maxArchive)
		if err != nil {
			return src, err
		}
		src.Name, src.Source = strings.TrimSuffix(filepath.Base(abs), ".qm"), string(data)
		return src, nil
	}
	dir, err := openDirectory(abs)
	if err != nil {
		return src, err
	}
	defer dir.Close()
	data, err := regular(dir, "包.json", 64<<10)
	if err != nil {
		return src, err
	}
	decoded, err := c.registryQuery("包清单", data)
	if err != nil {
		return src, err
	}
	var manifest struct {
		Name  string
		Files []string
	}
	if json.Unmarshal(decoded, &manifest) != nil || !leaf(manifest.Name) || len(manifest.Files) < 1 || len(manifest.Files) > 64 {
		return src, fmt.Errorf("包.json 成员清单无效 [E401]")
	}
	src.Name = manifest.Name
	remaining := int64(maxArchive)
	for _, name := range manifest.Files {
		if !leaf(name) || !strings.HasSuffix(name, ".qm") {
			return src, fmt.Errorf("包成员名无效 [E401]")
		}
		raw, err := regular(dir, name, remaining)
		if err != nil {
			return src, err
		}
		remaining -= int64(len(raw))
		src.Files = append(src.Files, archiveMember{name, sumText(raw), string(raw)})
	}
	return src, nil
}

func (c compiler) checkRegistrySource(path string, original registrySource) error {
	current, err := c.registrySource(path)
	if err != nil || current.Name != original.Name || current.Source != original.Source || !slices.Equal(current.Files, original.Files) {
		return fmt.Errorf("入库期间源码发生变化 [E401]")
	}
	return nil
}

// The child gets only a verified source volume, never a host path or an
// executable supplied by the package author. It has no output-file protocol.
func (c compiler) uploadTestWorker() error {
	data, err := io.ReadAll(io.LimitReader(deadlineInput{c.ctx, os.Stdin}, (12<<20)+1))
	if err != nil || len(data) > 12<<20 {
		return fmt.Errorf("验测源卷无效或超过 12 MiB [E401]")
	}
	if err = isolate(); err != nil {
		return fmt.Errorf("无法启用运行隔离 [E305] %w", err)
	}
	return c.testPackageSources(data)
}

func (c compiler) testUpload(root *os.Root, index, candidate, archive []byte) error {
	var catalog struct{ Packages []json.RawMessage }
	if json.Unmarshal(candidate, &catalog) != nil || len(catalog.Packages) == 0 {
		return fmt.Errorf("待验测索引无效 [E401]")
	}
	raw := catalog.Packages[len(catalog.Packages)-1]
	m, err := metadata(raw)
	if err != nil {
		return err
	}
	item, err := c.verifyArchive(raw, m, archive)
	if err != nil {
		return err
	}
	main := m.Name + ".qm"
	src := sources{main, map[string]string{main: item.Code}, map[string]string{}}
	var deps map[string]string
	if json.Unmarshal(m.Requires, &deps) != nil {
		return fmt.Errorf("依赖格式错误 [E401]")
	}
	if len(deps) > 0 {
		var args []string
		for name, version := range deps {
			args = append(args, name+"@"+version)
		}
		sort.Strings(args)
		graph, err := c.registryQuery("取包", index, args...)
		if err != nil {
			return err
		}
		g, err := parseGraph(graph)
		if err != nil {
			return err
		}
		repo := &repository{local: root}
		size := len(item.Code)
		for name, data := range g.Packages {
			meta, err := metadata(data)
			if err != nil || meta.Name != name || strings.EqualFold(name, m.Name) {
				return fmt.Errorf("包依赖无效 [E401]")
			}
			dep, err := c.archive(repo, data)
			if err != nil {
				return err
			}
			size += len(dep.Code)
			if size > 4<<20 {
				return fmt.Errorf("随行包验测源码超过 4 MiB [E401]")
			}
			src.Files["包/"+name+".qm"] = dep.Code
			src.Locks[name] = meta.SourceSHA
		}
	}
	data, err := json.Marshal(src)
	if err != nil || len(data) > 12<<20 {
		return fmt.Errorf("随行包验测输入超过 12 MiB [E401]")
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	cmd := exec.CommandContext(c.ctx, self, "--入库验测")
	cmd.Env = []string{}
	cmd.Stdin = bytes.NewReader(data)
	var diagnostic bytes.Buffer
	cmd.Stderr = &limitWriter{w: &diagnostic, left: 2 << 20}
	if err = cmd.Run(); err != nil {
		return fmt.Errorf("%s@%s 入库验测失败 [E401] %s %w", m.Name, m.Version, strings.TrimSpace(diagnostic.String()), err)
	}
	fmt.Println("验测通过", m.Name+"@"+m.Version, m.SourceSHA)
	return nil
}

func (c compiler) updateRepository(args []string) error {
	add := args[0] == "入库"
	test := add && len(args) > 5 && args[len(args)-1] == "--验测"
	if test {
		args = args[:len(args)-1]
	}
	if add && len(args) < 5 || args[0] == "撤回" && len(args) != 3 || args[0] == "弃用" && len(args) != 4 {
		return fmt.Errorf("用法 qimo 入库 库.qm或包目录 版本 仓库 许可 [依赖名@版本范围]... [--验测]、qimo 撤回 仓库 包名@版本 或 qimo 弃用 仓库 包名@版本 原因 [E001]")
	}
	for _, a := range args[1:] {
		if a == "" || strings.HasPrefix(a, "--") {
			return fmt.Errorf("入库、弃用或撤回参数无效 [E001]")
		}
	}
	location := args[1]
	if add {
		location = args[3]
	}
	if strings.Contains(location, "://") {
		return fmt.Errorf("修改索引只接受本地仓库 [E401]")
	}
	if add {
		if err := os.MkdirAll(location, 0700); err != nil {
			return fmt.Errorf("无法创建本地仓库 [E401] %w", err)
		}
	}
	root, err := openDirectory(location)
	if err != nil {
		return fmt.Errorf("无法打开本地仓库 [E401] %w", err)
	}
	defer root.Close()
	original, err := optional(root, "index.json", maxArchive)
	if err != nil {
		return fmt.Errorf("读取原索引失败 [E401] %w", err)
	}
	input := original
	if input == nil {
		input = []byte("{\"Format\":2,\"Packages\":[],\"撤回\":[]}\n")
	}
	var src registrySource
	var archive, updated []byte
	if add {
		src, err = c.registrySource(args[1])
		if err != nil {
			return fmt.Errorf("读取入库源码失败 [E401] %w", err)
		}
		archive, err = c.registryQuery("打包", src, append([]string{args[2]}, args[4:]...)...)
		if err != nil {
			return err
		}
		var body struct{ Package json.RawMessage }
		if len(archive) > maxArchive || json.Unmarshal(archive, &body) != nil || len(body.Package) == 0 {
			return fmt.Errorf("入库归档格式或长度错误 [E401]")
		}
		updated, err = c.registryQuery("入库", input, string(body.Package), sumText(archive))
		if err != nil {
			return err
		}
		if test {
			if err = c.testUpload(root, input, updated, archive); err != nil {
				return err
			}
		}
		if err = c.checkRegistrySource(args[1], src); err != nil {
			return err
		}
	} else {
		updated, err = c.registryQuery(args[0], input, args[2:]...)
		if err != nil {
			return err
		}
	}
	err = withRegistryLock(root, "index.json", func() error {
		if err := compareRegistryFile(root, "index.json", original, maxArchive); err != nil {
			return err
		}
		if add {
			name := sumText(archive) + ".qmp"
			existing, err := regular(root, name, maxArchive)
			switch {
			case errors.Is(err, fs.ErrNotExist):
				if err = fresh(root, name, archive); err != nil {
					return err
				}
			case err != nil:
				return err
			case !bytes.Equal(existing, archive):
				return fmt.Errorf("同名归档内容不一致 [E401]")
			}
		}
		return replaceRegistryFile(root, "index.json", updated, original == nil)
	})
	if err != nil {
		return fmt.Errorf("更新本地仓库失败 [E401] %w", err)
	}
	if add {
		fmt.Println("已入库", args[1], args[2], sumText(archive))
	} else {
		fmt.Println("已"+args[0], args[2])
	}
	if _, err = root.Lstat("index.qsig"); !errors.Is(err, fs.ErrNotExist) {
		fmt.Println("索引已变更，请重新签库。")
	}
	return nil
}
