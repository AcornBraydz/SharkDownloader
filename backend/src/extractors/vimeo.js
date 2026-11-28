'use strict';

const { safeFetch } = require('../security/url');
const { thumbnailUrl } = require('./thumbnail');
const ytdlp = require('./ytdlp');

// Vimeo publica el reproductor permitido por el autor mediante oEmbed.
async function publicEmbed(url, signal) {
    const page = new URL(url);
    const videoId = page.pathname.match(/^\/(\d+)\/?$/)?.[1];
    if (!videoId || !['vimeo.com', 'www.vimeo.com'].includes(page.hostname) || page.searchParams.has('h')) return null;

    const endpoint = new URL('https://vimeo.com/api/oembed.json');
    endpoint.searchParams.set('url', `https://vimeo.com/${videoId}`);
    const timeout = AbortSignal.timeout(5000);
    const response = await safeFetch(endpoint.href, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => {});
        return null;
    }
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
        length += chunk.length;
        if (length > 64 * 1024) return null;
        chunks.push(chunk);
    }
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (String(data.video_id) !== videoId || typeof data.html !== 'string') return null;

    const declaredSource = data.html.match(/<iframe\b[^>]*\s+src\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!declaredSource) return null;
    const player = new URL(declaredSource.replaceAll('&amp;', '&'));
    if (player.origin !== 'https://player.vimeo.com' || player.pathname !== `/video/${videoId}` ||
        player.username || player.password || player.searchParams.has('h')) return null;
    return { url: player.href, thumbnail: thumbnailUrl(data.thumbnail_url) };
}

async function getInfo(url, { signal } = {}) {
    try {
        return await ytdlp.getInfo(url, { signal });
    } catch (err) {
        if (err.code !== 'LOGIN_REQUIRED' || signal?.aborted) throw err;
        const embed = await publicEmbed(url, signal).catch(() => null);
        if (!embed || signal?.aborted) throw err;
        const info = await ytdlp.getInfo(embed.url, { signal });
        return { ...info, thumbnail: embed.thumbnail || info.thumbnail, downloadUrl: embed.url };
    }
}

module.exports = { getInfo };
