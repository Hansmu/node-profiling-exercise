// SCENARIO: Event loop blocking (synchronous work on the main thread)
//
// Symptom:  ALL endpoints become slow when this one is hit, even trivial ones.
//           Event loop delay (p99/max) spikes. Requests are served one at a time.
// Tool:     event loop delay metrics (perf_hooks.monitorEventLoopDelay),
//           CPU profile -> a long synchronous call stack ending in a native
//           function (here: pbkdf2Sync).

import crypto from 'node:crypto';
import { promisify } from 'node:util';

const pbkdf2 = promisify(crypto.pbkdf2);
const ITERATIONS = 150_000;

// BAD: hashing synchronously. While this runs (~50-150ms) Node cannot
// accept connections, run timers or answer any other request.
function hashPasswordSync(password) {
  return crypto.pbkdf2Sync(password, 'salt', ITERATIONS, 64, 'sha512').toString('hex');
}

// FIXED: same CPU cost, but it runs on the libuv thread pool so the event
// loop stays free. (It still costs CPU - see the threadpool scenario.)
async function hashPasswordAsync(password) {
  return (await pbkdf2(password, 'salt', ITERATIONS, 64, 'sha512')).toString('hex');
}

export default {
  name: 'event-loop-block',
  bad: () => ({ hash: hashPasswordSync('hunter2').slice(0, 16) }),
  fixed: async () => ({ hash: (await hashPasswordAsync('hunter2')).slice(0, 16) }),
};
