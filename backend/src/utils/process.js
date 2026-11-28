'use strict';

const { spawn } = require('child_process');

const active = new Set();

/** Registra un proceso hijo para poder matarlo al cerrar el servidor. */
function track(child) {
    if (!child) return child;
    active.add(child);
    const forget = () => active.delete(child);
    child.once('exit', forget);
    child.once('error', forget);
    return child;
}

/**
 * Mata el proceso y todos sus hijos. En Windows, yt-dlp.exe lanza un
 * subproceso (PyInstaller) y además ffmpeg, así que matar solo el PID
 * principal deja procesos huérfanos.
 */
function killTree(child) {
    if (!child || !child.pid || child.exitCode !== null) return;
    try {
        if (process.platform === 'win32') {
            spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
                .on('error', () => {});
        } else {
            child.kill('SIGKILL');
        }
    } catch {
        // El proceso ya terminó
    }
}

function killAll() {
    for (const child of active) killTree(child);
    active.clear();
}

module.exports = { track, killTree, killAll };
