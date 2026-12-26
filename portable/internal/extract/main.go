// Rebuild the embedded compiler from the offline lab without contacting a registry.
package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"io"
	"os"
	"regexp"
)

func main() {
	b, e := os.ReadFile("../契墨研习台.html")
	if e != nil {
		panic(e)
	}
	p := regexp.MustCompile(`id="compiler" data-hash="([a-fA-F0-9]{64})">([A-Za-z0-9+/=]+)</script>`).FindAllSubmatch(b, -1)
	if len(p) != 1 {
		panic("missing or duplicate compiler")
	}
	packed, e := base64.StdEncoding.Strict().DecodeString(string(p[0][2]))
	if e != nil {
		panic(e)
	}
	gz, e := gzip.NewReader(bytes.NewReader(packed))
	if e != nil {
		panic(e)
	}
	plain, e := io.ReadAll(io.LimitReader(gz, (32<<20)+1))
	if e != nil {
		panic(e)
	}
	if e = gz.Close(); e != nil {
		panic(e)
	}
	sum := fmt.Sprintf("%x", sha256.Sum256(plain))
	if len(plain) > 32<<20 || !bytes.EqualFold([]byte(sum), p[0][1]) || !bytes.HasPrefix(plain, []byte("\x00asm\x01\x00\x00\x00")) {
		panic("offline compiler failed verification")
	}
	if e = os.WriteFile("front.wasm", plain, 0644); e != nil {
		panic(e)
	}
	fmt.Println("front.wasm", sum)
}
