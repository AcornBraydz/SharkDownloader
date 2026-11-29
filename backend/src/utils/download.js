'use strict';

const fs = require('fs');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const config = require('../config');
const { appError } = require('../errors');
const { safeFetch } = require('../security/url');

const STALL_TIMEOUT_MS = 30 * 1000;

/**
 * Descarga una URL directa (CDN) a disco con progreso, límite de tamaño,
 * detección de conexiones colgadas y manejo correcto de errores de stream.
 */
async function downloadToFile(url, destPath, { headers = {}, signal, onProgress = () => {}, maxBytes = config.maxFileSizeBytes } = {}) {
    const response = await safeFetch(url, { headers, signal });
    if (!response.ok || !response.body) {
        if (response.body) await response.body.cancel().catch(() => {});
        const err = appError('DOWNLOAD_FAILED', 502, new Error(`El CDN respondió ${response.status}`));
        err.upstreamStatus = response.status;
        throw err;
    }

    const total = Number.parseInt(response.headers.get('content-length'), 10) || 0;
    if (total && total > maxBytes) {
        await response.body.cancel().catch(() => {});
        throw appError('TOO_LARGE', 413);
    }

    let received = 0;
    let stallTimer;
    const stallController = new AbortController();
    const resetStall = () => {
        clearTimeout(stallTimer);
        stallTimer = setTimeout(() => stallController.abort(new Error('stall')), STALL_TIMEOUT_MS);
    };

    const counter = new Transform({
        transform(chunk, _enc, cb) {
            received += chunk.length;
            resetStall();
            if (received > maxBytes) return cb(appError('TOO_LARGE', 413));
            onProgress({
                status: 'downloading',
                progress: total ? Math.min(100, (received / total) * 100) : 0,
                progressKnown: Boolean(total),
                bytes: received,
            });
            cb(null, chunk);
        },
    });

    const signals = [stallController.signal];
    if (signal) signals.push(signal);

    resetStall();
    try {
        await pipeline(
            Readable.fromWeb(response.body),
            counter,
            fs.createWriteStream(destPath),
            { signal: AbortSignal.any(signals) },
        );
    } catch (err) {
        await fs.promises.rm(destPath, { force: true }).catch(() => {});
        if (err && err.code === 'TOO_LARGE') throw err;
        if (signal && signal.aborted) throw appError('CANCELED', 499, err);
        if (stallController.signal.aborted) throw appError('TIMEOUT', 504, err);
        throw appError('DOWNLOAD_FAILED', 502, err);
    } finally {
        clearTimeout(stallTimer);
    }
    onProgress({ status: 'downloading', progress: 100, progressKnown: true, bytes: received });
    return destPath;
}

/** Tamaño de un recurso remoto sin descargarlo (HEAD y, si falla, GET de 1 byte). */
async function probeSize(url, headers = {}, signal) {
    try {
        const head = await safeFetch(url, { method: 'HEAD', headers, signal, timeoutMs: 5000 });
        const len = Number.parseInt(head.headers.get('content-length'), 10);
        if (head.ok && len > 0) return len;
    } catch {
        // Algunos CDN bloquean HEAD
    }
    try {
        const res = await safeFetch(url, { headers: { ...headers, Range: 'bytes=0-0' }, signal, timeoutMs: 5000 });
        if (res.body) await res.body.cancel().catch(() => {});
        const range = res.headers.get('content-range');
        const m = range && range.match(/\/(\d+)$/);
        if (m) return Number(m[1]);
        const len = Number.parseInt(res.headers.get('content-length'), 10);
        if (res.status === 200 && len > 1) return len;
    } catch {
        // Sin tamaño
    }
    return null;
}

module.exports = { downloadToFile, probeSize };
