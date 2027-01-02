# Orders Go heap and allocation profile

Run `just orders-build`, then
`node bench/web/go-profile.mjs > /tmp/orders-go.json` from the workspace
root. Requires the same Go and Node toolchains as the Orders peer benchmark.
The script compiles the generated host in a temporary directory with a Go
build overlay. The overlay measures only the benchmark child, using a private
pipe on fd 3. No diagnostics port is opened. The original host executable and
the generated Go sources stay unchanged.

The [peer workload](orders-peers.mjs) performs the same assertions as the
regular eight-subscriber benchmark. Each stage waits for a forced collection
and reads runtime counters before continuing. Use the regular benchmark for
latency. Forced collections and local measurement traffic affect timings here.

| Stage | Work since previous sample |
| --- | --- |
| baseline | Startup and first fixture inspection |
| idle | Attach eight peers with one ACK withheld |
| slow | First mutation with the slow receiver still connected |
| active | Second mutation and slow receiver disconnection |
| reconnect | Healthy clients disconnect, all eight resume and converge |
| detached | Close resumed sockets while retained sessions await expiry |
| expired | Poll every 200 ms through the grace period until cleanup |

`allocatedBytes`, `allocations`, `collections` and `gcPauseNs` are process-wide
deltas for the interval. Expiry includes repeated HTTP measurement requests.
`heapBytes`, `heapObjects` and `goroutines` are absolute snapshots including the
runtime and probe. `elapsedMs` comes from the Node monotonic clock since host
launch. Use `expired.feed`, `expired.peers` and `expired.peaks` to verify logical
cleanup. A post-GC heap can remain above startup because the process and its
caches are still live. The result includes a binary digest and tool versions.

## Recorded run

[Raw results](go-profile.json) from one local run on Apple M4 Max, darwin/arm64,
Go 1.27.5 and Node 24.22.3. The revision is the working tree's base commit.
The binary digest identifies the instrumented build.

| Phase | Allocated bytes | Allocations | Post-GC heap bytes | Goroutines |
| --- | ---: | ---: | ---: | ---: |
| baseline | 744,464 | 3,856 | 678,448 | 7 |
| idle | 1,777,040 | 16,143 | 1,331,408 | 54 |
| slow | 1,357,712 | 12,867 | 1,072,176 | 55 |
| active | 1,757,696 | 16,558 | 1,104,520 | 49 |
| reconnect | 2,281,752 | 15,950 | 1,441,760 | 55 |
| detached | 507,960 | 3,523 | 1,044,808 | 7 |
| expired | 5,332,184 | 63,094 | 1,047,224 | 7 |

One slow receiver disconnected, all eight clients resynchronized and the
largest retained delivery queue reached two frames and 1,466 bytes. Detach
kept eight listeners. After expiry there were zero peers, listeners and
retained queues, with one feed start and one stop. Goroutines returned to
seven. Heap remained 368,776 bytes above baseline. A single cycle cannot
establish a steady-state memory bound or attribute those remaining bytes.
