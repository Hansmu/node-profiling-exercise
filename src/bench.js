// Run one scenario in a loop inside a short-lived process. Ideal for
// profilers that write their output on exit:
//
//   node --cpu-prof --cpu-prof-dir=profiles src/bench.js cpu-hotpath
//   node --trace-deopt src/bench.js deopt
//   node --trace-gc src/bench.js gc-pressure --fixed
//
// Options:
//   --fixed          run the fixed implementation
//   --iterations N   how many times to call it (default depends on scenario)
//   --concurrency N  how many calls run at once for async scenarios (default 1, threadpool 8)
//   --timeline       print an ASCII timeline of performance.measure() spans
//   --list           list scenarios
import { performance, PerformanceObserver } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { scenarioList, hasScenario, loadScenario } from './scenarios/index.js';
import { collectMetrics, formatMetrics } from './metrics.js';

const DEFAULT_ITERATIONS = {
  'cpu-hotpath': 20,
  'event-loop-block': 20,
  'memory-leak': 300,
  'gc-pressure': 30,
  redos: 3,
  deopt: 20,
  'async-waterfall': 5,
  threadpool: 16,
};
const DEFAULT_CONCURRENCY = { threadpool: 8 };

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    fixed: { type: 'boolean', default: false },
    iterations: { type: 'string' },
    concurrency: { type: 'string' },
    timeline: { type: 'boolean', default: false },
    list: { type: 'boolean', default: false },
  },
});

if (values.list || positionals.length === 0) {
  console.log('usage: node src/bench.js <scenario> [--fixed] [--iterations N] [--concurrency N] [--timeline]\n');
  for (const s of scenarioList) console.log(`  ${s.name.padEnd(18)} ${s.summary}`);
  process.exit(values.list ? 0 : 1);
}

if (!hasScenario(positionals[0])) {
  console.error(`unknown scenario "${positionals[0]}". Try --list`);
  process.exit(1);
}
const scenario = await loadScenario(positionals[0]);

// With --timeline we default to a single call so the chart shows one request.
const iterations = Number(values.iterations ?? (values.timeline ? 1 : DEFAULT_ITERATIONS[scenario.name] ?? 10));
const concurrency = Number(values.concurrency ?? DEFAULT_CONCURRENCY[scenario.name] ?? 1);
const fn = values.fixed ? scenario.fixed : scenario.bad;
const variant = values.fixed ? 'fixed' : 'bad';

const spans = [];
if (values.timeline) {
  new PerformanceObserver((list) => spans.push(...list.getEntries())).observe({ entryTypes: ['measure'] });
}

console.log(`running ${scenario.name} (${variant}) x${iterations}, concurrency ${concurrency}`);
collectMetrics();
const durations = [];
let lastResult;
let started = 0;
const t0 = performance.now();

async function worker() {
  while (started < iterations) {
    started++;
    const s = performance.now();
    lastResult = await fn();
    durations.push(performance.now() - s);
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
const total = performance.now() - t0;

durations.sort((a, b) => a - b);
const pct = (p) => durations[Math.min(durations.length - 1, Math.floor((p / 100) * durations.length))].toFixed(1);
console.log(`last result: ${JSON.stringify(lastResult)}`);
console.log(`total ${total.toFixed(0)}ms | per call: min ${durations[0].toFixed(1)}ms  p50 ${pct(50)}ms  p99 ${pct(99)}ms  max ${durations.at(-1).toFixed(1)}ms`);
console.log(`[metrics] ${formatMetrics(collectMetrics(), { loop: false })}`);

if (values.timeline) {
  // Let the observer flush, then draw the recorded spans.
  await new Promise((r) => setImmediate(r));
  const first = spans.slice(0, 20);
  if (first.length === 0) {
    console.log('\n(no performance.measure() spans recorded by this scenario)');
  } else {
    const origin = first[0].startTime;
    const end = Math.max(...first.map((e) => e.startTime + e.duration));
    const scale = 60 / (end - origin);
    console.log(`\ntimeline of ${first.length} spans (${(end - origin).toFixed(0)}ms wide):`);
    for (const e of first) {
      const pad = Math.round((e.startTime - origin) * scale);
      const len = Math.max(1, Math.round(e.duration * scale));
      console.log(`  ${e.name.padEnd(22)} ${' '.repeat(pad)}${'█'.repeat(len)} ${e.duration.toFixed(0)}ms`);
    }
  }
}
