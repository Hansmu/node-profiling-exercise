// SCENARIO: Async waterfall (latency without CPU)
//
// Symptom:  requests are slow but CPU is low and the event loop is idle.
//           The CPU profile is mostly "(idle)" - the profiler has nothing to
//           show because the process is WAITING, not working.
// Tool:     latency measurement + event loop utilization (ELU) to classify
//           the problem, then timing spans (performance.mark/measure,
//           OpenTelemetry in real apps). Run the bench with --timeline.

import { setTimeout as sleep } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';

// Pretend database / HTTP call with 15ms latency. Each call is recorded as a
// performance "measure" so we can draw a timeline of what ran when.
async function query(name, ms = 15) {
  const start = performance.now();
  await sleep(ms);
  performance.measure(`db:${name}`, { start, end: performance.now() });
  return { name };
}

const WIDGETS = ['user', 'orders', 'cart', 'recommendations', 'notifications', 'settings', 'ads', 'news'];

// BAD: the queries are independent, but each one waits for the previous.
// Total latency = sum of all latencies (~8 x 15ms = 120ms).
async function loadDashboardSequential() {
  const results = [];
  for (const widget of WIDGETS) {
    results.push(await query(widget));
  }
  return results;
}

// FIXED: start them all, then wait. Total latency = max latency (~15ms).
async function loadDashboardParallel() {
  return Promise.all(WIDGETS.map((widget) => query(widget)));
}

export default {
  name: 'async-waterfall',
  bad: async () => ({ widgets: (await loadDashboardSequential()).length }),
  fixed: async () => ({ widgets: (await loadDashboardParallel()).length }),
};
