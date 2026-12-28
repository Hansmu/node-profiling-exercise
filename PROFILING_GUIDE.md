# Node.js Profiling Guide

A hands-on guide to finding performance problems in Node.js. Each problem type
has a matching scenario in this repo, a **bad** implementation you can profile
and a **fixed** one you can compare it with.

- [1. Quick start](#1-quick-start)
- [2. How to think about performance problems](#2-how-to-think-about-performance-problems)
- [3. The toolbox](#3-the-toolbox)
- [4. A normal profiling flow](#4-a-normal-profiling-flow)
- [5. Scenario walkthroughs](#5-scenario-walkthroughs)
- [6. Reading the outputs](#6-reading-the-outputs)
- [7. Profiling in production & common pitfalls](#7-profiling-in-production--common-pitfalls)
- [8. Cheat sheet](#8-cheat-sheet)

---

## 1. Quick start

There are no dependencies to install. You need Node 22 or newer; it was tested
on Node 26.

```bash
npm start                                    # lab server on http://localhost:17394
curl localhost:17394/                         # list scenarios
curl localhost:17394/scenario/cpu-hotpath     # the bad implementation
curl 'localhost:17394/scenario/cpu-hotpath?fixed=1'
```

The project has three entry points:

| File              | What it is                                                                                               | Use it for                                                                                                 |
|-------------------|----------------------------------------------------------------------------------------------------------|------------------------------------------------------------------------------------------------------------|
| `src/server.js`   | HTTP server. `GET /scenario/<name>[?fixed=1]`, `/hello`, `/metrics`. Prints a `[metrics]` line every 5s. | Realistic flow: profile a running service under load.                                                      |
| `src/bench.js`    | Runs one scenario in a loop and exits.                                                                   | Profilers that write output on exit (`--cpu-prof`, `--prof`, `--trace-*`). Quick before/after comparisons. |
| `scripts/load.js` | Small load generator, similar to autocannon.                                                             | Putting load on the server. `-c` concurrency, `-d` seconds, `-r` rate limit.                               |

| Scenario           | Problem                                            | Main tool                                                                            |
|--------------------|----------------------------------------------------|--------------------------------------------------------------------------------------|
| `cpu-hotpath`      | O(n²) algorithm                                    | CPU profile / flame graph                                                            |
| `event-loop-block` | Synchronous crypto on the main thread              | Event loop delay + CPU profile                                                       |
| `memory-leak`      | Listeners on a global emitter retain every request | Heap snapshots (comparison + retainers), `--heap-prof`                               |
| `gc-pressure`      | Allocation churn from `map/filter/map` chains      | `--trace-gc`, `(garbage collector)` in the CPU profile, DevTools allocation sampling |
| `redos`            | Catastrophic regex backtracking                    | CPU profile (`RegExp:` frames)                                                       |
| `deopt`            | Megamorphic property access, V8 deopts             | `--trace-deopt`, before/after benchmark                                              |
| `async-waterfall`  | Sequential awaits                                  | Latency + ELU triage, timing spans                                                   |
| `threadpool`       | libuv thread pool saturation                       | ELU low but latency high, per-thread CPU, `UV_THREADPOOL_SIZE`                       |

---

## 2. How to think about performance problems

A Node process can only be slow for a few reasons. **Before you open a
profiler, work out which one you have.** Each one needs a different tool, and
the wrong tool shows nothing useful. For example, a CPU profile of a slow but
idle service is almost entirely `(idle)`.

```
                        ┌──────────────────────────────┐
  request is slow  ───► │ Is the event loop busy?      │
                        │ (ELU, event loop delay)      │
                        └──────────────┬───────────────┘
                     yes ◄─────────────┴─────────────► no
                      │                                 │
         ┌────────────▼────────────┐       ┌────────────▼─────────────┐
         │ Main thread CPU problem │       │ The process is WAITING   │
         │ → CPU profile           │       │ on something             │
         └────────────┬────────────┘       └────────────┬─────────────┘
                      │                                 │
   big "(garbage collector)"?              process CPU ~ N×100%?
      yes → GC pressure / leak                yes → thread pool saturation
      no  → hot JS function:                  no  → I/O latency / waterfall /
            algorithm, regex, deopt,                downstream service / locks
            sync I/O, JSON, ...                     → timing spans / tracing

   heapUsed keeps growing across GCs? → memory leak → heap snapshots
```

### The key runtime signals

`/metrics` and the `[metrics]` log line in `src/metrics.js` report these. They
are cheap enough to leave on in production.

| Signal                           | API                                  | Healthy                                  | Meaning when bad                                                                                  |
|----------------------------------|--------------------------------------|------------------------------------------|---------------------------------------------------------------------------------------------------|
| **Event loop utilization (ELU)** | `performance.eventLoopUtilization()` | Well below 1                             | Close to 1: the main thread is always busy. You are CPU-bound on the main thread.                 |
| **Event loop delay**             | `perf_hooks.monitorEventLoopDelay()` | p99 of a few ms                          | High p99 or max: something ran synchronously for that long. Every other request waited.           |
| **Process CPU %**                | `process.cpuUsage()`                 | n/a                                      | Above 100% while ELU is low: work is happening on other threads (thread pool, GC helper threads). |
| **heapUsed**                     | `process.memoryUsage()`              | Saw-tooth that returns to a stable floor | The floor keeps rising: leak. Rising quickly then dropping hard: allocation churn.                |
| **Latency percentiles**          | your load tool / APM                 | n/a                                      | Always look at p99, not only the average.                                                         |

Rules of thumb:

- High latency, ELU ≈ 1 → **CPU problem**. Use a CPU profile.
- High latency, ELU low, CPU low → **waiting problem**. Use tracing or timing spans. A profiler will not help.
- High latency, ELU low, CPU about 400% → **thread pool problem**.
- Large event loop delay max, even at low load → **something synchronous and long**: a sync API, a regex, or a big
  `JSON.parse`.
- heapUsed floor rising → **leak**. Use heap snapshots.

---

## 3. The toolbox

Everything below is built into Node or Chrome. The lab needs no extra packages.

### CPU

| Tool                            | Command                                                                                | Output / how to view                                                                                                                                                                                                                      |
|---------------------------------|----------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **`--cpu-prof`**                | `node --cpu-prof --cpu-prof-dir=profiles app.js`                                       | Writes `CPU.*.cpuprofile` **on exit**. Open it in Chrome DevTools (Performance panel → *Load profile*), VS Code (built in; add the *Flame Chart Visualizer* extension for flame graphs), or [speedscope.app](https://www.speedscope.app). |
| **`--inspect` + DevTools**      | `node --inspect app.js` → open `chrome://inspect` → *Open dedicated DevTools for Node* | Interactive. Start and stop recording while you apply load. Performance panel for CPU, Memory panel for heap.                                                                                                                             |
| **`--prof`** (V8 tick profiler) | `node --prof app.js` then `node --prof-process isolate-*.log`                          | Text report. Includes C++/native frames and `*` (optimized) / `~` (interpreted) markers.                                                                                                                                                  |
| **Linux `perf`**                | `node --perf-basic-prof app.js` + `perf record -g -p <pid>`                            | Whole-system view including native code and libuv threads. More advanced.                                                                                                                                                                 |
| Flags                           | `--cpu-prof-interval <µs>` (default 1000)                                              | A smaller interval gives more detail and more overhead.                                                                                                                                                                                   |

### Memory

| Tool                                    | Command                                                                                                                                  | Output / how to view                                                                                                                                                                                                         |
|-----------------------------------------|------------------------------------------------------------------------------------------------------------------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Heap snapshot**                       | DevTools Memory → *Take heap snapshot*, or `node --heapsnapshot-signal=SIGUSR2 app.js` + `kill -USR2 <pid>`, or `v8.writeHeapSnapshot()` | `.heapsnapshot`. Load it in DevTools → Memory. Use *Summary*, *Comparison* and *Retainers*.                                                                                                                                  |
| **Heap sampling profile**               | `node --heap-prof --heap-prof-dir=profiles app.js`                                                                                       | `.heapprofile` written on exit. Load it in DevTools → Memory. Shows **which call stacks allocated the memory that is still alive** (sampled, low overhead). Good for leaks. It does *not* include already-collected garbage. |
| **Allocation timeline**                 | DevTools Memory → *Allocations on timeline*                                                                                              | Blue bars that stay after GC are retained allocations.                                                                                                                                                                       |
| **Allocation sampling (incl. garbage)** | DevTools Memory → *Allocation sampling* + *Include objects discarded by major/minor GC*                                                  | Which functions allocate the most, *including* short-lived garbage. The right tool for GC churn.                                                                                                                             |
| **Near-OOM snapshot**                   | `node --heapsnapshot-near-heap-limit=1 app.js`                                                                                           | Writes a snapshot automatically before a heap OOM crash.                                                                                                                                                                     |
| **GC trace**                            | `node --trace-gc app.js`                                                                                                                 | One line per GC, with type, heap before→after and pause time.                                                                                                                                                                |

### Runtime / other

| Tool                                                                                                                                                                                           | What for                                                                                                       |
|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|----------------------------------------------------------------------------------------------------------------|
| `perf_hooks` (`monitorEventLoopDelay`, `eventLoopUtilization`, `performance.mark/measure`, `PerformanceObserver`)                                                                              | Always-on health metrics and your own timing spans.                                                            |
| `node --trace-deopt` / `--trace-opt`                                                                                                                                                           | Watch V8 optimize and deoptimize functions. The output is internal and noisy, so grep for your function names. |
| `node --trace-warnings`                                                                                                                                                                        | Prints a stack trace for warnings such as `MaxListenersExceededWarning`.                                       |
| `UV_THREADPOOL_SIZE=n`                                                                                                                                                                         | Changes the libuv thread pool size (default 4). Useful for testing thread-pool hypotheses.                     |
| `top -H -p <pid>` / `ps -T -p <pid>`                                                                                                                                                           | Per-thread CPU. libuv pool threads are named `libuv-worker`.                                                   |
| Third party (optional): `0x` (flame graphs), `clinic` (doctor/flame/bubbleprof; older and not actively maintained, so it may not support the newest Node), OpenTelemetry (distributed tracing) | Convenient, but not needed to learn.                                                                           |

---

## 4. A normal profiling flow

The same loop applies to almost every performance investigation. The most
common mistake is jumping straight to step 5.

1. **Define the problem in numbers.** "Checkout p99 is 1.2s, the target is 200ms." Without a number you don't know when
   you're done.
2. **Reproduce it reliably.** Use a fixed workload with fixed data and fixed concurrency, and run it in production mode
   (`NODE_ENV=production`, no `--inspect` unless you are profiling).
3. **Measure a baseline.** Record throughput, latency percentiles, ELU, event loop delay, CPU and heap. Save the
   numbers.
4. **Classify the problem** with the decision tree in [section 2](#2-how-to-think-about-performance-problems). This
   tells you which profiler to use.
5. **Profile under load.** Attach the right tool *while the workload runs*. Profile long enough to collect plenty of
   samples (10–30s for a server).
6. **Form one hypothesis** from the profile: "`findRepeatCustomersSlow` takes 90% of self time because it is O(n²)".
7. **Change one thing.**
8. **Re-measure with the same workload** and compare with the baseline. Did the number from step 1 move? Re-profile,
   because the next bottleneck is now on top.
9. **Repeat** until you reach the target. Then stop.

### Worked example: `cpu-hotpath`

```bash
# Terminal 1: start the server with the CPU profiler enabled
npm run start:cpu-prof
```

```bash
# Terminal 2: steps 2+3, reproduce and measure a baseline
node scripts/load.js /scenario/cpu-hotpath -c 10 -d 15
#   requests: ~70 in 15s => ~5 req/s
#   latency ms: p50 ~1600  p99 ~5000        <- terrible
# Terminal 1 shows: [metrics] ELU 1 | loop delay ... max 600-2000ms | CPU ~100%
# (5 req/s = one core / 200ms per request. With 10 in flight, each request
#  waits for the ones queued ahead of it, so latency ≈ 10 × 200ms.)
```

**Step 4, classify:** ELU is 1 and CPU is 100% of one core, so this is a main
thread CPU problem and a CPU profile is the right tool.

**Step 5, profile:** the profiler has been recording since startup. Press **Ctrl+C** in terminal 1. The server exits
cleanly and `--cpu-prof` writes
`profiles/CPU.<date>.<pid>.*.cpuprofile`.

> In this repo the server traps SIGINT and SIGTERM and calls `process.exit()`.
> Without that, a process killed by a signal never writes its `--cpu-prof`
> file. Remember this when you profile your own apps.

Open the file in Chrome: DevTools → **Performance** → upload icon (*Load
profile*), or drag the file in. Alternatively, open it in VS Code or drop it
on speedscope.app. Then:

- Switch to **Bottom-Up**, sorted by **Self Time**. At the top you'll find `findRepeatCustomersSlow` with `(anonymous)`
  (the `filter` callback) and `StringEqual` directly below.
- In the flame chart, every request looks like a wide plateau of `bad → findRepeatCustomersSlow → filter → (anonymous)`.

**Step 6, hypothesis:** for each order we scan all orders again, which is O(n²).

**Steps 7 and 8, fix and re-measure:**

```bash
node scripts/load.js '/scenario/cpu-hotpath?fixed=1' -c 10 -d 15
#   ~10000+ req/s, p99 a few ms
```

You can also do the same comparison without the server:

```bash
npm run bench -- cpu-hotpath           # p50 ~200ms per call
npm run bench -- cpu-hotpath --fixed   # p50 ~0.5ms per call
npm run bench:cpu-prof -- cpu-hotpath  # writes profiles/CPU.*.cpuprofile
```

---

## 5. Scenario walkthroughs

Each walkthrough follows the same structure: **symptom → classify → profile →
what you see → fix**.

> Tip: run the server with `METRICS_INTERVAL=2000 npm start` to get faster
> metric updates.

### 5.1 `cpu-hotpath`: algorithmic hot path

See the [worked example in section 4](#worked-example-cpu-hotpath).

- **Symptom:** high CPU, latency grows with data size, ELU ≈ 1.
- **Look for:** a single function with large *self time* in Bottom-Up, plus builtins such as `ArrayFilter` and
  `StringEqual` underneath it.
- **Fix:** a better algorithm or data structure (`Map`/`Set` lookups), caching, or doing less work.

### 5.2 `event-loop-block`: synchronous work on the main thread

The defining property of a blocked event loop is **collateral damage**: an
unrelated, trivial endpoint becomes slow.

```bash
npm start
# Terminal 2: baseline for a trivial endpoint
node scripts/load.js /hello -c 10 -d 5           # ~10000 req/s, p99 ~4ms

# Terminal 2: hammer the blocking endpoint...
node scripts/load.js /scenario/event-loop-block -c 4 -d 20
# Terminal 3: ...and measure /hello again at the same time
node scripts/load.js /hello -c 10 -d 5           # ~17 req/s, p99 ~2000ms (!)
```

The `[metrics]` line shows `ELU 1` and a large `loop delay max`. Now repeat with
`'/scenario/event-loop-block?fixed=1'` and `/hello` stays fast.

**Profile it:** `npm run start:cpu-prof`, apply the load, then press Ctrl+C. In
the profile, each request is a single unbroken block
`hashPasswordSync → pbkdf2Sync` of about 50ms. Nothing else can run during
that block.

> A benchmark does not show this problem: `npm run bench -- event-loop-block`
> and `--fixed` take about the same time *per call*. The fix moves the work off
> the main thread; it does not make the work cheaper. Blocking is a
> *concurrency* problem, so you can only see it under concurrent load.

- **Usual culprits:** `*Sync` APIs (`fs.readFileSync`, `crypto.*Sync`, `zlib.*Sync`, `child_process.execSync`), large
  `JSON.parse` / `JSON.stringify`, large sorts, regexes, and CPU-heavy loops.
- **Fix:** use the async API (thread pool), move CPU work to `worker_threads`, split the work into chunks
  (`setImmediate` between chunks), or stream instead of processing everything at once.

### 5.3 `memory-leak`: retained objects

```bash
npm run start:heapsnapshot       # prints the pid; snapshots go to ./profiles
```

```bash
# Warm up so that modules and JIT state are already in snapshot #1
node scripts/load.js /scenario/memory-leak -r 200 -d 3
kill -USR2 <pid>                                   # snapshot 1

node scripts/load.js /scenario/memory-leak -r 500 -d 20
kill -USR2 <pid>                                   # snapshot 2

node scripts/load.js /scenario/memory-leak -r 500 -d 20
kill -USR2 <pid>                                   # snapshot 3
```

> Use `-r` (rate limit) here. Without it the leak grows by hundreds of MB per
> second, and a heap snapshot is roughly 2× the heap size and **freezes the
> process** while it is written. A 300 MB heap means several seconds of
> complete pause. Never take snapshots of a large production heap casually.

Signals before you even open a snapshot:

- `[metrics]` shows `heapUsed` rising roughly 1 MB/s and never coming back down.
- `MaxListenersExceededWarning: Possible EventEmitter memory leak detected` is printed. Run with `node --trace-warnings`
  to get the exact line that adds the listeners (`handleRequestLeaky`, `memory-leak.js:33`).

Analysis in Chrome DevTools → Memory → **Load** all three snapshots:

1. Select snapshot 3 and switch the view to **Comparison** against snapshot 1.
2. Sort by **# Delta**. `RequestContext` appears with a delta of about 20,000, roughly one per request, and also
   `Object`, `Array`, strings and `system / Context`.
3. Ask whether that number keeps growing between 2 and 3. A leak grows steadily. A cache levels off.
4. Click one `RequestContext` instance and read the **Retainers** pane from top to bottom:
   ```
   ctx            in system / Context        <- the closure's scope
     context      in onConfigChanged()       <- the listener function
       [874]      in Array                   <- the emitter's listener list
         config-changed in Object            <- emitter._events
           _events in EventEmitter           <- configBus, a module-level singleton
   ```
   The global emitter holds the listener. The listener's closure holds `ctx`. Nothing ever removes the listener.

To confirm the fix, repeat the same steps with `?fixed=1`. `heapUsed` stays
flat and the comparison shows no growing `RequestContext` count.

**A cheaper alternative to snapshots: `--heap-prof`.** It samples
allocations and keeps those that are still alive when the process exits,
grouped by the **stack that allocated them**. Snapshots tell you *who holds*
the memory. This tells you *which code created it*:

```bash
npm run bench:heap-prof -- memory-leak --iterations 20000
# load profiles/Heap.*.heapprofile in DevTools -> Memory, view as Tree / Heavy:
#   bad -> handleRequestLeaky -> RequestContext -> Array.from  ≈ 100% of retained samples
```

- **Usual culprits:** event listeners that are never removed, unbounded caches or `Map`s keyed by request or user id,
  timers and intervals that are never cleared, closures stored in long-lived objects, and arrays used as queues or logs
  that only grow.
- **Fix:** remove listeners (`off`, `once`, `AbortSignal`), bound caches (LRU, TTL), use `WeakMap`/`WeakRef` when the
  key's lifetime should decide.

### 5.4 `gc-pressure`: allocation churn

This is not a leak. The memory is freed, but allocating and collecting it
costs CPU time.

```bash
npm run bench -- gc-pressure              # p50 ~30ms per call
npm run bench -- gc-pressure --fixed      # p50 ~9ms per call

npm run -s bench:trace-gc -- gc-pressure         | npm run -s gc-summary
#   Scavenge                  61 events   ~280 ms total
#   Incremental Mark-Compact   8 events    ~65 ms total
#   TOTAL                                 ~350 ms of GC pauses
npm run -s bench:trace-gc -- gc-pressure --fixed | npm run -s gc-summary
#   TOTAL                                  ~10 ms of GC pauses
```

**CPU profile** (`npm run bench:cpu-prof -- gc-pressure`): `(garbage
collector)` is the **largest single entry (~35%)**. The rest is split across
`summarizeReadingsChained` and several small `(anonymous)` arrow functions.
No single JS function is the problem.

**Who allocates?** Use a tool that counts garbage, not only live objects.
Start with `node --inspect src/server.js`, open DevTools → **Memory** → **Allocation sampling**, and tick *Include
objects discarded by major GC* and *… minor GC* (available in recent Chrome versions). Record while running
`node scripts/load.js /scenario/gc-pressure -c 4 -d 10`, then stop. The arrow
functions on lines 16–19 of `gc-pressure.js` (`.map(… => ({ … }))`) dominate.

> `--heap-prof` will **not** show this. It records only sampled allocations
> that are *still alive* when the profile is written, and churn is, by
> definition, already freed. This makes `--heap-prof` a leak tool, not a churn
> tool (see 5.3).

- **Usual culprits:** `map/filter/reduce` chains on large arrays, object spread in hot loops, string concatenation in
  loops, `Array.from`/`slice` copies, closures created per item, and `JSON` round-trips used to deep-clone.
- **Fix:** single-pass loops, reusing objects and buffers, streaming, and avoiding intermediate arrays.

### 5.5 `redos`: catastrophic regex backtracking

```bash
npm run bench -- redos            # ~380ms per call (first call ~2s)
npm run bench -- redos --fixed    # ~0.0ms
npm run bench:cpu-prof -- redos
```

In the profile, the time is attributed to `validateDisplayNameSlow` and a
frame named **`RegExp: ^(\w+\s?)*$`**, which shows you the exact pattern.

Through the server, a single request to `/scenario/redos` freezes **every**
request for 2+ seconds. The `[metrics]` line shows `loop delay max ~2400ms`.
This is a denial-of-service vector: an attacker only needs to send the bad
input.

- **Clue:** slowness depends on the *input*. Normal inputs are fast, and one specific string is extremely slow. Each
  extra character roughly doubles the time.
- **Red flags in patterns:** nested quantifiers `(a+)+`, `(\w+\s?)*`, and alternations that overlap `(a|a)*`.
- **Fix:** rewrite the pattern to be unambiguous, limit input length *before* matching, or use a linear-time engine such
  as RE2 for untrusted patterns or inputs.

### 5.6 `deopt`: V8 deoptimization and megamorphic code

Identical code runs about 4× slower depending only on the *shapes* of the
objects it receives.

```bash
npm run bench -- deopt            # p50 ~12ms per call
npm run bench -- deopt --fixed    # p50 ~3ms per call

node --trace-deopt src/bench.js deopt 2>&1 | grep -E "JSFunction (area|totalArea) "
#   ... reason: wrong map ...  <JSFunction area ...>
#   ... reason: not a Smi ...  <JSFunction totalArea ...>
```

How it happens: V8 optimizes `area(shape)` for the shape it sees during
warm-up (`{w, h}`). Then objects arrive with other property orders, extra
properties and a string `w`. The optimized code is thrown away (`wrong map`,
`not a Smi`). After re-optimization, the property access is **megamorphic**,
meaning a slow generic lookup.

- **What you see in a CPU profile:** `totalArea`/`area` are hot even though they contain one multiplication. When a
  trivial function is surprisingly hot, suspect the JIT.
- **Fix:** create objects consistently (classes or factory functions, the same property order, all properties
  initialized in the constructor), keep types stable (don't mix numbers and strings), and avoid `delete obj.prop`.
- **Warning:** these flags expose V8 internals and the output changes between versions. Fix algorithms, blocking, GC and
  I/O first. Look at deopts last, and only for code the profile shows is hot.

### 5.7 `async-waterfall`: latency without CPU

```bash
npm start
node scripts/load.js /scenario/async-waterfall -c 50 -d 10
#   p50 ~123ms ... but [metrics] shows ELU ~0.03 and low CPU
```

Classification: high latency, an **idle** event loop and low CPU, so this is a *waiting* problem. A CPU profile of this
would be almost entirely `(idle)`.
That result is the useful information: **stop CPU profiling and start
measuring where the time is spent waiting.**

The scenario wraps each fake DB call in `performance.measure()`. The bench can
draw those spans:

```bash
npm run bench -- async-waterfall --timeline
#   db:user            ████████
#   db:orders                  ███████
#   db:cart                           ████████          <- a staircase: sequential
#   ...                                                     total ~120ms
npm run bench -- async-waterfall --timeline --fixed
#   db:user            ████████████████████████████
#   db:orders          ████████████████████████████    <- stacked: parallel
#   ...                                                     total ~15ms
```

In real services, the same picture comes from distributed tracing (OpenTelemetry → Jaeger/Tempo/Honeycomb/Datadog). A
**staircase** of spans
that don't depend on each other is the waterfall pattern.

- **Fix:** `Promise.all` / `Promise.allSettled` for independent work, batching (one query for N ids instead of N
  queries), caching, and fixing the slow downstream service itself.

### 5.8 `threadpool`: libuv thread pool saturation

Async `fs`, `dns.lookup`, `crypto.pbkdf2/scrypt/randomBytes` and `zlib` all
share **one pool of 4 threads** by default. If expensive jobs fill the pool,
cheap jobs wait behind them.

```bash
npm run bench -- threadpool
#   readFileMs: ~165   <- a tiny fs.readFile waited 165ms in the queue
#   [metrics] CPU ~400%   <- exactly 4 cores busy

UV_THREADPOOL_SIZE=16 npm run bench -- threadpool    # readFileMs ~28, CPU ~1100%
npm run bench -- threadpool --fixed                  # readFileMs ~0.2 (keys cached)
```

Through the server: `node scripts/load.js /scenario/threadpool -c 8 -d 10`
gives about 190ms latency, but `[metrics]` shows **ELU ~0.03** together with **CPU ~300–400%**. That pairing is the
giveaway: the main thread is idle while
other threads are busy.

Confirm it per thread while the load is running:

```bash
top -H -p <pid>         # or: ps -T -o spid,comm,pcpu -p <pid>
#   libuv-worker  100%   x4   <- the pool is pegged
#   node-MainThread  3%
```

A main-thread CPU profile does not show this problem, because the work is not
on the main thread.

- **Fix:** do less pool work (cache, as the `fixed` variant does), raise `UV_THREADPOOL_SIZE` (it must be set before the
  pool is first used, so it is best set in the environment; going beyond your core count has diminishing returns), or
  move the heavy CPU work to dedicated `worker_threads` so it doesn't compete with fs and dns.

---

## 6. Reading the outputs

### CPU profiles (DevTools / VS Code / speedscope)

- **Self time** is the time spent in the function's own code. **Total time** is self time plus everything it calls.
- Start with **Bottom-Up, sorted by self time**. This answers "where does the CPU actually go". Then use **Top-Down /
  Call Tree** to see *which caller path* leads there.
- In a **flame graph or flame chart**, *width* is time and the y-axis is the stack. Look for **wide plateaus**: a frame
  that is wide with nothing on top of it is consuming CPU itself.
- Special nodes:
    - `(idle)`: the event loop was waiting. A profile that is mostly idle means the problem is not CPU on the main
      thread.
    - `(garbage collector)`: time in GC. Above roughly 10–15% means allocation pressure or a leak.
    - `(program)`: native code that V8 could not attribute to JS, such as the event loop machinery or native addons.
    - `RegExp: <pattern>`: time spent inside a regex.
- Give functions names. `(anonymous)` everywhere makes profiles hard to read, so name your callbacks and handlers.

### `--prof` / `--prof-process`

```
 [JavaScript]:
   ticks  total  nonlib   name
    677   66.4%   67.0%  JS: *findRepeatCustomersSlow .../cpu-hotpath.js:23:33
    275   27.0%   27.2%  Builtin: StringEqual
```

`*` means optimized code and `~` means interpreted (Ignition). The **Bottom
up (heavy) profile** section shows the call chains leading to each hot entry.
Unlike `--cpu-prof`, this view includes C++ and shared-library ticks.

### Heap snapshots

| View                        | Use it to                                                                                                                                               |
|-----------------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Summary**                 | See objects grouped by constructor. Sort by **Retained Size** to find what keeps the most memory alive.                                                 |
| **Comparison**              | Compare against an earlier snapshot. **# Delta** and **Size Delta** show what was created and not freed in between. This is the main leak-hunting view. |
| **Containment**             | Walk the heap from the GC roots. Rarely needed.                                                                                                         |
| **Retainers** (bottom pane) | Shows *why* an object is alive: the chain of references from a GC root. **This tells you where the leak is.**                                           |

- **Shallow size** is the memory of the object itself. **Retained size** is the memory that would be freed if the object
  were deleted, including everything only it references.
- `system / Context` entries are **closure scopes**. If a context is retained, every variable the closure captured is
  retained too.
- Strings, arrays and plain `Object`s are usually the *leaked payload*. To find the *cause*, look for your own named
  classes or closures with a large count delta.

### `--trace-gc` lines

```
[pid:0x...]  198 ms: Incremental Mark-Compact 153.7 (205.3) -> 27.9 (86.9) MB, ..., 13.71 / 0.00 ms ...
             │        │                        │                  │                  └ pause (ms)
             │        │                        │                  └ heap after (committed)
             │        │                        └ heap before (committed)
             │        └ GC type: Scavenge = minor / young gen (cheap)
             │                   Mark-Compact = major / full heap (expensive)
             └ time since process start
```

- Many Scavenges with a stable "after" size → **churn**. The cost is in total pause time.
- The "after" value of Mark-Compacts keeps rising → **leak**.
- Use `node scripts/gc-summary.js` to total the pauses instead of counting lines.

### `--trace-deopt` lines

```
[bailout (kind: deopt-eager, reason: wrong map): begin. deoptimizing ... <JSFunction area ...>
```

- `reason: wrong map`: an object with a different shape (hidden class) than optimized code expected.
- `reason: not a Smi` / `not a Number`: a value changed type, for example a string where a small integer was expected.
- `reason: Insufficient type feedback`: optimized too early. Usually harmless.
- `prepare for on stack replacement (OSR)`: normal tiering. Ignore it.
- One deopt is fine. **The same function deopting over and over** ("deopt loop") is the problem.

---

## 7. Profiling in production & common pitfalls

**Pitfalls**

- **Profiling the wrong build.** Profile with `NODE_ENV=production` and the same Node version as production. Dev-mode
  frameworks behave very differently.
- **Too few samples.** A 1-second profile of a 1000 req/s service has about 1000 samples, which is noisy. Profile for
  10–30s under steady load.
- **Benchmarking cold code.** The first calls are interpreted (see the 2s first call in `redos`). Warm up first, and
  look at p50/p99, not only the first or average values.
- **The observer effect.**
    - `--cpu-prof` and an attached inspector both add overhead *and inflate ELU*. In this lab, an idle server reports
      ELU ≈ 0.65 while `--cpu-prof` is on. Use ELU and latency numbers from runs **without** the profiler, and use the
      profiler to find out *where* time goes.
    - Heap snapshots are stop-the-world and need about 2× the heap size in extra memory.
    - `--trace-*` flags print a lot, which itself slows things down.
- **Profiles written only on clean exit.** `--cpu-prof` and `--heap-prof` need the process to exit normally (handle
  SIGINT/SIGTERM and call `process.exit`). They are not written on `SIGKILL` or crashes.
- **Anonymous functions and bundled or minified code.** Name your functions. Enable source maps (`--enable-source-maps`)
  for stack traces.
- **Fixing what isn't hot.** If a function is 2% of the profile, making it 10× faster saves less than 2%. Fix the widest
  bar first.
- **Changing several things at once.** You won't know which change helped, or which one hurt.

**Production techniques**

- Always-on, cheap metrics: ELU, event loop delay, heap, GC pauses (`PerformanceObserver` with `entryTypes: ['gc']`),
  plus latency percentiles. Alert on these.
- On-demand profiling: start with `--heapsnapshot-signal=SIGUSR2`, expose an admin-only endpoint that uses
  `node:inspector` (`Session` → `Profiler.start/stop`) to capture a CPU profile for N seconds, or send
  `kill -USR1 <pid>` to open the inspector on a running process (only on a private network, because the inspector gives
  full code execution).
- `--heapsnapshot-near-heap-limit=1` to capture the heap before an OOM crash.
- Take snapshots on a **single instance taken out of the load balancer**, because the snapshot freezes the process.
- Continuous profiling services (Datadog, Pyroscope/Grafana, Google Cloud Profiler, …) sample CPU and heap all the time
  with low overhead.

---

## 8. Cheat sheet

| I see…                                                   | It's probably…                     | Reach for…                                                                     | Lab scenario       |
|----------------------------------------------------------|------------------------------------|--------------------------------------------------------------------------------|--------------------|
| ELU ≈ 1, one function dominates self time                | Algorithmic hot path               | `--cpu-prof`, Bottom-Up by self time                                           | `cpu-hotpath`      |
| Trivial endpoints slow too, high loop-delay **max**      | Sync call blocking the loop        | Loop delay metrics, CPU profile (look for `*Sync`)                             | `event-loop-block` |
| Huge latency for **some inputs** only                    | ReDoS / pathological input         | CPU profile (`RegExp:` frames), input length limits                            | `redos`            |
| `(garbage collector)` > 15%, many scavenges              | Allocation churn                   | `--trace-gc` + `gc-summary`, DevTools allocation sampling (incl. GC'd objects) | `gc-pressure`      |
| heapUsed floor keeps rising                              | Memory leak                        | 3 heap snapshots → Comparison → Retainers, `--heap-prof`                       | `memory-leak`      |
| `MaxListenersExceededWarning`                            | Listener leak                      | `--trace-warnings`                                                             | `memory-leak`      |
| Tiny function inexplicably hot, faster with "clean" data | Deopts / megamorphic               | `--trace-deopt` + grep, consistent object shapes                               | `deopt`            |
| Slow, but ELU and CPU are low                            | Waiting on I/O / sequential awaits | Timing spans / tracing (`--timeline`)                                          | `async-waterfall`  |
| Slow, ELU low, CPU ≈ 400%, fs/dns slow too               | Thread pool saturation             | `top -H`, `UV_THREADPOOL_SIZE`                                                 | `threadpool`       |

### Command reference

```bash
# Server
npm start                          # plain
npm run start:inspect              # attach Chrome DevTools via chrome://inspect
npm run start:cpu-prof             # CPU profile written on Ctrl+C
npm run start:heap-prof            # sampling heap profile written on Ctrl+C
npm run start:heapsnapshot         # kill -USR2 <pid> -> heap snapshot in ./profiles
npm run start:trace-gc             # GC log
UV_THREADPOOL_SIZE=16 npm start    # bigger libuv pool

# Load
node scripts/load.js <path> [-c 10] [-d 10] [-r <req/s>] [-u http://localhost:17394]

# Bench (one scenario, exits when done)
npm run list
npm run bench -- <scenario> [--fixed] [--iterations N] [--concurrency N] [--timeline]
npm run bench:cpu-prof -- <scenario>
npm run bench:heap-prof -- <scenario>
npm run bench:prof -- <scenario> && node --prof-process isolate-*.log
npm run -s bench:trace-gc -- <scenario> | npm run -s gc-summary
node --trace-deopt src/bench.js deopt 2>&1 | grep -E "JSFunction (area|totalArea) "
```
