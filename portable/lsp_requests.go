package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"strconv"
	"sync"
	"unicode/utf8"
)

// Only the reader touches the input stream. It may cancel a queued or
// running request, but never edits documents or writes a response. The
// dispatcher owns the editor state and preserves notification order.
type editorRequests struct {
	jobs   chan *editorRequest
	budget chan struct{}
	err    error // read only after jobs is closed

	mu      sync.Mutex
	pending map[string]context.CancelFunc
}

type editorRequest struct {
	msg     rpcMessage
	failure *rpcError
	ctx     context.Context
	key     string
	charge  int
}

const editorFrameUnit = 64 << 10

func newEditorRequests() *editorRequests {
	return &editorRequests{
		jobs:    make(chan *editorRequest, 64),
		budget:  make(chan struct{}, (32<<20)/editorFrameUnit),
		pending: make(map[string]context.CancelFunc),
	}
}

// JSON-RPC distinguishes the number 1 from the string "1". Compare decoded
// strings so escaping the same Unicode character does not change the ID.
func editorRequestKey(id json.RawMessage) (string, bool) {
	if len(id) > 0 && id[0] == '"' {
		var name string
		if json.Unmarshal(id, &name) == nil {
			return "s" + name, true
		}
	}
	n, err := strconv.ParseInt(string(id), 10, 64)
	return "n" + strconv.FormatInt(n, 10), err == nil
}

func (q *editorRequests) cancel(params json.RawMessage) {
	var p struct{ ID json.RawMessage }
	if json.Unmarshal(params, &p) != nil {
		return
	}
	if key, ok := editorRequestKey(p.ID); ok {
		q.mu.Lock()
		if cancel := q.pending[key]; cancel != nil {
			cancel()
		}
		q.mu.Unlock()
	}
}

func (q *editorRequests) decode(ctx context.Context, data []byte) *editorRequest {
	req := &editorRequest{ctx: ctx}
	msg := &req.msg
	invalid := func(code int, message string) *editorRequest {
		req.msg = rpcMessage{ID: json.RawMessage("null")}
		req.failure = &rpcError{code, message}
		return req
	}
	if !utf8.Valid(data) || !json.Valid(data) {
		return invalid(-32700, "JSON 解析失败")
	}
	if json.Unmarshal(data, msg) != nil || msg.Protocol != "2.0" || msg.Method == "" {
		if msg.Protocol == "2.0" && (msg.Result != nil || msg.Error != nil) {
			return nil
		}
		return invalid(-32600, "请求格式错误")
	}
	if len(msg.ID) == 0 {
		if msg.Method == "$/cancelRequest" {
			q.cancel(msg.Params)
			return nil
		}
		return req
	}
	key, ok := editorRequestKey(msg.ID)
	if !ok {
		return invalid(-32600, "无效请求编号")
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.pending[key] != nil {
		return invalid(-32600, "重复的未完成请求编号")
	}
	req.key = key
	req.ctx, q.pending[key] = context.WithCancel(ctx)
	return req
}

// Release the ID and take the cancellation decision under the same lock.
// A late notification must not cancel the next request reusing that ID.
func (q *editorRequests) finish(req *editorRequest) bool {
	if req.key == "" {
		return false
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	cancel := q.pending[req.key]
	delete(q.pending, req.key)
	cancelled := req.ctx.Err() != nil
	cancel()
	return cancelled
}

func (q *editorRequests) read(ctx context.Context, input io.Reader) {
	defer close(q.jobs)
	r := bufio.NewReaderSize(input, 8192)
	for {
		data, err := readEditorFrame(r)
		if err != nil {
			if !errors.Is(err, io.EOF) {
				q.err = err
			}
			return
		}
		req := q.decode(ctx, data)
		if req == nil {
			continue
		}
		// Bound both the number and the total size of waiting frames. Apply
		// backpressure instead of dropping edits when the client gets ahead.
		req.charge = (len(data) + editorFrameUnit - 1) / editorFrameUnit
		for range req.charge {
			select {
			case q.budget <- struct{}{}:
			case <-ctx.Done():
				return
			}
		}
		select {
		case q.jobs <- req:
		case <-ctx.Done():
			return
		}
		if req.msg.Method == "exit" {
			return
		}
	}
}
