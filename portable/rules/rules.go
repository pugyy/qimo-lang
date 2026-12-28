// Package rules 读取可信的契墨 ABI 1 Wasm 刻印，按原始刻度或精确文本查询规则表。
// 调用方负责核实来源。包不加载文件、不安装 WASI，也不重新证明业务规则。
package rules

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/api"
)

var (
	ErrInvalidModule  = errors.New("契墨刻印格式无效")
	ErrDigestMismatch = errors.New("契墨刻印 SHA-256 无效或不匹配")
	ErrInput          = errors.New("规则输入不合法")
	ErrClosed         = errors.New("规则表已关闭")
)

// Decision 的 Row 是从 1 开始的规则行号。Value 与 Reason 原样来自同一行元数据。
type Decision struct {
	Row    int    `json:"row"`
	Value  string `json:"value"`
	Reason string `json:"reason"`
}

// Input 描述一列。布尔和枚举按 Items 下标编码。只有定点数设有 Scale。
type Input struct {
	Name  string   `json:"name"`
	Type  string   `json:"type"`
	Items []string `json:"items"`
	Scale *int     `json:"scale,omitempty"`
}

// Metadata 保留刻印表的参数顺序、单位和精度。
type Metadata struct {
	ABI         int     `json:"abi"`
	Name        string  `json:"name"`
	Inputs      []Input `json:"inputs"`
	Output      string  `json:"output"`
	OutputScale *int    `json:"outputScale,omitempty"`
}

// Table 可由多个 goroutine 并发使用。请共享指针，勿复制，使用完毕调用 Close。
type Table struct {
	meta     Metadata
	mu       sync.RWMutex
	rt       wazero.Runtime
	compiled wazero.CompiledModule
	active   chan struct{}
	idle     chan *instance
	rows     []row
}

// wazero 的 Function.Call 不可并发使用，取消还可能关闭所属实例。
// active 限制同时调用的数量，idle 只缓存已创建的实例，顺序调用始终复用同一个。
type instance struct {
	module api.Module
	match  api.Function
}

// Open 从内存加载已确认可信的刻印。返回后，调用方可以复用原字节切片。
func Open(ctx context.Context, wasm []byte) (*Table, error) {
	return open(ctx, wasm, nil)
}

// OpenSHA256 在加载前核对完整文件的 SHA-256。expectedHex 必须是来自可信渠道的 64 位十六进制文本。
func OpenSHA256(ctx context.Context, wasm []byte, expectedHex string) (*Table, error) {
	var expected [sha256.Size]byte
	if len(expectedHex) != hex.EncodedLen(len(expected)) {
		return nil, ErrDigestMismatch
	}
	if _, err := hex.Decode(expected[:], []byte(expectedHex)); err != nil {
		return nil, ErrDigestMismatch
	}
	return open(ctx, wasm, &expected)
}

func open(ctx context.Context, wasm []byte, expected *[sha256.Size]byte) (*Table, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	data := bytes.Clone(wasm)
	if expected != nil && sha256.Sum256(data) != *expected {
		return nil, ErrDigestMismatch
	}
	m, err := readImprint(data)
	if err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}

	cfg := wazero.NewRuntimeConfigInterpreter().WithCoreFeatures(api.CoreFeaturesV1).WithCloseOnContextDone(true)
	rt := wazero.NewRuntimeWithConfig(ctx, cfg)
	compiled, err := rt.CompileModule(ctx, data)
	if err != nil || ctx.Err() != nil {
		_ = rt.Close(context.Background())
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, fmt.Errorf("%w: %v", ErrInvalidModule, err)
	}
	limit := min(runtime.GOMAXPROCS(0), 16)
	return &Table{
		meta: m.Metadata, rows: m.Rows, rt: rt, compiled: compiled,
		active: make(chan struct{}, limit), idle: make(chan *instance, limit),
	}, nil
}

// Metadata 返回可独立修改的签名副本。
func (t *Table) Metadata() Metadata {
	cloneScale := func(s *int) *int {
		if s == nil {
			return nil
		}
		value := *s
		return &value
	}
	m := t.meta
	m.OutputScale = cloneScale(m.OutputScale)
	m.Inputs = slices.Clone(m.Inputs)
	for i := range m.Inputs {
		m.Inputs[i].Items = slices.Clone(m.Inputs[i].Items)
		m.Inputs[i].Scale = cloneScale(m.Inputs[i].Scale)
	}
	return m
}

// Close 等待已进入的查询完成并释放编译结果和全部实例。重复调用不会出错。
func (t *Table) Close() error {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.rt == nil {
		return nil
	}
	err := t.rt.Close(context.Background())
	t.rt, t.compiled, t.active, t.idle, t.rows = nil, nil, nil, nil, nil
	return err
}

// Decide 按刻印 ABI 接收有符号整数。枚举从 0 开始，假为 0、真为 1，定点传整数刻度。
func (t *Table) Decide(ctx context.Context, cells ...int64) (Decision, error) {
	return t.decide(ctx, cells, nil)
}

// DecideText 按列接收枚举项名、假或真、十进制整数或定点数。数字不带单位，不经浮点转换。
func (t *Table) DecideText(ctx context.Context, cells ...string) (Decision, error) {
	return t.decide(ctx, nil, cells)
}

func (t *Table) decide(ctx context.Context, raw []int64, text []string) (Decision, error) {
	t.mu.RLock()
	defer t.mu.RUnlock()
	if t.rt == nil {
		return Decision{}, ErrClosed
	}
	if err := ctx.Err(); err != nil {
		return Decision{}, err
	}
	n := len(t.meta.Inputs)
	if len(raw)+len(text) != n {
		return Decision{}, fmt.Errorf("%w: 需要 %d 个参数", ErrInput, n)
	}
	var args [64]uint64
	for i, col := range t.meta.Inputs {
		var v int64
		if text != nil {
			var ok bool
			v, ok = col.parse(text[i])
			if !ok {
				return Decision{}, fmt.Errorf("%w: 第 %d 列 %s 与 %s 的格式、范围或精度不符", ErrInput, i+1, col.Name, col.Type)
			}
		} else {
			v = raw[i]
			if len(col.Items) != 0 && (v < 0 || v >= int64(len(col.Items))) {
				return Decision{}, fmt.Errorf("%w: 第 %d 列 %s 的序号越界", ErrInput, i+1, col.Name)
			}
		}
		args[i] = api.EncodeI64(v)
	}
	select {
	case <-ctx.Done():
		return Decision{}, ctx.Err()
	case t.active <- struct{}{}:
	}
	defer func() { <-t.active }()
	if err := ctx.Err(); err != nil {
		return Decision{}, err
	}
	var inst *instance
	select {
	case inst = <-t.idle:
	default:
		config := wazero.NewModuleConfig().WithName("").WithStartFunctions()
		mod, err := t.rt.InstantiateModule(ctx, t.compiled, config)
		if err != nil {
			if ctx.Err() != nil {
				return Decision{}, ctx.Err()
			}
			return Decision{}, fmt.Errorf("实例化刻印: %w", err)
		}
		inst = &instance{module: mod, match: mod.ExportedFunction("qimo_match")}
	}
	// 刻印始终有至少一列，CallWithStack 将 i32 行号写回第一个槽。
	if err := inst.match.CallWithStack(ctx, args[:n]); err != nil || ctx.Err() != nil {
		_ = inst.module.Close(context.Background())
		if ctx.Err() != nil {
			return Decision{}, ctx.Err()
		}
		return Decision{}, fmt.Errorf("调用刻印: %w", err)
	}
	id := api.DecodeI32(args[0])
	t.idle <- inst
	if id == 0 {
		return Decision{}, ErrInput
	}
	if id < 0 || int(id) > len(t.rows) {
		return Decision{}, fmt.Errorf("%w: 行号越界", ErrInvalidModule)
	}
	r := t.rows[id-1]
	return Decision{Row: int(id), Value: *r.Value, Reason: *r.Reason}, nil
}

func (col Input) parse(s string) (int64, bool) {
	if len(col.Items) != 0 {
		index := slices.Index(col.Items, s)
		return int64(index), index >= 0
	}
	scale := 0
	if col.Scale != nil {
		scale = *col.Scale
	}
	// 先检查文法，再补齐右侧刻度。使用带符号的 ParseInt 直接接受最小 int64。
	whole, fraction, dot := strings.Cut(s, ".")
	digits, negative := strings.CutPrefix(whole, "-")
	if digits == "" || dot && fraction == "" || len(fraction) > scale {
		return 0, false
	}
	for _, part := range []string{digits, fraction} {
		for i := range len(part) {
			if part[i] < '0' || part[i] > '9' {
				return 0, false
			}
		}
	}
	digits = strings.TrimLeft(digits, "0")
	if len(digits)+scale > 19 {
		return 0, false
	}
	if digits == "" {
		digits = "0"
	}
	if negative {
		digits = "-" + digits
	}
	v, err := strconv.ParseInt(digits+fraction+strings.Repeat("0", scale-len(fraction)), 10, 64)
	return v, err == nil
}
