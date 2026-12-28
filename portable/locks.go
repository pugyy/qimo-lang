package main

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"strings"

	"github.com/tetratelabs/wazero/sys"
)

const lockFile = "契墨.lock"
const graphFile = "包/依赖.lock"

func leaf(s string) bool {
	return s != "." && fs.ValidPath(s) && !strings.ContainsAny(s, "/\\:\x00") && filepath.IsLocal(s)
}

func openDirectory(dir string) (*os.Root, error) {
	path, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, fmt.Errorf("需要普通目录 %s [E402]", path)
	}
	return os.OpenRoot(path)
}

func optional(root *os.Root, name string, limit int64) ([]byte, error) {
	_, err := root.Lstat(filepath.FromSlash(name))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return regular(root, name, limit)
}

func fresh(root *os.Root, name string, content []byte) error {
	if !leaf(name) {
		return fs.ErrInvalid
	}
	f, err := root.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, err = f.Write(content)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		root.Remove(name)
	}
	return err
}

// Publish only complete trees. Never merge with a pre-existing directory,
// follow links or recursively remove a tree supplied by someone else.
func installFiles(root *os.Root, files map[string][]byte) error {
	return installFilesTo(root, files, "包")
}

func installFilesTo(root *os.Root, files map[string][]byte, target string) error {
	tmp := ".qimo-" + rand.Text()
	if err := root.Mkdir(tmp, 0700); err != nil {
		return err
	}
	info, err := root.Lstat(tmp)
	if err != nil || !info.IsDir() {
		return fs.ErrInvalid
	}
	stage, err := root.OpenRoot(tmp)
	if err != nil {
		root.Remove(tmp)
		return err
	}
	var written []string
	published := false
	defer func() {
		if published {
			return
		}
		for _, name := range written {
			stage.Remove(name)
		}
		stage.Close()
		if fi, e := root.Lstat(tmp); e == nil && os.SameFile(info, fi) {
			root.Remove(tmp)
		}
	}()
	for name, data := range files {
		if name != "依赖.lock" && !strings.HasSuffix(name, ".qm") && !strings.HasSuffix(name, ".qm.json") {
			return fs.ErrInvalid
		}
		if err = fresh(stage, name, data); err != nil {
			return err
		}
		written = append(written, name)
	}
	if fi, e := root.Lstat(tmp); e != nil || !os.SameFile(info, fi) {
		return fmt.Errorf("暂存目录已改变")
	}
	if err = renameNew(root, tmp, target); err != nil {
		return err
	}
	published = true
	return stage.Close()
}

func sameContent(root *os.Root, name string, old []byte) error {
	now, err := optional(root, name, 1<<20)
	if err != nil {
		return err
	}
	if (old == nil) != (now == nil) || !bytes.Equal(old, now) {
		return fmt.Errorf("%s 在核对期间发生变化 [E401]", name)
	}
	return nil
}

func writeLock(root *os.Root, old, data []byte) error {
	tmp := ".qimo-" + rand.Text()
	if err := fresh(root, tmp, data); err != nil {
		return err
	}
	if err := sameContent(root, lockFile, old); err != nil {
		root.Remove(tmp)
		return err
	}
	var err error
	if old == nil {
		err = renameNew(root, tmp, lockFile)
	} else {
		err = root.Rename(tmp, lockFile)
	}
	if err != nil {
		root.Remove(tmp)
	}
	return err
}

func (c compiler) lockMap(data []byte) (map[string]string, error) {
	b, err := c.registryQuery("锁", data)
	if err != nil {
		return nil, err
	}
	return decodeLockMap(b)
}

func decodeLockMap(b []byte) (map[string]string, error) {
	var locked map[string]string
	if json.Unmarshal(b, &locked) != nil || locked == nil {
		return nil, fmt.Errorf("项目锁格式错误 [E401]")
	}
	return locked, nil
}

func (c compiler) checkSources(root *os.Root, g registryGraph) error {
	return c.readInstalledFiles(root, g, nil)
}

func (c compiler) readInstalledFiles(root *os.Root, g registryGraph, capture map[string][]byte) error {
	fi, err := root.Lstat("包")
	if err != nil || !fi.IsDir() {
		return fmt.Errorf("包目录无效 [E401]")
	}
	f, err := root.Open("包")
	if err != nil {
		return err
	}
	names, err := f.Readdirnames(len(g.Packages)*2 + 2)
	f.Close()
	if err != nil && !errors.Is(err, io.EOF) || len(names) != len(g.Packages)*2+1 {
		return fmt.Errorf("包目录有未锁定的文件或缺少文件 [E401]")
	}
	listed := map[string]bool{}
	for _, n := range names {
		listed[n] = true
	}
	if !listed["依赖.lock"] {
		return fmt.Errorf("依赖图名无效 [E401]")
	}
	total := 0
	for name, raw := range g.Packages {
		m, err := metadata(raw)
		if err != nil || name != m.Name || !listed[name+".qm"] || !listed[name+".qm.json"] {
			return fmt.Errorf("包名不符 [E401]")
		}
		path := "包/" + name + ".qm"
		source, err := regular(root, path, maxArchive)
		if err != nil {
			return err
		}
		record, err := regular(root, path+".json", 1<<20)
		if err != nil {
			return err
		}
		total += len(source) + len(record)
		if total > 32<<20 {
			return fmt.Errorf("随行版包目录超过 32 MiB [E401]")
		}
		canonical, err := c.registryQuery("源码", map[string]any{"meta": raw, "body": string(source), "record": string(record)})
		if err != nil {
			return err
		}
		if capture != nil {
			if !bytes.Equal(canonical, record) {
				return fmt.Errorf("%s 包元数据格式已改变，拒绝覆盖 [E401]", name)
			}
			capture[name+".qm"] = source
			capture[name+".qm.json"] = record
		}
	}
	return nil
}

// A lock includes only reachable packages plus a digest of the entire solver
// graph. A graph may also contain packages installed for a different entry.
func (c compiler) projectLocks(root *os.Root, src *sources, mode string, machine bool, editor compileSource) error {
	// The editor uses its running front end for the same two read-only
	// validations. Read and verify the current bytes even on index hits.
	metadataQuery := func(action string, data []byte) ([]byte, error) {
		if editor == nil {
			return c.registryQuery(action, data)
		}
		b, err := editor("仓/"+action, data, nil)
		if err != nil {
			return nil, fmt.Errorf("%s校验失败 [E401] %w", action, err)
		}
		return b, nil
	}
	old, err := optional(root, lockFile, 1<<20)
	if err != nil {
		return err
	}
	writing := mode == "锁定"
	if writing {
		for path, code := range src.Files {
			if name, ok := strings.CutPrefix(path, "包/"); ok && strings.HasSuffix(name, ".qm") {
				src.Locks[strings.TrimSuffix(name, ".qm")] = sumText([]byte(code))
			}
		}
	} else {
		if old == nil {
			return fmt.Errorf("请审阅源码后执行锁定 [E401]")
		}
		raw, err := metadataQuery("锁", old)
		if err != nil {
			return err
		}
		src.Locks, err = decodeLockMap(raw)
		if err != nil {
			return err
		}
	}
	graph, err := optional(root, graphFile, 1<<20)
	if err != nil {
		return err
	}
	graphSum := ""
	if graph != nil {
		graphSum = sumText(graph)
	}
	if writing && graphSum != "" {
		src.Locks[":依赖"] = graphSum
	}
	if src.Locks[":依赖"] != graphSum {
		return fmt.Errorf("包图摘要不一致 [E401]")
	}
	if graph != nil {
		raw, err := metadataQuery("图", graph)
		if err != nil {
			return err
		}
		g, err := parseGraph(raw)
		if err != nil {
			return err
		}
		for name, sha := range src.Locks {
			if name == ":依赖" {
				continue
			}
			m, err := metadata(g.Packages[name])
			if err != nil || m.SourceSHA != sha || m.Name != name {
				return fmt.Errorf("%s 在项目锁与依赖图中的摘要不一致 [E401]", name)
			}
		}
		if mode != "" {
			if err = c.checkSources(root, g); err != nil {
				return err
			}
		}
	}
	if mode == "" {
		return nil
	}
	compiled, err := c.registryQuery("编锁", src)
	if err != nil {
		return err
	}
	var actual map[string]string
	if json.Unmarshal(compiled, &actual) != nil || actual == nil || !maps.Equal(actual, src.Locks) {
		return fmt.Errorf("项目锁与实际使用的包不符 [E401]")
	}
	if err = sameContent(root, graphFile, graph); err != nil {
		return err
	}
	if writing {
		err = withRegistryLock(root, lockFile, func() error {
			if e := sameContent(root, graphFile, graph); e != nil {
				return e
			}
			return writeLock(root, old, compiled)
		})
		if err != nil {
			return fmt.Errorf("锁定失败 [E401] %w", err)
		}
		old = compiled
	} else if err = sameContent(root, lockFile, old); err != nil {
		return err
	}
	delete(actual, ":依赖")
	if machine {
		type lockReport struct {
			Schema      string            `json:"schema"`
			OK          bool              `json:"ok"`
			Action      string            `json:"action"`
			Packages    map[string]string `json:"packages"`
			GraphSHA256 string            `json:"graphSHA256"`
			LockSHA256  string            `json:"lockSHA256"`
		}
		return json.NewEncoder(os.Stdout).Encode(lockReport{"qimo/packages/1", true, mode, actual, graphSum, sumText(old)})
	}
	fmt.Println(mode, "通过", len(actual), "个使用中的包", lockFile)
	return nil
}

func (c compiler) locks(argv []string) error {
	machine := len(argv) == 3 && argv[2] == "--json"
	if (len(argv) != 2 && !machine) || argv[1] == "" || strings.HasPrefix(argv[1], "--") {
		return fmt.Errorf("用法 qimo %s 项目 [--json] [E001]", argv[0])
	}
	_, err := c.readProject(argv[1], argv[0], machine)
	if machine && err != nil {
		d := map[string]any{"code": "E401", "file": argv[1], "line": 0, "column": 0, "message": strings.TrimSuffix(err.Error(), " [E401]")}
		if e := json.NewEncoder(os.Stdout).Encode(map[string]any{"schema": "qimo/check/1", "ok": false, "diagnostics": []any{d}}); e != nil {
			return e
		}
		return sys.NewExitError(1)
	}
	return err
}
