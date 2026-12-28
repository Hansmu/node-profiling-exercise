// Summarize `node --trace-gc` output read from stdin.
//
//   node --trace-gc src/bench.js gc-pressure | node scripts/gc-summary.js
//
// Counting lines is misleading (V8 resizes the young generation, so a busy
// program can have FEWER but longer scavenges). Look at total pause time and
// at how many full Mark-Compact collections happened.
import readline from 'node:readline';

const stats = {};
let other = 0;
const rl = readline.createInterface({ input: process.stdin });
for await (const line of rl) {
  // e.g. "[pid:0x..]  33 ms: Scavenge 6.6 (7.7) -> 6.2 (8.2) MB, pooled: 0.0 MB, 0.48 / 0.00 ms ..."
  const m = line.match(/ms: ((?:Incremental |Minor )?[\w-]+(?: \(reduce\))?) .*?MB, (?:pooled: [\d.]+ MB, )?([\d.]+) \/ [\d.]+ ms/);
  if (!m) {
    other++;
    continue;
  }
  const s = (stats[m[1]] ??= { count: 0, pauseMs: 0, maxMs: 0 });
  s.count++;
  s.pauseMs += Number(m[2]);
  s.maxMs = Math.max(s.maxMs, Number(m[2]));
}

let total = 0;
for (const [kind, s] of Object.entries(stats)) {
  total += s.pauseMs;
  console.log(`${kind.padEnd(26)} ${String(s.count).padStart(5)} events  ${s.pauseMs.toFixed(1).padStart(8)} ms total  ${s.maxMs.toFixed(1).padStart(7)} ms max`);
}
console.log(`${'TOTAL'.padEnd(26)} ${''.padStart(12)}  ${total.toFixed(1).padStart(8)} ms of GC pauses`);
