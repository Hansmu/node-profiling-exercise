// SCENARIO: libuv thread pool saturation
//
// Symptom:  latency is high, the event loop is NOT blocked (ELU low, event
//           loop delay fine) and the main thread CPU profile is mostly idle -
//           yet unrelated fs / dns.lookup / zlib / crypto calls get slow too.
//           The process uses ~4 cores (top shows ~400% CPU) and no more.
// Tool:     timing the async calls, watching per-thread CPU (top -H),
//           re-running with UV_THREADPOOL_SIZE=<n> to confirm.
//
// Async fs, dns.lookup, crypto.pbkdf2/scrypt/randomBytes and zlib all share
// ONE pool of 4 threads by default. Here each request queues several
// expensive pbkdf2 jobs, and a cheap fs.readFile has to wait behind them.

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const pbkdf2 = promisify(crypto.pbkdf2);
const ITERATIONS = 200_000;
const JOBS_PER_REQUEST = 4;
const THIS_FILE = fileURLToPath(import.meta.url);

async function deriveKeys(cache) {
  const jobs = [];
  for (let i = 0; i < JOBS_PER_REQUEST; i++) {
    const keyId = `key-${i}`;
    if (cache?.has(keyId)) {
      jobs.push(cache.get(keyId));
      continue;
    }
    const p = pbkdf2(keyId, 'salt', ITERATIONS, 32, 'sha256');
    cache?.set(keyId, p);
    jobs.push(p);
  }
  return Promise.all(jobs);
}

// How long does a trivial file read take? This is the "innocent bystander".
async function timedReadFile() {
  const start = performance.now();
  await fs.readFile(THIS_FILE);
  return Math.round((performance.now() - start) * 10) / 10;
}

// BAD: re-derive the same keys on every request -> pool is always full.
async function handleBad() {
  const [, readFileMs] = await Promise.all([deriveKeys(null), timedReadFile()]);
  return { readFileMs, threadpoolSize: Number(process.env.UV_THREADPOOL_SIZE ?? 4) };
}

// FIXED: the inputs never change, so cache the derived keys (do less work).
// The other knob is UV_THREADPOOL_SIZE (more threads), see the guide.
const keyCache = new Map();
async function handleFixed() {
  const [, readFileMs] = await Promise.all([deriveKeys(keyCache), timedReadFile()]);
  return { readFileMs, threadpoolSize: Number(process.env.UV_THREADPOOL_SIZE ?? 4) };
}

export default {
  name: 'threadpool',
  bad: handleBad,
  fixed: handleFixed,
};
