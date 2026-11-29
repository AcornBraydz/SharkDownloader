'use strict';

const path = require('path');
const fs = require('node:fs/promises');
const config = require('../config');
const logger = require('../logger');
const { downloadToFile } = require('../utils/download');
const { probeLocalVideo } = require('../utils/mediaProbe');
const { filesForJob } = require('../utils/files');
const { dimensions } = require('../extractors/formats');
const { extractorFor, ytdlp, tiktok, fakings, reddit } = require('../extractors');

const EXPIRED_STATUSES = new Set([401, 403, 404, 410]);
const RETRYABLE_CODES = new Set(['UPSTREAM_UNAVAILABLE', 'TIMEOUT', 'FORMAT_UNAVAILABLE']);

async function refreshDirectUrl(site, url, format, signal) {
    if (site === 'tiktok') {
        const direct = await tiktok.resolveDirectUrl(url, signal);
        return direct ? direct.url : null;
    }
    if (site === 'fakings') {
        const { videoUrl } = await fakings.resolveDirectUrl(url, signal);
        return videoUrl;
    }
    if (site === 'erome') return extractorFor(site).refreshMedia(url, format, signal);
    if (site === 'superporn' || site === 'videospornogratisx') {
        const info = await extractorFor(site).getInfo(url, { signal });
        const match = info.formats.find(candidate => format.resolution
            ? candidate.resolution === format.resolution
            : candidate.id === format.id && candidate.height === format.height);
        return match?.url || null;
    }
    return null;
}

function downloadAttempt(job, format, { signal, onProgress }) {
    const { url, site } = job.payload;

    if (site === 'reddit' && format.direct) return reddit.download(job.id, format, { signal, onProgress });
    if (site === 'fakings' && format.player) return fakings.download(job.id, url, format, { signal, onProgress });

    if (format.direct) {
        const dest = path.join(config.tempDir, `${job.id}.${format.ext || 'mp4'}`);
        return downloadToFile(format.url, dest, { headers: format.headers, signal, onProgress });
    }

    return ytdlp.download({ url, selector: format.selector, jobId: job.id, signal, onProgress });
}

async function runDownload(job, { signal, onProgress }) {
    const { url, site, format } = job.payload;
    try {
        return await downloadAttempt(job, format, { signal, onProgress });
    } catch (err) {
        const expired = EXPIRED_STATUSES.has(err.upstreamStatus);
        const transportError = (err.code === 'UNAVAILABLE' && err.status === 502) ||
            /terminated|socket hang up|ECONNRESET|ETIMEDOUT|UND_ERR_SOCKET/i.test(err.cause?.message || '');
        const serverError = err.upstreamStatus >= 500 && err.upstreamStatus < 600;
        if (signal?.aborted || !(expired || transportError || serverError || RETRYABLE_CODES.has(err.code))) throw err;

        logger.info(`[Job ${job.id}] Reintentando la descarga en el mismo formato`);
        onProgress({ status: 'retrying', progress: 0, progressKnown: false });
        await Promise.all(filesForJob(config.tempDir, job.id).map(file => fs.rm(file, { force: true })));
        const fresh = expired && format.direct ? await refreshDirectUrl(site, url, format, signal) : null;
        signal?.throwIfAborted();
        return downloadAttempt(job, fresh ? { ...format, url: fresh } : format, { signal, onProgress });
    }
}

async function verifyDownload(filePath, format, signal) {
    const { width, height, shortSide } = dimensions(await probeLocalVideo(filePath, signal));
    const expected = format.resolution || `${format.height}p`;
    if (!shortSide) return { expected, actual: null };
    const actual = `${width}×${height}`;
    const expectedDimensions = dimensions({ resolution: format.resolution });
    const matches = expectedDimensions.width && expectedDimensions.height
        ? width === expectedDimensions.width && height === expectedDimensions.height
        : shortSide === format.height;
    return matches ? null : { expected, actual };
}

module.exports = { runDownload, verifyDownload };
