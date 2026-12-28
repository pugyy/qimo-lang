package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/imports/wasi_snapshot_preview1"
)

// The CLI transports files, verifies the externally supplied trust anchor and
// commits prepared outputs. Version solving and archive validation are shared
// with the desktop compiler in 仓校验.qm, 版本求解.qm and 随行仓.qm.
const maxArchive = 8 << 20

func sumText(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }

func requireIndexPin(remote bool, pin string) error {
	if remote && pin == "" {
		return fmt.Errorf("远程仓库必须指定索引摘要 --索引摘要 SHA256，以防索引回滚 [E401]")
	}
	return nil
}

const maxSeenIndexDigests = 16384

// advanceSeenIndex rejects a digest that was accepted before but is no longer
// the current digest. The caller-provided pin remains the compatibility and
// operator-consent mechanism for an otherwise legitimate index update.
func advanceSeenIndex(seen []string, pin string) (bool, error) {
	if len(seen) == 0 {
		return true, nil
	}
	if seen[len(seen)-1] == pin {
		return false, nil
	}
	for _, old := range seen[:len(seen)-1] {
		if old == pin {
			return false, fmt.Errorf("远程索引摘要曾经使用过但已回退 [E401]")
		}
	}
	if len(seen) >= maxSeenIndexDigests {
		return false, fmt.Errorf("远程索引摘要历史已满，请清理受信配置后重新确认 [E401]")
	}
	return true, nil
}

func seenIndexPath(location string, key []byte) (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	identity := append([]byte(location+"\x00"), key...)
	return filepath.Join(base, "Qimo", "index-seen", sumText(identity)+".log"), nil
}

func readSeenIndex(path string) ([]string, error) {
	dir, file := filepath.Dir(path), filepath.Base(path)
	root, err := os.OpenRoot(dir)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer root.Close()
	b, err := regular(root, file, maxSeenIndexDigests*65)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if len(b) == 0 || b[len(b)-1] != '\n' {
		return nil, fmt.Errorf("远程索引摘要历史损坏 [E401]")
	}
	text := strings.TrimSuffix(string(b), "\n")
	lines := strings.Split(text, "\n")
	if len(lines) > maxSeenIndexDigests {
		return nil, fmt.Errorf("远程索引摘要历史过大 [E401]")
	}
	seen := make([]string, 0, len(lines))
	for _, line := range lines {
		if len(line) != 64 || strings.Trim(line, "0123456789abcdef") != "" {
			return nil, fmt.Errorf("远程索引摘要历史损坏 [E401]")
		}
		seen = append(seen, line)
	}
	return seen, nil
}

func (c compiler) registryQuery(action string, input any, args ...string) ([]byte, error) {
	data, ok := input.([]byte)
	if !ok {
		var buf bytes.Buffer
		enc := json.NewEncoder(&buf)
		enc.SetEscapeHTML(false)
		if err := enc.Encode(input); err != nil {
			return nil, err
		}
		data = buf.Bytes()
	}
	if len(data) > 16<<20 {
		return nil, fmt.Errorf("包核验输入超过 16 MiB [E401]")
	}
	var out, diagnostic bytes.Buffer
	if err := run(c.ctx, c.rt, c.mod, append([]string{"仓/" + action}, args...), bytes.NewReader(data), &out, &diagnostic, 32<<20); err != nil {
		if diagnostic.Len() > 0 {
			return nil, fmt.Errorf("%s [E401]", strings.TrimSpace(diagnostic.String()))
		}
		return nil, fmt.Errorf("%s校验失败 [E401] %w", action, err)
	}
	return out.Bytes(), nil
}

func readTextFile(name string, limit int64) ([]byte, error) {
	p, err := filepath.Abs(name)
	if err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(filepath.Dir(p))
	if err != nil {
		return nil, err
	}
	defer root.Close()
	return regular(root, filepath.Base(p), limit)
}

func signedRecord(data []byte, kind string, n int) ([]byte, error) {
	type record struct {
		Format string `json:"格式"`
		Data   string `json:"数据"`
	}
	var r record
	if len(data) > 32768 || json.Unmarshal(data, &r) != nil || r.Format != "qimo-p256-"+kind+"/1" || len(r.Data) == 0 || n > 0 && len(r.Data) != 2*n || r.Data != strings.ToUpper(r.Data) {
		return nil, fmt.Errorf("%s 记录格式无效 [E401]", kind)
	}
	canonical, err := json.Marshal(r)
	if err != nil || !bytes.Equal(data, append(canonical, '\n')) {
		return nil, fmt.Errorf("%s 记录格式不规范 [E401]", kind)
	}
	b, err := hex.DecodeString(r.Data)
	if err != nil {
		return nil, fmt.Errorf("%s 记录编码错误 [E401]", kind)
	}
	return b, nil
}

type repository struct {
	local  *os.Root
	url    string
	client *http.Client
	key    []byte
	index  []byte
	pin    string
}

func (r *repository) close() {
	if r.local != nil {
		r.local.Close()
		r.local = nil
	}
	if r.client != nil {
		r.client.CloseIdleConnections()
	}
}

func (r *repository) load(ctx context.Context, name string, limit int64) ([]byte, error) {
	if name != "index.json" && name != "index.qsig" {
		if len(name) != 68 || !strings.HasSuffix(name, ".qmp") || strings.Trim(name[:64], "0123456789abcdef") != "" {
			return nil, fmt.Errorf("无效的归档摘要 [E401]")
		}
	}
	if r.local != nil {
		return regular(r.local, name, limit)
	}
	for attempt := 0; ; attempt++ {
		b, retry, err := r.get(ctx, name, limit)
		if !retry || attempt == 2 || ctx.Err() != nil {
			return b, err
		}
		select {
		case <-ctx.Done():
			return nil, fmt.Errorf("读取 %s 超时 [E401] %w", name, ctx.Err())
		case <-time.After([2]time.Duration{250 * time.Millisecond, time.Second}[attempt]):
		}
	}
}

func transientRead(err error) bool {
	var n net.Error
	return errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) ||
		errors.Is(err, syscall.ECONNRESET) || errors.As(err, &n) && n.Timeout()
}

// Retry an idempotent repository GET only. Data, signatures, TLS failures and
// explicit server back-off requests are never converted into successful reads.
func (r *repository) get(ctx context.Context, name string, limit int64) ([]byte, bool, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", r.url+name, nil)
	if err != nil {
		return nil, false, err
	}
	req.Header.Set("User-Agent", "Qimo/1.0.0")
	res, err := r.client.Do(req)
	if err != nil {
		return nil, transientRead(err), fmt.Errorf("下载 %s 失败 [E401] %w", name, err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK || res.ContentLength > limit {
		code := res.StatusCode
		retry := (code == 502 || code == 503 || code == 504) && len(res.Header.Values("Retry-After")) == 0
		return nil, retry, fmt.Errorf("%s 的 HTTP 状态或长度不符 %d [E401]", name, code)
	}
	buf, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || int64(len(buf)) > limit || !utf8.Valid(buf) {
		return nil, err != nil && transientRead(err), fmt.Errorf("%s 需提供大小限制内的 UTF-8 文本 [E401]", name)
	}
	return buf, false, nil
}

func openRepo(location, pub string) (*repository, error) {
	r := new(repository)
	var err error
	if pub != "" {
		r.key, err = readTextFile(pub, 32768)
		if err != nil {
			return nil, err
		}
	}
	if strings.Contains(location, "://") {
		u, e := url.Parse(location)
		if e != nil || u.Hostname() == "" || u.User != nil || u.Opaque != "" || strings.ContainsAny(location, "\\@?# \t\r\n") ||
			u.Scheme != "https" && !(u.Scheme == "http" && u.Hostname() == "127.0.0.1") {
			return nil, fmt.Errorf("远程仓库需要不含凭据、查询或片段的 HTTPS 地址，本机测试可用 http://127.0.0.1 [E401]")
		}
		if pub == "" {
			return nil, fmt.Errorf("远程仓库必须指定可信公钥 --公钥 文件.qpub [E401]")
		}
		r.url = strings.TrimRight(u.String(), "/") + "/"
		transport := http.DefaultTransport.(*http.Transport).Clone()
		transport.DisableCompression = true
		transport.MaxResponseHeaderBytes = 64 << 10
		r.client = &http.Client{Timeout: 25 * time.Second, Transport: transport,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	} else {
		r.local, err = openDirectory(location)
		if err != nil {
			return nil, err
		}
	}
	return r, nil
}

type pkgMeta struct {
	Name, Version, SourceSHA, BlobSHA string
	Requires                          json.RawMessage
}
type installData struct {
	Code, Record string
}

type registryGraph struct {
	Packages map[string]json.RawMessage
}

func parseGraph(data []byte) (registryGraph, error) {
	var graph registryGraph
	if json.Unmarshal(data, &graph) != nil || len(graph.Packages) == 0 || len(graph.Packages) > 256 {
		return graph, fmt.Errorf("依赖图格式错误 [E401]")
	}
	return graph, nil
}

func metadata(raw json.RawMessage) (pkgMeta, error) {
	var m pkgMeta
	if json.Unmarshal(raw, &m) != nil || !leaf(m.Name) || len(m.SourceSHA) != 64 || len(m.BlobSHA) != 64 {
		return m, fmt.Errorf("包元数据格式错误 [E401]")
	}
	return m, nil
}

func (c compiler) archive(r *repository, raw json.RawMessage) (installData, error) {
	var out installData
	m, err := metadata(raw)
	if err != nil {
		return out, err
	}
	content, err := r.load(c.ctx, m.BlobSHA+".qmp", maxArchive)
	if err != nil {
		return out, err
	}
	return c.verifyArchive(raw, m, content)
}

func (c compiler) verifyArchive(raw json.RawMessage, m pkgMeta, content []byte) (installData, error) {
	var out installData
	verified, err := c.registryQuery("归档", map[string]any{"meta": raw, "body": string(content), "record": ""})
	if err != nil {
		return out, err
	}
	if json.Unmarshal(verified, &out) != nil || sumText([]byte(out.Code)) != m.SourceSHA || out.Record == "" {
		return out, fmt.Errorf("%s 归档校验错误 [E401]", m.Name)
	}
	return out, nil
}

// Resolve and verify every input before isolation. All tests are compiled and
// executed with closed project handles, no network and a fresh guest instance.
func (c compiler) testRepo(r *repository) error {
	available, err := c.registryQuery("验库", r.index)
	if err != nil {
		return err
	}
	var list []json.RawMessage
	if json.Unmarshal(available, &list) != nil || list == nil || len(list) > 512 {
		return fmt.Errorf("可验测清单错误 [E401]")
	}
	items := map[string]string{}
	total := 0
	for _, raw := range list {
		m, err := metadata(raw)
		if err != nil {
			return err
		}
		item, err := c.archive(r, raw)
		if err != nil {
			return err
		}
		total += len(item.Code)
		if total > 32<<20 {
			return fmt.Errorf("随行验库源码超过 32 MiB，请分库 [E401]")
		}
		items[m.BlobSHA] = item.Code
	}
	if err = c.checkIndex(r); err != nil {
		return err
	}
	r.close()
	if err = isolate(); err != nil {
		return fmt.Errorf("无法启用运行隔离 [E305] %w", err)
	}
	for _, raw := range list {
		m, err := metadata(raw)
		if err != nil {
			return err
		}
		main := m.Name + ".qm"
		s := sources{main, map[string]string{main: items[m.BlobSHA]}, map[string]string{}}
		var deps map[string]string
		if json.Unmarshal(m.Requires, &deps) != nil {
			return fmt.Errorf("依赖格式错误 [E401]")
		}
		if len(deps) != 0 {
			var args []string
			for name, ver := range deps {
				args = append(args, name+"@"+ver)
			}
			sort.Strings(args)
			b, err := c.registryQuery("取包", r.index, args...)
			if err != nil {
				return err
			}
			g, err := parseGraph(b)
			if err != nil {
				return err
			}
			for name, data := range g.Packages {
				meta, err := metadata(data)
				if err != nil || strings.EqualFold(name, m.Name) || meta.Name != name {
					return fmt.Errorf("包依赖无效 [E401]")
				}
				s.Files["包/"+name+".qm"] = items[meta.BlobSHA]
				s.Locks[name] = meta.SourceSHA
			}
		}
		if err = c.testPackageSources(s); err != nil {
			return fmt.Errorf("%s@%s 验测失败 [E401] %w", m.Name, m.Version, err)
		}
		fmt.Println("验测通过", m.Name+"@"+m.Version, m.SourceSHA)
	}
	fmt.Println("可用版本验测通过", len(list))
	return nil
}

func (c compiler) testPackageSources(input any) error {
	b, err := c.registryQuery("验测", input)
	if err != nil {
		return err
	}
	wasm, err := base64.StdEncoding.Strict().DecodeString(strings.TrimSpace(string(b)))
	if err != nil {
		return fmt.Errorf("验测模块格式错误 [E401]")
	}
	return c.packageTest(wasm)
}

func (c compiler) packageTest(wasm []byte) error {
	ctx, cancel := context.WithTimeout(c.ctx, 30*time.Second)
	defer cancel()
	// Verification can cover 512 packages. Keep one test in memory at a
	// time, with no machine code generation after process lockdown. The
	// already compiled, embedded front end stays in its own runtime.
	rt := wazero.NewRuntimeWithConfig(ctx, wazero.NewRuntimeConfigInterpreter().WithMemoryLimitPages(4096).WithCloseOnContextDone(true))
	defer rt.Close(ctx)
	if _, err := wasi_snapshot_preview1.Instantiate(ctx, rt); err != nil {
		return err
	}
	mod, err := rt.CompileModule(ctx, wasm)
	if err != nil {
		return err
	}
	defer mod.Close(ctx)
	var diagnostic bytes.Buffer
	err = run(ctx, rt, mod, nil, bytes.NewReader(nil), io.Discard, &diagnostic, 2<<20)
	if err != nil {
		return fmt.Errorf("%s %w", strings.TrimSpace(diagnostic.String()), err)
	}
	return nil
}

func (c compiler) registry(args []string) error {
	cmd := args[0]
	if cmd == "删包" {
		if len(args) < 3 {
			return fmt.Errorf("用法 qimo 删包 项目 包名... [E001]")
		}
		for _, v := range args[1:] {
			if v == "" || strings.HasPrefix(v, "--") {
				return fmt.Errorf("删包仅接受项目和直接依赖名 [E001]")
			}
		}
		return c.install(nil, args[1], args[2:], cmd)
	}
	key, pin := "", ""
	for len(args) >= 4 && strings.HasPrefix(args[len(args)-2], "--") {
		n := len(args)
		value := args[n-1]
		switch args[n-2] {
		case "--公钥", "--pub":
			if key != "" || value == "" {
				return fmt.Errorf("请指定一份公钥 [E001]")
			}
			key = value
		case "--索引摘要":
			if pin != "" || len(value) != 64 || strings.Trim(value, "0123456789abcdefABCDEF") != "" {
				return fmt.Errorf("请指定一份索引的 64 位十六进制 SHA256 摘要 [E001]")
			}
			pin = strings.ToLower(value)
		default:
			return fmt.Errorf("未知仓库选项 [E001]")
		}
		args = args[:n-2]
	}
	for _, a := range args[1:] {
		if a == "" || strings.HasPrefix(a, "--") {
			return fmt.Errorf("仓库命令参数无效 [E001]")
		}
	}
	if cmd == "逛包" && (len(args) < 2 || len(args) > 3) || cmd == "验库" && len(args) != 2 ||
		(cmd == "取包" || cmd == "加包" || cmd == "升包") && len(args) < 4 || cmd == "复装" && len(args) != 4 {
		return fmt.Errorf("仓库命令参数不符，请用 qimo 帮助 [E001]")
	}
	at := 1
	if cmd != "逛包" && cmd != "验库" {
		at = 2
	}
	r, err := openRepo(args[at], key)
	if err != nil {
		return err
	}
	defer r.close()
	r.pin = pin
	if err = c.checkIndex(r); err != nil {
		return fmt.Errorf("核对索引失败 [E401] %w", err)
	}
	switch cmd {
	case "逛包":
		b, err := c.registryQuery("逛包", r.index, args[2:]...)
		if err == nil {
			_, err = os.Stdout.Write(b)
		}
		return err
	case "验库":
		return c.testRepo(r)
	default:
		return c.install(r, args[1], args[3:], cmd)
	}
}
