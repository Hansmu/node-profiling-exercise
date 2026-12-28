// SCENARIO: GC pressure (allocation churn)
//
// Symptom:  high CPU, but no single JS function looks expensive. The CPU
//           profile shows a large "(garbage collector)" entry. --trace-gc
//           prints a storm of "Scavenge" lines.
// Tool:     --trace-gc, CPU profile ("(garbage collector)" node),
//           --heap-prof / allocation sampling to find WHO allocates.

const N = 200_000;
const readings = Array.from({ length: N }, (_, i) => (i * 7919) % 1000);

// BAD: every step allocates a brand new array of N temporary objects/strings
// that immediately become garbage.
function summarizeReadingsChained() {
  const report = readings
    .map((value, index) => ({ value, index }))            // N objects
    .filter((r) => r.value > 100)                          // new array
    .map((r) => ({ ...r, celsius: (r.value - 32) / 1.8 })) // N more objects
    .map((r) => `${r.index}:${r.celsius.toFixed(2)}`);     // N strings
  return report.join(',').length;
}

// FIXED: one loop, no intermediate objects. Same output.
function summarizeReadingsLoop() {
  let length = 0;
  let first = true;
  for (let index = 0; index < N; index++) {
    const value = readings[index];
    if (value <= 100) continue;
    const celsius = (value - 32) / 1.8;
    // count the characters we *would* emit instead of building a giant string
    length += (first ? 0 : 1) + String(index).length + 1 + celsius.toFixed(2).length;
    first = false;
  }
  return length;
}

export default {
  name: 'gc-pressure',
  bad: () => ({ reportLength: summarizeReadingsChained() }),
  fixed: () => ({ reportLength: summarizeReadingsLoop() }),
};
