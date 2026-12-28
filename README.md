# Node.js Profiling Lab

A small Node.js app that is **deliberately slow in eight different ways**, so
you can practise finding each problem with the right profiling tool. Every
problem has a `bad` implementation to profile and a `fixed` one to compare it
with. There are no dependencies to install.

**The learning material is in [PROFILING_GUIDE.md](PROFILING_GUIDE.md).** This
README only covers setup and orientation.

## Requirements

- Node.js 22 or newer. The lab was tested on Node 26, which is pinned in `.nvmrc`:
  ```bash
  nvm use        # or: nvm install
  ```
- Chrome (or any Chromium browser) to view profiles and heap snapshots in DevTools.

## Quick start

```bash
npm start                                          # start the lab server on http://localhost:17394
curl localhost:17394/                               # list the scenarios

node scripts/load.js /scenario/cpu-hotpath -c 10   # put load on the bad version
node scripts/load.js '/scenario/cpu-hotpath?fixed=1' -c 10   # ...and the fixed one
```

Then continue with **section 4 of the guide**, which walks through a full
profiling session.

## Scenarios

| Scenario           | Problem                                   | Main tool                            |
|--------------------|-------------------------------------------|--------------------------------------|
| `cpu-hotpath`      | O(n²) algorithm                           | CPU profile / flame graph            |
| `event-loop-block` | `pbkdf2Sync` blocks the event loop        | Event loop delay, CPU profile        |
| `memory-leak`      | Event listeners retain every request      | Heap snapshots, `--heap-prof`        |
| `gc-pressure`      | Allocation churn                          | `--trace-gc`, allocation sampling    |
| `redos`            | Catastrophic regex backtracking           | CPU profile (`RegExp:` frames)       |
| `deopt`            | V8 deopts and megamorphic property access | `--trace-deopt`                      |
| `async-waterfall`  | Sequential awaits (latency without CPU)   | Timing spans (`--timeline`)          |
| `threadpool`       | libuv thread pool saturation              | Per-thread CPU, `UV_THREADPOOL_SIZE` |

Each scenario is reachable in two ways:

- **Through the server:** `GET /scenario/<name>` for the bad version, `GET /scenario/<name>?fixed=1` for the fixed one.
- **As a one-off run:** `npm run bench -- <name> [--fixed]`, which runs it in a loop and exits.

## Project structure

```
.
├── PROFILING_GUIDE.md      the guide: concepts, tools, workflow, walkthroughs
├── src/
│   ├── server.js           HTTP server; prints [metrics] every 5s
│   ├── bench.js            runs one scenario in a loop, then exits
│   ├── metrics.js          event loop utilization, loop delay, CPU, heap
│   └── scenarios/          one problem per file, bad + fixed, with comments
├── scripts/
│   ├── load.js             load generator (-c concurrency, -d seconds, -r rate)
│   └── gc-summary.js       totals the output of --trace-gc
└── profiles/               profiler output lands here (git-ignored)
```

## npm scripts

| Script                                | What it does                                                                |
|---------------------------------------|-----------------------------------------------------------------------------|
| `npm start`                           | Start the server                                                            |
| `npm run start:inspect`               | Start with the inspector, so you can attach DevTools via `chrome://inspect` |
| `npm run start:cpu-prof`              | Start with the CPU profiler. The profile is written on Ctrl+C               |
| `npm run start:heap-prof`             | Start with the sampling heap profiler. The profile is written on Ctrl+C     |
| `npm run start:heapsnapshot`          | Start so that `kill -USR2 <pid>` writes a heap snapshot                     |
| `npm run start:trace-gc`              | Start with a log line for every garbage collection                          |
| `npm run list`                        | List the scenarios                                                          |
| `npm run bench -- <name>`             | Run a scenario in a loop (`--fixed`, `--iterations N`, `--timeline`)        |
| `npm run bench:cpu-prof -- <name>`    | Same, writing a CPU profile                                                 |
| `npm run bench:heap-prof -- <name>`   | Same, writing a heap profile                                                |
| `npm run bench:prof -- <name>`        | Same, with the V8 tick profiler (read it with `node --prof-process`)        |
| `npm run bench:trace-gc -- <name>`    | Same, logging garbage collections (pipe into `npm run -s gc-summary`)       |
| `npm run bench:trace-deopt -- <name>` | Same, logging V8 deoptimizations                                            |

All profiler output goes to `profiles/`.
