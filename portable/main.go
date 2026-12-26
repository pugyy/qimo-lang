// Package main hosts the identical self-hosted compiler that powers the Qimo lab.
// Only the input transport and the five WASI calls are platform glue.
package main

import (
	"bytes"
	"context"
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
	"github.com/tetratelabs/wazero/imports/wasi_snapshot_preview1"
	"github.com/tetratelabs/wazero/sys"
)

//go:generate go run ./internal/extract
//go:embed front.wasm
var front []byte

type sources struct {
	Main  string            `json:"main"`
	Files map[string]string `json:"files"`
	Locks map[string]string `json:"locks"`
}

func regular(dir *os.Root, name string, limit int64) ([]byte, error) {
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
	if e != nil || int64(len(b)) > limit || !utf8.Valid(b) {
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
	abs, e := filepath.Abs(arg)
	if e != nil {
		return nil, e
	}
	entry, e := os.Lstat(abs)
	if e != nil {
		return nil, e
	}
	if entry.Mode()&os.ModeSymlink != 0 {
		return nil, fmt.Errorf("入口不得为链接 [E402]")
	}
	folder, main := abs, ""
	if !entry.IsDir() {
		folder = filepath.Dir(abs)
		if filepath.Base(abs) != "契墨.json" {
			main = filepath.Base(abs)
		}
	}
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
			if json.Unmarshal(bytes.TrimPrefix(b, []byte("\xef\xbb\xbf")), &m) != nil || m.Main == "" {
				return nil, fmt.Errorf("契墨.json 需要有效入口 [E402]")
			}
			main = strings.ReplaceAll(m.Main, "\\", "/")
		} else if !errors.Is(err, fs.ErrNotExist) {
			return nil, err
		}
	}
	if !fs.ValidPath(main) || strings.ContainsAny(main, "\\:") || !strings.HasSuffix(main, ".qm") {
		return nil, fmt.Errorf("无效的工程入口 [E402]")
	}
	code, e := regular(root, main, 4<<20)
	if e != nil {
		return nil, e
	}
	src := sources{main, map[string]string{main: string(code)}, map[string]string{}}
	// Ask the Qimo lexer for one level of imports at a time. Never scan the
	// working directory or guess filenames by matching strings in comments.
	level := map[string]string{}
	if bytes.Contains(code, []byte("引入")) {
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
		b, e := frontEnd.compile("工程/直接依赖", input, flags)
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
			if !strings.HasSuffix(name, ".qm") || len(src.Files) >= 1024 {
				return nil, fmt.Errorf("无效或过多的依赖 [E402]")
			}
			if strings.HasPrefix(name, "包/") {
				needLocks = true
			}
			text, e := regular(root, name, (4<<20)-int64(total))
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
	if needLocks {
		if _, e := root.Lstat("契墨.lock"); e == nil {
			b, e := regular(root, "契墨.lock", 1<<20)
			if e != nil {
				return nil, e
			}
			if json.Unmarshal(bytes.TrimPrefix(b, []byte("\xef\xbb\xbf")), &src.Locks) != nil || src.Locks == nil {
				return nil, fmt.Errorf("无效的包锁 [E401]")
			}
		} else if !errors.Is(e, fs.ErrNotExist) {
			return nil, e
		}
		_, graphErr := root.Lstat(filepath.FromSlash("包/依赖.lock"))
		if _, ok := src.Locks[":依赖"]; ok || graphErr == nil {
			b, e := regular(root, "包/依赖.lock", 1<<20)
			if e != nil || fmt.Sprintf("%x", sha256.Sum256(b)) != src.Locks[":依赖"] {
				return nil, fmt.Errorf("包图摘要不一致 [E401]")
			}
			type item struct{ SourceSHA string }
			var graph struct {
				Format   int
				Packages map[string]item
			}
			if json.Unmarshal(bytes.TrimPrefix(b, []byte("\xef\xbb\xbf")), &graph) != nil || graph.Format != 2 || graph.Packages == nil {
				return nil, fmt.Errorf("包图无效 [E401]")
			}
			if len(graph.Packages)+1 != len(src.Locks) {
				return nil, fmt.Errorf("包锁条目不完整 [E401]")
			}
			for n, sum := range src.Locks {
				if n != ":依赖" && graph.Packages[n].SourceSHA != sum {
					return nil, fmt.Errorf("包锁与图不一致 [E401]")
				}
			}
		} else if graphErr != nil && !errors.Is(graphErr, fs.ErrNotExist) {
			return nil, graphErr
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
	if len(mod.ImportedMemories()) != 0 || mod.ExportedFunctions()["_start"] == nil {
		return fmt.Errorf("需要无外部内存的 WASI 程序 [E305]")
	}
	for _, f := range mod.ImportedFunctions() {
		name, call, _ := f.Import()
		if name != "wasi_snapshot_preview1" {
			return fmt.Errorf("非 WASI 导入 [E305]")
		}
		switch call {
		case "fd_read", "fd_write", "args_get", "args_sizes_get", "proc_exit":
		default:
			return fmt.Errorf("拒绝额外的宿主能力 %q [E305]", call)
		}
	}
	return nil
}
func run(ctx context.Context, rt wazero.Runtime, compiled wazero.CompiledModule, args []string, input io.Reader, output, errorsTo io.Writer, limit int) error {
	if e := verify(compiled); e != nil {
		return e
	}
	dst := &limitWriter{w: output, left: limit}
	errOut := &limitWriter{w: errorsTo, left: 1 << 20}
	config := wazero.NewModuleConfig().WithName("").WithArgs(append([]string{"qimo"}, args...)...).WithStdin(input).WithStdout(dst).WithStderr(errOut)
	mod, e := rt.InstantiateModule(ctx, compiled, config)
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
		if (cmd == "工程/直接依赖" || cmd == "工程/检查" || cmd == "说明") && json.Valid(out.Bytes()) {
			if _, w := os.Stdout.Write(out.Bytes()); w != nil {
				return nil, w
			}
		}
		return nil, e
	}
	return out.Bytes(), nil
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
		return fmt.Errorf("用法 qimo 变更 原项目 新项目 规则 [--明细 CSV] [--严约 约定] [--限改 约定] [--json] [E001]")
	}
	input := map[string]string{"明细": "", "约": ""}
	has := map[string]bool{}
	for i := 4; i < len(argv); i++ {
		flag := argv[i]
		if has[flag] {
			return fmt.Errorf("重复选项 [E001]")
		}
		has[flag] = true
		if flag == "--json" {
			continue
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
	resp, err := frontEnd.compile("工程/变更单", b, []string{argv[3]})
	if err != nil {
		return err
	}
	var report struct {
		Summary string
		Data    json.RawMessage
	}
	var gate struct {
		OK     bool
		Schema string
	}
	if json.Unmarshal(resp, &report) != nil || json.Unmarshal(report.Data, &gate) != nil || gate.Schema == "" {
		return fmt.Errorf("变更单格式错误 [E313]")
	}
	if has["--json"] {
		_, err = fmt.Println(string(report.Data))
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
func (frontEnd compiler) check(argv []string) error {
	var project string
	var flags []string
	var en, machine, invalid bool
	for _, arg := range argv {
		switch {
		case arg == "--en" && !en:
			en = true
			flags = append(flags, arg)
		case arg == "--json" && !machine:
			machine = true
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
		err = fmt.Errorf("用法 qimo 检查 项目 [--en] [--json] [E001]")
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
	data, err := frontEnd.compile("工程/检查", input, flags)
	if err != nil {
		return err
	}
	_, err = os.Stdout.Write(data)
	return err
}

func command(argv []string) error {
	if len(argv) == 0 || argv[0] == "帮助" || argv[0] == "--help" {
		fmt.Print("契墨 Qimo V1.0.0 · 随行版\nqimo 检查 项目 [--en] [--json]\nqimo 运行|测试 项目 [-- 参数...]\nqimo 网编 项目 新文件.wasm [--测试]\nqimo 原编 项目 新文件 [--目标 linux-x64|macos-arm64] [--测试]\nqimo 目标 项目 [--json]\nqimo 变更 原项目 新项目 规则 [--明细 CSV] [--严约 约定] [--限改 约定] [--json]\nqimo 判表|反推|试判|求变|趋势|生成测试 项目 [表名 参数...]\nqimo 说明 [词条] [--en] [--json]  ·  qimo 自检  ·  qimo 版本 --json\n运行和测试使用隔离的 WASI 接口。原编成品是独立程序。窗口和 SQLite 应用请在 Windows 原生版构建。\n")
		return nil
	}
	if len(argv) > 1 && argv[0] == "--en" && (argv[1] == "检查" || argv[1] == "说明") {
		argv = append(append([]string(nil), argv[1:]...), "--en")
	}
	cmd := argv[0]
	if cmd == "版本" || cmd == "--version" {
		if len(argv) > 2 || len(argv) == 2 && argv[1] != "--json" {
			return fmt.Errorf("用法 qimo 版本 [--json] [E001]")
		}
		if len(argv) == 2 && argv[1] == "--json" {
			return json.NewEncoder(os.Stdout).Encode(map[string]any{"schema": "qimo/portable/1", "version": "1.0.0", "target": runtime.GOOS + "-" + runtime.GOARCH, "compilerSHA256": fmt.Sprintf("%x", sha256.Sum256(front)), "execution": "WASI Preview 1", "isolation": isolation()})
		}
		fmt.Println("契墨 Qimo 1.0.0", runtime.GOOS, runtime.GOARCH, "· WASI")
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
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
	if cmd == "原编" || cmd == "构建" && len(argv) >= 3 && !strings.HasSuffix(argv[2], ".wasm") {
		return frontEnd.buildNative(argv)
	}
	if cmd == "检查" {
		return frontEnd.check(argv[1:])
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
			if len(args) < 1 || len(args) > 2 || len(args) == 2 && args[1] != "--测试" {
				return fmt.Errorf("用法 qimo 网编 项目 新文件.wasm [--测试] [E001]")
			}
			path = args[0]
			cmd = "运行"
			if len(args) == 2 {
				cmd = "测试"
			}
			args = nil
		case "沙箱", "运行":
			if cmd == "沙箱" && len(args) == 1 && args[0] == "--测试" {
				cmd = "测试"
				args = nil
				break
			}
			cmd = "运行"
			programArgs = args
			if len(programArgs) > 0 && programArgs[0] == "--" {
				programArgs = programArgs[1:]
			}
			args = nil
		case "测试", "判表":
			if len(args) != 0 {
				return fmt.Errorf("多余的参数 [E001]")
			}
		case "目标":
			if len(args) > 1 || len(args) == 1 && args[0] != "--json" {
				return fmt.Errorf("用法 qimo 目标 项目 [--json] [E001]")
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
func main() {
	if e := command(os.Args[1:]); e != nil {
		var code *sys.ExitError
		if errors.As(e, &code) && code.ExitCode() > 0 && code.ExitCode() <= 255 {
			os.Exit(int(code.ExitCode()))
		}
		fmt.Fprintln(os.Stderr, "契墨 ", e)
		os.Exit(1)
	}
}
