package main

import (
	"archive/zip"
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

//go:embed starter_table.qm
var tableStarter string

type project struct {
	Name  string   `json:"名称"`
	Entry string   `json:"入口"`
	Files []string `json:"附带"`
	root  string
}

func resolveEntry(file string) (string, *project) {
	if st, e := os.Stat(file); e != nil || !st.IsDir() {
		return file, nil
	}
	root, e := filepath.Abs(file)
	mustOK(e)
	raw, e := os.ReadFile(filepath.Join(file, "契墨.json"))
	if e != nil {
		problem("目录项目需要契墨.json  %s", e)
	}
	p := &project{root: root}
	dec := json.NewDecoder(bytes.NewReader(bytes.TrimPrefix(raw, []byte("\xef\xbb\xbf"))))
	dec.DisallowUnknownFields()
	if e := dec.Decode(p); e != nil {
		problem("契墨.json 格式错误  %s", e)
	}
	if dec.Decode(new(any)) != io.EOF {
		problem("契墨.json 结尾有多余内容")
	}
	if !flat(p.Name) || !filepath.IsLocal(p.Entry) || filepath.Ext(p.Entry) != ".qm" {
		problem("项目需要有效名称和相对 .qm 入口")
	}
	seen := map[string]bool{strings.ToLower(p.Name + ".契单.md"): true}
	for _, f := range p.Files {
		if !flat(f) || !slices.Contains([]string{".csv", ".json", ".md", ".txt", ".png", ".jpg", ".svg"}, strings.ToLower(filepath.Ext(f))) || seen[strings.ToLower(f)] {
			problem("附带文件名不允许或重复  %s", f)
		}
		seen[strings.ToLower(f)] = true
	}
	return filepath.Join(root, p.Entry), p
}
func flat(name string) bool {
	return filepath.IsLocal(name) && filepath.Base(name) == name && !strings.ContainsAny(name, "/\\:\n\r\x00<>|?\"*") && strings.TrimRight(name, " .") == name && name != ""
}
func createProject(dir, template string) {
	data, e := json.MarshalIndent(project{Name: filepath.Base(filepath.Clean(dir)), Entry: "主程序.qm", Files: []string{}}, "", "  ")
	mustOK(e)
	mustOK(os.Mkdir(dir, 0755))
	writeNew(filepath.Join(dir, "主程序.qm"), []byte(template))
	writeNew(filepath.Join(dir, "契墨.json"), data)
	fmt.Println("已创建", filepath.Join(dir, "主程序.qm"))
}
func packageApp(p *project, args []string, tree []*stmt, sources map[string][]string, src []byte, tmp string) {
	if p == nil || len(args) > 3 {
		problem("用法  qimo 打包 项目目录 [目标.zip]")
	}
	dest := filepath.Join(p.root, p.Name+".zip")
	if len(args) == 3 {
		dest = args[2]
	}
	if !strings.EqualFold(filepath.Ext(dest), ".zip") {
		problem("打包需要 .zip 文件名")
	}
	if _, e := os.Stat(dest); !os.IsNotExist(e) {
		problem("打包不覆盖已有文件  %s", dest)
	}
	var buffer bytes.Buffer
	zw := zip.NewWriter(&buffer)
	add := func(name, file string) {
		st, e := os.Lstat(file)
		mustOK(e)
		if !st.Mode().IsRegular() {
			problem("只能附带普通文件  %s", name)
		}
		f, e := os.Open(file)
		mustOK(e)
		defer f.Close()
		hdr := &zip.FileHeader{Name: name, Method: zip.Deflate}
		if name == p.Name+suffix() {
			hdr.SetMode(0755)
		} else {
			hdr.SetMode(0644)
		}
		z, e := zw.CreateHeader(hdr)
		mustOK(e)
		_, e = io.Copy(z, f)
		mustOK(e)
	}
	for _, name := range p.Files {
		add(name, filepath.Join(p.root, name))
	}
	dir := filepath.Join(tmp, "dist")
	mustOK(os.Mkdir(dir, 0700))
	app := filepath.Join(dir, p.Name+suffix())
	release(tree, sources, src, tmp, app, "", p.root, true, false, "", "",nil,false)
	for _, ext := range []string{suffix(), ".契单.md"} {
		add(p.Name+ext, filepath.Join(dir, p.Name+ext))
	}
	mustOK(zw.Close())
	writeNew(dest, buffer.Bytes())
	fmt.Println("打包完成 ", dest)
}
