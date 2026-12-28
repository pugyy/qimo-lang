package rules

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"
)

type manifest struct {
	Metadata
	Rows []row `json:"rows"`
}

// 空文本是合法结果。指针用于区分空文本和缺少字段。
type row struct {
	Value  *string `json:"value"`
	Reason *string `json:"reason"`
}

func (m *manifest) valid() bool {
	if m.ABI != 1 || m.Name == "" || !validType(m.Output, m.OutputScale) ||
		len(m.Inputs) < 1 || len(m.Inputs) > 64 || len(m.Rows) == 0 {
		return false
	}
	names := map[string]bool{}
	for _, col := range m.Inputs {
		if col.Name == "" || names[col.Name] || col.Items == nil || !validType(col.Type, col.Scale) ||
			col.Type == "文本" || (col.Scale != nil || col.Type == "整数") && len(col.Items) != 0 ||
			col.Type == "布尔" && !slices.Equal(col.Items, []string{"假", "真"}) {
			return false
		}
		names[col.Name] = true
		items := map[string]bool{}
		for _, item := range col.Items {
			if item == "" || items[item] {
				return false
			}
			items[item] = true
		}
	}
	for _, r := range m.Rows {
		if r.Value == nil || r.Reason == nil {
			return false
		}
	}
	return true
}

func validType(name string, scale *int) bool {
	if name == "" {
		return false
	}
	if strings.ContainsAny(name, "[]") {
		unit, start := strings.CutPrefix(name, "定点[")
		unit, end := strings.CutSuffix(unit, "]")
		if !start || !end || unit == "" || strings.ContainsAny(unit, "[]") {
			return false
		}
		name = "定点"
	}
	if name == "定点" {
		return scale != nil && *scale >= 0 && *scale <= 18
	}
	return scale == nil
}

// 只接受内核/刻印.qm 的网印布局。仅查导出签名不足以排除内部内存、
// 启动段、额外函数或循环。这里先限定形状，再由 wazero 完整校验 Wasm。
func readImprint(data []byte) (manifest, error) {
	var m manifest
	s := stream(data)
	if !s.take(0, 'a', 's', 'm', 1, 0, 0, 0) {
		return m, fmt.Errorf("%w: 需要 Wasm 1", ErrInvalidModule)
	}
	var sections [5]stream
	for i, id := range []byte{1, 3, 7, 10, 0} {
		if !s.take(id) {
			return m, fmt.Errorf("%w: 缺少或错置区段 %d", ErrInvalidModule, id)
		}
		part, ok := s.sized()
		if !ok {
			return m, fmt.Errorf("%w: 区段 %d 长度无效", ErrInvalidModule, id)
		}
		sections[i] = part
	}
	types, funcs, exports, code, meta := sections[0], sections[1], sections[2], sections[3], sections[4]
	if len(s) != 0 || !meta.take(4, 'q', 'i', 'm', 'o') || !utf8.Valid(meta) || !json.Valid(meta) {
		return m, fmt.Errorf("%w: 需要唯一的 qimo 元数据区段", ErrInvalidModule)
	}
	d := json.NewDecoder(bytes.NewReader(meta))
	d.DisallowUnknownFields()
	if d.Decode(&m) != nil || !m.valid() {
		return m, fmt.Errorf("%w: ABI 1 元数据无效", ErrInvalidModule)
	}
	// 1 至 64 列的向量长度与列号都只占一个字节。
	n := len(m.Inputs)
	sig := append([]byte{1, 0x60, byte(n)}, bytes.Repeat([]byte{0x7e}, n)...)
	sig = append(sig, 1, 0x7f)
	if !bytes.Equal(types, sig) || !bytes.Equal(funcs, []byte{1, 0}) ||
		!bytes.Equal(exports, []byte("\x01\x0aqimo_match\x00\x00")) || !code.take(1) {
		return m, fmt.Errorf("%w: 需要唯一的 qimo_match(i64...) → i32", ErrInvalidModule)
	}
	body, ok := code.sized()
	if !ok || len(code) != 0 || !validBody(body, n, len(m.Rows)) {
		return m, fmt.Errorf("%w: 函数体与纯刻印或行数不符", ErrInvalidModule)
	}
	return m, nil
}

type stream []byte

func (s *stream) take(prefix ...byte) bool {
	if !bytes.HasPrefix(*s, prefix) {
		return false
	}
	*s = (*s)[len(prefix):]
	return true
}

func (s *stream) sized() (stream, bool) {
	size, n := binary.Uvarint(*s)
	if n < 1 || n > 5 || size > uint64(len(*s)-n) {
		return nil, false
	}
	data := (*s)[n:]
	*s = data[size:]
	return data[:size], true
}

// 仅逐项检查编码，不在 Go 中执行规则。每行可有一组由 i32.and 合并的
// i64 比较，随后按顺序返回本行编号。最后的返回值 0 保留给非法输入。
func validBody(b stream, columns, rows int) bool {
	if !b.take(0) { // 无局部变量
		return false
	}
	for i := 1; i <= rows; i++ {
		terms := 0
		for {
			if b.take(0x71) { // i32.and
				if terms < 2 {
					return false
				}
				terms--
				continue
			}
			if !b.take(0x20) { // local.get
				break
			}
			if len(b) < 2 || int(b[0]) >= columns || b[1] != 0x42 { // 列号、i64.const
				return false
			}
			b = b[2:]
			if !b.skipI64() || !(b.take(0x51) || b.take(0x57) || b.take(0x59)) { // eq / le_s / ge_s
				return false
			}
			terms++
		}
		if terms > 1 || terms == 1 && !b.take(0x04, 0x40) { // if
			return false
		}
		// 行号是正的有符号 LEB128。末字节的符号位为 1 时，必须再写一个 0。
		var buf [10]byte
		n := binary.PutUvarint(buf[:], uint64(i))
		if buf[n-1]&0x40 != 0 {
			buf[n-1] |= 0x80
			n++
		}
		if !b.take(0x41) || !b.take(buf[:n]...) || !b.take(0x0f) || terms == 1 && !b.take(0x0b) {
			return false
		}
	}
	return bytes.Equal(b, []byte{0x41, 0, 0x0b})
}

func (s *stream) skipI64() bool {
	for range 10 {
		if len(*s) == 0 {
			return false
		}
		first := (*s)[0]
		*s = (*s)[1:]
		if first&0x80 == 0 {
			return true
		}
	}
	return false
}
