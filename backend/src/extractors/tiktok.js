'use strict';

const { Downloader } = require('@tobyg74/tiktok-api-dl');
const config = require('../config');
const logger = require('../logger');
const { appError } = require('../errors');
const { probeSize } = require('../utils/download');
const { qualityLabel, UNKNOWN_QUALITY } = require('./formats');
const ytdlp = require('./ytdlp');

const DIRECT_FORMAT_ID = 'tiktok_direct';

function withTimeout(promise, ms) {
    let timer;
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(appError('TIMEOUT', 504)), ms);
        }),
    ]).finally(() => clearTimeout(timer));
}

/** Obtiene la URL directa sin marca de agua desde la librería de TikTok. */
async function resolveDirectUrl(url) {
    const tk = await withTimeout(Downloader(url, { version: 'v2' }), config.infoTimeoutMs);
    if (!tk || tk.status !== 'success' || !tk.result) return null;
    const r = tk.result;
    if (r.type === 'image') throw appError('NO_VIDEO', 422); // presentación de fotos
    const videoUrl = r.direct
        || (Array.isArray(r.video?.playAddr) ? r.video.playAddr[0] : null)
        || (typeof r.video === 'string' ? r.video : null);
    if (!videoUrl || !/^https?:\/\//.test(videoUrl)) return null;
    return { url: videoUrl, desc: r.desc, avatar: r.author?.avatar };
}

/**
 * TikTok: la librería da el video sin marca de agua y yt-dlp aporta título,
 * miniatura, duración y resolución. Ambas se piden en paralelo.
 */
async function getInfo(url, { signal } = {}) {
    const [tkRes, ytRes] = await Promise.allSettled([
        resolveDirectUrl(url),
        ytdlp.getRawInfo(url, { signal }),
    ]);

    if (tkRes.status === 'rejected' && tkRes.reason?.code === 'NO_VIDEO') throw tkRes.reason;
    const direct = tkRes.status === 'fulfilled' ? tkRes.value : null;
    const raw = ytRes.status === 'fulfilled' ? ytRes.value : null;

    if (!direct) {
        if (tkRes.status === 'rejected') logger.warn('TikTok: la librería falló, se usa yt-dlp', tkRes.reason);
        if (!raw) throw ytRes.reason || appError('EXTRACTION_FAILED', 502);
        // Sin URL directa: usar los formatos de yt-dlp (pueden llevar marca de agua)
        return ytdlp.infoFromRaw(raw);
    }

    const height = raw ? Math.min(Number(raw.width) || Infinity, Number(raw.height) || Infinity) : null;
    const label = Number.isFinite(height) ? qualityLabel(height) : UNKNOWN_QUALITY;
    const filesize = await probeSize(direct.url);

    return {
        title: raw?.title || direct.desc || 'Video de TikTok',
        thumbnail: raw?.thumbnail || direct.avatar || '',
        duration: Number(raw?.duration) || 0,
        formats: [{
            id: DIRECT_FORMAT_ID,
            selector: null,
            label,
            height: Number.isFinite(height) ? height : null,
            ext: 'mp4',
            filesize,
            filesizeApprox: false,
            note: 'Sin marca de agua',
            url: direct.url,
            headers: {},
            direct: true,
        }],
        preview: { url: direct.url, headers: {} },
    };
}

module.exports = { getInfo, resolveDirectUrl, DIRECT_FORMAT_ID };
