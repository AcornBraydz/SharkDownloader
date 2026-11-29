'use strict';

const { appError } = require('../errors');
const { probeMedia } = require('../utils/mediaProbe');
const { Semaphore } = require('../utils/semaphore');
const { buildFormats } = require('./formats');
const { fetchHtml, attribute, metaContent } = require('./page');
const { thumbnailUrl } = require('./thumbnail');

function extractClips(html, pageUrl) {
    const clips = new Map();
    for (const [, attributes, body] of html.matchAll(/<video\b([^>]*)>([\s\S]*?)<\/video>/gi)) {
        const id = attribute(attributes, 'id')?.match(/^player-(?:lg-)?(\d+)$/)?.[1];
        if (!id) continue;
        const clip = clips.get(id) || { id, urls: new Set() };
        for (const tag of [attributes, ...(body.match(/<source\b[^>]*>/gi) || [])]) {
            const src = attribute(tag, 'src') || attribute(tag, 'data-src');
            if (!src) continue;
            let media;
            try { media = new URL(src, pageUrl); } catch { continue; }
            if (media.protocol === 'https:' && !media.username && !media.password && !media.port &&
                /^v\d*\.erome\.com$/.test(media.hostname) && /\.mp4$/i.test(media.pathname)) {
                clip.urls.add(media.href);
            }
        }
        if (clip.urls.size) clips.set(id, clip);
    }
    return [...clips.values()].map(clip => ({ ...clip, urls: [...clip.urls] }));
}

function formatId(clip, index) {
    return `erome_${clip.id}_${index}`;
}

async function getInfo(url, { signal } = {}) {
    const html = await fetchHtml(url, signal);
    const clips = extractClips(html, url);
    if (!clips.length) throw appError('NO_VIDEO', 422);

    const title = metaContent(html, 'og:title') || 'Video de Erome';
    const headers = { Referer: url };
    const probes = new Semaphore(6, clips.reduce((count, clip) => count + clip.urls.length, 0));
    const byClip = await Promise.all(clips.map(async (clip, clipIndex) => {
        const sources = await Promise.all(clip.urls.map((media, index) => probes.run(async () => {
            signal?.throwIfAborted();
            const sample = await probeMedia(media, { headers, signal });
            if (!sample.filesize && !(sample.width && sample.height)) return null;
            return { ...sample, format_id: formatId(clip, index), url: media, ext: 'mp4', http_headers: headers };
        })));
        const available = sources.filter(Boolean);
        if (!available.length) return [];
        const label = `Video ${clipIndex + 1}`;
        return buildFormats({ formats: available }).map(format => ({
            ...format,
            ...(clips.length > 1 && { label: `${label} · ${format.label}`, title: `${label} - ${title}` }),
            direct: true,
            selector: null,
        }));
    }));
    signal?.throwIfAborted();
    const formats = byClip.flat();
    if (!formats.length) throw appError('UPSTREAM_UNAVAILABLE', 502);
    return {
        title,
        thumbnail: thumbnailUrl(metaContent(html, 'og:image'), url),
        duration: 0,
        formats,
        incomplete: byClip.some(group => !group.length),
        preview: clips.length === 1 ? { url: formats.at(-1).url, headers } : null,
    };
}

async function refreshMedia(url, format, signal) {
    const clips = extractClips(await fetchHtml(url, signal), url);
    for (const clip of clips) {
        const index = clip.urls.findIndex((_, i) => formatId(clip, i) === format.id);
        if (index >= 0) return clip.urls[index];
    }
    return null;
}

module.exports = { getInfo, refreshMedia, extractClips };
