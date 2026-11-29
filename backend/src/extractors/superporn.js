'use strict';

const { appError } = require('../errors');
const { probeSize } = require('../utils/download');
const { probeMedia } = require('../utils/mediaProbe');
const { buildFormats } = require('./formats');
const { fetchHtml, metaContent, attribute } = require('./page');
const { thumbnailUrl } = require('./thumbnail');

function extractPlayer(html, pageUrl) {
    const player = [...html.matchAll(/<video\b([^>]*)>([\s\S]*?)<\/video>/gi)]
        .find(match => attribute(match[1], 'id') === 'superporn_player');
    if (!player) return null;

    const [, attributes, sources] = player;
    const urls = new Set();
    for (const tag of [attributes, ...(sources.match(/<source\b[^>]*>/gi) || [])]) {
        const source = attribute(tag, 'src');
        if (!source) continue;
        let parsed;
        try { parsed = new URL(source, pageUrl); } catch { continue; }
        if (parsed.protocol === 'https:' && !parsed.username && !parsed.password &&
            /(?:^|\.)superporn\.com$/i.test(parsed.hostname) && /\.mp4$/i.test(parsed.pathname)) {
            urls.add(parsed.href);
        }
    }
    return {
        urls: [...urls].slice(0, 8),
        duration: Number(attribute(attributes, 'data-video-duration')) || 0,
        thumbnail: thumbnailUrl(attribute(attributes, 'poster'), pageUrl),
    };
}

async function getInfo(url, { signal } = {}) {
    const html = await fetchHtml(url, signal);
    const player = extractPlayer(html, url);
    if (!player?.urls.length) throw appError('NO_VIDEO', 422);

    const headers = { Referer: url };
    const measured = await Promise.all(player.urls.map(async (mediaUrl, index) => {
        const sample = await probeMedia(mediaUrl, { headers, signal });
        const filesize = sample.filesize || await probeSize(mediaUrl, headers, signal);
        return { ...sample, filesize, format_id: `superporn_${index}`, url: mediaUrl, ext: 'mp4', http_headers: headers };
    }));
    signal?.throwIfAborted();
    const available = measured.filter(format => format.filesize || format.height);
    if (!available.length) throw appError('UPSTREAM_UNAVAILABLE', 502);
    const formats = buildFormats({ formats: available }).map(format => ({ ...format, direct: true, selector: null }));
    return {
        title: metaContent(html, 'og:title') || 'Video de Superporn',
        thumbnail: player.thumbnail || thumbnailUrl(metaContent(html, 'og:image'), url),
        duration: player.duration,
        formats,
        preview: { url: formats.at(-1).url, headers },
    };
}

module.exports = { getInfo, extractPlayer };
