// Independent reference for the bundled, bounded benchmark inputs.
package main

import (
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

func mod(n int64) int64 {
	var result int64
	for i := int64(0); i < n; i++ {
		result += i % 97
	}
	return result
}

func words(s string, n int64) int64 {
	var result int64
	for i := int64(0); i < n; i++ {
		m := make(map[string]int64)
		for _, word := range strings.Split(s, " ") {
			m[word]++
		}
		result += m["燕子"]
	}
	return result
}

func fib(n int64) int64 {
	if n < 2 {
		return n
	}
	return fib(n-1) + fib(n-2)
}

func main() {
	if len(os.Args) != 4 {
		panic("expected mod|words|fib size text")
	}
	which, s := os.Args[1], os.Args[3]
	n, err := strconv.ParseInt(os.Args[2], 10, 64)
	if err != nil {
		panic(err)
	}
	var answer int64
	start := time.Now()
	switch which {
	case "mod":
		answer = mod(n)
	case "words":
		answer = words(s, n)
	case "fib":
		answer = fib(n)
	default:
		panic("invalid case")
	}
	fmt.Println(answer, time.Since(start).Nanoseconds())
}
