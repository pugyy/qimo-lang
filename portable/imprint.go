package main

import (
	"bytes"
	"debug/pe"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/tetratelabs/wazero/api"
)

// The compiler produces all three formats. The host validates the result before
// publishing a new file, without instantiating the Wasm module or loading a DLL.
func (c compiler) checkImprint(data []byte, target string) error {
	bad := fmt.Errorf("刻印产物和目标 %s 不匹配 [E510]", target)
	if target == "wasm" {
		m, err := c.rt.CompileModule(c.ctx, data)
		if err != nil {
			return fmt.Errorf("%w: %v", bad, err)
		}
		defer m.Close(c.ctx)
		f := m.ExportedFunctions()["qimo_match"]
		if f == nil || len(m.ImportedFunctions()) != 0 || len(m.ImportedMemories()) != 0 ||
			len(m.ExportedFunctions()) != 1 || len(m.ExportedMemories()) != 0 ||
			len(f.ParamTypes()) < 1 || len(f.ParamTypes()) > 64 ||
			!bytes.Equal(f.ResultTypes(), []byte{api.ValueTypeI32}) {
			return bad
		}
		for _, k := range f.ParamTypes() {
			if k != api.ValueTypeI64 {
				return bad
			}
		}
		return nil
	}
	if target != "exe" && target != "dll" {
		return bad
	}
	p, err := pe.NewFile(bytes.NewReader(data))
	if err != nil {
		return fmt.Errorf("%w: %v", bad, err)
	}
	defer p.Close()
	opt, ok := p.OptionalHeader.(*pe.OptionalHeader64)
	if !ok || p.Machine != pe.IMAGE_FILE_MACHINE_AMD64 ||
		p.Characteristics&pe.IMAGE_FILE_EXECUTABLE_IMAGE == 0 ||
		(p.Characteristics&pe.IMAGE_FILE_DLL != 0) != (target == "dll") ||
		(opt.AddressOfEntryPoint == 0) != (target == "dll") {
		return bad
	}
	return nil
}

func (c compiler) imprint(a []string) error {
	usage := fmt.Errorf("用法 qimo 刻印 项目 表名 新文件.exe或.dll或.wasm [--严约 文件.qmc] [E001]")
	if len(a) != 4 && len(a) != 6 || len(a) == 6 && (a[4] != "--严约" || !strings.HasSuffix(a[5], ".qmc")) {
		return usage
	}
	for _, name := range a[1:] {
		if name == "" {
			return usage
		}
	}
	for _, name := range a[1:4] {
		if strings.HasPrefix(name, "--") {
			return usage
		}
	}
	target := strings.TrimPrefix(filepath.Ext(a[3]), ".")
	if target != "wasm" && target != "dll" && target != "exe" {
		return fmt.Errorf("刻印只支持 .exe、.dll 和 .wasm [E501]")
	}
	if _, err := os.Lstat(a[3]); !os.IsNotExist(err) {
		return fmt.Errorf("无法新建 %s，已有文件不会覆盖 [E002]", a[3])
	}
	src, err := c.project(a[1])
	if err != nil {
		return err
	}
	args := []string{a[2], "--目标", target}
	if len(a) == 6 {
		terms, err := readTextFile(a[5], 256<<10)
		if err != nil {
			return err
		}
		envelope, err := json.Marshal(map[string]string{"新": string(src), "约": string(terms)})
		if err != nil {
			return err
		}
		src = envelope
		args = append(args, "--严约")
	}
	data, err := c.compile("工程/刻印", src, args)
	if err != nil {
		return err
	}
	if err = c.checkImprint(data, target); err != nil {
		return err
	}
	if err = publishBox(a[3], data); err != nil {
		return err
	}
	_, err = fmt.Println("刻印完成", a[2], len(data), "字节")
	return err
}
