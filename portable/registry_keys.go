package main

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"golang.org/x/crypto/argon2"
)

const encryptedKeyKind = "argon2id-aesgcm"

func registryRecord(kind string, raw []byte) []byte {
	return []byte(fmt.Sprintf("{\"格式\":\"qimo-p256-%s/1\",\"数据\":\"%X\"}\n", kind, raw))
}

// Accept one UTF-8 passphrase through an explicit pipe only. Never solicit a
// password on an echoing terminal, read an environment variable or log input.
func keyPassphrase(in *os.File) ([]byte, error) {
	info, err := in.Stat()
	if err != nil || info.Mode()&(os.ModeNamedPipe|os.ModeSocket) == 0 {
		return nil, fmt.Errorf("--口令输入 需要来自密码管理器等可信来源的标准输入管道 [E312]")
	}
	return readKeyPassphrase(in)
}

func readKeyPassphrase(in io.Reader) ([]byte, error) {
	raw := make([]byte, 1027)
	n, err := io.ReadFull(in, raw)
	b := raw[:n]
	if bytes.HasSuffix(b, []byte("\n")) {
		b = bytes.TrimSuffix(b, []byte("\n"))
		b = bytes.TrimSuffix(b, []byte("\r"))
	}
	if err != io.ErrUnexpectedEOF || len(b) < 12 || len(b) > 1024 || !utf8.Valid(b) || bytes.ContainsAny(b, "\x00\r\n") || len(bytes.TrimSpace(b)) == 0 {
		clear(raw)
		return nil, fmt.Errorf("需要单行 12 至 1024 字节的非空 UTF-8 口令 [E312]")
	}
	return b, nil
}

func registryPublicBlob(k *ecdsa.PublicKey) ([]byte, error) {
	point, err := k.Bytes()
	if err != nil || k.Curve != elliptic.P256() || len(point) != 65 || point[0] != 4 {
		return nil, fmt.Errorf("签库需要 P-256 密钥 [E312]")
	}
	return append([]byte("ECS1\x20\x00\x00\x00"), point[1:]...), nil
}

// Fixed parameters avoid attacker-selected work factors. RFC 9106 section 4,
// second recommended profile. The random 96-bit nonce travels with the AEAD
// ciphertext, and the key format and salt are authenticated as associated data.
func keyCipher(pass, salt []byte) (cipher.AEAD, []byte, error) {
	key := argon2.IDKey(pass, salt, 3, 64*1024, 4, 32)
	defer clear(key)
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, nil, err
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	return aead, append([]byte("qimo-p256-"+encryptedKeyKind+"/1\n"), salt...), err
}

func sealRegistryKey(k *ecdsa.PrivateKey, pass []byte) ([]byte, error) {
	der, err := x509.MarshalPKCS8PrivateKey(k)
	if err != nil {
		return nil, err
	}
	defer clear(der)
	salt := make([]byte, 16)
	if _, err = rand.Read(salt); err != nil {
		return nil, err
	}
	aead, aad, err := keyCipher(pass, salt)
	if err != nil {
		return nil, err
	}
	return registryRecord(encryptedKeyKind, aead.Seal(salt, nil, der, aad)), nil
}

func unsealRegistryKey(record, pass []byte) (*ecdsa.PrivateKey, error) {
	b, err := signedRecord(record, encryptedKeyKind, 0)
	if err != nil || len(b) < 16+28+1 || len(b) > 4096 {
		return nil, fmt.Errorf("需要随行版生成的加密 P-256 私钥 [E312]")
	}
	aead, aad, err := keyCipher(pass, b[:16])
	if err != nil {
		return nil, err
	}
	der, err := aead.Open(nil, nil, b[16:], aad)
	if err != nil {
		return nil, fmt.Errorf("口令或密钥文件无效 [E312]")
	}
	defer clear(der)
	parsed, err := x509.ParsePKCS8PrivateKey(der)
	key, ok := parsed.(*ecdsa.PrivateKey)
	if err != nil || !ok || key.Curve != elliptic.P256() {
		return nil, fmt.Errorf("私钥类型无效 [E312]")
	}
	return key, nil
}

func generateRegistryKey(args []string) error {
	if len(args) != 3 || args[2] != "--口令输入" || args[1] == "" || strings.HasPrefix(args[1], "--") || !leaf(filepath.Base(args[1])) {
		return fmt.Errorf("用法 qimo 密钥 路径前缀 --口令输入 [E001]")
	}
	pass, err := keyPassphrase(os.Stdin)
	if err != nil {
		return err
	}
	defer clear(pass)
	root, err := openDirectory(filepath.Dir(args[1]))
	if err != nil {
		return err
	}
	defer root.Close()
	stem := filepath.Base(args[1])
	pubFile, privateFile := stem+".qpub", stem+".qkey"
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return err
	}
	raw, err := registryPublicBlob(&key.PublicKey)
	if err != nil {
		return err
	}
	public := registryRecord("public", raw)
	protected, err := sealRegistryKey(key, pass)
	if err != nil {
		return err
	}
	if err = fresh(root, pubFile, public); err != nil {
		return fmt.Errorf("无法新建公钥文件 [E312] %w", err)
	}
	if err = fresh(root, privateFile, protected); err != nil {
		if e := compareRegistryFile(root, pubFile, public, 32768); e == nil {
			err = errors.Join(err, root.Remove(pubFile))
		}
		return fmt.Errorf("无法新建私钥文件 [E312] %w", err)
	}
	if err = syncRegistryDirectory(root); err != nil {
		return err
	}
	fmt.Println("已生成", args[1]+".qpub", "和", args[1]+".qkey")
	fmt.Println("公钥文件 SHA256", sumText(public))
	fmt.Println("仅分发 .qpub 公钥，请独立保管私钥和口令。")
	return nil
}

func signIndexHash(key *ecdsa.PrivateKey, hash []byte) ([]byte, error) {
	r, s, err := ecdsa.Sign(rand.Reader, key, hash)
	if err != nil {
		return nil, err
	}
	out := make([]byte, 64)
	r.FillBytes(out[:32])
	s.FillBytes(out[32:])
	return out, nil
}
