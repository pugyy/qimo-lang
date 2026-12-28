package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
)

// One long-lived, unmounted copy of the embedded front end per LSP session.
// The Wasm goroutine owns current and writes the buffers. The dispatcher
// owns the LRU and consumes the buffers only when the worker returns to
// stdin or exits. No compiler output is written to the editor transport.
type editorWorker struct {
	ctx     context.Context
	stop    context.CancelFunc
	inbox   chan *editorExchange
	done    chan struct{}
	err     error
	current *editorExchange

	views [editorCacheSlots]editorView
	tick  uint64
}

type editorExchange struct {
	input          io.Reader
	out, diag      bytes.Buffer
	stdout, stderr limitWriter
	complete       chan struct{}
}

func (s *editorSession) startWorker() (*editorWorker, error) {
	if err := s.c.ctx.Err(); err != nil {
		return nil, err
	}
	if s.worker != nil {
		return s.worker, nil
	}
	if err := verify(s.c.mod); err != nil {
		return nil, err
	}
	// Per-request deadlines apply in exchange. The instance also has a
	// separate lifetime so completing one request does not cancel the next.
	ctx, stop := context.WithCancel(context.WithoutCancel(s.c.ctx))
	w := &editorWorker{ctx: ctx, stop: stop, inbox: make(chan *editorExchange), done: make(chan struct{})}
	args := []string{"文稿/会话"}
	if s.en {
		args = append(args, "--en")
	}
	config := moduleConfig(args, w, editorOutput{w, false}, editorOutput{w, true})
	rt, front := s.c.rt, s.c.mod
	go func() {
		defer close(w.done)
		mod, err := rt.InstantiateModule(ctx, front, config)
		if mod != nil {
			mod.Close(ctx)
		}
		if err == nil {
			err = io.ErrUnexpectedEOF
		}
		w.err = err
	}()
	s.worker = w
	return w, nil
}

func (s *editorSession) stopWorker() {
	if w := s.worker; w != nil {
		w.stop()
		<-w.done
		s.worker = nil // eviction also discards all four in-module views
	}
}

func (w *editorWorker) Read(dst []byte) (int, error) {
	if len(dst) == 0 {
		return 0, nil
	}
	if w.current != nil {
		n, err := w.current.input.Read(dst)
		if n != 0 || err != io.EOF {
			return n, err
		}
		// The front end reads exactly the announced body length, writes
		// one complete JSON result, and only then asks for another header.
		close(w.current.complete)
		w.current = nil
	}
	select {
	case <-w.ctx.Done():
		return 0, io.EOF
	case w.current = <-w.inbox:
		return w.current.input.Read(dst)
	}
}

type editorOutput struct {
	worker     *editorWorker
	diagnostic bool
}

func (out editorOutput) Write(p []byte) (int, error) {
	job := out.worker.current
	if job == nil {
		return 0, io.ErrClosedPipe
	}
	if out.diagnostic {
		return job.stderr.Write(p)
	}
	return job.stdout.Write(p)
}

func (w *editorWorker) exchange(ctx context.Context, cmd string, slot int, input []byte) ([]byte, []byte, error) {
	header := fmt.Sprintf("%s %d %d\n", cmd, slot, len(input))
	job := &editorExchange{
		input:    io.MultiReader(strings.NewReader(header), bytes.NewReader(input)),
		complete: make(chan struct{}),
	}
	job.stdout = limitWriter{w: &job.out, left: maxEditorFrame}
	job.stderr = limitWriter{w: &job.diag, left: 1 << 20}
	select {
	case <-ctx.Done():
		return nil, nil, ctx.Err()
	case <-w.done:
		return nil, nil, w.err
	case w.inbox <- job:
	}
	var err error
	select {
	case <-ctx.Done():
		// The caller cancels the instance and waits for it to stop.
		// Never inspect buffers while the module can still write to them.
		return nil, nil, ctx.Err()
	case <-w.done:
		err = w.err
	case <-job.complete:
	}
	if job.stdout.exceeded || job.stderr.exceeded {
		return nil, nil, errors.New("文稿分析输出超过上限")
	}
	return job.out.Bytes(), job.diag.Bytes(), err
}

// A view names one source bundle and its complete mapping to client URIs.
// A cached relative index can be shared by identical projects, but their
// definition links must always refer to the right workspace and open tabs.
type editorView struct {
	sources, links [sha256.Size]byte
	lastUsed       uint64
}

func (s *editorSession) query(m rpcMessage, uri string, a analysis, links map[string]string) (json.RawMessage, error) {
	w, err := s.startWorker()
	if err != nil {
		return nil, err
	}
	names, err := json.Marshal(rpcObject{"uri": uri, "links": links})
	if err != nil {
		return nil, err
	}
	key := editorView{sources: a.key, links: sha256.Sum256(names)}
	slot, hit := 0, false
	for i, view := range w.views {
		if view.lastUsed != 0 && a.key != [sha256.Size]byte{} && view.sources == key.sources && view.links == key.links {
			slot, hit = i, true
			break
		}
		if view.lastUsed < w.views[slot].lastUsed {
			slot = i
		}
	}
	cmd := "文稿/续查"
	req := rpcObject{"method": m.Method, "params": string(m.Params)}
	if !hit {
		cmd = "文稿/查询"
		req["uri"], req["source"], req["index"], req["links"] = uri, a.src, a.idx, links
	}
	payload, err := json.Marshal(req)
	if err != nil {
		return nil, err
	}
	result, err := s.callSlot(cmd, slot, payload)
	if err == nil {
		w.tick++
		key.lastUsed = w.tick
		w.views[slot] = key
	}
	return result, err
}
