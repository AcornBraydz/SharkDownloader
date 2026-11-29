'use strict';

const { appError } = require('../errors');
const { fetchHtml, metaContent, attribute } = require('./page');
const { thumbnailUrl } = require('./thumbnail');
const ytdlp = require('./ytdlp');

function extractEmbeddedVideo(html, pageUrl) {
    for (const tag of html.match(/<iframe\b[^>]*>/gi) || []) {
        const src = attribute(tag, 'data-src') || attribute(tag, 'src');
        if (!src) continue;
        let embed;
        try { embed = new URL(src, pageUrl); } catch { continue; }
        if (embed.protocol !== 'https:' || embed.username || embed.password ||
            !/(?:^|\.)pornhub\.com$/i.test(embed.hostname)) continue;
        const id = embed.pathname.match(/^\/embed\/([a-z0-9]{1,64})\/?$/i)?.[1];
        if (!id) continue;
        return `https://www.pornhub.com/view_video.php?viewkey=${id}`;
    }
    return null;
}

async function getInfo(url, { signal } = {}) {
    const html = await fetchHtml(url, signal);
    const downloadUrl = extractEmbeddedVideo(html, url);
    if (!downloadUrl) throw appError('NO_VIDEO', 422);
    const info = await ytdlp.getInfo(downloadUrl, { signal });
    return {
        ...info,
        title: metaContent(html, 'og:title') || info.title,
        thumbnail: thumbnailUrl(metaContent(html, 'og:image'), url) || info.thumbnail,
        downloadUrl,
    };
}

module.exports = { getInfo, extractEmbeddedVideo };
