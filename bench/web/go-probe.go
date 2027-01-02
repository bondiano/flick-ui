// Bench-only Go build overlay. The child receives checkpoints on private fd 3.
// No HTTP handlers or public diagnostics are added to the Orders host.
package main

import (
	"bufio"
	"encoding/json"
	"os"
	"runtime"
)

func init() {
	go func() {
		channel := os.NewFile(3, "bench")
		defer channel.Close()
		requests := bufio.NewScanner(channel)
		var prev, now runtime.MemStats
		for requests.Scan() {
			runtime.GC()
			runtime.ReadMemStats(&now)
			row, err := json.Marshal(map[string]any{
				"stage":          requests.Text(),
				"allocatedBytes": now.TotalAlloc - prev.TotalAlloc,
				"allocations":    now.Mallocs - prev.Mallocs,
				"collections":    now.NumGC - prev.NumGC,
				"gcPauseNs":      now.PauseTotalNs - prev.PauseTotalNs,
				"heapBytes":      now.HeapAlloc,
				"heapObjects":    now.HeapObjects,
				"goroutines":     runtime.NumGoroutine(),
			})
			if err != nil {
				return
			}
			// Exclude response encoding from the next interval.
			runtime.ReadMemStats(&prev)
			if _, err := channel.Write(append(row, '\n')); err != nil {
				return
			}
		}
	}()
}
