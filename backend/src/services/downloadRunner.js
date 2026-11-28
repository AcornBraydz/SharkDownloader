'use strict';

const path = require('path');
const config = require('../config');
const logger = require('../logger');
const { downloadToFile } = require('../utils/download');
const { ytdlp, tiktok, fakings, reddit } = require('../extractors');

const EXPIRED_STATUSES = new Set([401, 403, 404, 410]);

async function refreshDirectUrl(site, url, signal) {
    if (site === 'tiktok') {
        const direct = await tiktok.resolveDirectUrl(url);
        return direct ? direct.url : null;
    }
    if (site === 'fakings') {
        const { videoUrl } = await fakings.resolveDirectUrl(url, signal);
        return videoUrl;
    }
    return null;
}

/**
 * Ejecuta una descarga. Los formatos directos (TikTok, Fakings) se bajan del
 * CDN reutilizando la URL obtenida al analizar; si expiró, se pide una nueva
 * una sola vez. El resto usa yt-dlp.
 */
async function runDownload(job, { signal, onProgress }) {
    const { url, site, format } = job.payload;

    if (site === 'reddit' && format.direct) return reddit.download(job.id, format, { signal, onProgress });

    if (format.direct) {
        const dest = path.join(config.tempDir, `${job.id}.${format.ext || 'mp4'}`);
        try {
            return await downloadToFile(format.url, dest, { headers: format.headers, signal, onProgress });
        } catch (err) {
            if (!EXPIRED_STATUSES.has(err.upstreamStatus)) throw err;
            logger.info(`[Job ${job.id}] La URL directa expiró; se obtiene una nueva`);
            const fresh = await refreshDirectUrl(site, url, signal);
            if (!fresh) throw err;
            return downloadToFile(fresh, dest, { headers: format.headers, signal, onProgress });
        }
    }

    return ytdlp.download({ url, selector: format.selector, jobId: job.id, signal, onProgress });
}

module.exports = { runDownload };
