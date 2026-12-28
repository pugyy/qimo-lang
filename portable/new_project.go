package main

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"
)

// Match the native project publisher's portable leaf names. Unlike sandbox
// files, directory names need no space reserved for a generated suffix.
var projectDevice = regexp.MustCompile(`(?i)^(con|nul|prn|aux|clock\$|conin\$|conout\$|(com|lpt)[0-9¹²³])$`)

func projectLeaf(name string) bool {
	stem, _, _ := strings.Cut(name, ".")
	return leaf(name) && strings.TrimRight(name, " .") == name &&
		!strings.ContainsAny(name, `*?"<>|`) && strings.IndexFunc(name, func(c rune) bool { return c < 32 }) < 0 &&
		!projectDevice.MatchString(strings.TrimRight(stem, " "))
}

// The Qimo frontend owns the templates. Validate the flat file set and its
// manifest before creating anything in the user's directory.
func projectTemplate(data []byte, name string) (map[string][]byte, error) {
	var bundle struct {
		Names    []string `json:"names"`
		Contents []string `json:"contents"`
	}
	bad := errors.New("工程模板无效 [E510]")
	if !utf8.Valid(data) || json.Unmarshal(data, &bundle) != nil ||
		len(bundle.Names) < 2 || len(bundle.Names) > 2048 || len(bundle.Names) != len(bundle.Contents) {
		return nil, bad
	}
	files := make(map[string][]byte, len(bundle.Names))
	seen := make(map[string]bool)
	for i, file := range bundle.Names {
		key := strings.ToUpper(file)
		if !projectLeaf(file) || seen[key] || bundle.Contents[i] == "" || strings.ContainsRune(bundle.Contents[i], 0) {
			return nil, bad
		}
		if file != "契墨.json" {
			switch filepath.Ext(file) {
			case ".qm", ".qmc", ".csv":
			default:
				return nil, bad
			}
		}
		seen[key] = true
		files[file] = []byte(bundle.Contents[i])
	}
	var manifest struct {
		Name string `json:"名称"`
		Main string `json:"入口"`
	}
	if json.Unmarshal(files["契墨.json"], &manifest) != nil || manifest.Name != name ||
		manifest.Main != "主程序.qm" || files[manifest.Main] == nil {
		return nil, bad
	}
	return files, nil
}

// Stage beside the destination. Check both identity and exact contents before
// the no-replace rename. On failure only remove files we successfully created.
func publishProject(root *os.Root, name string, files map[string][]byte) (err error) {
	stage := ".qimo-" + rand.Text()
	if err = root.Mkdir(stage, 0700); err != nil {
		return err
	}
	info, err := root.Lstat(stage)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return fs.ErrInvalid
	}
	written := make(map[string][]byte)
	defer func() {
		if err == nil {
			return
		}
		var cleanup error
		if len(written) != 0 {
			cleanup = removePackageTree(root, stage, info, written)
		} else if fi, e := root.Lstat(stage); e == nil && os.SameFile(info, fi) {
			cleanup = root.Remove(stage)
		}
		if cleanup != nil {
			err = errors.Join(err, fmt.Errorf("临时目录未完全清理 %s %w", stage, cleanup))
		}
	}()
	dir, err := root.OpenRoot(stage)
	if err != nil {
		return err
	}
	for file, content := range files {
		if err = fresh(dir, file, content); err != nil {
			break
		}
		written[file] = content
	}
	if err = errors.Join(err, dir.Close()); err != nil {
		return err
	}
	if err = exactPackageTree(root, stage, info, files); err != nil {
		return err
	}
	return renameNew(root, stage, name)
}

func (c compiler) newProject(argv []string) error {
	usage := errors.New("用法 qimo 新建 新目录 [命令行|判表|规则|窗口] [E001]")
	if len(argv) < 2 || len(argv) > 3 || argv[0] != "新建" || argv[1] == "" {
		return usage
	}
	kind := "命令行"
	if len(argv) == 3 {
		kind = argv[2]
	}
	switch kind {
	case "原生窗口":
		kind = "窗口"
	case "命令行", "判表", "规则", "窗口":
	default:
		return usage
	}
	path, err := filepath.Abs(argv[1])
	if err != nil || !utf8.ValidString(argv[1]) || !projectLeaf(filepath.Base(path)) {
		return fmt.Errorf("新目录路径无效 [E002]")
	}
	name := filepath.Base(path)
	root, err := openDirectory(filepath.Dir(path))
	if err != nil {
		return fmt.Errorf("无法打开新项目的上级目录 [E002] %w", err)
	}
	defer root.Close()
	if _, err = root.Lstat(name); err == nil {
		return fmt.Errorf("请指定新目录，已有文件或目录保持不变 %s [E002]", path)
	} else if !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("无法检查新目录 %s [E002] %w", path, err)
	}
	data, err := c.compile("工程模板", nil, []string{kind, name})
	if err != nil {
		return err
	}
	files, err := projectTemplate(data, name)
	if err != nil {
		return err
	}
	if err = publishProject(root, name, files); err != nil {
		return fmt.Errorf("无法新建项目，拒绝覆盖 %s [E002] %w", path, err)
	}
	if kind == "规则" {
		fmt.Println("已新建借阅规则项目", path)
		fmt.Println("在项目目录里依次试试")
		fmt.Println("  qimo 测试 .")
		fmt.Println("  qimo 严守 . 借期.qmc")
		fmt.Println("  qimo 变更 原案.qm . 借期 --明细 借阅.csv --严约 借期.qmc --限改 只改教师.qmc --报告 借期.html")
		return nil
	}
	fmt.Println("已新建", kind, "项目", path)
	if kind == "窗口" {
		fmt.Println("进入项目目录后可执行  qimo 检查 .    qimo 目标 .")
		fmt.Println("构建原生窗口程序需要 Windows x64 原生版工具链。")
		return nil
	}
	fmt.Println("进入项目目录后可执行  qimo 测试 .    qimo 运行 .")
	if kind == "判表" {
		fmt.Println("试试看  qimo 求变 . 反馈 通过 测验 58分 --固定 任务")
	}
	return nil
}
