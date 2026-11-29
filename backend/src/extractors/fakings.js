'use strict';

const { appError, AppError } = require('../errors');
const { safeFetch } = require('../security/url');
const { probeSize } = require('../utils/download');
const { probeMedia } = require('../utils/mediaProbe');
const { dimensions, qualityLabel } = require('./formats');
const { thumbnailUrl } = require('./thumbnail');
const { fetchHtml, decodeUrl, metaContent } = require('./page');
const ytdlp = require('./ytdlp');

const DIRECT_FORMAT_ID = 'fakings_direct';
const BUNNY_LIBRARY = '591420';

const NOT_MAIN_VIDEO = /trailer|teaser|preview|promo|thumb/i;

/**
 * Elige el video principal: primero og:video, luego <video>/<source>, y por
 * último cualquier .mp4 del HTML que no parezca un tráiler.
 */
function extractVideoUrl(html) {
    const candidates = [];
    const og = metaContent(html, 'og:video(?::secure_url|:url)?');
    if (og) candidates.push(og);
    for (const m of html.matchAll(/<(?:video|source)[^>]+src=["']([^"']+\.mp4[^"']*)["']/gi)) candidates.push(decodeUrl(m[1]));
    for (const m of html.matchAll(/https?:\/\/[^\s"'<>]+?\.mp4[^\s"'<>]*/gi)) candidates.push(decodeUrl(m[0]));

    const valid = candidates.filter(u => /^https:\/\//.test(u));
    return valid.find(u => !NOT_MAIN_VIDEO.test(u)) || valid[0] || null;
}

function extractTitle(html, url) {
    const og = metaContent(html, 'og:title');
    if (og) return og;
    const t = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    if (t) return t[1].trim();
    const slug = new URL(url).pathname.match(/\/video\/([^/]+)\/?$/);
    return slug ? decodeURIComponent(slug[1]).replace(/-/g, ' ') : 'Video';
}

function extractThumbnail(html, pageUrl) {
    const og = metaContent(html, 'og:image(?::secure_url|:url)?');
    const poster = html.match(/<video\b[^>]*\s+poster\s*=\s*["']([^"']+)["']/i)?.[1];
    const m = html.match(/https:\/\/[^\s"'<>]+\/videos\/portada_[^\s"'<>]+\.jpg/i);
    return thumbnailUrl(og, pageUrl) || thumbnailUrl(poster && decodeUrl(poster), pageUrl) || thumbnailUrl(m?.[0]);
}

async function resolveDirectUrl(url, signal) {
    const html = await fetchHtml(url, signal);
    const videoUrl = extractVideoUrl(html);
    if (!videoUrl) throw appError('NO_VIDEO', 422);
    return { html, videoUrl };
}

/** Lee los datos del reproductor de esta ficha en el contenido de Next.js. */
function extractPlayer(html, url) {
    const slug = new URL(url).pathname.match(/\/video\/([^/]+)\/?$/)?.[1];
    if (!slug) return null;
    const serialized = html.replace(/\\"/g, '"');
    for (const match of serialized.matchAll(/\{[^{}]*"videoSlug"\s*:\s*"[^"\\]+"[^{}]*\}/g)) {
        let player;
        try { player = JSON.parse(match[0]); } catch { continue; }
        if (player.videoSlug !== slug || player.product !== 'fakings' || !player.videoUrl) continue;
        if (player.videoType === 'premium') return { premium: true };
        if (player.videoType === 'tube' && Number.isSafeInteger(player.videoId) && player.videoId > 0 &&
            /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(player.bunnyId || '')) {
            return { id: player.videoId, bunnyId: player.bunnyId };
        }
    }
    return null;
}

async function withPublicPlayer(player, pageUrl, signal, action) {
    const response = await safeFetch(`https://tv.fakings.com/api/videos/${player.id}/bunny-token`, {
        signal, headers: { Accept: 'application/json', Referer: pageUrl },
    });
    if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        if (response.status === 401 || response.status === 403) {
            throw new AppError('LOGIN_REQUIRED', 'Fakings requiere acceso para reproducir este video.', 422);
        }
        if (response.status === 429) throw appError('UPSTREAM_RATE_LIMIT', 503);
        throw appError('UPSTREAM_UNAVAILABLE', 502);
    }
    const { token, expires } = await response.json().catch(() => ({}));
    if (typeof token !== 'string' || !/^[a-z\d_-]{16,256}$/i.test(token) ||
        !Number.isSafeInteger(expires) || expires <= Date.now() / 1000) {
        throw appError('UPSTREAM_UNAVAILABLE', 502);
    }
    const embed = new URL(`https://iframe.mediadelivery.net/embed/${BUNNY_LIBRARY}/${player.bunnyId}`);
    embed.search = new URLSearchParams({ token, expires }).toString();
    try {
        return await action(embed.href);
    } catch (err) {
        // yt-dlp puede incluir la URL firmada en el mensaje del comando.
        if (err instanceof AppError) throw new AppError(err.code, err.message, err.status);
        throw err;
    }
}

async function getInfo(url, { signal } = {}) {
    const html = await fetchHtml(url, signal);
    const title = extractTitle(html, url);
    const thumbnail = extractThumbnail(html, url);
    const player = extractPlayer(html, url);
    if (player?.premium) throw new AppError('LOGIN_REQUIRED', 'Fakings requiere una suscripción para este video.', 422);
    if (player) {
        const raw = await withPublicPlayer(player, url, signal, embed => ytdlp.getRawInfo(embed, { signal }));
        const streams = raw.formats?.filter(format => /^m3u8(?:_native)?$/.test(format.protocol));
        if (!streams?.length) throw appError('NO_VIDEO', 422);
        const info = await ytdlp.infoFromRaw({ ...raw, formats: streams }, { signal });
        return {
            ...info, title, thumbnail: thumbnail || info.thumbnail,
            formats: info.formats.map(format => ({ ...format, player })),
        };
    }

    const videoUrl = extractVideoUrl(html);
    if (!videoUrl) throw appError('NO_VIDEO', 422);
    const sample = await probeMedia(videoUrl, { signal });
    const { shortSide, width, height } = dimensions(sample);
    const filesize = sample.filesize || await probeSize(videoUrl, {}, signal);
    return {
        title,
        thumbnail,
        duration: 0,
        formats: [{
            id: DIRECT_FORMAT_ID,
            selector: null,
            label: qualityLabel(shortSide),
            height: shortSide || null,
            resolution: width && height ? `${width}×${height}` : null,
            ext: 'mp4',
            filesize,
            filesizeApprox: false,
            note: 'Extracción directa',
            url: videoUrl,
            headers: {},
            direct: true,
        }],
        preview: { url: videoUrl, headers: {} },
    };
}

function download(jobId, url, format, { signal, onProgress }) {
    return withPublicPlayer(format.player, url, signal, embed => ytdlp.download({
        url: embed, selector: format.selector, jobId, signal, onProgress,
    }));
}

module.exports = { getInfo, download, resolveDirectUrl, extractPlayer, extractVideoUrl, extractTitle, extractThumbnail, DIRECT_FORMAT_ID };
