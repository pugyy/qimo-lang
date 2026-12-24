package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

type releaseInfo struct {
	Name, Version, SourceSHA, BlobSHA, Minimum, License string
	Requires                                            map[string]string
}
type registry struct {
	Format    int
	Packages  []releaseInfo
	Withdrawn []string `json:"撤回,omitempty"`
}
type capsule struct {
	Format  int
	Package releaseInfo
	Code    string
}
type lockGraph struct {
	Format   int
	Roots    map[string]string
	Packages map[string]releaseInfo
}

var nameRule = regexp.MustCompile("^[\\pL_][\\pL_0-9]{0,79}$")

func pkgName(s string) {
	if !nameRule.MatchString(s) || !filepath.IsLocal(s+".qm") {
		problem("E401 无效包名 %q", s)
	}
}
func digest(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }
func encodeJSON(v any) []byte {
	b, e := json.MarshalIndent(v, "", "  ")
	mustOK(e)
	return append(b, '\n')
}
func strictJSON(b []byte, v any) {
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	mustOK(d.Decode(v))
	if d.Decode(new(any)) != io.EOF {
		problem("E401 非法尾部")
	}
}
func sem(s string) []int {
	fields := strings.Split(s, ".")
	if len(fields) != 3 {
		problem("E401 版本需要 x.y.z")
	}
	v := make([]int, 3)
	for i, w := range fields {
		n, e := strconv.Atoi(w)
		if e != nil || n < 0 || n > 999999 || strconv.Itoa(n) != w {
			problem("E401 版本无效 %s", s)
		}
		v[i] = n
	}
	return v
}
func accepts(v, q string) bool {
	prefix := ""
	if strings.HasPrefix(q, "^") || strings.HasPrefix(q, "~") {
		prefix = q[:1]
		q = q[1:]
	}
	x, y := sem(v), sem(q)
	if slices.Compare(x, y) < 0 {
		return false
	}
	if prefix == "" {
		return v == q
	}
	if x[0] != y[0] {
		return false
	}
	if prefix == "~" {
		return x[1] == y[1]
	}
	return x[0] != 0 || x[1] == y[1] && (x[1] != 0 || x[2] == y[2])
}
func requested(args []string) map[string]string {
	deps := map[string]string{}
	for _, arg := range args {
		k, q, _ := strings.Cut(arg, "@")
		pkgName(k)
		accepts(version, q)
		if _, ok := deps[k]; ok {
			problem("E401 重复依赖 %s", k)
		}
		deps[k] = q
	}
	return deps
}
func checkCode(m releaseInfo, src string) {
	pkgName(m.Name)
	sem(m.Version)
	validModule(moduleFile{m.Name, m.Version, src, m.SourceSHA, "1.0"})
	refs := map[string]bool{}
	for _, s := range parse(m.Name+".qm", src) {
		if s.kind == "引入" {
			refs[strings.TrimPrefix(s.id.text, "@")] = true
		}
		if s.kind == "令" && s.mut {
			problem("E401 不能导出可变全局量")
		}
	}
	if len(refs) != len(m.Requires) {
		problem("E401 实际引入和声明依赖不符")
	}
	for k, q := range m.Requires {
		pkgName(k)
		accepts(version, q)
		if !refs[k] {
			problem("E401 缺少引入 %s", k)
		}
	}
}
func withdraw(a []string) {
	if len(a) != 3 {
		problem("撤回 本地目录 包名@版本")
	}
	lock, e := os.OpenFile(filepath.Join(a[1], ".writing"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	mustOK(e)
	lock.Close()
	defer os.Remove(lock.Name())
	var list registry
	strictJSON(catalogRead(a[1], "index.json"), &list)
	if list.Format != 2 {
		problem("E401 索引版本错误")
	}
	for _, m := range list.Packages {
		if m.Name+"@"+m.Version != a[2] {
			continue
		}
		if !slices.Contains(list.Withdrawn, a[2]) {
			list.Withdrawn = append(list.Withdrawn, a[2])
			slices.Sort(list.Withdrawn)
			replaceFile(filepath.Join(a[1], "index.json"), encodeJSON(list), 0644)
		}
		fmt.Println("已撤回", a[2], "签名索引需重新签库")
		return
	}
	problem("E401 没有该版本 %s", a[2])
}
func pushLocal(a []string) {
	if len(a) < 5 || !strings.HasSuffix(a[1], ".qm") {
		problem("入库 库.qm 版本 本地目录 许可 [依赖@约束 ...]")
	}
	dir := a[3]
	mustOK(os.MkdirAll(dir, 0755))
	lock, e := os.OpenFile(filepath.Join(dir, ".writing"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	mustOK(e)
	lock.Close()
	defer os.Remove(lock.Name())
	list := registry{Format: 2}
	idx := filepath.Join(dir, "index.json")
	if b, e := os.ReadFile(idx); e == nil {
		strictJSON(b, &list)
	} else if !os.IsNotExist(e) {
		mustOK(e)
	}
	if list.Format != 2 {
		problem("E401 目录版本错误")
	}
	code, e := os.ReadFile(a[1])
	mustOK(e)
	m := releaseInfo{strings.TrimSuffix(filepath.Base(a[1]), ".qm"), a[2], digest(code), "", version, a[4], requested(a[5:])}
	checkCode(m, string(code))
	for _, old := range list.Packages {
		if strings.EqualFold(old.Name, m.Name) && (old.Name != m.Name || old.Version == m.Version) {
			problem("E401 已存在同名版本或冲突的大小写")
		}
	}
	data := encodeJSON(capsule{2, m, string(code)})
	m.BlobSHA = digest(data)
	replaceFile(filepath.Join(dir, m.BlobSHA+".qmp"), data, 0644)
	list.Packages = append(list.Packages, m)
	replaceFile(idx, encodeJSON(list), 0644)
	fmt.Println("已写入本地索引", m.Name, m.Version, m.BlobSHA)
}
func catalogRead(base, key string) []byte {
	var rd io.ReadCloser
	if strings.Contains(base, "://") {
		u, e := url.Parse(base)
		mustOK(e)
		if u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Hostname() == "" || u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "127.0.0.1" || u.Hostname() == "::1")) {
			problem("E401 只支持 HTTPS 或本机回环 HTTP")
		}
		client := http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		resp, e := client.Get(u.JoinPath(key).String())
		mustOK(e)
		rd = resp.Body
		if resp.StatusCode != 200 {
			rd.Close()
			problem("E401 下载 %s 返回 %d", key, resp.StatusCode)
		}
	} else {
		f, e := os.Open(filepath.Join(base, key))
		mustOK(e)
		rd = f
	}
	defer rd.Close()
	b, e := io.ReadAll(io.LimitReader(rd, 16<<20+1))
	mustOK(e)
	if len(b) > 16<<20 {
		problem("E401 文件超过 16 MiB")
	}
	return b
}
func resolveVersions(idx registry, roots map[string]string) map[string]releaseInfo {
	if idx.Format != 2 || len(idx.Packages) > 10000 || len(roots) == 0 {
		problem("E401 索引或依赖无效")
	}
	withdrawn := map[string]bool{}
	for _, item := range idx.Withdrawn {
		name, v, ok := strings.Cut(item, "@")
		if !ok || withdrawn[item] {
			problem("E401 撤回清单无效")
		}
		pkgName(name)
		sem(v)
		withdrawn[item] = true
		if roots[name] == v {
			problem("E401 版本已撤回 %s", item)
		}
	}
	options := map[string][]releaseInfo{}
	seen := map[string]bool{}
	for _, m := range idx.Packages {
		pkgName(m.Name)
		sem(m.Version)
		key := strings.ToLower(m.Name) + "@" + m.Version
		if seen[key] {
			problem("E401 重复版本")
		}
		seen[key] = true
		if withdrawn[m.Name+"@"+m.Version] {
			continue
		}
		if slices.Compare(sem(m.Minimum), sem(version)) <= 0 {
			options[m.Name] = append(options[m.Name], m)
		}
	}
	for _, a := range options {
		slices.SortFunc(a, func(l, r releaseInfo) int { return slices.Compare(sem(l.Version), sem(r.Version)) })
	}
	chosen := map[string]releaseInfo{}
	budget := 50000
	var visit func() bool
	visit = func() bool {
		budget--
		if budget < 0 || len(chosen) > 256 {
			problem("E401 依赖求解超过上限")
		}
		need := map[string][]string{}
		add := func(d map[string]string) {
			for n, q := range d {
				need[n] = append(need[n], q)
			}
		}
		add(roots)
		for _, m := range chosen {
			add(m.Requires)
		}
		first := ""
		for _, n := range slices.Sorted(maps.Keys(need)) {
			if m, ok := chosen[n]; ok {
				for _, q := range need[n] {
					if !accepts(m.Version, q) {
						return false
					}
				}
			} else if first == "" {
				first = n
			}
		}
		if first == "" {
			return true
		}
		for _, m := range options[first] {
			chosen[first] = m
			if visit() {
				return true
			}
			delete(chosen, first)
		}
		return false
	}
	if !visit() {
		problem("E401 缺少可用版本或约束冲突 %v", roots)
	}
	return chosen
}
func inspectGraph(g lockGraph) {
	if g.Format != 2 || len(g.Roots) == 0 || len(g.Packages) > 256 {
		problem("E401 锁格式错误")
	}
	state := map[string]int{}
	caseMap := map[string]string{}
	var visit func(map[string]string)
	visit = func(deps map[string]string) {
		for n, q := range deps {
			pkgName(n)
			lower := strings.ToLower(n)
			if x := caseMap[lower]; x != "" && x != n {
				problem("E401 大小写冲突")
			}
			caseMap[lower] = n
			m := g.Packages[n]
			if m.Name != n || !accepts(m.Version, q) || slices.Compare(sem(m.Minimum), sem(version)) > 0 || !regexp.MustCompile("^[0-9a-f]{64}$").MatchString(m.BlobSHA) {
				problem("E401 锁定的依赖不满足约束 %s", n)
			}
			if state[n] == 1 {
				problem("E401 循环依赖 %s", n)
			}
			if state[n] == 0 {
				state[n] = 1
				visit(m.Requires)
				state[n] = 2
			}
		}
	}
	visit(g.Roots)
	if len(state) != len(g.Packages) {
		problem("E401 锁内存在游离包")
	}
}
func catalogs(a []string) {
	if a[0] == "撤回" {
		withdraw(a)
		return
	}
	if a[0] == "入库" {
		pushLocal(a)
		return
	}
	if a[0] == "签库" && len(a) == 3 {
		data := catalogRead(a[1], "index.json")
		signed := signReceipt(data, a[2])
		replaceFile(filepath.Join(a[1], "index.sig"), signed[len(data)+len(signedMark):], 0644)
		return
	}
	_, p := resolveEntry(a[1])
	if p == nil {
		problem("需要项目目录")
	}
	dir := filepath.Join(p.root, "包")
	if a[0] == "核包" {
		var g lockGraph
		strictJSON(catalogRead(dir, "依赖.lock"), &g)
		inspectGraph(g)
		for n, m := range g.Packages {
			src := catalogRead(dir, n+".qm")
			checkCode(m, string(src))
			meta := m
			meta.BlobSHA = ""
			if digest(encodeJSON(capsule{2, meta, string(src)})) != m.BlobSHA {
				problem("E401 元数据不匹配 %s", n)
			}
		}
		fmt.Println("依赖图通过", len(g.Packages))
		return
	}
	if len(a) < 4 {
		problem("取包 项目 索引目录 包名@约束 ... [--pub 公钥.pem] 或 复装 项目 索引目录 依赖.lock")
	}
	if _, e := os.Lstat(dir); !os.IsNotExist(e) {
		problem("E401 项目已有包目录，请在空项目操作")
	}
	var g lockGraph
	if a[0] == "复装" {
		b, e := os.ReadFile(a[3])
		mustOK(e)
		strictJSON(b, &g)
	} else {
		raw := catalogRead(a[2], "index.json")
		if a[len(a)-2] == "--pub" {
			key, e := x509.ParsePKIXPublicKey(readKey(a[len(a)-1], "PUBLIC KEY"))
			mustOK(e)
			pub, ok := key.(ed25519.PublicKey)
			sig, e := base64.StdEncoding.DecodeString(strings.TrimSpace(string(catalogRead(a[2], "index.sig"))))
			if e != nil || !ok || !ed25519.Verify(pub, raw, sig) {
				problem("E401 索引签名无效")
			}
			a = a[:len(a)-2]
		} else if strings.Contains(a[2], "://") {
			problem("E401 远程取包需要 --pub 公钥.pem")
		}
		var idx registry
		strictJSON(raw, &idx)
		roots := requested(a[3:])
		g = lockGraph{2, roots, resolveVersions(idx, roots)}
	}
	inspectGraph(g)
	tmp, e := os.MkdirTemp(p.root, ".qmp-")
	mustOK(e)
	defer os.RemoveAll(tmp)
	total := 0
	for _, n := range slices.Sorted(maps.Keys(g.Packages)) {
		m := g.Packages[n]
		b := catalogRead(a[2], m.BlobSHA+".qmp")
		total += len(b)
		if total > 128<<20 || digest(b) != m.BlobSHA {
			problem("E401 包摘要或总大小异常 %s", n)
		}
		var c capsule
		strictJSON(b, &c)
		v := m
		v.BlobSHA = ""
		if c.Format != 2 || !bytes.Equal(encodeJSON(v), encodeJSON(c.Package)) {
			problem("E401 包版本或依赖不符")
		}
		checkCode(m, c.Code)
		writeNew(filepath.Join(tmp, n+".qm"), []byte(c.Code))
		writeNew(filepath.Join(tmp, n+".qm.json"), encodeJSON(moduleFile{Name: n, Version: m.Version, SHA256: m.SourceSHA, Format: "2"}))
		fmt.Println(n, m.Version, m.License)
	}
	writeNew(filepath.Join(tmp, "依赖.lock"), encodeJSON(g))
	mustOK(os.Rename(tmp, dir))
	fmt.Println("依赖已装入，审阅后执行 锁定")
}
