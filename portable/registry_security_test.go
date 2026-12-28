package main

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func ephemeralIndexKey(t *testing.T) (*ecdsa.PrivateKey, []byte) {
	t.Helper()
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := registryPublicBlob(&k.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	return k, raw
}

func TestEncryptedRegistryKey(t *testing.T) {
	key, _ := ephemeralIndexKey(t)
	pass := []byte(rand.Text())
	a, err := sealRegistryKey(key, pass)
	if err != nil {
		t.Fatal(err)
	}
	b, err := sealRegistryKey(key, pass)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Equal(a, b) || bytes.Contains(a, pass) {
		t.Fatal("私钥密文未隔离或泄漏口令")
	}
	decoded, err := unsealRegistryKey(a, pass)
	if err != nil || !decoded.Equal(key) {
		t.Fatalf("密钥往返失败 %v", err)
	}
	if _, err = unsealRegistryKey(a, []byte(rand.Text())); err == nil {
		t.Fatal("接受了错误口令")
	}
	data, err := signedRecord(a, encryptedKeyKind, 0)
	if err != nil {
		t.Fatal(err)
	}
	for _, pos := range []int{0, len(data) - 1} {
		data[pos] ^= 1
		if _, err = unsealRegistryKey(registryRecord(encryptedKeyKind, data), pass); err == nil {
			t.Fatal("接受了被改动的密钥")
		}
		data[pos] ^= 1
	}
	for _, bad := range [][]byte{a[:len(a)-1], append(bytes.Clone(a), ' '), registryRecord("dpapi", data), registryRecord(encryptedKeyKind, make([]byte, 4097))} {
		if _, err = unsealRegistryKey(bad, pass); err == nil {
			t.Fatal("接受了损坏或异类密钥")
		}
	}
}

func TestRegistryPassphraseAndOptions(t *testing.T) {
	for _, end := range []string{"", "\n", "\r\n"} {
		pass := strings.Repeat("x", 1024)
		b, err := readKeyPassphrase(strings.NewReader(pass + end))
		if err != nil || string(b) != pass {
			t.Fatalf("没有保留完整口令 %v", err)
		}
	}
	for _, bad := range []string{"", "short", strings.Repeat(" ", 12), strings.Repeat("x", 1025), "123456789012\nsecond", "123456789012\x00", "123456789012\xff"} {
		if _, err := readKeyPassphrase(strings.NewReader(bad)); err == nil {
			t.Fatal("接受了不符合要求的口令")
		}
	}
	args := []string{"签库", "repo", "key.qkey", "--口令输入"}
	for _, more := range [][]string{{"--有效天数", "0"}, {"--有效天数", "01"}, {"--有效天数", "367"}, {"--验测", "--验测"}, {"--交接", "--验测"}, {"--口令输入"}, {"--交接"}} {
		if _, err := parseSignOptions(append(args, more...)); err == nil {
			t.Fatalf("接受了无效参数 %v", more)
		}
	}
	if _, err := parseSignOptions(args[:3]); err == nil {
		t.Fatal("应明确要求管道输入")
	}
	o, err := parseSignOptions(append(args, "--交接", "next.qpub", "--有效天数", "366", "--验测"))
	if err != nil || o.days != 366 || o.next != "next.qpub" || !o.test {
		t.Fatal("签发参数解析错误", err)
	}
}

func TestIndexKeyTransitionAndDomain(t *testing.T) {
	first, root := ephemeralIndexKey(t)
	next, pub := ephemeralIndexKey(t)
	raw := []byte("index fixture\n")
	sig := func(k *ecdsa.PrivateKey, body []byte, format int) []byte {
		t.Helper()
		stamp, err := signIndexHash(k, indexHash(body, format))
		if err != nil {
			t.Fatal(err)
		}
		return stamp
	}
	key := strings.ToUpper(hex.EncodeToString(pub))
	rotation := indexChange{2, key, fmt.Sprintf("%X", sig(first, rotationBody(2, key), 0))}
	meta := indexMeta{Format: 3, Revision: 1, Root: fmt.Sprintf("%X", root), Rotations: []indexChange{rotation}}
	current := registryRecord("index", sig(first, raw, 3))
	incoming := registryRecord("index", sig(next, raw, 3))
	if err := verifyIndex(raw, current, root, meta); err != nil {
		t.Fatal(err)
	}
	for _, other := range [][]byte{incoming, registryRecord("index", sig(first, raw, 2)), registryRecord("signature", sig(first, raw, 3))} {
		if err := verifyIndex(raw, other, root, meta); err == nil {
			t.Fatal("重用其他代或其他签名域")
		}
	}
	meta.Revision = 2
	if err := verifyIndex(raw, incoming, root, meta); err != nil {
		t.Fatal(err)
	}
	if err := verifyIndex(raw, current, root, meta); err == nil {
		t.Fatal("交接后继续接受旧签章")
	}
	if err := verifyIndex(raw, incoming, pub, meta); err == nil {
		t.Fatal("接受索引指定的非可信根")
	}
	meta.Rotations[0].Revision = 3
	if err := verifyIndex(raw, current, root, meta); err == nil {
		t.Fatal("接受被改动的交接时点")
	}
	meta.IssuedAt, meta.ExpiresAt = 100, 200
	if meta.validAt(99) == nil || meta.validAt(100) != nil || meta.validAt(199) != nil || meta.validAt(200) == nil {
		t.Fatal("生效或失效边界错误")
	}
}

func TestRegistryHistoryFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.log")
	item := strings.Repeat("c", 64)
	for _, bad := range []string{"", item, item + "\r\n", item + "\n\n", strings.ToUpper(item) + "\n"} {
		if err := os.WriteFile(path, []byte(bad), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := readSeenIndex(path); err == nil {
			t.Fatal("接受了损坏的历史")
		}
	}
	if err := os.WriteFile(path, []byte(item+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if seen, err := readSeenIndex(path); err != nil || len(seen) != 1 || seen[0] != item {
		t.Fatal("未兼容旧历史", err)
	}
}

func TestRegistryPublicationConflicts(t *testing.T) {
	dir := t.TempDir()
	root, err := openDirectory(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	original, proof := []byte("initial"), []byte("signed")
	if err = fresh(root, "index.json", original); err != nil {
		t.Fatal(err)
	}
	if err = fresh(root, "index.qsig", proof); err != nil {
		t.Fatal(err)
	}
	changed := []byte("changed")
	if err = publishIndex(root, changed, proof, changed, changed, nil); err == nil {
		t.Fatal("未拒绝旧索引被替换")
	}
	if err = publishIndex(root, original, nil, changed, changed, nil); err == nil {
		t.Fatal("未拒绝签名并发创建")
	}
	if err = withRegistryLock(root, "index.qsig", func() error {
		if err := publishIndex(root, original, proof, changed, changed, nil); err == nil {
			t.Fatal("未拒绝签名并发写入")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err = publishIndex(root, original, proof, changed, changed, []string{sumText(changed) + ".qmp"}); err == nil {
		t.Fatal("未拒绝归档变动")
	}
	if err = sameContent(root, "index.json", original); err != nil {
		t.Fatal(err)
	}
	if err = sameContent(root, "index.qsig", proof); err != nil {
		t.Fatal(err)
	}
	if err = publishIndex(root, original, proof, changed, changed, nil); err != nil {
		t.Fatal(err)
	}
	if names, err := os.ReadDir(dir); err != nil || len(names) != 2 {
		t.Fatal("签发有残留文件", err)
	}
}
