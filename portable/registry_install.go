package main

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
)

type packageSnapshot struct {
	manifest, lock []byte
	dir            os.FileInfo
	files          map[string][]byte
	graph          registryGraph
}

func (c compiler) packageState(root *os.Root, mode string) (packageSnapshot, error) {
	var old packageSnapshot
	var err error
	old.manifest, err = regular(root, "契墨.json", 1<<20)
	if err != nil {
		return old, fmt.Errorf("需要含契墨.json 的项目目录 [E401]")
	}
	old.lock, err = optional(root, lockFile, 1<<20)
	if err != nil {
		return old, err
	}
	old.dir, err = root.Lstat("包")
	if errors.Is(err, fs.ErrNotExist) {
		if mode == "升包" || mode == "删包" {
			return old, fmt.Errorf("缺少可调整的已安装依赖图 [E401]")
		}
		return old, nil
	}
	if err != nil || !old.dir.IsDir() || old.dir.Mode()&os.ModeSymlink != 0 || mode == "取包" || mode == "复装" {
		return old, fmt.Errorf("目标已有包目录或不可用，请使用加包或升包 [E401]")
	}
	graph, err := regular(root, graphFile, 1<<20)
	if err != nil {
		return old, err
	}
	canonical, err := c.registryQuery("图", graph)
	if err != nil {
		return old, err
	}
	old.graph, err = parseGraph(canonical)
	if err != nil {
		return old, err
	}
	old.files = map[string][]byte{"依赖.lock": graph}
	return old, c.readInstalledFiles(root, old.graph, old.files)
}

func (c compiler) checkPackageLock(lock, graphData []byte, graph registryGraph) error {
	if lock == nil {
		return nil
	}
	locked, err := c.lockMap(lock)
	if err != nil {
		return err
	}
	sum := ""
	if graphData != nil {
		sum = sumText(graphData)
	}
	if locked[":依赖"] != sum {
		return fmt.Errorf("依赖图与现有项目锁不符，请先核对项目 [E401]")
	}
	for name, digest := range locked {
		if name == ":依赖" {
			continue
		}
		m, err := metadata(graph.Packages[name])
		if err != nil || m.Name != name || m.SourceSHA != digest {
			return fmt.Errorf("%s 与现有项目锁不符 [E401]", name)
		}
	}
	return nil
}

// The solver is shared with the native client. For removal it constructs the
// reachable subset entirely from the previously verified graph, offline.
func (c compiler) resolveInstall(r *repository, old packageSnapshot, args []string, mode string) ([]byte, registryGraph, error) {
	var canonical, graphData []byte
	var g registryGraph
	var err error
	previous := old.files["依赖.lock"]
	if mode != "复装" {
		if err = c.checkPackageLock(old.lock, previous, old.graph); err != nil {
			return nil, g, err
		}
	}
	switch {
	case mode == "删包":
		canonical, err = c.registryQuery("删包", previous, args...)
	case mode == "复装":
		graphData, err = readTextFile(args[0], 1<<20)
		if err == nil {
			canonical, err = c.registryQuery("复装", map[string]string{"index": string(r.index), "graph": string(graphData)})
		}
	case previous == nil:
		canonical, err = c.registryQuery("取包", r.index, args...)
	default:
		canonical, err = c.registryQuery(mode, map[string]string{"index": string(r.index), "graph": string(previous)}, args...)
	}
	if err != nil {
		return nil, g, err
	}
	if mode != "复装" {
		graphData = canonical
	}
	if len(graphData) > 1<<20 {
		return nil, g, fmt.Errorf("依赖.lock 超过 1 MiB [E401]")
	}
	if mode == "删包" && json.Unmarshal(canonical, &g) == nil && g.Packages != nil && len(g.Packages) == 0 {
		return nil, g, nil
	}
	g, err = parseGraph(canonical)
	if err == nil && mode == "复装" {
		err = c.checkPackageLock(old.lock, graphData, g)
	}
	return graphData, g, err
}

func (c compiler) install(r *repository, project string, args []string, mode string) error {
	root, err := openDirectory(project)
	if err != nil {
		return err
	}
	defer root.Close()
	old, err := c.packageState(root, mode)
	if err != nil {
		return fmt.Errorf("无法安全读取原包目录 [E401] %w", err)
	}
	graphData, graph, err := c.resolveInstall(r, old, args, mode)
	if err != nil {
		return err
	}
	// Only read notices after the shared compiler has validated the index and graph.
	var notices struct {
		Deprecated map[string]string `json:"弃用"`
	}
	if r != nil && json.Unmarshal(bytes.TrimPrefix(r.index, []byte("\xef\xbb\xbf")), &notices) != nil {
		return fmt.Errorf("仓库弃用记录格式错误 [E401]")
	}
	var warnings []string
	files := map[string][]byte{}
	if len(graph.Packages) > 0 {
		files["依赖.lock"] = graphData
	}
	total := len(graphData)
	for name, raw := range graph.Packages {
		m, err := metadata(raw)
		if err != nil || m.Name != name {
			return fmt.Errorf("依赖图包名不一致 [E401]")
		}
		key := name + "@" + m.Version
		if reason := notices.Deprecated[key]; reason != "" {
			warnings = append(warnings, "已弃用 "+key+" "+reason)
		}
		src, record := name+".qm", name+".qm.json"
		if mode == "删包" {
			files[src], files[record] = old.files[src], old.files[record]
			if sumText(files[src]) != m.SourceSHA || files[record] == nil {
				return fmt.Errorf("保留包与旧依赖图不符 [E401]")
			}
		} else {
			item, err := c.archive(r, raw)
			if err != nil {
				return err
			}
			files[src], files[record] = []byte(item.Code), []byte(item.Record)
		}
		total += len(files[src]) + len(files[record])
		if total > 32<<20 {
			return fmt.Errorf("安装总量超过 32 MiB [E401]")
		}
	}
	if r != nil {
		if err = c.checkIndex(r); err != nil {
			return err
		}
	}
	if err = commitPackageTree(root, old, files); err != nil {
		return fmt.Errorf("提交包目录失败 [E401] %w", err)
	}
	if len(files) == 0 {
		fmt.Println("已移除全部包", filepath.Join(project, "包"))
	} else {
		fmt.Println("已装入", len(graph.Packages), "个包", filepath.Join(project, "包", "依赖.lock"))
	}
	fmt.Println("请审阅源码与引入，再执行 qimo 锁定 项目")
	sort.Strings(warnings)
	for _, line := range warnings {
		fmt.Println(line)
	}
	return nil
}

func exactPackageTree(root *os.Root, name string, info os.FileInfo, files map[string][]byte) error {
	current, err := root.Lstat(name)
	if err != nil || info == nil || !os.SameFile(current, info) || !current.IsDir() || current.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("%s 目录已变化 [E401]", name)
	}
	dir, err := root.OpenRoot(name)
	if err != nil {
		return err
	}
	defer dir.Close()
	f, err := dir.Open(".")
	if err != nil {
		return err
	}
	defer f.Close()
	names, err := f.Readdirnames(len(files) + 1)
	if err != nil || len(names) != len(files) {
		return fmt.Errorf("%s 目录的文件清单已变化 [E401]", name)
	}
	for _, file := range names {
		contents, ok := files[file]
		if !ok || !leaf(file) {
			return fmt.Errorf("%s 有未锁定的文件 [E401]", name)
		}
		actual, err := regular(dir, file, int64(len(contents)))
		if err != nil || !bytes.Equal(actual, contents) {
			return fmt.Errorf("%s 在核对期间发生变化 [E401]", file)
		}
	}
	return nil
}

// Never recursively delete a directory supplied by the caller. Only unlink
// names in the verified snapshot and keep unrecognized material for review.
func removePackageTree(root *os.Root, name string, info os.FileInfo, files map[string][]byte) error {
	if err := exactPackageTree(root, name, info, files); err != nil {
		return err
	}
	dir, err := root.OpenRoot(name)
	if err != nil {
		return err
	}
	for file, b := range files {
		if err = compareRegistryFile(dir, file, b, int64(len(b))); err != nil {
			break
		}
		if err = dir.Remove(file); err != nil {
			break
		}
	}
	if err = errors.Join(err, dir.Close()); err != nil {
		return err
	}
	current, err := root.Lstat(name)
	if err != nil || !os.SameFile(current, info) {
		return fmt.Errorf("目录已被替换 [E401]")
	}
	return root.Remove(name)
}

func commitPackageTree(root *os.Root, old packageSnapshot, files map[string][]byte) error {
	return withRegistryLock(root, "包", func() error {
		return withRegistryLock(root, lockFile, func() error {
			if err := sameContent(root, "契墨.json", old.manifest); err != nil {
				return err
			}
			if err := sameContent(root, lockFile, old.lock); err != nil {
				return err
			}
			if old.dir == nil {
				if len(files) == 0 {
					return fs.ErrInvalid
				}
				return installFiles(root, files)
			}
			return swapPackageTree(root, old, files)
		})
	})
}

func swapPackageTree(root *os.Root, old packageSnapshot, files map[string][]byte) (err error) {
	stage, backup := ".qimo-new-"+rand.Text(), ".qimo-old-"+rand.Text()
	if len(files) != 0 {
		if err = installFilesTo(root, files, stage); err != nil {
			return err
		}
		info, e := root.Lstat(stage)
		if e != nil {
			return e
		}
		defer func() {
			if stage != "" {
				err = errors.Join(err, removePackageTree(root, stage, info, files))
			}
		}()
		if err = exactPackageTree(root, stage, info, files); err != nil {
			return err
		}
	}
	if err = exactPackageTree(root, "包", old.dir, old.files); err != nil {
		return err
	}
	if err = renameNew(root, "包", backup); err != nil {
		return err
	}
	err = exactPackageTree(root, backup, old.dir, old.files)
	if err == nil && len(files) != 0 {
		err = renameNew(root, stage, "包")
		if err == nil {
			stage = ""
		}
	}
	if err != nil {
		if restore := renameNew(root, backup, "包"); restore != nil {
			return errors.Join(err, fmt.Errorf("旧包目录保留在 %s [E401] %w", backup, restore))
		}
		return err
	}
	if err = removePackageTree(root, backup, old.dir, old.files); err != nil {
		return fmt.Errorf("变更已提交，旧目录未完全清理，请核对 %s [E401] %w", backup, err)
	}
	return syncRegistryDirectory(root)
}
