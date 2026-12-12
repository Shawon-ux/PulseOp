'use strict';

const client = require('prom-client');

/** Per-app registry so tests can create isolated instances. */
function createMetrics() {
  const register = new client.Registry();
  client.collectDefaultMetrics({ register });

  const requestsTotal = new client.Counter({
    name: 'http_requests_total',
    help: 'Total HTTP requests',
    labelNames: ['method', 'route', 'status'],
    registers: [register],
  });
  const errorsTotal = new client.Counter({
    name: 'http_request_errors_total',
    help: 'Total HTTP requests that ended with a 5xx status',
    labelNames: ['method', 'route'],
    registers: [register],
  });
  const duration = new client.Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request latency in seconds',
    labelNames: ['method', 'route'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [register],
  });

  return { register, requestsTotal, errorsTotal, duration };
}

module.exports = { createMetrics };
