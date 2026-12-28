package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type boxRequest struct {
	Project json.RawMessage
	Files   map[string][]byte
	Take    string
	Args    []string
	Test    bool
	Timeout int
}

type boxReport struct {
	Out, Diag, File []byte
	Found           bool
}

func boxOptions(args []string) (boxRequest, string, error) {
	req := boxRequest{Files: make(map[string][]byte), Timeout: 15000}
	var dest string
	total := int64(0)
	timeout := false
	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "--":
			req.Args = args[i+1:]
			return req, dest, nil
		case "--带入":
			if i+1 >= len(args) || len(req.Files) >= 64 {
				return req, dest, fmt.Errorf("带入文件缺失或过多 [E305]")
			}
			i++
			path, err := filepath.Abs(args[i])
			if err != nil {
				return req, dest, err
			}
			name := filepath.Base(path)
			if _, exists := req.Files[name]; exists || !boxLeaf(name) {
				return req, dest, fmt.Errorf("文件名不符或重复 [E305]")
			}
			root, err := openDirectory(filepath.Dir(path))
			if err != nil {
				return req, dest, err
			}
			b, err := readRegular(root, name, boxInput-total, false)
			root.Close()
			if err != nil {
				return req, dest, fmt.Errorf("带入要求总计 16 MiB 内的普通文件 [E305] %w", err)
			}
			total += int64(len(b))
			req.Files[name] = b
		case "--取回":
			if dest != "" || i+2 >= len(args) || !boxLeaf(args[i+1]) || args[i+2] == "" {
				return req, dest, fmt.Errorf("用法 --取回 内存文件名 新文件 [E305]")
			}
			req.Take, dest = args[i+1], args[i+2]
			i += 2
			if !boxLeaf(filepath.Base(dest)) {
				return req, dest, fmt.Errorf("目标名无效 [E305]")
			}
			if _, err := os.Lstat(dest); !os.IsNotExist(err) {
				return req, dest, fmt.Errorf("取回只写入新文件 [E305]")
			}
		case "--超时":
			if timeout || i+1 >= len(args) {
				return req, dest, fmt.Errorf("超时缺值或重复 [E305]")
			}
			i++
			ms, err := strconv.Atoi(args[i])
			if err != nil || ms < 100 || ms > 120000 {
				return req, dest, fmt.Errorf("超时应在 100 至 120000 毫秒之间 [E305]")
			}
			req.Timeout = ms
			timeout = true
		case "--测试":
			if req.Test {
				return req, dest, fmt.Errorf("测试选项重复 [E305]")
			}
			req.Test = true
		default:
			if strings.HasPrefix(args[i], "--") {
				return req, dest, fmt.Errorf("未知沙箱参数 %s [E305]", args[i])
			}
			req.Args = args[i:]
			return req, dest, nil
		}
	}
	return req, dest, nil
}

func (c compiler) runBox(req boxRequest, input io.Reader) (boxReport, error) {
	var reply boxReport
	if len(req.Project) > 16<<20 || req.Timeout < 100 || req.Timeout > 120000 || len(req.Args) > 1024 ||
		req.Take != "" && !boxLeaf(req.Take) {
		return reply, fmt.Errorf("沙箱参数无效 [E305]")
	}
	f, err := newFileBox(req.Files)
	if err != nil {
		return reply, err
	}
	cmd := "工程/盒运行"
	if req.Test {
		cmd = "工程/盒测试"
	}
	encoded, err := c.compile(cmd, req.Project, nil)
	if err != nil {
		return reply, err
	}
	code, err := base64.StdEncoding.Strict().DecodeString(strings.TrimSpace(string(encoded)))
	if err != nil {
		return reply, fmt.Errorf("无效的沙箱程序 [E510]")
	}
	mod, err := c.rt.CompileModule(c.ctx, code)
	if err != nil {
		return reply, err
	}
	defer mod.Close(c.ctx)
	if err = verifyModule(mod, true); err != nil {
		return reply, err
	}
	// wazero compiles the host adapter too. Finish both compilations
	// before lockdown, but do not instantiate the guest until it succeeds.
	host, err := c.rt.NewHostModuleBuilder("qimo_memory_v1").NewFunctionBuilder().WithFunc(f.exchange).Export("exchange").Instantiate(c.ctx)
	if err != nil {
		return reply, err
	}
	defer host.Close(c.ctx)
	if err = isolate(); err != nil {
		return reply, fmt.Errorf("无法启用运行隔离 [E305] %w", err)
	}
	ctx, cancel := context.WithTimeout(c.ctx, time.Duration(req.Timeout)*time.Millisecond)
	defer cancel()
	var out, diag bytes.Buffer
	err = runModule(ctx, c.rt, mod, req.Args, deadlineInput{ctx, input}, &out, &diag, 4<<20, true)
	if err != nil {
		return reply, fmt.Errorf("隔离进程失败 [E305] %s %s %v", out.String(), diag.String(), err)
	}
	reply.Out, reply.Diag = out.Bytes(), diag.Bytes()
	if req.Take != "" {
		reply.File, reply.Found = f.files[req.Take]
		if !reply.Found || f.busy(req.Take) {
			return boxReport{}, fmt.Errorf("取回的文件不存在或尚未完成 [E305]")
		}
	}
	return reply, nil
}

// The worker never receives a destination or host paths. The parent receives
// at most one explicitly selected file and commits it only on success.
func (c compiler) boxWorker() error {
	buf, err := io.ReadAll(io.LimitReader(deadlineInput{c.ctx, os.Stdin}, (44<<20)+1))
	if err != nil || len(buf) > 44<<20 {
		return fmt.Errorf("内存文件输入过大 [E305]")
	}
	var req boxRequest
	if err = json.Unmarshal(buf, &req); err != nil || req.Take == "" {
		return fmt.Errorf("内存文件请求有误 [E305]")
	}
	r, err := c.runBox(req, bytes.NewReader(nil))
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(r)
}
func (c compiler) exportBox(req boxRequest) (boxReport, error) {
	var reply boxReport
	self, err := os.Executable()
	if err != nil {
		return reply, err
	}
	data, err := json.Marshal(req)
	if err != nil || len(data) > 44<<20 {
		return reply, fmt.Errorf("沙箱请求过大 [E305]")
	}
	cmd := exec.CommandContext(c.ctx, self, "--内存源卷")
	cmd.Env = []string{}
	cmd.Stdin = bytes.NewReader(data)
	var out, diag bytes.Buffer
	cmd.Stdout = &limitWriter{w: &out, left: 32 << 20}
	cmd.Stderr = &limitWriter{w: &diag, left: 6 << 20}
	if err := cmd.Run(); err != nil {
		return reply, fmt.Errorf("未取回文件 [E305] %s %w", strings.TrimSpace(diag.String()), err)
	}
	if json.Unmarshal(out.Bytes(), &reply) != nil || !reply.Found || len(reply.File) > boxFileLimit || len(reply.Out) > 4<<20 || len(reply.Diag) > 1<<20 {
		return boxReport{}, fmt.Errorf("取回结果无效 [E305]")
	}
	return reply, nil
}
func publishBox(dest string, data []byte) error {
	if !boxLeaf(filepath.Base(dest)) {
		return fmt.Errorf("目标名无效 [E305]")
	}
	root, err := openDirectory(filepath.Dir(dest))
	if err != nil {
		return err
	}
	defer root.Close()
	tmp := ".qimo-" + rand.Text()
	if err = fresh(root, tmp, data); err != nil {
		return err
	}
	if err = renameNew(root, tmp, filepath.Base(dest)); err != nil {
		root.Remove(tmp)
		return fmt.Errorf("无法取回文件，拒绝覆盖 [E305] %w", err)
	}
	return nil
}
func (c compiler) sandbox(args []string) error {
	if len(args) < 2 || args[1] == "" || strings.HasPrefix(args[1], "--") {
		return fmt.Errorf("缺少沙箱项目 [E001]")
	}
	req, dest, err := boxOptions(args[2:])
	if err != nil {
		return err
	}
	req.Project, err = c.project(args[1])
	if err != nil {
		return err
	}
	var r boxReport
	if dest != "" {
		r, err = c.exportBox(req)
		if err == nil {
			err = publishBox(dest, r.File)
		}
	} else {
		r, err = c.runBox(req, os.Stdin)
	}
	if err != nil {
		return err
	}
	if _, err = os.Stdout.Write(r.Out); err != nil {
		return err
	}
	if _, err = os.Stderr.Write(r.Diag); err != nil {
		return err
	}
	if req.Test {
		fmt.Println("测试完成")
	}
	return nil
}
