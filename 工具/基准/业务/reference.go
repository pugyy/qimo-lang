// Standalone integer reference for the bounded order, inventory, allocation and ledger batches.
package main

import (
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

func rows(input string) [][]int64 {
	var batch [][]int64
	for _, row := range strings.Split(input, ";") {
		var fields []int64
		for _, token := range strings.Split(row, ",") {
			v, err := strconv.ParseInt(token, 10, 64)
			if err != nil {
				panic(err)
			}
			fields = append(fields, v)
		}
		batch = append(batch, fields)
	}
	return batch
}

func postage(grams, zone, rate, declared int64) int64 {
	var base, extra, bulk int64 = 650, 160, 120
	switch zone {
	case 1:
		base, extra, bulk = 920, 240, 180
	case 2:
		base, extra, bulk = 1380, 390, 310
	}
	if grams > 3000 {
		base += 4*extra + (grams-3000+499)/500*bulk
	} else if grams > 1000 {
		base += (grams - 1000 + 499) / 500 * extra
	}
	var premium int64
	if declared > 50000 {
		premium = ((declared-50000)*4 + 999) / 1000
		if premium < 100 {
			premium = 100
		}
	}
	return (base*rate+5000)/10000 + premium
}

func parcel(batch [][]int64) int64 {
	var sum int64
	for _, p := range batch {
		sum += postage(p[0], p[1], p[2], p[3])
	}
	return sum
}

func stock(batch [][]int64) int64 {
	balance := [4]int64{18, 14, 20, 12}
	var outstanding [16]int64
	var rejected, sold int64
	for _, order := range batch {
		a, b, qty := order[0], order[1], order[2]
		sku := a*4 + b
		if outstanding[sku]+qty < 0 || qty > balance[a] || 2*qty > balance[b] {
			rejected++
			continue
		}
		balance[a] -= qty
		balance[b] -= 2 * qty
		outstanding[sku] += qty
		sold += (sku + 1) * qty
	}
	remaining := balance[0] + balance[1]*31 + balance[2]*961 + balance[3]*29791
	return remaining*100000 + rejected*1000 + sold
}

func split(batch [][]int64) int64 {
	var checksum int64
	for _, row := range batch {
		total, weights := row[0], row[1:]
		var sum int64
		for _, w := range weights {
			sum += w
		}
		left := total
		cents := make([]int64, len(weights))
		remainders := make([]int64, len(weights))
		for i, w := range weights {
			product := total * w
			cents[i], remainders[i] = product/sum, product%sum
			left -= cents[i]
		}
		for ; left > 0; left-- {
			top := 0
			for i := 1; i < len(remainders); i++ {
				if remainders[i] > remainders[top] {
					top = i
				}
			}
			cents[top]++
			remainders[top] = -1
		}
		var distributed int64
		for i, share := range cents {
			distributed += share
			checksum += int64(i+1) * share
		}
		if distributed != total {
			panic("unbalanced allocation")
		}
	}
	return checksum
}

func ledger(input string) int64 {
	seen := make(map[string]bool)
	balances := make(map[string]int64)
	var checksum int64
	for _, line := range strings.Split(input, ";") {
		fields := strings.Split(strings.ReplaceAll(line, "，", ","), ",")
		if len(fields) != 4 {
			continue
		}
		code := strings.ToLower(strings.TrimSpace(fields[0]))
		channel := strings.TrimSpace(fields[1])
		action := strings.TrimSpace(fields[2])
		if code == "" || channel == "" || seen[code] {
			continue
		}
		cents, err := strconv.ParseInt(strings.TrimSpace(fields[3]), 10, 64)
		if err != nil || cents <= 0 || action != "入账" && action != "退款" {
			continue
		}
		if action == "退款" {
			cents = -cents
		}
		balance := balances[channel] + cents
		balances[channel] = balance
		seen[code] = true
		checksum += int64(len(seen)) * balance
	}
	return checksum + int64(len(balances))
}

func main() {
	if len(os.Args) != 4 {
		panic("expected parcel|stock|split|ledger count batch")
	}
	kind, input := os.Args[1], os.Args[3]
	n, err := strconv.ParseInt(os.Args[2], 10, 64)
	if err != nil {
		panic(err)
	}
	var batch [][]int64
	if kind != "ledger" {
		batch = rows(input)
	}
	var answer int64
	start := time.Now()
	switch kind {
	case "parcel":
		for i := int64(0); i < n; i++ {
			answer += parcel(batch)
		}
	case "stock":
		for i := int64(0); i < n; i++ {
			answer += stock(batch)
		}
	case "split":
		for i := int64(0); i < n; i++ {
			answer += split(batch)
		}
	case "ledger":
		for i := int64(0); i < n; i++ {
			answer += ledger(input)
		}
	default:
		panic("unknown workload")
	}
	elapsed := time.Since(start).Nanoseconds()
	fmt.Println(answer, elapsed)
}
