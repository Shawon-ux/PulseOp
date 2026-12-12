'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { Writable } = require('node:stream');
const { createApp } = require('../src/app');
const { createLogger } = require('../src/logger');
const { loadConfig } = require('../src/config');

const lines = [];
const sink = new Writable({
  write(chunk, _enc, cb) {
    lines.push(chunk.toString());
    cb();
  },
});

let base;
let ctx;

async function start(overrides = {}) {
  const config = { ...loadConfig({ PORT: '0', APP_VERSION: '9.9.9', LOG_LEVEL: 'debug' }), ...overrides };
  const logger = createLogger({ level: config.logLevel, stream: sink });
  const app = createApp({ config, logger });
  await new Promise((resolve) => app.server.listen(0, resolve));
  return { app, url: `http://127.0.0.1:${app.server.address().port}` };
}
const stop = (app) => new Promise((resolve) => app.server.close(resolve));

before(async () => {
  ctx = await start();
  base = ctx.url;
});
after(async () => {
  await stop(ctx.app);
});

test('GET / returns greeting, status and version', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    message: 'Hello from DevOps Task!',
    status: 'running',
    version: '9.9.9',
  });
});

test('GET / serves the HTML page to browsers and JSON when ?format=json', async () => {
  const html = await fetch(`${base}/`, { headers: { Accept: 'text/html' } });
  assert.match(html.headers.get('content-type'), /text\/html/);
  assert.match(await html.text(), /PulseOps/);
  const json = await fetch(`${base}/?format=json`, { headers: { Accept: 'text/html' } });
  assert.equal((await json.json()).status, 'running');
});

test('GET /health returns 200 ok', async () => {
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'ok' });
});

test('GET /health returns 503 while shutting down', async () => {
  const other = await start();
  other.app.state.shuttingDown = true;
  const res = await fetch(`${other.url}/health`);
  assert.equal(res.status, 503);
  await stop(other.app);
});

test('GET /metrics exposes request counter, error counter and latency histogram', async () => {
  await fetch(`${base}/`);
  const res = await fetch(`${base}/metrics`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/plain/);
  const body = await res.text();
  assert.match(body, /http_requests_total\{method="GET",route="\/",status="200"\} \d+/);
  assert.match(body, /# TYPE http_request_errors_total counter/);
  assert.match(body, /http_request_duration_seconds_bucket\{le="0\.1",method="GET",route="\/"\} \d+/);
});

test('unknown paths return 404 and collapse to a bounded route label', async () => {
  const res = await fetch(`${base}/does-not-exist-123`);
  assert.equal(res.status, 404);
  const body = await (await fetch(`${base}/metrics`)).text();
  assert.match(body, /route="unmatched",status="404"/);
  assert.doesNotMatch(body, /does-not-exist-123/);
});

test('non-GET methods are rejected with 405', async () => {
  const res = await fetch(`${base}/`, { method: 'POST' });
  assert.equal(res.status, 405);
});

test('/simulate-error is disabled unless ENABLE_CHAOS=true', async () => {
  assert.equal((await fetch(`${base}/simulate-error`)).status, 404);
});

test('/simulate-error returns 500 and increments the error counter when enabled', async () => {
  const chaos = await start({ enableChaos: true });
  assert.equal((await fetch(`${chaos.url}/simulate-error`)).status, 500);
  const body = await (await fetch(`${chaos.url}/metrics`)).text();
  assert.match(body, /http_request_errors_total\{method="GET",route="\/simulate-error"\} 1/);
  await stop(chaos.app);
});

test('requests are logged as structured JSON', async () => {
  lines.length = 0;
  await fetch(`${base}/`);
  await new Promise((r) => setTimeout(r, 20));
  const entry = JSON.parse(lines.find((l) => l.includes('"path":"/"')));
  assert.equal(entry.level, 'info');
  assert.equal(entry.method, 'GET');
  assert.equal(entry.status, 200);
  assert.equal(typeof entry.duration_ms, 'number');
  assert.ok(entry.time);
});

test('config reads env vars and rejects invalid values', () => {
  const cfg = loadConfig({ PORT: '3000', LOG_LEVEL: 'WARN', APP_ENV: 'staging', APP_VERSION: '2.0.0' });
  assert.deepEqual(
    { port: cfg.port, logLevel: cfg.logLevel, environment: cfg.environment, version: cfg.version },
    { port: 3000, logLevel: 'warn', environment: 'staging', version: '2.0.0' },
  );
  assert.equal(loadConfig({}).port, 8080);
  assert.throws(() => loadConfig({ PORT: 'abc' }), /Invalid PORT/);
  assert.throws(() => loadConfig({ LOG_LEVEL: 'loud' }), /Invalid LOG_LEVEL/);
});

test('logger respects the configured level', () => {
  const out = [];
  const logger = createLogger({ level: 'warn', stream: { write: (s) => out.push(s) } });
  logger.info('hidden');
  logger.error('shown', { code: 1 });
  assert.equal(out.length, 1);
  assert.equal(JSON.parse(out[0]).code, 1);
});
