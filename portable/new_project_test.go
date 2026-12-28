package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestNewProject(t *testing.T) {
	c := testEditorCompiler(t, t.Context())
	parent := t.TempDir()
	for _, tc := range []struct{ kind, marker string }{
		{"", "函数 剩余"}, {"命令行", "函数 剩余"}, {"判表", "判表 反馈"},
		{"规则", "借期.qm"}, {"窗口", "开窗"}, {"原生窗口", "开窗"},
	} {
		name := "项目 空格🪴" + tc.kind
		dst := filepath.Join(parent, name)
		args := []string{"新建", dst}
		if tc.kind != "" {
			args = append(args, tc.kind)
		}
		if err := c.newProject(args); err != nil {
			t.Fatalf("新建 %q: %v", tc.kind, err)
		}
		want := []string{"契墨.json", "主程序.qm"}
		if tc.kind == "规则" {
			want = append(want, "借期.qm", "原案.qm", "借期.qmc", "只改教师.qmc", "借阅.csv")
		}
		entries, err := os.ReadDir(dst)
		if err != nil || len(entries) != len(want) {
			t.Fatalf("%s 文件数错误 %d %v", name, len(entries), err)
		}
		for _, entry := range entries {
			if !entry.Type().IsRegular() || !slices.Contains(want, entry.Name()) {
				t.Fatalf("%s 意外文件 %s", name, entry.Name())
			}
		}
		var manifest struct {
			Name string `json:"名称"`
			Main string `json:"入口"`
		}
		b, err := os.ReadFile(filepath.Join(dst, "契墨.json"))
		if err != nil || json.Unmarshal(b, &manifest) != nil || manifest.Name != name || manifest.Main != "主程序.qm" {
			t.Fatalf("项目名或入口错误 %q %v", b, err)
		}
		main, err := os.ReadFile(filepath.Join(dst, manifest.Main))
		if err != nil || !strings.Contains(string(main), tc.marker) {
			t.Fatalf("%s 模板不符 %q %v", name, main, err)
		}
		project, err := c.project(dst)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = c.compile("工程/检查", project, nil); err != nil {
			t.Fatalf("%s 无法通过检查 %v", name, err)
		}
	}
}

func TestNewProjectInput(t *testing.T) {
	parent := t.TempDir()
	dir := filepath.Join(parent, "已有目录")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "保留")
	if err := os.WriteFile(file, []byte("保持不变"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		nil, {"新建"}, {"新建", ""}, {"新建", dir, "未知"}, {"新建", dir, "命令行", "规则"},
	} {
		if err := (compiler{}).newProject(args); err == nil || !strings.Contains(err.Error(), "E001") {
			t.Errorf("参数 %v: %v", args, err)
		}
	}
	for _, dst := range []string{dir, file, filepath.Join(parent, "不存在", "子目录"), filepath.Join(parent, "CON.txt")} {
		if err := (compiler{}).newProject([]string{"新建", dst}); err == nil || !strings.Contains(err.Error(), "E002") {
			t.Errorf("目标 %q: %v", dst, err)
		}
	}
	if data, err := os.ReadFile(file); err != nil || string(data) != "保持不变" {
		t.Fatal(string(data), err)
	}
	if entries, err := os.ReadDir(parent); err != nil || len(entries) != 1 {
		t.Fatal(entries, err)
	}
	for _, bad := range []string{"", ".", "..", "末尾 ", "目录.", "COM¹", "clock$.txt", "nul .qm", "a\\b", "a/b", "路径:名称", "多\n行"} {
		if projectLeaf(bad) {
			t.Errorf("接受无效名称 %q", bad)
		}
	}
}

func TestNewProjectPacket(t *testing.T) {
	const manifest = `{"名称":"小书房","入口":"主程序.qm"}`
	makeData := func(extra ...string) []byte {
		names := append([]string{"契墨.json", "主程序.qm"}, extra...)
		contents := []string{manifest, "输出（1）\n"}
		for range extra {
			contents = append(contents, "内容")
		}
		data, err := json.Marshal(map[string][]string{"names": names, "contents": contents})
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	if _, err := projectTemplate(makeData("规则.qm", "约定.qmc", "借阅.csv"), "小书房"); err != nil {
		t.Fatal(err)
	}
	for _, bad := range [][]byte{
		{0xff}, []byte(`{"names":["契墨.json","主程序.qm"],"contents":["缺少正文"]}`),
		makeData("主程序.qm"), makeData("A.qm", "a.qm"), makeData("../文.qm"), makeData("C:\\错.qm"), makeData("内容.exe"),
		[]byte(strings.ReplaceAll(string(makeData()), "小书房", "不一致")),
		[]byte(strings.ReplaceAll(string(makeData()), "主程序.qm", "别名.qm")),
	} {
		if _, err := projectTemplate(bad, "小书房"); err == nil || !strings.Contains(err.Error(), "E510") {
			t.Errorf("接受无效模板 %q: %v", bad, err)
		}
	}
}

func TestNewProjectPublish(t *testing.T) {
	parent := t.TempDir()
	root, err := openDirectory(parent)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	const name = "同名 目录🙂"
	results := make(chan error, 4)
	for i := range cap(results) {
		go func() {
			content := []byte(fmt.Sprint(i))
			results <- publishProject(root, name, map[string][]byte{"甲.qm": content, "乙.qm": content})
		}()
	}
	success := 0
	for range cap(results) {
		if <-results == nil {
			success++
		}
	}
	if success != 1 {
		t.Fatalf("同名提交成功 %d 次", success)
	}
	a, err := os.ReadFile(filepath.Join(parent, name, "甲.qm"))
	if err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(filepath.Join(parent, name, "乙.qm"))
	if err != nil || string(a) != string(b) {
		t.Fatalf("提交了混合结果 %q %q %v", a, b, err)
	}
	if err := root.Mkdir("空目录", 0700); err != nil {
		t.Fatal(err)
	}
	if err := publishProject(root, "空目录", map[string][]byte{"甲.qm": a}); err == nil {
		t.Fatal("覆盖已有空目录")
	}
	if entries, err := os.ReadDir(filepath.Join(parent, "空目录")); err != nil || len(entries) != 0 {
		t.Fatal(entries, err)
	}
	if entries, err := os.ReadDir(parent); err != nil || len(entries) != 2 {
		t.Fatalf("残留暂存目录 %v %v", entries, err)
	}
}
