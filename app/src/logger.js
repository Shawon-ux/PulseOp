'use strict';

const { LEVELS } = require('./config');

/** Minimal structured logger: one JSON object per line on stdout. */
function createLogger({ level = 'info', base = {}, stream = process.stdout } = {}) {
  const threshold = LEVELS.indexOf(level);
  const log = (lvl, msg, fields) => {
    if (LEVELS.indexOf(lvl) < threshold) return;
    stream.write(`${JSON.stringify({ time: new Date().toISOString(), level: lvl, msg, ...base, ...fields })}\n`);
  };
  return Object.fromEntries(LEVELS.map((l) => [l, (msg, fields) => log(l, msg, fields)]));
}

module.exports = { createLogger };
