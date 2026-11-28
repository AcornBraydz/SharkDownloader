'use strict';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = LEVELS[(process.env.LOG_LEVEL || 'info').toLowerCase()] ?? LEVELS.info;

function format(level, msg, extra) {
    const time = new Date().toISOString();
    let line = `${time} [${level.toUpperCase()}] ${msg}`;
    if (extra instanceof Error) {
        line += ` | ${extra.message}`;
        if (threshold <= LEVELS.debug && extra.stack) line += `\n${extra.stack}`;
    } else if (extra !== undefined) {
        line += ` | ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`;
    }
    return line;
}

function log(level, msg, extra) {
    if (LEVELS[level] < threshold) return;
    const out = level === 'error' || level === 'warn' ? console.error : console.log;
    out(format(level, msg, extra));
}

module.exports = {
    debug: (msg, extra) => log('debug', msg, extra),
    info: (msg, extra) => log('info', msg, extra),
    warn: (msg, extra) => log('warn', msg, extra),
    error: (msg, extra) => log('error', msg, extra),
};
