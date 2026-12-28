// Scenario registry. Modules are imported lazily, on first use, so a profile
// or heap snapshot only contains the scenario you are actually looking at
// (some scenarios build large data sets when they load).
export const scenarioList = [
  { name: 'cpu-hotpath', summary: 'O(n^2) nested loop burns CPU' },
  { name: 'event-loop-block', summary: 'pbkdf2Sync blocks the event loop' },
  { name: 'memory-leak', summary: 'listeners on a global emitter retain every request' },
  { name: 'gc-pressure', summary: 'map/filter/map chains allocate millions of temporaries' },
  { name: 'redos', summary: 'nested quantifier regex backtracks exponentially' },
  { name: 'deopt', summary: 'megamorphic property access + type changes defeat the JIT' },
  { name: 'async-waterfall', summary: 'independent awaits run one after another' },
  { name: 'threadpool', summary: 'crypto jobs saturate the 4-thread libuv pool, fs waits behind them' },
];

export const hasScenario = (name) => scenarioList.some((s) => s.name === name);

/** @returns {Promise<{name: string, bad: Function, fixed: Function}>} */
export async function loadScenario(name) {
  if (!hasScenario(name)) throw new Error(`unknown scenario "${name}"`);
  return (await import(`./${name}.js`)).default;
}
