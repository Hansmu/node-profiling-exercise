// Cheap, always-on runtime health metrics. These are the first thing to look
// at - they tell you WHAT KIND of problem you have before you reach for a
// profiler.
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

const RESOLUTION_MS = 10;
const loopDelay = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
loopDelay.enable();

let lastElu = performance.eventLoopUtilization();
let lastCpu = process.cpuUsage();
let lastTime = performance.now();

const mb = (bytes) => Math.round((bytes / 1024 / 1024) * 10) / 10;
const ms = (ns) => Math.round((ns / 1e6) * 10) / 10;
// The histogram records the full interval between samples (resolution
// included), so subtract the resolution to get "how late was the loop".
const lateMs = (ns) => Math.max(0, Math.round((ns / 1e6 - RESOLUTION_MS) * 10) / 10);

/** Snapshot of metrics since the previous call (delay histogram is reset). */
export function collectMetrics() {
  const elu = performance.eventLoopUtilization(lastElu);
  lastElu = performance.eventLoopUtilization();

  const now = performance.now();
  const cpu = process.cpuUsage(lastCpu);
  lastCpu = process.cpuUsage();
  const wallMs = now - lastTime;
  lastTime = now;

  const mem = process.memoryUsage();
  const result = {
    // 0..1: fraction of time the event loop was busy running JS/callbacks.
    eventLoopUtilization: Math.round(elu.utilization * 100) / 100,
    // How late timers fired. p99/max above a few ms means something blocked the loop.
    eventLoopDelayMs: {
      p50: lateMs(loopDelay.percentile(50)),
      p99: lateMs(loopDelay.percentile(99)),
      max: lateMs(loopDelay.max),
    },
    // Process CPU in % of one core (can exceed 100% thanks to the thread pool / GC threads).
    cpuPercent: Math.round(((cpu.user + cpu.system) / 1000 / wallMs) * 100),
    memoryMb: {
      rss: mb(mem.rss),
      heapUsed: mb(mem.heapUsed),
      heapTotal: mb(mem.heapTotal),
      external: mb(mem.external),
    },
  };
  loopDelay.reset();
  return result;
}

// `loop: false` hides ELU / loop delay, which are meaningless when the
// measured code never yields to the event loop (e.g. a synchronous bench).
export function formatMetrics(m, { loop = true } = {}) {
  const d = m.eventLoopDelayMs;
  const mem = m.memoryMb;
  return (
    (loop
      ? `ELU ${String(m.eventLoopUtilization).padEnd(4)} | ` +
        `loop delay p50 ${d.p50}ms p99 ${d.p99}ms max ${d.max}ms | `
      : '') +
    `CPU ${m.cpuPercent}% | ` +
    `heapUsed ${mem.heapUsed}MB rss ${mem.rss}MB`
  );
}
