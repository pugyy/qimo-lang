package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"sort"
)

// Store fixed-size path and content digests, never a second copy of each
// dependency. A failed lookup must remain visible: opening a new, unsaved
// module or creating a missing manifest or lock can repair a project.
type editorInputs map[[sha256.Size]byte][sha256.Size]byte

func (inputs editorInputs) observe(path string, code []byte, err error) {
	var digest [sha256.Size]byte
	if err == nil && code != nil {
		digest = sha256.Sum256(code)
	}
	inputs[sha256.Sum256([]byte(editorKey(path)))] = digest
}

// Rename checks also analyze temporary overlays. Only a real document
// analysis may update the dependency set used by subsequent notifications.
func (s *editorSession) diagnose(d *editorDocument, overlay map[string]string) (analysis, error) {
	inputs := make(editorInputs)
	a, err := s.analyzeObserved(d.path, overlay, inputs.observe)
	if !errors.Is(s.c.ctx.Err(), context.Canceled) {
		// Keep the previous dependency set for a timed out analysis, so
		// fixing its inputs can still trigger a retry.
		if s.c.ctx.Err() == nil {
			d.main, d.imports = a.entry.main, inputs
		}
		s.publish(d, err, false)
		d.recheck = false
	}
	return a, err
}

func (s *editorSession) nextRecheck() *editorDocument {
	var next *editorDocument
	for _, d := range s.docs {
		if d.recheck && (next == nil || d.uri < next.uri) {
			next = d
		}
	}
	return next
}

func (s *editorSession) invalidateImports(key string, changed *editorDocument, overlay map[string]string) {
	path := sha256.Sum256([]byte(key))
	var digest [sha256.Size]byte
	hashed := false
	for _, d := range s.docs {
		previous, uses := d.imports[path]
		if !uses || d == changed || d.lost {
			continue
		}
		if changed != nil && !hashed {
			digest = sha256.Sum256([]byte(changed.text))
			hashed = true
		}
		if changed == nil || previous != digest {
			d.recheck = true
		}
	}
	// Refresh one caller in notification order. A close always rechecks the
	// disk copy, which may differ from both the saved and the edited version.
	if d := s.nextRecheck(); d != nil && s.c.ctx.Err() == nil {
		s.diagnose(d, overlay)
	}
}

// A watcher event is only an invalidation hint. Never open, stat or retain
// its URI. Compare against the files actually probed when reading each
// project. Process large file-system batches without storing all the events.
func (s *editorSession) watched(raw json.RawMessage) *rpcError {
	invalid := &rpcError{-32602, "需要有效的文件变更列表"}
	stream := json.NewDecoder(bytes.NewReader(raw))
	if token, e := stream.Token(); e != nil || token != json.Delim('[') {
		return invalid
	}
	affected := map[*editorDocument]bool{}
	for stream.More() {
		if s.c.ctx.Err() != nil {
			return nil
		}
		var change struct {
			URI  string
			Type int
		}
		if stream.Decode(&change) != nil {
			return invalid
		}
		path, err := editorPath(change.URI, true)
		if err != nil || change.Type < 1 || change.Type > 3 {
			continue
		}
		key := editorKey(path)
		if s.docs[key] != nil {
			continue // an open overlay owns the contents until didClose
		}
		id := sha256.Sum256([]byte(key))
		for _, d := range s.docs {
			if _, uses := d.imports[id]; uses && !d.lost {
				affected[d] = true
			}
		}
	}
	if len(affected) == 0 {
		return nil
	}
	batch := make([]*editorDocument, 0, len(affected))
	for d := range affected {
		d.recheck = true
		batch = append(batch, d)
	}
	sort.Slice(batch, func(i, j int) bool { return batch[i].uri < batch[j].uri })
	overlay := s.overlays()
	for _, d := range batch {
		if s.c.ctx.Err() != nil {
			break // outstanding checks resume when the input queue is idle
		}
		s.diagnose(d, overlay)
	}
	return nil
}
