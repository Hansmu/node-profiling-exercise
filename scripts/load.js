// Tiny dependency-free HTTP load generator (an autocannon-lite).
//
//   node scripts/load.js /scenario/cpu-hotpath -c 10 -d 10
//   node scripts/load.js /hello -c 50 -d 5
//
//   node scripts/load.js /scenario/memory-leak -r 500 -d 20
//
// Options: -c concurrency (10), -d duration seconds (10), -r max requests per
// second across all workers (default: unlimited), -u base url
// (http://localhost:$PORT, default 17394). Reports throughput, latency percentiles, errors.
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    concurrency: { type: 'string', short: 'c', default: '10' },
    duration: { type: 'string', short: 'd', default: '10' },
    rate: { type: 'string', short: 'r' },
    url: { type: 'string', short: 'u', default: `http://localhost:${process.env.PORT ?? 17394}` },
  },
});

const path = positionals[0] ?? '/hello';
const target = new URL(path, values.url).toString();
const concurrency = Number(values.concurrency);
const durationMs = Number(values.duration) * 1000;

const latencies = [];
const statuses = {};
let errors = 0;
const deadline = Date.now() + durationMs;

// Optional rate limit: hand out evenly spaced start slots to the workers.
const interval = values.rate ? 1000 / Number(values.rate) : 0;
let nextSlot = Date.now();
async function waitForSlot() {
  if (!interval) return;
  const slot = (nextSlot = Math.max(nextSlot + interval, Date.now()));
  const wait = slot - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

async function worker() {
  while (Date.now() < deadline) {
    await waitForSlot();
    if (Date.now() >= deadline) break;
    const start = performance.now();
    try {
      const res = await fetch(target);
      await res.arrayBuffer();
      statuses[res.status] = (statuses[res.status] ?? 0) + 1;
      latencies.push(performance.now() - start);
    } catch (err) {
      errors++;
      if (errors === 1) console.error(`request failed: ${err.cause?.code ?? err.message}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

console.log(`load: ${target}  concurrency=${concurrency} duration=${durationMs / 1000}s${values.rate ? ` rate=${values.rate}/s` : ''}`);
const t0 = performance.now();
const ticker = setInterval(() => process.stdout.write('.'), 1000);
await Promise.all(Array.from({ length: concurrency }, worker));
clearInterval(ticker);
const elapsed = (performance.now() - t0) / 1000;

latencies.sort((a, b) => a - b);
const pct = (p) => (latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length))].toFixed(1) : '-');
console.log(`\n\nrequests: ${latencies.length} in ${elapsed.toFixed(1)}s  => ${(latencies.length / elapsed).toFixed(1)} req/s`);
console.log(`latency ms: p50 ${pct(50)}  p90 ${pct(90)}  p99 ${pct(99)}  max ${pct(100)}`);
console.log(`status codes: ${JSON.stringify(statuses)}  errors: ${errors}`);
