// Package main hosts the identical self-hosted compiler that powers the Qimo lab.
// It handles filesystem, repository transport, signature checks and isolated execution.
package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/api"
	"github.com/tetratelabs/wazero/imports/wasi_snapshot_preview1"
	"github.com/tetratelabs/wazero/sys"
)

//go:generate node ../工具/源码铸网.cjs --generate
//go:embed front.wasm
var front []byte

type sources struct {
	Main  string            `json:"main"`
	Files map[string]string `json:"files"`
	Locks map[string]string `json:"locks"`
}

func regular(dir *os.Root, name string, limit int64) ([]byte, error) {
	return readRegular(dir, name, limit, true)
}

func readRegular(dir *os.Root, name string, limit int64, text bool) ([]byte, error) {
	if name == "." || !fs.ValidPath(name) || strings.ContainsAny(name, "\\:\x00") || limit < 0 {
		return nil, fmt.Errorf("路径不在工程内 [E402]")
	}
	cur := ""
	for _, part := range strings.Split(name, "/") {
		cur = filepath.Join(cur, part)
		entry, e := dir.Lstat(cur)
		if e != nil {
			return nil, e
		}
		if entry.Mode()&os.ModeSymlink != 0 || (!entry.IsDir() && !entry.Mode().IsRegular()) {
			return nil, fmt.Errorf("%s 需要普通文件 [E402]", name)
		}
	}
	f, e := dir.Open(filepath.FromSlash(name))
	if e != nil {
		return nil, e
	}
	defer f.Close()
	fi, e := f.Stat()
	if e != nil || !fi.Mode().IsRegular() || fi.Size() > limit {
		return nil, fmt.Errorf("%s 过大或类型不支持 [E402]", name)
	}
	b, e := io.ReadAll(io.LimitReader(f, limit+1))
	if e != nil || int64(len(b)) > limit {
		return nil, fmt.Errorf("%s 读取失败或超过上限 [E402]", name)
	}
	if text && !utf8.Valid(b) {
		return nil, fmt.Errorf("%s 请提供限制以内的 UTF-8 文本 [E402]", name)
	}
	return b, nil
}

type compiler struct {
	ctx context.Context
	rt  wazero.Runtime
	mod wazero.CompiledModule
}

func (frontEnd compiler) project(arg string, flags ...string) ([]byte, error) {
	return frontEnd.readProject(arg, "", false, flags...)
}

func (frontEnd compiler) readProject(arg, mode string, machine bool, flags ...string) ([]byte, error) {
	entry, err := locateSource(arg, nil)
	if err != nil {
		return nil, err
	}
	return frontEnd.readSources(entry, mode, machine, nil, frontEnd.compile, nil, flags...)
}

type compileSource func(string, []byte, []string) ([]byte, error)
type observeSource func(path string, code []byte, err error)

// A directory or explicit manifest selects the declared entry. A .qm file
// selects itself, but @ imports and locks belong to the nearest enclosing
// project, just as in 内核/工程.qm. Never reinterpret a standalone file as
// an entry in an unrelated volume root.
type sourceEntry struct {
	folder, main string
}

func locateSource(arg string, overlay map[string]string) (sourceEntry, error) {
	return locateObservedSource(arg, overlay, nil)
}

func locateObservedSource(arg string, overlay map[string]string, observe observeSource) (sourceEntry, error) {
	abs, e := filepath.Abs(arg)
	if e != nil {
		return sourceEntry{}, e
	}
	entry, e := os.Lstat(abs)
	_, open := overlay[editorKey(abs)]
	if e != nil && (!open || !errors.Is(e, fs.ErrNotExist)) {
		return sourceEntry{}, e
	}
	if entry != nil && entry.Mode()&os.ModeSymlink != 0 {
		return sourceEntry{}, fmt.Errorf("入口不得为链接 [E402]")
	}
	if entry != nil && entry.IsDir() {
		return sourceEntry{folder: abs}, nil
	}
	folder := filepath.Dir(abs)
	if filepath.Base(abs) == "契墨.json" {
		return sourceEntry{folder: folder}, nil
	}
	for dir := folder; dir != filepath.Dir(dir); dir = filepath.Dir(dir) {
		path := filepath.Join(dir, "契墨.json")
		manifest, err := os.Lstat(path)
		if observe != nil {
			observe(path, nil, err)
		}
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return sourceEntry{}, err
		}
		if !manifest.Mode().IsRegular() || manifest.Size() > 1<<20 {
			return sourceEntry{}, fmt.Errorf("契墨.json 须为不超过 1 MiB 的普通文件 [E402]")
		}
		name, err := filepath.Rel(dir, abs)
		if err != nil {
			return sourceEntry{}, err
		}
		return sourceEntry{dir, filepath.ToSlash(name)}, nil
	}
	return sourceEntry{folder, filepath.Base(abs)}, nil
}

// The LSP host supplies in-memory UTF-8 overlays and captures all compiler output.
// Resolve imports and package locks in the same order as command-line builds.
func (frontEnd compiler) readSources(entry sourceEntry, mode string, machine bool, overlay map[string]string, call compileSource, observe observeSource, flags ...string) ([]byte, error) {
	folder, main := entry.folder, entry.main
	root, e := os.OpenRoot(folder)
	if e != nil {
		return nil, e
	}
	defer root.Close()
	if main == "" {
		main = "主程序.qm"
		if _, err := root.Lstat("契墨.json"); err == nil {
			b, e := regular(root, "契墨.json", 1<<20)
			if e != nil {
				return nil, e
			}
			var m struct {
				Main string `json:"入口"`
			}
			if json.Unmarshal(bytes.TrimPrefix(b, []byte("\xef\xbb\xbf")), &m) != nil || !strings.HasSuffix(m.Main, ".qm") {
				return nil, fmt.Errorf("契墨.json 需要有效入口 [E402]")
			}
			// Accept explicit current-directory components as the native
			// compiler does. Preserve empty and ".." components for rejection.
			parts := strings.Split(strings.ReplaceAll(m.Main, "\\", "/"), "/")
			kept := parts[:0]
			for _, part := range parts {
				if part != "." {
					kept = append(kept, part)
				}
			}
			main = strings.Join(kept, "/")
		} else if !errors.Is(err, fs.ErrNotExist) {
			return nil, err
		}
	}
	if !fs.ValidPath(main) || strings.ContainsAny(main, "\\:") || !strings.HasSuffix(main, ".qm") {
		return nil, fmt.Errorf("无效的工程入口 [E402]")
	}
	read := func(name string, limit int64) ([]byte, error) {
		if err := frontEnd.ctx.Err(); err != nil {
			return nil, err
		}
		if overlay != nil && fs.ValidPath(name) && !strings.ContainsAny(name, "\\:\x00") {
			if text, ok := overlay[editorKey(filepath.Join(folder, filepath.FromSlash(name)))]; ok {
				if int64(len(text)) > limit {
					return nil, fmt.Errorf("%s 源码过大 [E402]", name)
				}
				return []byte(text), nil
			}
		}
		return regular(root, name, limit)
	}
	code, e := read(main, 4<<20)
	if e != nil {
		return nil, e
	}
	src := sources{main, map[string]string{main: string(code)}, map[string]string{}}
	// The Qimo lexer discovers imports and the entry's optional icon. Never
	// enumerate the directory or follow a path found in a comment or string.
	level := map[string]string{}
	iconRead := false
	if bytes.Contains(code, []byte("引入")) || bytes.Contains(code, []byte("铭牌")) {
		level[main] = string(code)
	}
	total := len(code)
	needLocks := false
	for depth := 0; len(level) > 0; depth++ {
		if depth >= 32 {
			return nil, fmt.Errorf("引入深度超过限制 [E402]")
		}
		input, e := json.Marshal(level)
		if e != nil {
			return nil, e
		}
		b, e := call("工程/直接依赖", input, flags)
		if e != nil {
			return nil, e
		}
		var requested []string
		if json.Unmarshal(b, &requested) != nil || requested == nil {
			return nil, fmt.Errorf("没有有效的依赖清单 [E402]")
		}
		level = map[string]string{}
		for _, name := range requested {
			if _, ok := src.Files[name]; ok {
				continue
			}
			if strings.HasSuffix(strings.ToLower(name), ".ico") {
				if depth != 0 || iconRead || len(src.Files) >= 1024 {
					return nil, fmt.Errorf("只允许入口声明一份图标 [E402]")
				}
				raw, err := readRegular(root, name, 2<<20, false)
				if observe != nil && fs.ValidPath(name) && !strings.ContainsAny(name, "\\:\x00") {
					observe(filepath.Join(folder, filepath.FromSlash(name)), raw, err)
				}
				if err != nil {
					return nil, fmt.Errorf("读取入口图标 %s %w [E402]", name, err)
				}
				src.Files[name] = base64.StdEncoding.EncodeToString(raw)
				iconRead = true
				continue
			}
			if !strings.HasSuffix(name, ".qm") || len(src.Files) >= 1024 {
				return nil, fmt.Errorf("无效或过多的依赖 [E402]")
			}
			if strings.HasPrefix(name, "包/") {
				needLocks = true
			}
			text, e := read(name, (4<<20)-int64(total))
			// The editor must also know which missing import can repair a
			// broken project when a new, unsaved document is opened.
			if observe != nil && fs.ValidPath(name) && !strings.ContainsAny(name, "\\:\x00") {
				observe(filepath.Join(folder, filepath.FromSlash(name)), text, e)
			}
			if e != nil {
				return nil, fmt.Errorf("读取依赖 %s %w [E402]", name, e)
			}
			total += len(text)
			src.Files[name] = string(text)
			if bytes.Contains(text, []byte("引入")) {
				level[name] = string(text)
			}
		}
	}
	if observe != nil {
		observe(filepath.Join(folder, filepath.FromSlash(graphFile)), nil, nil)
	}
	if !needLocks && mode == "" {
		if _, err := root.Lstat(filepath.FromSlash(graphFile)); err == nil {
			needLocks = true
		} else if !errors.Is(err, fs.ErrNotExist) {
			return nil, err
		}
	}
	if needLocks || mode != "" {
		if observe != nil {
			observe(filepath.Join(folder, lockFile), nil, nil)
		}
		var editor compileSource
		if overlay != nil && mode == "" {
			editor = call
		}
		if err := frontEnd.projectLocks(root, &src, mode, machine, editor); err != nil {
			return nil, err
		}
	}
	return json.Marshal(src)
}

type limitWriter struct {
	w        io.Writer
	left     int
	exceeded bool
}

func (w *limitWriter) Write(b []byte) (int, error) {
	if len(b) > w.left {
		w.exceeded = true
		return 0, fmt.Errorf("输出超过上限 [E305]")
	}
	w.left -= len(b)
	return w.w.Write(b)
}

func verify(mod wazero.CompiledModule) error {
	return verifyModule(mod, false)
}

func verifyModule(mod wazero.CompiledModule, box bool) error {
	start := mod.ExportedFunctions()["_start"]
	mem := mod.ExportedMemories()["memory"]
	if len(mod.ImportedMemories()) != 0 || mem == nil || start == nil || len(start.ParamTypes()) != 0 || len(start.ResultTypes()) != 0 {
		return fmt.Errorf("需要无外部内存的 WASI 程序 [E305]")
	}
	if max, ok := mem.Max(); !ok || max > 4096 {
		return fmt.Errorf("内存上限超过 256 MiB [E305]")
	}
	// Check the exact ABI, including widths, before registering a private host.
	type required struct {
		module, function string
		width            api.ValueType
		params, results  int
	}
	const wasi = "wasi_snapshot_preview1"
	wanted := []required{
		{wasi, "fd_write", api.ValueTypeI32, 4, 1},
		{wasi, "fd_read", api.ValueTypeI32, 4, 1},
		{wasi, "proc_exit", api.ValueTypeI32, 1, 0},
		{wasi, "args_sizes_get", api.ValueTypeI32, 2, 1},
		{wasi, "args_get", api.ValueTypeI32, 2, 1},
		{wasi, "random_get", api.ValueTypeI32, 2, 1},
	}
	if box {
		wanted = append(wanted, required{"qimo_memory_v1", "exchange", api.ValueTypeI64, 6, 1})
	}
	imports := mod.ImportedFunctions()
	if len(imports) != len(wanted) {
		return fmt.Errorf("宿主接口数量不符 [E305]")
	}
	for i, f := range imports {
		name, call, ok := f.Import()
		want := wanted[i]
		if !ok || want.module != name || want.function != call || len(f.ParamTypes()) != want.params || len(f.ResultTypes()) != want.results {
			return fmt.Errorf("宿主接口 %d 不符 [E305]", i)
		}
		for _, types := range [][]api.ValueType{f.ParamTypes(), f.ResultTypes()} {
			for _, t := range types {
				if t != want.width {
					return fmt.Errorf("宿主接口 %d 参数宽度不符 [E305]", i)
				}
			}
		}
	}
	return nil
}

func run(ctx context.Context, rt wazero.Runtime, compiled wazero.CompiledModule, args []string, input io.Reader, output, errorsTo io.Writer, limit int) error {
	return runModule(ctx, rt, compiled, args, input, output, errorsTo, limit, false)
}

func moduleConfig(args []string, input io.Reader, output, errorsTo io.Writer) wazero.ModuleConfig {
	return wazero.NewModuleConfig().WithName("").WithArgs(append([]string{"qimo"}, args...)...).
		WithStdin(input).WithStdout(output).WithStderr(errorsTo).WithRandSource(rand.Reader)
}

func runModule(ctx context.Context, rt wazero.Runtime, compiled wazero.CompiledModule, args []string, input io.Reader, output, errorsTo io.Writer, limit int, box bool) error {
	if e := verifyModule(compiled, box); e != nil {
		return e
	}
	dst := &limitWriter{w: output, left: limit}
	errOut := &limitWriter{w: errorsTo, left: 1 << 20}
	mod, e := rt.InstantiateModule(ctx, compiled, moduleConfig(args, input, dst, errOut))
	if mod != nil {
		mod.Close(ctx)
	}
	if ctx.Err() != nil {
		return fmt.Errorf("运行超时 [E305]")
	}
	if dst.exceeded || errOut.exceeded {
		return fmt.Errorf("输出超过上限 [E305]")
	}
	var exit *sys.ExitError
	if errors.As(e, &exit) && exit.ExitCode() == 0 {
		return nil
	}
	return e
}
func (frontEnd compiler) compile(cmd string, src []byte, extra []string) ([]byte, error) {
	var out bytes.Buffer
	if e := run(frontEnd.ctx, frontEnd.rt, frontEnd.mod, append([]string{cmd}, extra...), bytes.NewReader(src), &out, os.Stderr, 32<<20); e != nil {
		if (cmd == "工程/直接依赖" || reportCommand(strings.TrimPrefix(cmd, "工程/")) || checkCommand(strings.TrimPrefix(cmd, "工程/")) || cmd == "说明") && json.Valid(out.Bytes()) {
			if _, w := os.Stdout.Write(out.Bytes()); w != nil {
				return nil, w
			}
		}
		return nil, e
	}
	return out.Bytes(), nil
}

// The execution branch uses an empty target for "运行". A malformed export
// request must never be interpreted as permission to run the project.
func wasmBuildArgs(args []string) (path, command string, err error) {
	if len(args) < 1 || len(args) > 2 || strings.HasPrefix(args[0], "--") ||
		!strings.HasSuffix(args[0], ".wasm") || len(args) == 2 && args[1] != "--测试" {
		return "", "", fmt.Errorf("用法 qimo 网编 项目 新文件.wasm [--测试] [E001]")
	}
	if len(args) == 2 {
		return args[0], "测试", nil
	}
	return args[0], "运行", nil
}

func writeNew(target string, code []byte) error {
	if !strings.HasSuffix(target, ".wasm") {
		return fmt.Errorf("请用 .wasm 作为文件后缀 [E001]")
	}
	f, e := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	if e != nil {
		return e
	}
	_, e = f.Write(code)
	ce := f.Close()
	if e != nil {
		return e
	}
	return ce
}

// A guest may be waiting on stdin when its deadline expires. Never hand the
// guest memory buffer to a goroutine that could outlive the module.
type deadlineInput struct {
	ctx context.Context
	r   io.Reader
}

func (s deadlineInput) Read(p []byte) (int, error) {
	if s.ctx.Err() != nil {
		return 0, s.ctx.Err()
	}
	if len(p) == 0 {
		return 0, nil
	}
	type outcome struct {
		n   int
		err error
	}
	buf := make([]byte, min(len(p), 64<<10))
	done := make(chan outcome, 1)
	go func() { n, err := s.r.Read(buf); done <- outcome{n, err} }()
	select {
	case result := <-done:
		return copy(p, buf[:result.n]), result.err
	case <-s.ctx.Done():
		return 0, s.ctx.Err()
	}
}

// Keep raw data and authorization independent. Diff and coverage happen in the
// same Qimo implementation as the desktop CLI, before any user program is run.
func (frontEnd compiler) change(argv []string) error {
	if len(argv) < 4 {
		return fmt.Errorf("用法 qimo 变更 原项目 新项目 规则 [--明细 CSV] [--严约 约定] [--限改 约定|--禁止改值|--禁止变化] [--报告 新文件] [--json|--样本] [E001]")
	}
	input := map[string]string{"明细": "", "约": ""}
	var dest, ruleGate string
	has := map[string]bool{}
	for i := 4; i < len(argv); i++ {
		flag := argv[i]
		if has[flag] {
			return fmt.Errorf("重复选项 [E001]")
		}
		has[flag] = true
		if flag == "--json" || flag == "--样本" {
			if has["--json"] && has["--样本"] {
				return fmt.Errorf("--json 和 --样本 不能同时使用 [E001]")
			}
			continue
		}
		if flag == "--禁止改值" || flag == "--禁止变化" {
			if ruleGate != "" || has["--限改"] {
				return fmt.Errorf("变更只接受一种限制 [E001]")
			}
			ruleGate = flag
			continue
		}
		if flag == "--报告" {
			if i+1 == len(argv) || argv[i+1] == "" || strings.HasPrefix(argv[i+1], "--") {
				return fmt.Errorf("请指定新的报告文件 [E001]")
			}
			i++
			dest = argv[i]
			continue
		}
		if flag == "--限改" && ruleGate != "" {
			return fmt.Errorf("变更只接受一种限制 [E001]")
		}
		key, ok := map[string]string{"--明细": "明细", "--严约": "约", "--限改": "限改"}[flag]
		if !ok || i+1 == len(argv) || strings.HasPrefix(argv[i+1], "--") {
			return fmt.Errorf("未知选项或缺少值 [E001]")
		}
		i++
		path, err := filepath.Abs(argv[i])
		if err != nil {
			return err
		}
		dir, err := os.OpenRoot(filepath.Dir(path))
		if err != nil {
			return err
		}
		b, err := regular(dir, filepath.Base(path), 256<<10)
		dir.Close()
		if err != nil {
			return err
		}
		if strings.TrimSpace(string(b)) == "" {
			return fmt.Errorf("%s 文件为空 [E206]", flag)
		}
		input[key] = string(b)
	}
	for i, key := range []string{"旧", "新"} {
		p, err := frontEnd.project(argv[i+1])
		if err != nil {
			return err
		}
		input[key] = string(p)
	}
	b, err := json.Marshal(input)
	if err != nil {
		return err
	}
	if len(b) > 16<<20 {
		return fmt.Errorf("变更材料超过 16 MiB [E402]")
	}
	extra := []string{argv[3]}
	if ruleGate != "" {
		extra = append(extra, ruleGate)
	}
	resp, err := frontEnd.compile("工程/变更单", b, extra)
	if err != nil {
		return err
	}
	var report struct {
		Summary string
		HTML    string
		Data    json.RawMessage
	}
	var gate struct {
		OK     bool
		Schema string
		Tests  string
	}
	if json.Unmarshal(resp, &report) != nil || json.Unmarshal(report.Data, &gate) != nil || gate.Schema != "qimo/change/1" || report.HTML == "" {
		return fmt.Errorf("变更单格式错误 [E313]")
	}
	if dest != "" {
		if err = publishBox(dest, []byte(report.HTML)); err != nil {
			return fmt.Errorf("无法新建变更报告 [E001] %w", err)
		}
	}
	if has["--json"] {
		_, err = fmt.Println(string(report.Data))
	} else if has["--样本"] {
		if gate.Tests == "" {
			gate.Tests = "# 没有发生变化的区域。"
		}
		_, err = fmt.Println(gate.Tests)
	} else {
		_, err = fmt.Println(report.Summary)
	}
	if err != nil {
		return err
	}
	if !gate.OK {
		return sys.NewExitError(1)
	}
	return nil
}

// Pass diagnostic choices to both compiler phases. The host formats only errors
// that occur before the compiler can read a project (e.g. a missing file).
func checkCommand(cmd string) bool {
	return cmd == "检查" || cmd == "权限" || cmd == "严查" || cmd == "资源检查"
}

func reportCommand(cmd string) bool {
	return cmd == "体检" || cmd == "目标" || cmd == "中间码"
}

func (frontEnd compiler) check(cmd string, argv []string) error {
	var project string
	var flags []string
	var en, machine, invalid bool
	// Report commands require the project first. Scan all arguments even on
	// failure so an invalid option cannot suppress a requested JSON diagnostic.
	report := reportCommand(cmd)
	test := false
	for i, arg := range argv {
		switch {
		case cmd == "中间码" && arg == "--测试" && !test && i > 0:
			test = true
		case arg == "--en" && !en && !report:
			en = true
			flags = append(flags, arg)
		case arg == "--json" && !machine:
			machine = true
			if report && i == 0 {
				invalid = true
			}
			flags = append(flags, arg)
		case project == "" && arg != "" && !strings.HasPrefix(arg, "--"):
			project = arg
		default:
			invalid = true
		}
	}
	var input []byte
	var err error
	if project == "" || invalid {
		if cmd == "中间码" {
			err = fmt.Errorf("用法 qimo 中间码 项目 [--测试] [--json] [E001]")
		} else if report {
			err = fmt.Errorf("用法 qimo %s 项目 [--json] [E001]", cmd)
		} else {
			err = fmt.Errorf("用法 qimo %s 项目 [--en] [--json] [E001]", cmd)
		}
	} else {
		input, err = frontEnd.project(project, flags...)
	}
	if err != nil {
		var exit *sys.ExitError
		if errors.As(err, &exit) {
			return err
		}
		code := "E402"
		if project == "" || invalid {
			code = "E001"
		} else if strings.HasSuffix(err.Error(), "[E401]") {
			code = "E401"
		}
		original := strings.TrimSuffix(err.Error(), " ["+code+"]")
		msg := original
		if en {
			msg = "Cannot read the project. Check the manifest, entry file and dependencies."
			if b, e := frontEnd.compile("说明", nil, []string{code, "--en", "--json"}); e == nil {
				var item struct{ Title, Remedy string }
				if json.Unmarshal(b, &item) == nil && item.Title != "" {
					msg = item.Title + ". " + item.Remedy
				}
			}
		}
		if machine {
			d := map[string]any{"code": code, "file": project, "line": 0, "column": 0, "message": msg}
			if en {
				d["originalMessage"] = original
			}
			if e := json.NewEncoder(os.Stdout).Encode(map[string]any{"schema": "qimo/check/1", "ok": false, "diagnostics": []any{d}}); e != nil {
				return e
			}
			return sys.NewExitError(1)
		}
		if en {
			return fmt.Errorf("[%s] %s\n  %s", code, msg, original)
		}
		return fmt.Errorf("%s [%s]", original, code)
	}
	// --测试 selects the entry point and must not reach the dependency scanner.
	if test {
		flags = append(flags, "--测试")
	}
	data, err := frontEnd.compile("工程/"+cmd, input, flags)
	if err != nil {
		return err
	}
	_, err = os.Stdout.Write(data)
	return err
}

// A command's help flag must immediately follow its name. Arguments after
// the project path belong to the program, including --help and --en.
func helpAlias(argv []string) []string {
	if len(argv) == 0 {
		return []string{"帮助"}
	}
	if argv[0] == "--help" || argv[0] == "-h" {
		return append([]string{"帮助"}, argv[1:]...)
	}
	if len(argv) >= 2 && argv[0] != "帮助" && (argv[1] == "--help" || argv[1] == "-h") {
		return append([]string{"帮助", argv[0]}, argv[2:]...)
	}
	return argv
}

func command(argv []string) error {
	if len(argv) > 1 && argv[0] == "--en" {
		args := helpAlias(argv[1:])
		if checkCommand(args[0]) || args[0] == "说明" || args[0] == "语言服务" || args[0] == "帮助" {
			argv = append(append([]string(nil), args...), "--en")
		}
	} else {
		argv = helpAlias(argv)
	}
	cmd := argv[0]
	if cmd == "版本" || cmd == "--version" {
		if len(argv) > 2 || len(argv) == 2 && argv[1] != "--json" {
			return fmt.Errorf("用法 qimo 版本 [--json] [E001]")
		}
		if len(argv) == 2 && argv[1] == "--json" {
			return json.NewEncoder(os.Stdout).Encode(map[string]any{"schema": "qimo/portable/1", "version": "1.0.0", "build": "20261228", "target": runtime.GOOS + "-" + runtime.GOARCH, "compilerSHA256": fmt.Sprintf("%x", sha256.Sum256(front)), "execution": "WASI Preview 1", "isolation": isolation()})
		}
		fmt.Println("契墨 Qimo 1.0.0", runtime.GOOS, runtime.GOARCH, "· WASI")
		return nil
	}
	budget := 90 * time.Second
	if cmd == "沙箱" || cmd == "--内存源卷" {
		budget = 160 * time.Second
	}
	ctx, cancel := context.WithTimeout(context.Background(), budget)
	defer cancel()
	rt := wazero.NewRuntimeWithConfig(ctx, wazero.NewRuntimeConfig().WithMemoryLimitPages(4096).WithCloseOnContextDone(true))
	defer rt.Close(ctx)
	if _, e := wasi_snapshot_preview1.Instantiate(ctx, rt); e != nil {
		return e
	}
	compiled, err := rt.CompileModule(ctx, front)
	if err != nil {
		return err
	}
	defer compiled.Close(ctx)
	frontEnd := compiler{ctx, rt, compiled}
	if cmd == "帮助" {
		return run(ctx, rt, compiled, append([]string{"随行帮助"}, argv[1:]...), bytes.NewReader(nil), os.Stdout, os.Stderr, 1<<20)
	}
	if cmd == "新建" {
		return frontEnd.newProject(argv)
	}
	if cmd == "制包" || cmd == "装包" || cmd == "列包" {
		return frontEnd.localPackage(argv)
	}
	if cmd == "语言服务" {
		if len(argv) > 2 || len(argv) == 2 && argv[1] != "--en" {
			return fmt.Errorf("用法 qimo 语言服务 [--en] [E001]")
		}
		// The service can remain idle indefinitely. Each request has its own budget.
		frontEnd.ctx = context.WithoutCancel(ctx)
		return frontEnd.languageService(os.Stdin, os.Stdout, len(argv) == 2)
	}
	if cmd == "--内存源卷" && len(argv) == 1 {
		return frontEnd.boxWorker()
	}
	if cmd == "沙箱" {
		return frontEnd.sandbox(argv)
	}
	if cmd == "--重放源卷" && len(argv) == 1 {
		return frontEnd.sampleWorker()
	}
	if cmd == "接口快照" || cmd == "兼容" {
		return frontEnd.snapshot(argv)
	}
	if cmd == "刻印" {
		return frontEnd.imprint(argv)
	}
	if cmd == "守约" || cmd == "严守" {
		return frontEnd.agreement(argv)
	}
	if cmd == "原编" || cmd == "构建" && len(argv) >= 3 && !strings.HasSuffix(argv[2], ".wasm") {
		return frontEnd.buildNative(argv)
	}
	if cmd == "密钥" {
		return generateRegistryKey(argv)
	}
	if cmd == "签库" {
		return frontEnd.signRepository(argv)
	}
	if cmd == "入库" || cmd == "撤回" || cmd == "弃用" {
		return frontEnd.updateRepository(argv)
	}
	if cmd == "--入库验测" && len(argv) == 1 {
		return frontEnd.uploadTestWorker()
	}
	if cmd == "取包" || cmd == "逛包" || cmd == "复装" || cmd == "验库" || cmd == "加包" || cmd == "升包" || cmd == "删包" {
		return frontEnd.registry(argv)
	}
	if cmd == "锁定" || cmd == "核包" {
		return frontEnd.locks(argv)
	}
	if checkCommand(cmd) || reportCommand(cmd) {
		return frontEnd.check(cmd, argv[1:])
	}
	if cmd == "格式" || cmd == "助写" {
		if len(argv) < 2 || len(argv) > 3 || cmd == "格式" && (len(argv) == 3 && argv[2] != "--检查" || !strings.HasSuffix(argv[1], ".qm") && !strings.HasSuffix(argv[1], ".qmc")) {
			return fmt.Errorf("用法 qimo 格式 文件.qm [--检查] 或 qimo 助写 需求.txt [新提示.md] [E001]")
		}
		text, err := readTextFile(argv[1], 8<<20)
		if err != nil {
			return err
		}
		out, err := frontEnd.compile(cmd, text, nil)
		if err != nil {
			return err
		}
		if len(argv) == 3 {
			if cmd == "助写" {
				return publishBox(argv[2], out)
			}
			if !bytes.Equal(text, out) {
				return fmt.Errorf("%s 需要格式化 [E100]", argv[1])
			}
			fmt.Println("格式一致", argv[1])
			return nil
		}
		_, err = os.Stdout.Write(out)
		return err
	}
	if cmd == "变更" {
		return frontEnd.change(argv)
	}
	var input []byte
	var e error
	var args, programArgs []string
	var path string
	self := cmd == "自检"
	if self {
		if len(argv) != 1 {
			return fmt.Errorf("用法 qimo 自检 [E001]")
		}
		input = []byte("单位 册\n函数 借出（库存：册，借阅：册） → 册 要求 借阅 ≤ 库存 保证 结果 + 借阅 == 库存 { 返回 库存 - 借阅 }\n输出（借出（10册，3册））\n")
		cmd = "运行"
	} else if cmd == "说明" {
		args = argv[1:]
	} else {
		if len(argv) < 2 {
			return fmt.Errorf("缺少项目 [E001]")
		}
		args = argv[2:]
		switch cmd {
		case "网编", "构建":
			path, cmd, e = wasmBuildArgs(args)
			if e != nil {
				return e
			}
			args = nil
		case "运行":
			cmd = "运行"
			programArgs = args
			if len(programArgs) > 0 && programArgs[0] == "--" {
				programArgs = programArgs[1:]
			}
			args = nil
		case "测试", "判表", "契单", "布局":
			if len(args) != 0 {
				return fmt.Errorf("多余的参数 [E001]")
			}
		case "反推", "试判", "求变", "趋势", "生成测试":
			if len(args) < 1 {
				return fmt.Errorf("缺少表名 [E001]")
			}
		default:
			return fmt.Errorf("不支持的随行命令，请用 qimo 帮助 [E001]")
		}
		input, e = frontEnd.project(argv[1])
		if e != nil {
			return e
		}
		cmd = "工程/" + cmd
	}
	data, e := frontEnd.compile(cmd, input, args)
	if e != nil {
		return e
	}
	if cmd != "工程/运行" && cmd != "工程/测试" && !self {
		_, e = os.Stdout.Write(data)
		return e
	}
	program, e := base64.StdEncoding.Strict().DecodeString(strings.TrimSpace(string(data)))
	if e != nil {
		return fmt.Errorf("无效的编译产物 [E510]")
	}
	module, e := rt.CompileModule(ctx, program)
	if e != nil {
		return e
	}
	defer module.Close(ctx)
	if e := verify(module); e != nil {
		return e
	}
	if path != "" {
		return writeNew(path, program)
	}
	// No project handles remain open. Apply the host policy only after the files and
	// executable sections are ready. A requested isolation failure always stops.
	if e := isolate(); e != nil {
		return fmt.Errorf("无法启用运行隔离 [E305] %w", e)
	}
	guest, stop := context.WithTimeout(ctx, 30*time.Second)
	defer stop()
	var probe bytes.Buffer
	var dest io.Writer = os.Stdout
	if self {
		dest = &probe
	}
	e = run(guest, rt, module, programArgs, deadlineInput{guest, os.Stdin}, dest, os.Stderr, 16<<20)
	if e == nil && self {
		if probe.String() != "7册\n" {
			return fmt.Errorf("自检输出不符 [E313]")
		}
		fmt.Println("自检通过 · 7册 ·", isolation())
	}
	if e == nil && cmd == "工程/测试" {
		fmt.Println("测试完成")
	}
	return e
}
func reportCommandError(err error, stderr io.Writer) int {
	code := 1
	var exit *sys.ExitError
	if errors.As(err, &exit) && exit.ExitCode() > 0 && exit.ExitCode() <= 255 {
		code = int(exit.ExitCode())
		// A direct guest exit already wrote its diagnostic or JSON response.
		// Workers capture diagnostics in a wrapper which must reach the user.
		if _, direct := err.(*sys.ExitError); direct {
			return code
		}
	}
	fmt.Fprintln(stderr, "契墨 ", err)
	return code
}

func main() {
	if err := command(os.Args[1:]); err != nil {
		os.Exit(reportCommandError(err, os.Stderr))
	}
}
