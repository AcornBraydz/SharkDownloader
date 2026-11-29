'use strict';

const { Downloader } = require('@tobyg74/tiktok-api-dl');
const config = require('../config');
const logger = require('../logger');
const { appError } = require('../errors');
const { probeSize } = require('../utils/download');
const { probeMedia } = require('../utils/mediaProbe');
const { qualityLabel, dimensions, hasVideo } = require('./formats');
const { thumbnailUrl } = require('./thumbnail');
const ytdlp = require('./ytdlp');

const DIRECT_FORMAT_ID = 'tiktok_direct';

function withTimeout(promise, ms, signal) {
    let timer;
    let onAbort;
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(appError('TIMEOUT', 504)), ms);
            onAbort = () => reject(signal.reason);
            signal?.addEventListener('abort', onAbort, { once: true });
        }),
    ]).finally(() => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
    });
}

/** Obtiene la URL directa sin marca de agua desde la librería de TikTok. */
async function resolveDirectUrl(url, signal) {
    signal?.throwIfAborted();
    const tk = await withTimeout(Downloader(url, { version: 'v2' }), config.infoTimeoutMs, signal);
    if (!tk || tk.status !== 'success' || !tk.result) return null;
    const r = tk.result;
    if (r.type === 'image') throw appError('NO_VIDEO', 422); // presentación de fotos
    const videoUrl = r.direct
        || (Array.isArray(r.video?.playAddr) ? r.video.playAddr[0] : null)
        || (typeof r.video === 'string' ? r.video : null);
    if (!videoUrl || !/^https?:\/\//.test(videoUrl)) return null;
    const thumbnail = [r.video?.originCover, r.video?.cover]
        .flatMap(urls => Array.isArray(urls) ? urls : []).map(url => thumbnailUrl(url)).find(Boolean);
    return { url: videoUrl, desc: r.desc, thumbnail };
}

async function getDirectFormat(direct, signal) {
    const sample = await probeMedia(direct.url, { signal });
    const { shortSide, width, height } = dimensions(sample);
    return {
        id: DIRECT_FORMAT_ID,
        selector: null,
        label: qualityLabel(shortSide),
        height: shortSide || null,
        resolution: width && height ? `${width}×${height}` : null,
        ext: 'mp4',
        filesize: sample.filesize || await probeSize(direct.url, {}, signal),
        filesizeApprox: false,
        note: 'Sin marca de agua',
        url: direct.url,
        headers: {},
        direct: true,
    };
}

async function getExtractedInfo(url, signal) {
    const raw = await ytdlp.getRawInfo(url, { signal });
    const sourceFormats = raw.formats?.length ? raw.formats : [raw];
    const playable = sourceFormats.filter(format => !/unplayable/i.test(format.format_note || '') && format.vcodec !== 'bytevc2')
        .map(format => ({ ...format, watermarked: /watermarked/i.test(format.format_note || '') }));
    if (!playable.some(hasVideo)) throw appError('NO_VIDEO', 422);
    return ytdlp.infoFromRaw({ ...raw, formats: playable }, { signal });
}

/** Publica la primera fuente disponible y completa la lista al terminar ambas. */
async function getInfo(url, { signal, onPartial } = {}) {
    let published = false;
    const publish = info => {
        if (info && onPartial && !published && !signal?.aborted) {
            published = true;
            onPartial(info);
        }
        return info;
    };
    const [tkRes, ytRes] = await Promise.allSettled([
        resolveDirectUrl(url, signal).then(async direct => {
            if (!direct) return null;
            const format = await getDirectFormat(direct, signal);
            return publish({
                title: direct.desc || 'Video de TikTok', thumbnail: direct.thumbnail || '', duration: 0,
                formats: [format], preview: { url: format.url, headers: format.headers },
            });
        }),
        getExtractedInfo(url, signal).then(publish),
    ]);
    signal?.throwIfAborted();

    const direct = tkRes.status === 'fulfilled' ? tkRes.value : null;
    const extracted = ytRes.status === 'fulfilled' ? ytRes.value : null;
    if (!extracted && !direct) {
        if (tkRes.reason?.code === 'NO_VIDEO') throw tkRes.reason;
        throw ytRes.reason || appError('EXTRACTION_FAILED', 502);
    }
    if (tkRes.status === 'rejected' && extracted && tkRes.reason?.code !== 'NO_VIDEO') {
        logger.warn('TikTok: la librería falló, se usa yt-dlp', tkRes.reason);
    }
    const fallback = direct?.formats[0];

    let formats = [...(extracted?.formats || [])];
    if (fallback?.height) {
        // Conserva el enlace directo para su resolución y las demás variantes de yt-dlp.
        formats = formats.filter(format => format.resolution
            ? format.resolution !== fallback.resolution
            : format.height !== fallback.height);
        const sameHeight = formats.filter(format => format.height === fallback.height);
        if (sameHeight.length) {
            for (const format of [...sameHeight, fallback]) {
                format.label = `${qualityLabel(format.height)} · ${format.resolution}`;
            }
        }
        formats.push(fallback);
    } else if (fallback && !formats.some(format => format.height && !format.note)) {
        formats = formats.filter(format => format.height);
        formats.push(fallback);
    }
    formats.sort((a, b) => (b.height || 0) - (a.height || 0));

    return {
        title: extracted?.title || direct?.title || 'Video de TikTok',
        thumbnail: extracted?.thumbnail || direct?.thumbnail || '',
        duration: extracted?.duration || 0,
        formats,
        preview: direct?.preview || extracted?.preview,
        incomplete: ytRes.status === 'rejected' && ytRes.reason?.code !== 'NO_VIDEO',
    };
}

module.exports = { getInfo, resolveDirectUrl, DIRECT_FORMAT_ID };
