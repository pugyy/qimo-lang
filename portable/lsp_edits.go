package main

import (
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"
)

// Positions in a change must specify both coordinates. A missing member
// cannot silently become a valid insertion at the beginning of the file.
type editPosition struct {
	Line, Character *int
}

// Convert only the requested portion of the document. Building a slice of
// every line for every keystroke would be expensive for newline-heavy files.
func editOffset(text string, p editPosition) (int, bool) {
	if p.Line == nil || p.Character == nil || *p.Line < 0 || *p.Character < 0 || *p.Line > len(text) {
		return 0, false
	}
	at := 0
	for line := 0; line < *p.Line; line++ {
		n := strings.IndexAny(text[at:], "\r\n")
		if n < 0 {
			return 0, false
		}
		at += n + 1
		if text[at-1] == '\r' && at < len(text) && text[at] == '\n' {
			at++
		}
	}
	for left := *p.Character; left > 0; left-- {
		if at >= len(text) || text[at] == '\r' || text[at] == '\n' {
			return 0, false
		}
		r, n := utf8.DecodeRuneInString(text[at:])
		if r > 0xffff {
			if left == 1 {
				return 0, false // inside a UTF-16 surrogate pair
			}
			left--
		}
		at += n
	}
	return at, true
}

func utf16Length(text string) int {
	n := 0
	for _, r := range text {
		n++
		if r > 0xffff {
			n++
		}
	}
	return n
}

// LSP changes are sequential. Commit the whole batch or leave the previous
// buffer untouched and require a full resynchronization.
func applyEditorChanges(text string, lost bool, changes []json.RawMessage) (string, error) {
	if len(changes) == 0 || len(changes) > 128 {
		return "", errors.New("单次需要 1 至 128 次修改")
	}
	for i, raw := range changes {
		var change struct {
			Range, RangeLength json.RawMessage
			Text               *string
		}
		if json.Unmarshal(raw, &change) != nil || change.Text == nil {
			return "", errors.New("文档变更缺少正文或坐标无效")
		}
		start, end := 0, len(text)
		if len(change.Range) > 0 {
			if i == 0 && lost {
				return "", errors.New("编辑位置已失步，请重新打开文稿或发送全文")
			}
			// Only an absent range denotes a full replacement. An explicit
			// null or incomplete range must not discard the entire document.
			var span struct{ Start, End editPosition }
			if json.Unmarshal(change.Range, &span) != nil {
				return "", errors.New("无效 UTF-16 编辑范围")
			}
			var validStart, validEnd bool
			start, validStart = editOffset(text, span.Start)
			end, validEnd = editOffset(text, span.End)
			if !validStart || !validEnd || start > end {
				return "", errors.New("无效 UTF-16 编辑范围")
			}
			if len(change.RangeLength) > 0 {
				var width *int
				if json.Unmarshal(change.RangeLength, &width) != nil || width == nil || *width != utf16Length(text[start:end]) {
					return "", errors.New("替换长度与 UTF-16 编辑范围不符")
				}
			}
		} else if len(change.RangeLength) > 0 {
			return "", errors.New("全文替换不能指定局部长度")
		}
		if len(text)-(end-start)+len(*change.Text) > 4<<20 {
			return "", errors.New("单份文稿上限 4 MiB")
		}
		text = text[:start] + *change.Text + text[end:]
	}
	return text, nil
}
