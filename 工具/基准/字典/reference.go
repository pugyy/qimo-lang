// The input slice is built before timing, just like the Qimo corpus.
package main

import (
	"fmt"
	"os"
	"strconv"
	"time"
)

func tally(names []string, loops int) int64 {
	var total int64
	for i := 0; i < loops; i++ {
		byName := make(map[string]int64)
		for _, k := range names {
			byName[k]++
		}
		for _, k := range names {
			total += byName[k]
		}
		total += int64(len(byName))
	}
	return total
}

func main() {
	kinds, _ := strconv.Atoi(os.Args[1])
	loops, _ := strconv.Atoi(os.Args[2])
	names := make([]string, 0, kinds*3)
	for i := 0; i < kinds*3; i++ {
		names = append(names, "长的词语相同前缀_"+strconv.Itoa(i%kinds))
	}
	start := time.Now()
	total := tally(names, loops)
	fmt.Println(total, time.Since(start).Nanoseconds())
}
