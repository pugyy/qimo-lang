package main

import (
	"os"
	"strings"
	"testing"
)

func TestImprintHeaders(t *testing.T) {
	c := testEditorCompiler(t, t.Context())
	src, err := os.ReadFile("../docs/借期.qm")
	if err != nil {
		t.Fatal(err)
	}
	kinds := []string{"wasm", "exe", "dll"}
	for _, target := range kinds {
		b, err := c.compile("刻印", src, []string{"借期", "--目标", target})
		if err != nil {
			t.Fatal(target, err)
		}
		for _, wanted := range kinds {
			err = c.checkImprint(b, wanted)
			if (err == nil) != (wanted == target) {
				t.Fatalf("expected %s, got %s: %v", wanted, target, err)
			}
		}
		if c.checkImprint(b[:4], target) == nil {
			t.Fatalf("truncated %s", target)
		}
	}
	if c.checkImprint(front, "wasm") == nil {
		t.Fatal("compiler is not a standalone rule")
	}
}

func TestImprintOptions(t *testing.T) {
	for _, args := range [][]string{
		{}, {"刻印"}, {"刻印", "a", "b"}, {"刻印", "a", "", "new.wasm"},
		{"刻印", "a", "--目标", "new.dll"}, {"刻印", "a", "b", "--严约"},
		{"刻印", "a", "b", "new.exe", "--严约"}, {"刻印", "a", "b", "new.dll", "--严约", "x.qm"},
		{"刻印", "a", "b", "new.wasm", "--other", "x.qmc"},
	} {
		if err := (compiler{}).imprint(args); err == nil || !strings.Contains(err.Error(), "E001") {
			t.Fatal(args, err)
		}
	}
	if err := (compiler{}).imprint([]string{"刻印", "a", "b", "new.so"}); err == nil || !strings.Contains(err.Error(), "E501") {
		t.Fatal(err)
	}
}
