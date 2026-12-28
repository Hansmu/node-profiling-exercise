// The lab server. Every scenario is reachable as:
//   GET /scenario/<name>          -> the problematic implementation
//   GET /scenario/<name>?fixed=1  -> the fixed implementation
// plus:
//   GET /hello     -> trivial endpoint, use it to feel collateral damage
//   GET /metrics   -> runtime health snapshot (JSON)
//   GET /          -> list of scenarios
//
// Env: PORT (default 17394), METRICS_INTERVAL ms (default 5000, 0 = off)
import http from 'node:http';
import { scenarioList, hasScenario, loadScenario } from './scenarios/index.js';
import { collectMetrics, formatMetrics } from './metrics.js';

const PORT = Number(process.env.PORT ?? 17394);
const METRICS_INTERVAL = Number(process.env.METRICS_INTERVAL ?? 5000);

function send(res, status, body) {
  const json = JSON.stringify(body, null, 2);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(json) });
  res.end(json);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);

  if (url.pathname === '/') {
    return send(res, 200, {
      scenarios: scenarioList.map((s) => ({
        name: s.name,
        summary: s.summary,
        bad: `/scenario/${s.name}`,
        fixed: `/scenario/${s.name}?fixed=1`,
      })),
      other: ['/hello', '/metrics'],
    });
  }
  if (url.pathname === '/hello') return send(res, 200, { hello: 'world' });
  if (url.pathname === '/metrics') return send(res, 200, collectMetrics());

  const match = url.pathname.match(/^\/scenario\/([\w-]+)$/);
  if (!match || !hasScenario(match[1])) return send(res, 404, { error: 'not found', hint: 'GET / lists scenarios' });
  const scenario = await loadScenario(match[1]);

  const fixed = url.searchParams.has('fixed');
  const start = performance.now();
  try {
    const result = await (fixed ? scenario.fixed() : scenario.bad());
    send(res, 200, {
      scenario: scenario.name,
      variant: fixed ? 'fixed' : 'bad',
      ms: Math.round((performance.now() - start) * 10) / 10,
      result,
    });
  } catch (err) {
    send(res, 500, { error: String(err?.stack ?? err) });
  }
});

server.listen(PORT, () => {
  console.log(`profiling lab listening on http://localhost:${PORT}  (pid ${process.pid})`);
  console.log(`scenarios: ${scenarioList.map((s) => s.name).join(', ')}`);
});

if (METRICS_INTERVAL > 0) {
  collectMetrics(); // reset baselines
  setInterval(() => console.log(`[metrics] ${formatMetrics(collectMetrics())}`), METRICS_INTERVAL).unref();
}

// Exit cleanly on Ctrl+C / kill so that --cpu-prof and --heap-prof get a
// chance to write their files (they are written on normal process exit).
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.log(`\n${signal} received, exiting (profiles are written now)`);
    server.close();
    process.exit(0);
  });
}
