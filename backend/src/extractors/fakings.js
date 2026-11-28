'use strict';

const { appError } = require('../errors');
const { safeFetch } = require('../security/url');
const { probeSize } = require('../utils/download');
const { probeMedia } = require('../utils/mediaProbe');
const { dimensions, qualityLabel } = require('./formats');
const { thumbnailUrl } = require('./thumbnail');

const DIRECT_FORMAT_ID = 'fakings_direct';
const MAX_HTML_BYTES = 5 * 1024 * 1024;

/** Lee el HTML con un tope de tamaño para no cargar respuestas enormes en memoria. */
async function fetchHtml(url, signal) {
    const res = await safeFetch(url, { signal, headers: { Accept: 'text/html' } });
    if (!res.ok || !res.body) throw appError('UNAVAILABLE', 502, new Error(`HTTP ${res.status}`));
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_HTML_BYTES) {
            await reader.cancel().catch(() => {});
            break;
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
}

function decodeUrl(u) {
    return u
        .replace(/\\u0026/gi, '&')
        .replace(/&amp;/g, '&')
        .replace(/\\\//g, '/')
        .replace(/\\+$/, '');
}

function metaContent(html, property) {
    const re = new RegExp(`<meta[^>]+(?:property|name)=["']${property}["'][^>]*content=["']([^"']+)["']`, 'i');
    const alt = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']${property}["']`, 'i');
    const m = html.match(re) || html.match(alt);
    return m ? decodeUrl(m[1]) : null;
}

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

async function getInfo(url, { signal } = {}) {
    const { html, videoUrl } = await resolveDirectUrl(url, signal);
    const sample = await probeMedia(videoUrl, { signal });
    const { shortSide, width, height } = dimensions(sample);
    const filesize = sample.filesize || await probeSize(videoUrl, {}, signal);
    return {
        title: extractTitle(html, url),
        thumbnail: extractThumbnail(html, url),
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

module.exports = { getInfo, resolveDirectUrl, extractVideoUrl, extractTitle, extractThumbnail, DIRECT_FORMAT_ID };
