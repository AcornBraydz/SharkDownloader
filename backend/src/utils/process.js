'use strict';

const { spawn } = require('child_process');

const active = new Set();
const terminating = new Map();

/** Registra los procesos que pertenecen al servidor. */
function track(child) {
    if (!child) return child;
    active.add(child);
    const forget = () => active.delete(child);
    child.once('exit', forget);
    child.once('error', forget);
    return child;
}

/** En Windows, termina también los procesos hijos de yt-dlp y del navegador. */
function killTree(child) {
    if (terminating.has(child)) return terminating.get(child);
    if (!child?.pid || child.exitCode !== null || child.signalCode) return Promise.resolve();
    const done = new Promise(resolve => {
        try {
            if (process.platform === 'win32') {
                const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
                    windowsHide: true, stdio: 'ignore',
                });
                killer.once('error', resolve);
                killer.once('close', code => {
                    if (code !== 0 || child.exitCode !== null || child.signalCode) resolve();
                    else child.once('exit', resolve);
                });
            } else {
                child.once('exit', resolve);
                if (!child.kill('SIGKILL')) resolve();
            }
        } catch {
            resolve();
        }
    }).finally(() => terminating.delete(child));
    terminating.set(child, done);
    return done;
}

function killAll() {
    return Promise.all([...terminating.values(), ...[...active].map(killTree)]);
}

module.exports = { track, killTree, killAll };
