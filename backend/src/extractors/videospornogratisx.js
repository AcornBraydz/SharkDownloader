'use strict';

const { appError } = require('../errors');
const { probeMedia } = require('../utils/mediaProbe');
const { probeSize } = require('../utils/download');
const { buildFormats } = require('./formats');
const { fetchHtml, attribute, decodeUrl, metaContent } = require('./page');
const { thumbnailUrl } = require('./thumbnail');

function siteUrl(value, base) {
    if (!value) return null;
    let url;
    try { url = new URL(value, base); } catch { return null; }
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !/^(?:www\.)?videospornogratisx\.net$/.test(url.hostname)) return null;
    return url;
}

function extractEmbed(html, pageUrl) {
    for (const frame of html.match(/<iframe\b[^>]*>/gi) || []) {
        const embed = siteUrl(attribute(frame, 'data-src') || attribute(frame, 'src'), pageUrl);
        if (embed && /^\/embed\/\d+\/?$/.test(embed.pathname)) return embed.href;
    }
    return null;
}

function extractSources(html, playerUrl) {
    const urls = new Set();
    for (const entry of html.matchAll(/\bvideo_(?:alt_)?url\d*\s*:\s*(['"])(.*?)\1/gi)) {
        const source = siteUrl(decodeUrl(entry[2]), playerUrl);
        if (source?.pathname.startsWith('/get_file/')) urls.add(source.href);
    }
    return [...urls].slice(0, 8);
}

async function getInfo(url, { signal } = {}) {
    const page = siteUrl(url);
    if (!page) throw appError('INVALID_URL', 400);
    const html = await fetchHtml(page.href, signal);
    const embedUrl = /^\/embed\/\d+\/?$/.test(page.pathname) ? page.href : extractEmbed(html, page.href);
    if (!embedUrl) throw appError('NO_VIDEO', 422);

    const player = embedUrl === page.href ? html : await fetchHtml(embedUrl, signal);
    const sources = extractSources(player, embedUrl);
    if (!sources.length) throw appError('NO_VIDEO', 422);

    const headers = { Referer: embedUrl };
    const measured = await Promise.all(sources.map(async (mediaUrl, index) => {
        const sample = await probeMedia(mediaUrl, { headers, signal });
        if (!sample.width || !sample.height) return null;
        const filesize = sample.filesize || await probeSize(mediaUrl, headers, signal);
        return { ...sample, filesize, format_id: `vpgx_${index}`, url: mediaUrl, ext: 'mp4', http_headers: headers };
    }));
    signal?.throwIfAborted();
    const available = measured.filter(Boolean);
    if (!available.length) throw appError('UPSTREAM_UNAVAILABLE', 502);
    const formats = buildFormats({ formats: available }).map(format => ({ ...format, direct: true, selector: null }));
    return {
        title: metaContent(html, 'og:title') || metaContent(player, 'og:title') || 'Video',
        thumbnail: thumbnailUrl(metaContent(html, 'og:image') || metaContent(player, 'og:image'), page.href),
        duration: Number(metaContent(html, 'video:duration')) || 0,
        formats,
        preview: { url: formats.at(-1).url, headers },
    };
}

module.exports = { getInfo, extractEmbed, extractSources };
