'use strict';

const { loadConfig } = require('./config');
const { createLogger } = require('./logger');
const { createApp } = require('./app');

const config = loadConfig();
const logger = createLogger({ level: config.logLevel, base: { service: 'pulseops', env: config.environment } });
const { server, state } = createApp({ config, logger });

server.listen(config.port, () => {
  logger.info('server started', { port: config.port, version: config.version });
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  state.shuttingDown = true;
  logger.info('shutdown requested, draining connections', { signal });

  // Hard stop if connections refuse to drain.
  const force = setTimeout(() => {
    logger.error('forced shutdown after timeout', { timeout_ms: config.shutdownTimeoutMs });
    process.exit(1);
  }, config.shutdownTimeoutMs);
  force.unref();

  server.close((err) => {
    if (err) {
      logger.error('error while closing server', { error: err.message });
      process.exit(1);
    }
    logger.info('shutdown complete');
    process.exit(0);
  });
  server.closeIdleConnections();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
