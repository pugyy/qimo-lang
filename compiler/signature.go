package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"fmt"
	"os"
	"strings"
)

const signedMark = "\n## 签名 · Ed25519\n\n"

func makeKeys(prefix string) {
	pub, priv, e := ed25519.GenerateKey(rand.Reader)
	mustOK(e)
	der, e := x509.MarshalPKCS8PrivateKey(priv)
	mustOK(e)
	public, e := x509.MarshalPKIXPublicKey(pub)
	mustOK(e)
	save := func(file, label string, body []byte) {
		f, e := os.OpenFile(file, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
		mustOK(e)
		e = pem.Encode(f, &pem.Block{Type: label, Bytes: body})
		closed := f.Close()
		if e != nil || closed != nil {
			os.Remove(file)
			mustOK(e)
			mustOK(closed)
		}
	}
	save(prefix+".pub.pem", "PUBLIC KEY", public)
	ok := false
	defer func() {
		if !ok {
			os.Remove(prefix + ".pub.pem")
		}
	}()
	save(prefix+".key.pem", "PRIVATE KEY", der)
	ok = true
	fmt.Println("已生成公钥和未加密私钥，请单独保护 .key.pem 文件，不要随程序分发")
}
func readKey(path, kind string) []byte {
	src, e := os.ReadFile(path)
	mustOK(e)
	block, rest := pem.Decode(src)
	if block == nil || block.Type != kind || len(bytes.TrimSpace(rest)) > 0 {
		problem("密钥文件格式错误，需要 %s", kind)
	}
	return block.Bytes
}
func signReceipt(body []byte, keyFile string) []byte {
	parsed, e := x509.ParsePKCS8PrivateKey(readKey(keyFile, "PRIVATE KEY"))
	mustOK(e)
	key, ok := parsed.(ed25519.PrivateKey)
	if !ok {
		problem("需要 Ed25519 私钥")
	}
	signature := ed25519.Sign(key, body)
	return append(body, []byte(signedMark+base64.StdEncoding.EncodeToString(signature)+"\n")...)
}
func verifyReceipt(app, receipt, keyFile string) {
	parsed, e := x509.ParsePKIXPublicKey(readKey(keyFile, "PUBLIC KEY"))
	mustOK(e)
	pub, ok := parsed.(ed25519.PublicKey)
	if !ok {
		problem("需要 Ed25519 公钥")
	}
	raw, e := os.ReadFile(receipt)
	mustOK(e)
	split := bytes.LastIndex(raw, []byte(signedMark))
	if split <= 0 {
		problem("没有找到签名")
	}
	body, suffix := raw[:split], string(raw[split+len(signedMark):])
	signature, e := base64.StdEncoding.Strict().DecodeString(strings.TrimSuffix(suffix, "\n"))
	if e != nil || suffix != base64.StdEncoding.EncodeToString(signature)+"\n" || !ed25519.Verify(pub, body, signature) {
		problem("签名无效。契单已变化或公钥不匹配")
	}
	exe, e := os.ReadFile(app)
	mustOK(e)
	lines := strings.SplitN(string(body), "\n", 6)
	if len(lines) != 6 || lines[4] != fmt.Sprintf("程序 SHA-256  %x", sha256.Sum256(exe)) {
		problem("签名有效，但 EXE 摘要不匹配")
	}
	fmt.Println("验签通过  契单签名有效，程序与契单摘要一致")
}
