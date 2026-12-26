package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"unicode/utf8"
)

// File samples contain data, never host paths. A child compiles each checked
// source bundle in a fresh instance. No result is published to a host path.
type sampleInput struct {
	Name     string `json:"name"`
	Encoding string `json:"encoding"`
	Content  string `json:"content"`
}
type fileSample struct {
	Name   string        `json:"name"`
	Args   []string      `json:"args"`
	Inputs []sampleInput `json:"inputs"`
	Output string        `json:"output"`
}
type fileCapture struct {
	Sample fileSample `json:"sample"`
	Out    string     `json:"stdout"`
	Err    string     `json:"stderr"`
	Bytes  int        `json:"bytes"`
	SHA256 string     `json:"sha256"`
}

func sampleBox(src json.RawMessage, sample fileSample) (boxRequest, error) {
	req := boxRequest{Project: src, Files: map[string][]byte{}, Args: sample.Args, Take: sample.Output, Timeout: 10000}
	if !boxLeaf(req.Take) || len(sample.Inputs) > 8 || sample.Args == nil || len(sample.Args) > 64 || sample.Inputs == nil {
		return req, fmt.Errorf("文件样本越界 [E403]")
	}
	size := 0
	for _, item := range sample.Inputs {
		if _, ok := req.Files[item.Name]; ok || !boxLeaf(item.Name) {
			return req, fmt.Errorf("样本件名无效或重复 [E403]")
		}
		size += len(item.Content)
		if size > 1<<20 {
			return req, fmt.Errorf("样本材料超过 1 MiB [E403]")
		}
		switch item.Encoding {
		case "utf8":
			req.Files[item.Name] = []byte(item.Content)
		case "base64":
			data, err := base64.StdEncoding.Strict().DecodeString(item.Content)
			if err != nil || base64.StdEncoding.EncodeToString(data) != item.Content {
				return req, fmt.Errorf("样本件不是标准 Base64 [E403]")
			}
			req.Files[item.Name] = data
		default:
			return req, fmt.Errorf("样本件编码无效 [E403]")
		}
	}
	box, err := newFileBox(req.Files)
	if err != nil || box.collides(req.Take) {
		return req, fmt.Errorf("输入输出重名或样本件无效 [E403]")
	}
	return req, nil
}

func (c compiler) captureFiles(src json.RawMessage, cases []fileSample, repeat bool) ([]fileCapture, error) {
	if len(cases) < 1 || len(cases) > 8 {
		return nil, fmt.Errorf("文件样本需要 1 到 8 组 [E403]")
	}
	records := make([]fileCapture, len(cases))
	left := 2 << 20
	for i, s := range cases {
		req, err := sampleBox(src, s)
		if err != nil {
			return nil, err
		}
		once := func() (fileCapture, error) {
			r, err := c.exportBox(req)
			if err != nil {
				return fileCapture{}, fmt.Errorf("文件样本 %q 未完成 [E403] %w", s.Name, err)
			}
			if len(r.Out)+len(r.Diag) > left || !utf8.Valid(r.Out) || !utf8.Valid(r.Diag) {
				return fileCapture{}, fmt.Errorf("样本标准流需要合计不超过 2 MiB 的 UTF-8 文本 [E403]")
			}
			return fileCapture{s, string(r.Out), string(r.Diag), len(r.File), fmt.Sprintf("%x", sha256.Sum256(r.File))}, nil
		}
		first, err := once()
		if err != nil {
			return nil, err
		}
		if repeat {
			second, err := once()
			if err != nil {
				return nil, err
			}
			if first.Out != second.Out || first.Err != second.Err || first.Bytes != second.Bytes || first.SHA256 != second.SHA256 {
				return nil, fmt.Errorf("文件样本 %q 两次执行结果不一致 [E403]", s.Name)
			}
		}
		left -= len(first.Out) + len(first.Err)
		records[i] = first
	}
	return records, nil
}
