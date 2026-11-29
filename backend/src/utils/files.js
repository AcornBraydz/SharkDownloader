'use strict';

const fs = require('fs');
const path = require('path');
const logger = require('../logger');

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** Nombre de archivo seguro para Windows, macOS y Linux. */
function sanitizeFilename(title, ext = 'mp4') {
    let name = String(title || '')
        .normalize('NFC')
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/[\\/:*?"<>|]/g, '-')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/[. ]+$/, '');
    if (name.length > 150) name = name.slice(0, 150).trim();
    if (!name) name = 'video';
    if (WINDOWS_RESERVED.test(name)) name = `_${name}`;
    const safeExt = String(ext || 'mp4').replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp4';
    return `${name}.${safeExt}`;
}

function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
}

function removeQuietly(filePath) {
    if (!filePath) return;
    fs.rm(filePath, { force: true }, err => {
        if (err) logger.warn(`No se pudo borrar ${path.basename(filePath)}`, err);
    });
}

/** Borra todos los archivos del directorio temporal. */
function emptyDir(dir) {
    if (!fs.existsSync(dir)) return;
    for (const file of fs.readdirSync(dir)) {
        try {
            fs.rmSync(path.join(dir, file), { force: true, recursive: true, maxRetries: 5, retryDelay: 120 });
        } catch (err) {
            logger.warn(`No se pudo borrar el temporal ${file}`, err);
        }
    }
}

/** Espacio libre en bytes, o null si no se puede consultar. */
function freeDiskBytes(dir) {
    try {
        const stats = fs.statfsSync(dir);
        return stats.bavail * stats.bsize;
    } catch {
        return null;
    }
}

/** Archivos que pertenecen a un job (prefijo `<jobId>.`). */
function filesForJob(dir, jobId) {
    try {
        return fs.readdirSync(dir).filter(f => f.startsWith(`${jobId}.`)).map(f => path.join(dir, f));
    } catch {
        return [];
    }
}

module.exports = { sanitizeFilename, ensureDir, removeQuietly, emptyDir, freeDiskBytes, filesForJob };
