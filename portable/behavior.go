package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
)

type example struct {
	Name string   `json:"name"`
	Args []string `json:"args"`
}
type capture struct {
	example
	Out string `json:"stdout"`
	Err string `json:"stderr"`
}
type interfaceRequest struct {
	Project     string        `json:"project"`
	Command     string        `json:"command"`
	Baseline    string        `json:"baseline"`
	Behavior    bool          `json:"behavior"`
	HasExtra    bool          `json:"hasExtra"`
	Extra       string        `json:"extra"`
	Records     []capture     `json:"records"`
	FileRecords []fileCapture `json:"fileRecords"`
}
type response struct {
	Text      string
	Cases     []example
	FileCases []fileSample
}
type sampleRequest struct {
	Project json.RawMessage
	Cases   []example
	Repeat  bool
}

func (c compiler) review(req interfaceRequest) (response, error) {
	var result response
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(req); err != nil {
		return result, err
	}
	if buf.Len() > 16<<20 {
		return result, fmt.Errorf("接口复核输入超过 16 MiB [E403]")
	}
	data, err := c.compile("接口复核", buf.Bytes(), nil)
	if err != nil {
		return result, err
	}
	if json.Unmarshal(data, &result) != nil || result.Cases == nil || len(result.Cases) > 32 || result.FileCases == nil ||
		len(result.FileCases) > 8 || len(result.Cases)*len(result.FileCases) > 0 ||
		(result.Text == "") != (len(result.Cases)+len(result.FileCases) > 0) {
		return result, fmt.Errorf("接口复核结果不符 [E403]")
	}
	return result, nil
}

// Run terminal cases in a separate instance of this executable. Only in-memory
// sources and arguments are passed. The parent retains the ability to commit
// the snapshot after the worker has entered its execution policy.
func (c compiler) capture(req sampleRequest) ([]capture, error) {
	self, err := os.Executable()
	if err != nil {
		return nil, err
	}
	data, err := json.Marshal(req)
	if err != nil || len(data) > 16<<20 {
		return nil, fmt.Errorf("终端案例过大 [E403]")
	}
	cmd := exec.CommandContext(c.ctx, self, "--重放源卷")
	cmd.Env = []string{}
	cmd.Stdin = bytes.NewReader(data)
	var out, diag bytes.Buffer
	cmd.Stdout = &limitWriter{w: &out, left: 16 << 20}
	cmd.Stderr = &limitWriter{w: &diag, left: 1 << 20}
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("终端样本未能完成 [E403] %s %w", strings.TrimSpace(diag.String()), err)
	}
	var records []capture
	if json.Unmarshal(out.Bytes(), &records) != nil || len(records) != len(req.Cases) {
		return nil, fmt.Errorf("重放结果不符 [E403]")
	}
	return records, nil
}

func (c compiler) sampleWorker() error {
	data, err := io.ReadAll(io.LimitReader(deadlineInput{c.ctx, os.Stdin}, (16<<20)+1))
	if err != nil || len(data) > 16<<20 || !utf8.Valid(data) {
		return fmt.Errorf("输入材料不符 [E403]")
	}
	var req sampleRequest
	if json.Unmarshal(data, &req) != nil || len(req.Cases) < 1 || len(req.Cases) > 32 {
		return fmt.Errorf("需要 1 到 32 个样本 [E403]")
	}
	for _, item := range req.Cases {
		a, _ := json.Marshal(item.Args)
		if item.Name == "" || len(item.Name) > 512 || len(item.Args) > 64 || len(a) > 49152 || item.Args == nil {
			return fmt.Errorf("样本越界 [E403]")
		}
		for _, arg := range item.Args {
			if strings.IndexByte(arg, 0) >= 0 {
				return fmt.Errorf("参数禁止 NUL [E403]")
			}
		}
	}
	// Compile a checked project. Never accept executable code from stdin.
	encoded, err := c.compile("工程/运行", req.Project, nil)
	if err != nil {
		return err
	}
	wasm, err := base64.StdEncoding.Strict().DecodeString(strings.TrimSpace(string(encoded)))
	if err != nil {
		return fmt.Errorf("运行模块错误 [E403]")
	}
	mod, err := c.rt.CompileModule(c.ctx, wasm)
	if err != nil {
		return err
	}
	defer mod.Close(c.ctx)
	if err = verify(mod); err != nil {
		return err
	}
	if err = isolate(); err != nil {
		return fmt.Errorf("隔离失败 [E305] %w", err)
	}
	once := func() ([]capture, error) {
		left := 2 << 20
		var records []capture
		for _, item := range req.Cases {
			var stdout, stderr bytes.Buffer
			ctx, cancel := context.WithTimeout(c.ctx, 10*time.Second)
			err := run(ctx, c.rt, mod, item.Args, bytes.NewReader(nil), &stdout, &stderr, left)
			cancel()
			if err != nil {
				return nil, fmt.Errorf("终端样本未正常完成 %s [E403] %w", item.Name, err)
			}
			left -= stdout.Len() + stderr.Len()
			if left < 0 || !utf8.Valid(stdout.Bytes()) || !utf8.Valid(stderr.Bytes()) {
				return nil, fmt.Errorf("终端样本应为 2 MiB 内的 UTF-8 文本 [E403]")
			}
			records = append(records, capture{item, stdout.String(), stderr.String()})
		}
		return records, nil
	}
	first, err := once()
	if err != nil {
		return err
	}
	if req.Repeat {
		second, err := once()
		if err != nil {
			return err
		}
		for i := range first {
			if first[i].Out != second[i].Out || first[i].Err != second[i].Err {
				return fmt.Errorf("两次终端输出不一致 [E403]")
			}
		}
	}
	return json.NewEncoder(os.Stdout).Encode(first)
}

func (c compiler) snapshot(a []string) error {
	if len(a) < 3 || len(a) > 5 || a[1] == "" || !strings.HasSuffix(a[2], ".json") || len(a) > 3 && a[3] != "--行为" || len(a) == 5 && a[4] == "" {
		return fmt.Errorf("用法 qimo %s 项目 快照.json [--行为 [材料]] [E001]", a[0])
	}
	create := a[0] == "接口快照"
	req := interfaceRequest{Command: a[0], Behavior: len(a) > 3, HasExtra: len(a) == 5, Records: []capture{}, FileRecords: []fileCapture{}}
	if create {
		if _, err := os.Lstat(a[2]); !os.IsNotExist(err) {
			return fmt.Errorf("需要新建快照文件，拒绝覆盖 [E002]")
		}
	} else {
		b, err := readTextFile(a[2], 16<<20)
		if err != nil {
			return err
		}
		req.Baseline = string(b)
	}
	if req.HasExtra {
		var b []byte
		var err error
		if create {
			b, err = readTextFile(a[4], 1<<20)
		} else {
			b, err = c.project(a[4])
		}
		if err != nil {
			return err
		}
		req.Extra = string(b)
	}
	source, err := c.project(a[1])
	if err != nil {
		return err
	}
	req.Project = string(source)
	result, err := c.review(req)
	if err != nil {
		return err
	}
	if len(result.Cases)+len(result.FileCases) != 0 {
		if !req.Behavior {
			return fmt.Errorf("未经授权的样本重放 [E403]")
		}
		if len(result.FileCases) > 0 {
			req.FileRecords, err = c.captureFiles(source, result.FileCases, create)
		} else {
			req.Records, err = c.capture(sampleRequest{source, result.Cases, create})
		}
		if err != nil {
			return err
		}
		result, err = c.review(req)
		if err != nil {
			return err
		}
		if len(result.Cases)+len(result.FileCases) != 0 {
			return fmt.Errorf("复核未完成 [E403]")
		}
	}
	if !create {
		fmt.Println(result.Text)
		return nil
	}
	if !json.Valid([]byte(result.Text)) {
		return fmt.Errorf("快照无效 [E403]")
	}
	name := filepath.Base(a[2])
	if !leaf(name) {
		return fmt.Errorf("无效的文件名 [E002]")
	}
	if err = publishBox(a[2], []byte(result.Text)); err != nil {
		return err
	}
	fmt.Println("已保存接口快照", a[2])
	return nil
}

func (c compiler) agreement(a []string) error {
	if len(a) != 3 || !strings.HasSuffix(a[2], ".qmc") {
		return fmt.Errorf("用法 qimo %s 项目 约定.qmc [E001]", a[0])
	}
	project, err := c.project(a[1])
	if err != nil {
		return err
	}
	agreement, err := readTextFile(a[2], 256<<10)
	if err != nil {
		return err
	}
	b, err := json.Marshal(map[string]string{"新": string(project), "约": string(agreement)})
	if err != nil {
		return err
	}
	out, err := c.compile("工程/"+a[0], b, nil)
	if err != nil {
		return err
	}
	_, err = os.Stdout.Write(out)
	return err
}
