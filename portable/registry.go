package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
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
	b, err := regular(root, file, 1<<20)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	text := strings.TrimSuffix(string(b), "\n")
	if text == "" {
		return nil, nil
	}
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

func rememberSeenIndex(location string, key []byte, pin string) error {
	path, err := seenIndexPath(location, key)
	if err != nil {
		return fmt.Errorf("无法定位远程索引摘要历史 [E401] %w", err)
	}
	seen, err := readSeenIndex(path)
	if err != nil {
		return err
	}
	appendDigest, err := advanceSeenIndex(seen, pin)
	if err != nil || !appendDigest {
		return err
	}
	dir, file := filepath.Dir(path), filepath.Base(path)
	if err = os.MkdirAll(dir, 0700); err != nil {
		return fmt.Errorf("无法创建远程索引摘要目录 [E401] %w", err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return fmt.Errorf("无法打开远程索引摘要目录 [E401] %w", err)
	}
	defer root.Close()
	f, err := root.OpenFile(file, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return fmt.Errorf("无法保存远程索引摘要 [E401] %w", err)
	}
	defer f.Close()
	if _, err = io.WriteString(f, pin+"\n"); err != nil {
		return fmt.Errorf("无法保存远程索引摘要 [E401] %w", err)
	}
	return f.Sync()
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
	if json.Unmarshal(data, &r) != nil || r.Format != "qimo-p256-"+kind+"/1" || len(r.Data) != 2*n || r.Data != strings.ToUpper(r.Data) {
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

func verifyIndex(index, signature, trusted []byte) error {
	raw, err := signedRecord(trusted, "public", 72)
	if err != nil {
		return err
	}
	sig, err := signedRecord(signature, "index", 64)
	if err != nil {
		return err
	}
	// Windows BCRYPT_ECCPUBLIC_BLOB, ECDSA P-256 (ECS1) and 32-byte coordinates.
	if string(raw[:8]) != "ECS1\x20\x00\x00\x00" {
		return fmt.Errorf("公钥类型不符 [E401]")
	}
	pub, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), append([]byte{4}, raw[8:]...))
	if err != nil {
		return fmt.Errorf("公钥无效 [E401]")
	}
	h := sha256.New()
	io.WriteString(h, "QIMO-RECEIPT-P256-SHA256-v1\nqimo/index/2\n")
	h.Write(index)
	if !ecdsa.Verify(pub, h.Sum(nil), new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
		return fmt.Errorf("索引签名无效 [E401]")
	}
	return nil
}

type repository struct {
	local  *os.Root
	url    string
	client *http.Client
	key    []byte
	index  []byte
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

func (r *repository) checkIndex(ctx context.Context) error {
	b, err := r.load(ctx, "index.json", maxArchive)
	if err != nil {
		return err
	}
	if r.key != nil {
		sig, err := r.load(ctx, "index.qsig", 32768)
		if err != nil {
			return err
		}
		if err = verifyIndex(b, sig, r.key); err != nil {
			return err
		}
	}
	if r.index != nil && !bytes.Equal(b, r.index) {
		return fmt.Errorf("核验期间索引发生变化 [E401]")
	}
	r.index = b
	return nil
}

func openRepo(ctx context.Context, location, pub string) (*repository, error) {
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
	if err = r.checkIndex(ctx); err != nil {
		r.close()
		return nil, err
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
	verified, err := c.registryQuery("归档", map[string]any{"meta": raw, "body": string(content), "record": ""})
	if err != nil {
		return out, err
	}
	if json.Unmarshal(verified, &out) != nil || sumText([]byte(out.Code)) != m.SourceSHA || out.Record == "" {
		return out, fmt.Errorf("%s 归档校验错误 [E401]", m.Name)
	}
	return out, nil
}

func (c compiler) install(r *repository, project string, args []string, replay bool) error {
	root, err := openDirectory(project)
	if err != nil {
		return err
	}
	defer root.Close()
	if _, err = regular(root, "契墨.json", 1<<20); err != nil {
		return fmt.Errorf("需要含契墨.json 的项目目录 [E401]")
	}
	if _, err = root.Lstat("包"); !os.IsNotExist(err) {
		return fmt.Errorf("目标已有包目录或不可用 [E401]")
	}
	var graphData, canonical []byte
	if replay {
		graphData, err = readTextFile(args[0], 1<<20)
		if err != nil {
			return err
		}
		previous, err := optional(root, "契墨.lock", 1<<20)
		if err != nil {
			return err
		}
		if previous != nil {
			locks, err := c.lockMap(previous)
			if err != nil {
				return err
			}
			if locks[":依赖"] != sumText(graphData) {
				return fmt.Errorf("复装的依赖图与现有项目锁不符 [E401]")
			}
		}
		canonical, err = c.registryQuery("复装", map[string]string{"index": string(r.index), "graph": string(graphData)})
	} else {
		canonical, err = c.registryQuery("取包", r.index, args...)
		graphData = canonical
	}
	if err != nil {
		return err
	}
	graph, err := parseGraph(canonical)
	if err != nil {
		return err
	}
	files := map[string][]byte{"依赖.lock": graphData}
	total := len(graphData)
	for name, raw := range graph.Packages {
		m, err := metadata(raw)
		if err != nil || m.Name != name {
			return fmt.Errorf("依赖图包名不一致 [E401]")
		}
		item, err := c.archive(r, raw)
		if err != nil {
			return err
		}
		total += len(item.Code) + len(item.Record)
		if total > 32<<20 {
			return fmt.Errorf("安装总量超过 32 MiB [E401]")
		}
		files[name+".qm"] = []byte(item.Code)
		files[name+".qm.json"] = []byte(item.Record)
	}
	if err = r.checkIndex(c.ctx); err != nil {
		return err
	}
	if err = installFiles(root, files); err != nil {
		return fmt.Errorf("提交包目录失败 [E401] %w", err)
	}
	fmt.Println("已装入", len(graph.Packages), "个包", filepath.Join(project, "包", "依赖.lock"))
	fmt.Println("审阅源码并写好引入后，执行 qimo 锁定 项目")
	return nil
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
	if err = r.checkIndex(c.ctx); err != nil {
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
		b, err := c.registryQuery("验测", s)
		if err != nil {
			return err
		}
		wasm, err := base64.StdEncoding.Strict().DecodeString(strings.TrimSpace(string(b)))
		if err != nil {
			return fmt.Errorf("验测模块格式错误 [E401]")
		}
		err = c.packageTest(wasm)
		if err != nil {
			return fmt.Errorf("%s@%s 验测失败 [E401] %w", m.Name, m.Version, err)
		}
		fmt.Println("验测通过", m.Name+"@"+m.Version, m.SourceSHA)
	}
	fmt.Println("可用版本验测通过", len(list))
	return nil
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
		cmd == "取包" && len(args) < 4 || cmd == "复装" && len(args) != 4 {
		return fmt.Errorf("仓库命令参数不符，请用 qimo 帮助 [E001]")
	}
	at := 1
	if cmd == "取包" || cmd == "复装" {
		at = 2
	}
	r, err := openRepo(c.ctx, args[at], key)
	if err != nil {
		return err
	}
	defer r.close()
	// A trusted signature authenticates the bytes, but it does not establish
	// freshness. Remote package operations therefore require an out-of-band
	// SHA-256 pin. A replayed signed index fails closed until the caller
	// deliberately accepts the newly published digest.
	if err := requireIndexPin(r.url != "", pin); err != nil {
		return err
	}
	if pin != "" && sumText(r.index) != pin {
		return fmt.Errorf("索引与指定的摘要不一致 [E401]")
	}
	if r.url != "" {
		if err := rememberSeenIndex(r.url, r.key, pin); err != nil {
			return err
		}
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
		return c.install(r, args[1], args[3:], cmd == "复装")
	}
}
