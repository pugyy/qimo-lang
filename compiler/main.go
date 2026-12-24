package main

import (
	"context"
	_ "embed"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const version = "1.0.0"
const usage = "契墨 Qimo " + version + "\n用法  qimo 命令 文件.qm [参数]\n  严守   检查约定并要求覆盖全部规则输入，验收可加 --严约 文件.qmc\n  检查   静态检查，不执行入口\n  测试   只运行测试块和穷举\n  推演   检查流程并显示最短路径\n  契单   显示签名、单位、契约和测试清单\n  运行   编译后运行，文件名后可带程序参数\n  构建   生成独立 EXE，可指定输出路径\n  验收   先测试再生成 EXE 和契单，使用新文件名\n  新建   创建项目目录，可附加参数「原生窗口」、「窗口」或「判表」\n  密钥   前缀（生成 Ed25519 密钥对）\n  验收   文件.qm 程序.exe --key 私钥.pem\n  验签   程序.exe 契单.md --pub 公钥.pem\n  格式   文件.qm [--写回]\n  说明   错误代码\n  锁定   项目目录  记录本地包哈希\n  语言服务   标准输入输出 LSP\n  调试   文件.qm [--断点 文件.qm:行号]\n  制包   库.qm 版本号 目标.qmp\n  装包   项目目录 库.qmp\n  列包   项目目录\n  构建及验收可选 --证明跳过\n  审阅   程序.exe 或 QimoApp.dll，不运行目标\n  权限   查看程序、测试与操作所需权限\n  严查   强制显式权限声明\n  跨平台构建   文件.qm 新目录\n  体检   文件.qm  查看区间证明和性能提示\n  反推   文件.qm 判表名 结果\n  试判   文件.qm 判表名 各列的值\n  对照   旧版.qm 新版.qm 判表名\n  打包   项目目录 目标.zip，先验收再打包\n  版本   查看当前版本\n  构建 / 验收 --自主   文件.qm 目标.exe  契墨 x64 内核子集\n  演练 单文件.qm   在便携子集内运行\n  守约 项目 约定.qmc   验证判表区域\n  验收 项目 程序.exe --约定 约定.qmc\n  导出C 项目 判表名 新文件.h\n  逛包 本地索引 [关键词]\n  生成测试 项目 判表名   输出边界快照\n  影响 旧版 新版 判表名 明细.csv\n  批量判定 项目 判表名   标准输入输出 JSON\n  助写 需求.txt 约定.qmc 提示.txt 或 草稿.qm --本机 模型名\n  内核自举   新目录 或 检查  编译自身并对照寄单\n  构建 / 验收 --原生  项目 目标.exe  编译 Windows x64 机器码\n  自举   新目录 或 检查  验证种子编译器\n  沙箱   控制台入口 [--带入 文件] [--] [参数]  在独立 AppContainer 中运行\n  入库   库.qm 版本 本地目录 许可 [依赖@约束 ...]\n  撤回   本地目录 包名@版本\n  签库   本地目录 私钥.pem\n  取包   新项目 目录或网址 名称@约束 [--pub 公钥.pem]\n  复装   新项目 目录或网址 依赖.lock\n  核包   项目目录  校验依赖图与内容\n  接口快照 / 兼容  项目 接口.json  检测公开声明变化\n  资源检查   项目目录  强制使用资源块"

func problem(f string, args ...any) { panic(diagnostic(fmt.Sprintf(f, args...))) }
func mustOK(e error) {
	if e != nil {
		problem("%s", e)
	}
}
func load(path string) ([]*stmt, map[string][]string) { return loadGraph(path, false, nil) }
func loadGraph(path string, locking bool, overlay map[string]string) ([]*stmt, map[string][]string) {
	return readGraph(path, locking, overlay, false)
}
func readGraph(path string, locking bool, overlay map[string]string, box bool) ([]*stmt, map[string][]string) {
	abs, e := filepath.Abs(path)
	mustOK(e)
	root := filepath.Dir(abs)
	pkg := packageIndex(root, locking)
	modules := newImports()
	actual := map[string]string{}
	seen := map[string]int{}
	sources := map[string][]string{}
	var tree []*stmt
	var visit func(string, bool)
	visit = func(path string, entry bool) {
		if box {
			if filepath.VolumeName(path) != filepath.VolumeName(root) {
				problem("沙箱禁止跨盘引入 [E305]")
			}
			rel, e := filepath.Rel(root, path)
			if e != nil || !filepath.IsLocal(rel) {
				problem("沙箱禁止项目外模块 [E305]")
			}
			current := root
			for _, part := range strings.Split(rel, string(filepath.Separator)) {
				current = filepath.Join(current, part)
				info, e := os.Lstat(current)
				mustOK(e)
				if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() && !info.Mode().IsRegular() {
					problem("沙箱禁止链接模块 [E305]")
				}
			}
		}
		key := filepath.Clean(path)
		if runtime.GOOS == "windows" {
			key = strings.ToLower(key)
		}
		name, e := filepath.Rel(root, path)
		mustOK(e)
		if seen[key] == 1 {
			problem("循环引入「%s」", name)
		}
		if seen[key] == 2 {
			return
		}
		seen[key] = 1
		actual[key] = name
		var data []byte
		if content, ok := overlay[path]; ok {
			data = []byte(content)
		} else {
			data, e = os.ReadFile(path)
			mustOK(e)
		}
		pkg.check(path, data)
		source := strings.ReplaceAll(strings.ReplaceAll(string(data), "\r\n", "\n"), "\r", "\n")
		sources[name] = strings.Split(source, "\n")
		for _, s := range parse(name, source) {
			switch s.kind {
			case "引入":
				if strings.HasPrefix(s.id.text, "@") {
					s.id.text = pkg.resolve(path, s.id)
				} else if pkg.member(path) {
					s.id.failCode("E402", "库的依赖须用 @名称 引入")
				}
				if filepath.IsAbs(s.id.text) || !strings.HasSuffix(s.id.text, ".qm") {
					s.id.failCode("E402", "引入需要相对路径和 .qm 扩展名")
				}
				to := filepath.Join(filepath.Dir(path), s.id.text)
				visit(to, false)
				if runtime.GOOS == "windows" {
					to = strings.ToLower(to)
				}
				modules.add(name, actual[to], s.errName)
				continue
			case "穷举分区", "枚举", "判表", "函数", "操作", "单位", "结构", "测试", "穷举", "流程":
			case "令":
				if !entry && s.mut {
					s.id.failCode("E109", "模块只能定义只读标量常量")
				}
				s.imported = !entry
			default:
				if !entry {
					s.t.failCode("E402", "引入的模块只能包含定义、测试和穷举")
				}
			}
			tree = append(tree, s)
		}
		seen[key] = 2
	}
	visit(abs, true)
	linkPrivate(tree)
	modules.link(tree)
	if locking {
		generate(tree, false)
		pkg.save()
	}
	return tree, sources
}
func manifest(tree []*stmt, sources map[string][]string) string {
	var doc strings.Builder
	fmt.Fprintln(&doc, "# 契墨 · 契单 1.0\n\nQVM 1.x")
	if len(tree) > 0 {
		fmt.Fprintln(&doc, "\n## 权限审计\n\n"+tree[0].access)
	}
	for _, s := range tree {
		switch s.kind {
		case "判表":
			fmt.Fprintf(&doc, "\n## 判表 %s · %s\n\n%s\n", s.id.text, s.t.location(), s.table.describe(s.id.text))
			for _, r := range s.table.Rows {
				fmt.Fprintln(&doc, "    "+strings.TrimSpace(sources[r.Pos.file][r.Pos.row-1]))
			}
		case "枚举":
			fmt.Fprintf(&doc, "\n## 枚举 %s\n\n%s\n", s.id.text, strings.Join(s.variants, "、"))
		case "流程":
			fmt.Fprintf(&doc, "\n## 流程 %s · %s\n\n%s\n", s.id.text, s.t.location(), s.flow.describe())
		case "穷举分区", "单位", "函数", "操作", "结构", "穷举", "测试":
			line := func(t token) string { return strings.TrimSpace(sources[t.file][t.row-1]) }
			fmt.Fprintf(&doc, "\n## %s %s  ·  %s\n\n", s.kind, s.id.text, s.t.location())
			end := s.t.row
			for _, a := range [][]*expr{s.pre, s.post} {
				for _, x := range a {
					if x.t.row > end {
						end = x.t.row
					}
				}
			}
			for i := s.t.row; i <= end; i++ {
				fmt.Fprintln(&doc, "    "+line(token{file: s.t.file, row: i}))
			}
		}
	}
	if len(tree) > 0 {
		fmt.Fprintln(&doc, "\n## 区间分析与性能提示\n\n"+tree[0].audit)
	}
	return doc.String()
}
func cli(a []string) (code int) {
	defer func() {
		if r := recover(); r != nil {
			fmt.Fprintln(os.Stderr, tagged(fmt.Sprint(r)))
			code = 1
		}
	}()
	if len(a) == 0 || a[0] == "--help" || a[0] == "帮助" {
		fmt.Println(usage)
		return 0
	}
	cmd := a[0]
	if cmd == "演练" && len(a) == 2 {
		data, e := os.ReadFile(a[1])
		mustOK(e)
		res := lab(labRequest{Source: string(data), Op: "运行"})
		if res.Error != "" {
			problem("%s", res.Error)
		}
		fmt.Println(res.Log)
		return 0
	}
	if cmd == "版本" || cmd == "--version" {
		fmt.Println("Qimo", version)
		return 0
	}
	if cmd == "语言服务" || cmd == "lsp" {
		return serveLanguage()
	}
	if len(a) < 2 {
		problem("%s", usage)
	}
	if cmd == "影响" {
		impactCommand(a)
		return 0
	}
	if cmd == "逛包" {
		libraryBrowse(a)
		return 0
	}
	if cmd == "导出C" {
		exportRule(a)
		return 0
	}
	if cmd == "助写" {
		assist(a)
		return 0
	}
	if cmd == "守约" || cmd == "严守" || cmd == "批量判定" || cmd == "生成测试" {
		ruleCommand(a)
		return 0
	}
	contractPath := ""
	strictIntent := false
	if cmd == "验收" || cmd == "release" {
		for i := 1; i < len(a); i++ {
			if a[i] == "--约定" || a[i] == "--严约" {
				strictIntent = a[i] == "--严约"
				if contractPath != "" || i+1 >= len(a) || a[i+1] == "" {
					problem("需要一个约定文件")
				}
				contractPath = a[i+1]
				a = append(a[:i], a[i+2:]...)
				i--
			}
		}
	}
	metal := false
	native := false
	if cmd == "构建" || cmd == "build" || cmd == "验收" || cmd == "release" {
		for i := 1; i < len(a); i++ {
			if a[i] == "--自主" || a[i] == "--原生" {
				if metal || native {
					problem("一次只可指定一个构建后端")
				}
				metal = a[i] == "--自主"
				native = !metal
				a = append(a[:i], a[i+1:]...)
				i--
			}
		}
		if len(a) < 2 {
			problem("缺少源文件")
		}
	}

	if len(a) < 2 {
		problem("缺少入口")
	}
	file := a[1]
	if cmd == "撤回" || cmd == "取包" || cmd == "入库" || cmd == "核包" || cmd == "复装" || cmd == "签库" {
		catalogs(a)
		return 0
	}
	if cmd == "内核自举" {
		selfHost(file)
		return 0
	}
	if cmd == "自举" {
		bootstrap(file)
		return 0
	}
	if cmd == "审阅" {
		inspectImage(file)
		return 0
	}
	if cmd == "制包" || cmd == "装包" || cmd == "列包" {
		localPack(a)
		return 0
	}
	if cmd == "构建" || cmd == "验收" || cmd == "build" || cmd == "release" {
		skipVerified = false
		skipped = nil
		for i := 2; i < len(a); i++ {
			if a[i] == "--证明跳过" {
				if metal {
					problem("自主后端不支持 --证明跳过")
				}
				skipVerified = true
				a = append(a[:i], a[i+1:]...)
				break
			}
		}
	}
	debug := cmd == "调试"
	stop := "*"
	if debug {
		cmd = "运行"
		if len(a) > 2 && a[2] == "--断点" {
			if len(a) < 4 {
				problem("缺少断点行号")
			}
			stop = a[3]
			a = append(a[:2], a[4:]...)
		}
	}

	keyFile := ""
	if cmd == "密钥" || cmd == "keygen" {
		if len(a) != 2 {
			problem("用法  qimo 密钥 前缀")
		}
		makeKeys(file)
		return 0
	}
	if cmd == "验签" || cmd == "verify" {
		if len(a) != 5 || a[3] != "--pub" {
			problem("用法  qimo 验签 程序.exe 契单.md --pub 公钥.pem")
		}
		verifyReceipt(file, a[2], a[4])
		return 0
	}
	if (cmd == "验收" || cmd == "release") && len(a) > 3 {
		if len(a) != 5 || a[3] != "--key" || a[4] == "" {
			problem("用法  qimo 验收 文件.qm 程序.exe --key 私钥.pem")
		}
		keyFile = a[4]
	}
	if cmd == "新建" || cmd == "new" {
		template := starter
		if len(a) > 2 {
			switch a[2] {
			case "原生窗口":
				template = nativeStarter
			case "窗口":
				template = windowStarter
			case "判表":
				template = tableStarter
			default:
				problem("支持原生窗口、窗口、判表或省略模板")
			}
		}
		createProject(file, template)
		return 0
	}
	if cmd == "格式" {
		formatCommand(a)
		return 0
	}
	if cmd == "说明" {
		explain(file)
		return 0
	}
	file, proj := resolveEntry(file)
	if cmd == "接口快照" || cmd == "兼容" {
		compatibility(a, file)
		return 0
	}
	if cmd == "资源检查" {
		tree, _ := load(file)
		generateMode(tree, false, true)
		fmt.Println("资源检查通过")
		return 0
	}
	if cmd == "沙箱" {
		tree, _ := readGraph(file, false, nil, true)
		return sandbox(generate(tree, false), a[2:])
	}
	if cmd == "权限" || cmd == "严查" || cmd == "跨平台构建" {
		tree, _ := load(file)
		src := generate(tree, false)
		if cmd == "跨平台构建" {
			if len(a) != 3 {
				problem("用法  跨平台构建 项目 目标目录")
			}
			portableBuild(src, a[2])
			return 0
		}
		if cmd == "严查" {
			newCompiler(tree).permissions(tree, true)
		}
		if len(tree) > 0 {
			fmt.Print(tree[0].access)
		}
		return 0
	}
	if cmd == "锁定" {
		loadGraph(file, true, nil)
		return 0
	}
	if cmd == "交叉构建" {
		problem("当前 QVM 运行器仅支持 Windows x64")
		return 0
	}
	cwd := ""
	if proj != nil {
		cwd = proj.root
	}
	switch cmd {
	case "run":
		cmd = "运行"
	case "build":
		cmd = "构建"
	case "test":
		cmd = "测试"
	case "check":
		cmd = "检查"
	case "doc":
		cmd = "契单"
	case "release":
		cmd = "验收"
	case "trace":
		cmd = "推演"
	}
	if cmd == "体检" || cmd == "反推" || cmd == "图谱" || cmd == "试判" || cmd == "对照" || cmd == "推演" {
		tree, _ := load(file)
		generate(tree, false)
		switch cmd {
		case "体检":
			if len(tree) > 0 {
				fmt.Print(tree[0].audit)
			}
			return 0
		case "反推":
			if len(a) != 4 {
				problem("用法  qimo 反推 文件.qm 判表名 结果")
			}
			d := selectTable(tree, a[2])
			p := parser{ts: scan("结果", a[3])}
			var x *expr
			if d.typ == "文本" {
				x = &expr{kind: "str", t: token{text: a[3]}}
			} else {
				x = p.expression(1)
				if p.cur().kind != "end" {
					problem("只接受判表结果字面量")
				}
			}
			fmt.Print(invert(d, x, nil))
			return 0
		case "试判":
			tryTable(tree, a[2:])
			return 0
		case "图谱":
			atlas(tree)
			return 0
		case "对照":
			if len(a) != 4 {
				problem("用法  qimo 对照 旧版.qm 新版.qm 判表名")
			}
			nextfile, _ := resolveEntry(a[2])
			next, _ := load(nextfile)
			generate(next, false)
			compareTables(selectTable(tree, a[3]), selectTable(next, a[3]))
			return 0
		}
		found := false
		for _, s := range tree {
			if s.table != nil {
				fmt.Print(s.table.describe(s.id.text))
				found = true
			}
			if s.flow != nil {
				found = true
				fmt.Println("流程", s.id.text)
				fmt.Print(s.flow.describe())
			}
		}
		if !found {
			problem("未定义流程或判表")
		}
		return 0
	}
	if cmd != "打包" && cmd != "构建" && cmd != "运行" && cmd != "测试" && cmd != "检查" && cmd != "契单" && cmd != "验收" {
		problem("%s", usage)
	}
	tree, sources := load(file)
	src := generate(tree, cmd == "测试")
	if cmd == "契单" {
		fmt.Print(manifest(tree, sources))
		return 0
	}
	tmp, e := os.MkdirTemp("", "qimo-")
	mustOK(e)
	defer os.RemoveAll(tmp)
	if cmd == "打包" {
		packageApp(proj, a, tree, sources, src, tmp)
		return 0
	}
	dest := filepath.Join(tmp, "app.exe")
	if cmd == "构建" || cmd == "验收" {
		dest = strings.TrimSuffix(file, filepath.Ext(file)) + suffix()
		if proj != nil {
			dest = filepath.Join(cwd, proj.Name+suffix())
		}
		if len(a) > 2 {
			dest = a[2]
		}
		if runtime.GOOS == "windows" && !strings.EqualFold(filepath.Ext(dest), ".exe") {
			problem("输出路径应以 .exe 结尾")
		}
		if runtime.GOOS != "windows" && filepath.Ext(dest) != "" {
			problem("非 Windows 目标需要无扩展名的程序名")
		}
		dest, e = filepath.Abs(dest)
		mustOK(e)
	}
	if cmd == "验收" {
		coreEntry := ""
		if metal {
			coreEntry = file
		}
		proof := ""
		var intent []byte
		if contractPath != "" {
			raw, e := os.ReadFile(contractPath)
			mustOK(e)
			intent = raw
			proof = verifyIntent(tree, contractPath, string(intent), strictIntent)
			fmt.Println(proof)
		}
		release(tree, sources, src, tmp, dest, keyFile, cwd, false, native, coreEntry, proof, intent, strictIntent)
		return 0
	}
	if cmd != "检查" {
		if metal {
			metalBuild(tmp, dest, file, sources, nil, false)
		} else if native {
			compileAOT(tmp, dest, src)
		} else {
			compileNative(tmp, dest, src)
		}
	}
	switch cmd {
	case "检查":
		fmt.Printf("检查通过  %d 个源码文件\n", len(sources))
		return 0
	case "构建":
		fmt.Println("已构建", dest)
		return 0
	}
	child := exec.Command(dest, a[2:]...)
	if cmd == "测试" {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		child = exec.CommandContext(ctx, dest, a[2:]...)
	}
	if debug {
		child.Env = append(os.Environ(), "QIMO_DEBUG="+stop)
	}
	child.Dir = cwd
	child.Stdin = os.Stdin
	child.Stdout = os.Stdout
	child.Stderr = os.Stderr
	if e := child.Run(); e != nil {
		if ex, ok := e.(*exec.ExitError); ok {
			return ex.ExitCode()
		}
		problem("运行失败 %s", e)
	}
	return 0
}

//go:embed starter.qm
var windowStarter string

const starter = "单位 元\n\n函数 找零（应付：元，付款：元） → 元\n    要求 应付 ≥ 0元 且 付款 ≥ 应付\n    保证 结果 + 应付 == 付款\n{\n    返回 付款 - 应付\n}\n\n输出（找零（36元，50元））\n\n测试 “付整钱” { 断言 找零（36元，50元） == 14元 }\n穷举 找零（范围（0元，101元），范围（0元，101元））\n"

//go:embed native.qm
var nativeStarter string
