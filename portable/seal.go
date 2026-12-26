package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"math"
)

// Only the optional sandbox host supplies these operations. Keys and payloads
// are byte slices of this invocation. Neither filenames nor key handles cross
// the boundary. The caller cannot supply the nonce for encryption.
const (
	sealMax      = 8 << 20
	sealAux      = 1 << 20
	sealOverhead = 12 + 16
)

func sealWindow(mem memoryWindow, off, n int64) ([]byte, bool) {
	if off < 0 || n < 0 || n > sealMax+sealOverhead || off > math.MaxUint32-n {
		return nil, false
	}
	return mem.Read(uint32(off), uint32(n))
}

func sealExchange(mem memoryWindow, op, keyAddr, aadInfo, input, size, dest int64) int64 {
	if op == 300 {
		if keyAddr != 0 || aadInfo != 0 || dest != 0 || size < 1 || size > sealAux {
			return -1
		}
		output, ok := sealWindow(mem, input, size)
		if !ok {
			return -1
		}
		if n, err := rand.Read(output); err != nil || n != len(output) {
			clear(output)
			return -1
		}
		return 1
	}
	if op != 301 && op != 302 || aadInfo < 0 || aadInfo>>32 > sealAux {
		return -1
	}
	if op == 301 && (size < 0 || size > sealMax) || op == 302 && (size < sealOverhead || size > sealMax+sealOverhead) {
		return -1
	}
	capacity := size + sealOverhead
	if op == 302 {
		capacity = size - sealOverhead
	}
	key, kOK := sealWindow(mem, keyAddr, 32)
	aad, aOK := sealWindow(mem, aadInfo&math.MaxUint32, aadInfo>>32)
	src, sOK := sealWindow(mem, input, size)
	output, dOK := sealWindow(mem, dest, capacity)
	if !kOK || !aOK || !sOK || !dOK {
		return -1
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return -1
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil || aead.Overhead() != sealOverhead {
		return -1
	}
	// Never expose scratch plaintext to the guest, even if offsets overlap.
	var result []byte
	if op == 301 {
		result = aead.Seal(nil, nil, src, aad)
	} else {
		result, err = aead.Open(nil, nil, src, aad)
	}
	defer clear(result)
	if err != nil || len(result) != len(output) {
		return -1
	}
	copy(output, result)
	return 1
}
