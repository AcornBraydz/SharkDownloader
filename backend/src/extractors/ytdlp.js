'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const ytDlp = require('yt-dlp-exec');
const ffmpegPath = require('ffmpeg-static');
const config = require('../config');
const logger = require('../logger');
const { appError, fromYtDlpError } = require('../errors');
const { track, killTree } = require('../utils/process');
const { filesForJob } = require('../utils/files');
const { probeSize } = require('../utils/download');
const { probeMedia } = require('../utils/mediaProbe');
const { buildFormats, dimensions, hasVideo, isDirectHttp, pickPreviewFormat } = require('./formats');
const { thumbnailUrl } = require('./thumbnail');

const BINARY_PATH = require('yt-dlp-exec/src/constants').YOUTUBE_DL_PATH;

/**
 * Opciones comunes:
 *  - ignoreConfig: no carga archivos de configuración del sistema/usuario.
 *  - useExtractors "default,-generic": sin extractor genérico, yt-dlp solo
 *    descarga de sitios que conoce (evita que se use para leer URLs internas).
 *  - Sin noCheckCertificate: la verificación TLS queda activa.
 */
const BASE_FLAGS = {
    ignoreConfig: true,
    noWarnings: true,
    noPlaylist: true,
    useExtractors: 'default,-generic',
};

const EXEC_OPTIONS = { windowsHide: true };

/** Ejecuta yt-dlp con un tiempo máximo y matando todo el árbol de procesos. */
function runWithTimeout(child, timeoutMs, signal) {
    track(child);
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        killTree(child);
    }, timeoutMs);
    const onAbort = () => killTree(child);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    return child
        .catch(err => {
            if (timedOut) err.timedOut = true;
            if (signal && signal.aborted) err.isCanceled = true;
            throw err;
        })
        .finally(() => {
            clearTimeout(timer);
            if (signal) signal.removeEventListener('abort', onAbort);
        });
}

async function getRawInfo(url, { signal } = {}) {
    const child = ytDlp.exec(url, { ...BASE_FLAGS, dumpSingleJson: true }, EXEC_OPTIONS);
    try {
        const { stdout } = await runWithTimeout(child, config.infoTimeoutMs, signal);
        return JSON.parse(stdout);
    } catch (err) {
        throw fromYtDlpError(err);
    }
}

async function getInfo(url, opts) {
    return infoFromRaw(await getRawInfo(url, opts), opts);
}

async function infoFromRaw(raw, { signal } = {}) {
    let sourceFormats = raw.formats?.length ? raw.formats : [raw];
    if (raw.extractor_key === 'XHamster') {
        // El reproductor también anuncia MP4 por altura sin indicar su ancho.
        const knownQualities = new Set(sourceFormats.filter(format => dimensions(format).width && hasVideo(format))
            .map(format => dimensions(format).shortSide));
        sourceFormats = sourceFormats.filter(format => !isDirectHttp(format) || dimensions(format).width ||
            !knownQualities.has(dimensions(format).shortSide));
    }
    // Algunos manifiestos de Dailymotion anuncian una altura distinta de la del flujo de video.
    const verifyHlsDimensions = raw.extractor_key === 'Dailymotion';
    const formatsToMeasure = sourceFormats.filter(format => {
        if (!format.url || !hasVideo(format)) return false;
        const hls = /^m3u8(?:_native)?$/.test(format.protocol || '');
        const { width, shortSide } = dimensions(format);
        const verifyDirectWidth = raw.extractor_key === 'PornHub' && !width && isDirectHttp(format);
        return (hls && verifyHlsDimensions) || verifyDirectWidth || (!shortSide && (hls || isDirectHttp(format)));
    });
    const probeLimit = raw.extractor_key === 'PornHub' ? 4 : 3;
    const measured = await Promise.all(formatsToMeasure.slice(0, probeLimit).map(async format => {
        const hls = !isDirectHttp(format);
        const { filesize, ...size } = await probeMedia(format.url, { headers: format.http_headers, signal, hls });
        return [format, {
            ...format,
            ...size,
            ...(filesize && !format.filesize && !format.filesize_approx
                ? { [hls ? 'filesize_approx' : 'filesize']: filesize }
                : {}),
        }];
    }));
    const updates = new Map(measured);
    const formats = buildFormats({ ...raw, formats: sourceFormats.map(format => updates.get(format) || format) });
    if (!formats.length) throw appError('NO_VIDEO', 422);
    await fillMissingSizes(formats, signal);
    return {
        title: raw.title || 'Video',
        thumbnail: pickThumbnail(raw),
        duration: Number(raw.duration) || 0,
        formats,
        preview: pickPreviewFormat(raw),
    };
}

/**
 * Para formatos sin tamaño (p. ej. Instagram) consulta el tamaño real al CDN,
 * en paralelo y con timeout corto. Los formatos que se fusionan con audio no
 * se consultan: el tamaño del video solo sería engañoso.
 */
async function fillMissingSizes(formats, signal) {
    await Promise.all(formats
        .filter(f => !f.filesize && f.url && f.hasAudio)
        .map(async f => {
            const size = await probeSize(f.url, f.headers, signal);
            if (size) {
                f.filesize = size;
                f.filesizeApprox = false;
            }
        }));
}

function pickThumbnail(raw) {
    const primary = thumbnailUrl(raw.thumbnail);
    if (primary) return primary;
    const thumbnail = Array.isArray(raw.thumbnails) && raw.thumbnails.findLast(item =>
        !/storyboard/i.test(item?.id || '') && thumbnailUrl(item?.url));
    if (thumbnail) return thumbnailUrl(thumbnail.url);
    if ((raw.extractor_key === 'KickVOD' || raw.extractor === 'kick:vod') &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(raw.id)) {
        return `https://web.kick.com/api/v1/videos/${raw.id}/thumbnail.jpeg`;
    }
    return twitchThumbnailFallback(raw);
}

/**
 * Algunos VODs de Twitch llegan sin miniatura. Se reconstruye a partir de la
 * URL del manifiesto (mismo método que usaba la versión anterior).
 */
function twitchThumbnailFallback(raw) {
    if (!/^twitch/i.test(raw.extractor_key || raw.extractor || '')) return '';
    const formats = Array.isArray(raw.formats) ? raw.formats : [];
    const manifestUrl = raw.url || (formats.length ? formats[formats.length - 1].url : '') || '';
    const m = manifestUrl.match(/^https:\/\/([a-z0-9_-]+)\.(?:cloudfront\.net|jtvnw\.net)\/([^/]+)\//i);
    return m ? `https://static-cdn.jtvnw.net/cf_vods/${m[1]}/${m[2]}/thumb/thumb0-640x360.jpg` : '';
}

/**
 * Descarga con yt-dlp a `<tempDir>/<jobId>.<ext>` y devuelve la ruta final.
 */
async function download(options) {
    const { url, jobId, signal } = options;
    const deadline = Date.now() + config.jobTimeoutMs;
    try {
        try {
            return await downloadAttempt(options, {}, config.jobTimeoutMs);
        } catch (err) {
            const { hostname, pathname } = new URL(url);
            const twitchVod = /(?:^|\.)twitch\.tv$/i.test(hostname) && /^\/videos\/\d+\/?$/.test(pathname);
            if (signal?.aborted || err.timedOut || !twitchVod ||
                !/Initialization fragment found after media fragments/i.test(err.stderr || '')) throw err;

            // El lector HLS nativo no admite un segundo fragmento de inicialización.
            // FFmpeg debe empezar de cero y conserva el límite de tamaño de la descarga.
            await Promise.all(filesForJob(config.tempDir, jobId).map(file => fs.promises.rm(file, { force: true })));
            if (signal?.aborted) throw appError('CANCELED', 499);
            const remaining = deadline - Date.now();
            if (remaining <= 0) throw appError('TIMEOUT', 504);
            return await downloadAttempt(options, {
                downloader: 'm3u8:ffmpeg',
                downloaderArgs: [
                    'ffmpeg_i:-protocol_whitelist https,tls,tcp,crypto',
                    `ffmpeg_o:-fs ${config.maxFileSizeBytes + 1}`,
                ],
            }, remaining);
        }
    } catch (err) {
        const text = `${err.stderr || ''} ${err.message || ''}`;
        if (!signal?.aborted && !err.isCanceled && !err.timedOut && text.includes('WinError 32')) {
            const rescued = await rescueLockedMerge(jobId);
            if (rescued) return validateFileSize(rescued);
        }
        throw fromYtDlpError(err, 'DOWNLOAD_FAILED');
    }
}

async function downloadAttempt({ url, selector, jobId, signal, onProgress }, flags, timeoutMs) {
    const outputTemplate = path.join(config.tempDir, `${jobId}.%(ext)s`);
    const isMerging = selector.includes('+');

    const child = ytDlp.exec(url, {
        ...BASE_FLAGS,
        ...flags,
        format: selector,
        output: outputTemplate,
        ffmpegLocation: ffmpegPath,
        mergeOutputFormat: 'mp4',
        concurrentFragments: 4,
        abortOnUnavailableFragments: true,
        maxFilesize: String(config.maxFileSizeBytes),
        newline: true,
        noMtime: true,
    }, EXEC_OPTIONS);

    let downloadIndex = 0;
    let tooLarge = false;
    let buffer = '';
    child.stdout.on('data', chunk => {
        buffer += chunk.toString();
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop();
        for (const line of lines) {
            if (line.includes('Destination:')) downloadIndex++;
            if (/File is larger than max-filesize/i.test(line)) tooLarge = true;
            const m = line.match(/\[download\]\s+([\d.]+)%/);
            if (m) {
                const raw = Math.min(100, parseFloat(m[1]));
                let progress = raw;
                if (isMerging) progress = downloadIndex <= 1 ? raw * 0.85 : 85 + raw * 0.15;
                onProgress({ status: 'downloading', progress, progressKnown: true });
            }
            if (line.startsWith('[Merger]') || line.startsWith('[VideoConvertor]') || line.startsWith('[FixupM3u8]')) {
                onProgress({ status: 'merging', progress: 100, progressKnown: true });
            }
        }
    });

    await runWithTimeout(child, timeoutMs, signal);

    if (tooLarge) throw appError('TOO_LARGE', 413);

    const finalFile = findFinalFile(jobId);
    if (!finalFile) throw appError('DOWNLOAD_FAILED', 500, new Error('yt-dlp terminó pero no se encontró el archivo'));
    return validateFileSize(finalFile);
}

function validateFileSize(file) {
    if (fs.statSync(file).size > config.maxFileSizeBytes) throw appError('TOO_LARGE', 413);
    return file;
}

const PARTIAL_FILE = /\.(part|ytdl|temp\.\w+|part-Frag\d+)$|\.f\d+[\w-]*\.\w+$/i;

function findFinalFile(jobId) {
    const files = filesForJob(config.tempDir, jobId).filter(f => !PARTIAL_FILE.test(path.basename(f)));
    if (!files.length) return null;
    return files
        .map(f => ({ f, size: safeSize(f) }))
        .sort((a, b) => b.size - a.size)[0].f;
}

function safeSize(file) {
    try {
        return fs.statSync(file).size;
    } catch {
        return 0;
    }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * En Windows el antivirus a veces bloquea el archivo justo cuando yt-dlp
 * renombra el resultado de la fusión (WinError 32). ffmpeg ya terminó, así que
 * se reintenta el renombrado y se valida el archivo antes de entregarlo.
 */
async function rescueLockedMerge(jobId) {
    const tempMerged = path.join(config.tempDir, `${jobId}.temp.mp4`);
    const finalPath = path.join(config.tempDir, `${jobId}.mp4`);
    if (!fs.existsSync(tempMerged)) return null;

    logger.warn(`[Job ${jobId}] WinError 32: reintentando renombrar el archivo fusionado`);
    for (let attempt = 0; attempt < 5; attempt++) {
        await sleep(1000 * (attempt + 1));
        try {
            fs.renameSync(tempMerged, finalPath);
            break;
        } catch {
            // Sigue bloqueado; reintentar
        }
    }
    if (!fs.existsSync(finalPath)) return null;
    const valid = await isValidMedia(finalPath);
    if (!valid) {
        logger.warn(`[Job ${jobId}] El archivo rescatado está dañado; se descarta`);
        return null;
    }
    return finalPath;
}

/** Comprueba que ffmpeg puede leer el contenedor completo sin errores. */
function isValidMedia(file) {
    return new Promise(resolve => {
        execFile(ffmpegPath, ['-v', 'error', '-i', file, '-map', '0', '-c', 'copy', '-f', 'null', '-'],
            { windowsHide: true, timeout: 120000 },
            (err, _stdout, stderr) => resolve(!err && !String(stderr).trim()));
    });
}

/** Versión instalada de yt-dlp (formato AAAA.MM.DD). */
function getVersion() {
    return new Promise(resolve => {
        track(execFile(BINARY_PATH, ['--version'], { windowsHide: true, timeout: 15000 }, (err, stdout) => {
            resolve(err ? null : String(stdout).trim());
        }));
    });
}

module.exports = { getInfo, getRawInfo, infoFromRaw, pickThumbnail, download, getVersion, isValidMedia, BINARY_PATH, BASE_FLAGS };
