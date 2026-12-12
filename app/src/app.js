'use strict';

const http = require('node:http');
const { createMetrics } = require('./metrics');
const { renderHome } = require('./ui');

const KNOWN_ROUTES = new Set(['/', '/health', '/metrics', '/simulate-error']);

/**
 * Build the HTTP server (not yet listening).
 * `route` is a label, so anything that is not a known path collapses to "unmatched"
 * to keep metric cardinality bounded.
 */
function createApp({ config, logger }) {
  const metrics = createMetrics();
  const state = { shuttingDown: false };

  const send = (res, status, body, type = 'application/json') => {
    res.writeHead(status, { 'Content-Type': type });
    res.end(type === 'application/json' ? JSON.stringify(body) : body);
  };

  const handler = async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    const route = KNOWN_ROUTES.has(path) ? path : 'unmatched';
    const start = process.hrtime.bigint();

    res.on('finish', () => {
      const seconds = Number(process.hrtime.bigint() - start) / 1e9;
      const status = res.statusCode;
      metrics.requestsTotal.inc({ method: req.method, route, status });
      metrics.duration.observe({ method: req.method, route }, seconds);
      if (status >= 500) metrics.errorsTotal.inc({ method: req.method, route });
      // Probes and scrapes are noisy: keep them at debug.
      const quiet = route === '/health' || route === '/metrics';
      const lvl = status >= 500 ? 'error' : quiet ? 'debug' : 'info';
      logger[lvl]('request completed', {
        method: req.method,
        path: route === 'unmatched' ? 'unmatched' : path,
        status,
        duration_ms: Math.round(seconds * 1000 * 100) / 100,
      });
    });

    if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' });

    switch (path) {
      case '/': {
        // Browsers get the landing page; API clients (curl, probes) keep getting the JSON contract.
        const wantsHtml = (req.headers.accept || '').includes('text/html');
        if (wantsHtml && new URL(req.url, 'http://localhost').searchParams.get('format') !== 'json') {
          return send(res, 200, renderHome(config), 'text/html; charset=utf-8');
        }
        return send(res, 200, {
          message: 'Hello from DevOps Task!',
          status: 'running',
          version: config.version,
        });
      }
      case '/health':
        // Readiness flips to 503 as soon as SIGTERM is received so load balancers drain us.
        return state.shuttingDown
          ? send(res, 503, { status: 'shutting_down' })
          : send(res, 200, { status: 'ok' });
      case '/metrics':
        return send(res, 200, await metrics.register.metrics(), metrics.register.contentType);
      case '/simulate-error':
        if (config.enableChaos) return send(res, 500, { error: 'simulated failure' });
        return send(res, 404, { error: 'not found' });
      default:
        return send(res, 404, { error: 'not found' });
    }
  };

  const server = http.createServer((req, res) => {
    handler(req, res).catch((err) => {
      logger.error('unhandled error', { error: err.message });
      if (!res.headersSent) send(res, 500, { error: 'internal server error' });
    });
  });

  return { server, metrics, state };
}

module.exports = { createApp };
