// SCENARIO: Memory leak (forgotten event listeners retaining request data)
//
// Symptom:  heapUsed / RSS grows forever, GC runs more and more often,
//           eventually "JavaScript heap out of memory". Also a
//           MaxListenersExceededWarning is printed - a classic hint.
// Tool:     heap snapshots (take 2-3 over time and use the "Comparison" view),
//           allocation timeline / --heap-prof, the Retainers panel.

import { EventEmitter } from 'node:events';

// A long-lived, module-level emitter. Anything that subscribes to it lives
// as long as the process does - unless it unsubscribes.
export const configBus = new EventEmitter();

// A named class makes it easy to find in a heap snapshot (filter by
// "RequestContext" in the Constructor column).
class RequestContext {
  constructor(id) {
    this.id = id;
    this.startedAt = Date.now();
    // ~2 KB of request data (parsed body, user, etc.)
    this.items = Array.from({ length: 20 }, (_, i) => ({ i, label: `item-${id}-${i}` }));
  }
}

let nextId = 0;

// BAD: each request subscribes to config changes and never unsubscribes.
// The listener closure captures `ctx`, so every RequestContext ever created
// stays reachable: configBus -> _events -> listener array -> closure -> ctx.
function handleRequestLeaky() {
  const ctx = new RequestContext(nextId++);
  configBus.on('config-changed', function onConfigChanged(cfg) {
    ctx.config = cfg;
  });
  return ctx.items.length;
}

// FIXED: remove the listener when the request is done.
function handleRequestClean() {
  const ctx = new RequestContext(nextId++);
  const onConfigChanged = (cfg) => {
    ctx.config = cfg;
  };
  configBus.on('config-changed', onConfigChanged);
  try {
    return ctx.items.length;
  } finally {
    configBus.off('config-changed', onConfigChanged);
  }
}

export default {
  name: 'memory-leak',
  bad: () => ({ items: handleRequestLeaky(), listeners: configBus.listenerCount('config-changed') }),
  fixed: () => ({ items: handleRequestClean(), listeners: configBus.listenerCount('config-changed') }),
};
