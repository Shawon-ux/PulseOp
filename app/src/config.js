'use strict';

const pkg = require('../package.json');

const LEVELS = ['debug', 'info', 'warn', 'error'];

/** Read and validate all configuration from environment variables. */
function loadConfig(env = process.env) {
  const port = Number.parseInt(env.PORT ?? '8080', 10);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT: ${env.PORT}`);
  }
  const logLevel = (env.LOG_LEVEL ?? 'info').toLowerCase();
  if (!LEVELS.includes(logLevel)) {
    throw new Error(`Invalid LOG_LEVEL: ${env.LOG_LEVEL} (expected one of ${LEVELS.join(', ')})`);
  }
  return {
    port,
    logLevel,
    environment: env.APP_ENV ?? env.NODE_ENV ?? 'development',
    version: env.APP_VERSION || pkg.version,
    shutdownTimeoutMs: Number.parseInt(env.SHUTDOWN_TIMEOUT_MS ?? '10000', 10),
    // Test/demo only: exposes GET /simulate-error so error spikes can be generated on demand.
    enableChaos: env.ENABLE_CHAOS === 'true',
  };
}

module.exports = { loadConfig, LEVELS };
