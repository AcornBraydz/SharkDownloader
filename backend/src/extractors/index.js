'use strict';

const ytdlp = require('./ytdlp');
const tiktok = require('./tiktok');
const fakings = require('./fakings');

/** Elige el extractor según el sitio ya validado (nunca según datos del cliente). */
function extractorFor(site) {
    if (site === 'tiktok') return tiktok;
    if (site === 'fakings') return fakings;
    return ytdlp;
}

module.exports = { extractorFor, ytdlp, tiktok, fakings };
