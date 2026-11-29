'use strict';

/**
 * Convierte la lista de formatos de yt-dlp en las opciones que ve el usuario.
 *
 * Reglas:
 *  - La calidad sale de las dimensiones del formato. Si no se conocen, se
 *    muestra "Resolución desconocida".
 *  - En videos verticales (1080x1920) la calidad es el lado corto: 1080p.
 *  - Por cada calidad se elige el formato más compatible (H.264 primero) y,
 *    a igual codec, el de mayor bitrate.
 *  - Los tamaños estimados se marcan como aproximados.
 */

const QUALITY_LADDER = [
    [4320, '8K (4320p)'],
    [2160, '4K (2160p)'],
    [1440, '2K (1440p)'],
    [1080, 'Full HD (1080p)'],
    [720, 'HD (720p)'],
    [480, 'SD (480p)'],
    [360, '360p'],
    [240, '240p'],
    [144, '144p'],
];

const UNKNOWN_QUALITY = 'Resolución desconocida';

function qualityLabel(shortSide) {
    if (!shortSide || !Number.isFinite(shortSide) || shortSide <= 0) return UNKNOWN_QUALITY;
    return QUALITY_LADDER.find(([standard]) => shortSide === standard)?.[1] || `${shortSide}p`;
}

function positivePixels(value) {
    const pixels = Number(value);
    return Number.isSafeInteger(pixels) && pixels > 0 ? pixels : 0;
}

function dimensions(f) {
    let width = positivePixels(f.width);
    let height = positivePixels(f.height);
    if ((!width || !height) && typeof f.resolution === 'string') {
        const value = f.resolution.trim();
        const m = value.match(/^(\d{2,5})\s*[x×]\s*(\d{2,5})$/i);
        if (m) {
            width = width || Number(m[1]);
            height = height || Number(m[2]);
        } else if (!width) {
            height = height || positivePixels(value.match(/^(\d{2,5})p$/i)?.[1]);
        }
    }
    const shortSide = width && height ? Math.min(width, height) : height || 0;
    return { width, height, shortSide };
}

function hasVideo(f) {
    if (f.vcodec === 'none') return false;
    if (f.ext === 'mhtml' || f.protocol === 'mhtml') return false;
    if (/storyboard/i.test(f.format_note || '')) return false;
    if (f.vcodec) return true;
    // vcodec desconocido: aceptarlo solo si parece video
    return Boolean(dimensions(f).shortSide || ['mp4', 'webm', 'mov', 'mkv', 'flv'].includes(f.ext));
}

function isAudioOnly(f) {
    return f.vcodec === 'none' && f.acodec !== 'none' && f.ext !== 'mhtml' && f.protocol !== 'mhtml';
}

function codecScore(vcodec = '') {
    const c = vcodec.toLowerCase();
    if (c.startsWith('avc') || c.startsWith('h264')) return 3;
    if (!c) return 2;
    if (c.startsWith('vp9') || c.startsWith('vp09') || c.startsWith('hev') || c.startsWith('hvc') || c.startsWith('h265')) return 2;
    if (c.startsWith('av01')) return 1;
    return 2;
}

/** Tamaño en bytes y si es estimado. */
function sizeOf(f, duration, { videoOnly = false } = {}) {
    if (f.filesize) return { bytes: f.filesize, approx: false };
    if (f.filesize_approx) return { bytes: f.filesize_approx, approx: true };
    const kbps = videoOnly ? (f.vbr || f.tbr) : (f.tbr || ((f.vbr || 0) + (f.abr || 0)) || f.abr);
    if (kbps && duration) return { bytes: Math.round((kbps * 1000 / 8) * duration), approx: true };
    return { bytes: null, approx: true };
}

function bestAudioOf(list) {
    const audios = list.filter(isAudioOnly);
    if (!audios.length) return null;
    const isDrc = f => /drc/i.test(`${f.format_id} ${f.format_note || ''}`);
    return audios.sort((a, b) => {
        const m4a = (b.ext === 'm4a') - (a.ext === 'm4a');
        if (m4a) return m4a;
        const drc = isDrc(a) - isDrc(b); // audio sin compresión de rango dinámico primero
        if (drc) return drc;
        return (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0);
    })[0];
}

function isDirectHttp(f) {
    return Boolean(f.url) && /^https?$/.test(f.protocol || 'https') && /^https?:\/\//.test(f.url);
}

/**
 * @returns {Array<{id, selector, label, height, ext, filesize, filesizeApprox, hasAudio, url, headers}>}
 */
function buildFormats(info) {
    const duration = Number(info.duration) || 0;
    const list = Array.isArray(info.formats) && info.formats.length ? info.formats : [info];

    const audio = bestAudioOf(list);
    const audioBytes = audio ? sizeOf(audio, duration).bytes : null;

    const candidates = list.filter(hasVideo).map(f => {
        const { width, height, shortSide } = dimensions(f);
        // Solo se une con audio si existe una pista de audio separada. Algunos
        // sitios (Instagram) marcan acodec "none" en archivos que sí traen audio
        // y no ofrecen audio aparte; pedir "+bestaudio" ahí hace fallar la descarga.
        const needsMerge = f.acodec === 'none' && Boolean(audio);
        const video = sizeOf(f, duration, { videoOnly: needsMerge });
        // La fusión cambia el tamaño del contenedor aunque ambas pistas tengan tamaño exacto.
        const filesize = needsMerge
            ? (video.bytes !== null && audioBytes !== null ? video.bytes + audioBytes : null)
            : video.bytes;
        const filesizeApprox = needsMerge || video.approx;
        return {
            id: String(f.format_id ?? 'best'),
            // El último "/id" es un respaldo: si no hay audio que unir, baja el video tal cual
            selector: needsMerge
                ? `${f.format_id}+bestaudio[ext=m4a]/${f.format_id}+bestaudio/${f.format_id}`
                : String(f.format_id ?? 'best'),
            label: qualityLabel(shortSide),
            height: shortSide || null,
            resolution: width && height ? `${width}×${height}` : null,
            ext: needsMerge ? 'mp4' : (f.ext || 'mp4'),
            filesize,
            filesizeApprox,
            hasAudio: !needsMerge,
            codec: codecScore(f.vcodec),
            // HTTP directo descarga más rápido que HLS y suele traer tamaño exacto
            direct: /^https?$/.test(f.protocol || 'https') ? 1 : 0,
            bitrate: f.tbr || f.vbr || 0,
            ...(f.watermarked && { note: 'Con marca de agua' }),
            url: isDirectHttp(f) ? f.url : null,
            headers: f.http_headers || {},
        };
    });

    // Mejor formato por dimensiones: sin marca de agua conocida, códec
    // compatible, HTTP directo y luego mayor bitrate.
    const better = (a, b) =>
        Boolean(a.note) !== Boolean(b.note) ? !a.note
            : a.codec !== b.codec ? a.codec > b.codec
            : a.direct !== b.direct ? a.direct > b.direct
                : a.bitrate > b.bitrate;
    const byResolution = new Map();
    for (const c of candidates) {
        const key = c.resolution || c.label;
        const current = byResolution.get(key);
        if (!current || better(c, current)) byResolution.set(key, c);
    }

    const distinct = [...byResolution.values()];
    const labelCount = new Map();
    for (const { label } of distinct) labelCount.set(label, (labelCount.get(label) || 0) + 1);
    return distinct
        .sort((a, b) => (b.height || 0) - (a.height || 0))
        .map(({ codec, direct, bitrate, ...rest }) => {
            if (rest.resolution && labelCount.get(rest.label) > 1) rest.label += ` · ${rest.resolution}`;
            return rest;
        });
}

/**
 * Formato para la vista previa: un MP4 con audio y video en un solo archivo,
 * servido por HTTP directo (no HLS/DASH), lo más cerca posible de 480p.
 */
function pickPreviewFormat(info) {
    const list = Array.isArray(info.formats) && info.formats.length ? info.formats : [info];
    // Sin audio separado, un acodec "none" no es fiable (ver buildFormats)
    const separateAudio = list.some(isAudioOnly);
    const progressive = list.filter(f =>
        hasVideo(f) &&
        (f.acodec !== 'none' || !separateAudio) &&
        (f.ext === 'mp4' || !f.ext) &&
        isDirectHttp(f)
    );
    if (!progressive.length) return null;
    const score = f => Math.abs((dimensions(f).shortSide || 480) - 480);
    const best = progressive.sort((a, b) => score(a) - score(b))[0];
    return { url: best.url, headers: best.http_headers || {} };
}

/** Formato público (sin URLs internas) para enviar al navegador. */
function toPublicFormat(f) {
    return {
        id: f.id,
        label: f.label,
        height: f.height,
        resolution: f.resolution || null,
        ext: f.ext,
        filesize: f.filesize,
        filesizeApprox: f.filesizeApprox,
        note: f.note || null,
    };
}

module.exports = { UNKNOWN_QUALITY, qualityLabel, dimensions, hasVideo, isDirectHttp, buildFormats, pickPreviewFormat, toPublicFormat };
