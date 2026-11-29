'use strict';

const { appError } = require('../errors');
const { safeFetch } = require('../security/url');

const MAX_HTML_BYTES = 5 * 1024 * 1024;

/** Lee el HTML con un tope para las páginas de reproductores. */
async function fetchHtml(url, signal) {
    const res = await safeFetch(url, { signal, headers: { Accept: 'text/html' } });
    if (!res.ok || !res.body) {
        await res.body?.cancel().catch(() => {});
        throw appError('UNAVAILABLE', 502, new Error(`HTTP ${res.status}`));
    }
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > MAX_HTML_BYTES) break;
            chunks.push(value);
        }
    } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
    }
    return Buffer.concat(chunks).toString('utf8');
}

function decodeUrl(value) {
    return value.replace(/\\u0026|&amp;|&#38;|&#x26;/gi, '&')
        .replace(/\\\//g, '/').replace(/\\+$/, '');
}

function metaContent(html, property) {
    const byProperty = new RegExp(`<meta[^>]+(?:property|name)=["']${property}["'][^>]*content=["']([^"']+)["']`, 'i');
    const byContent = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']${property}["']`, 'i');
    const match = html.match(byProperty) || html.match(byContent);
    return match ? decodeUrl(match[1]) : null;
}

function attribute(tag, name) {
    const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(["'])(.*?)\\1`, 'i'));
    return match ? decodeUrl(match[2]) : null;
}

module.exports = { fetchHtml, decodeUrl, metaContent, attribute };
