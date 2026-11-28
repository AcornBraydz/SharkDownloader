'use strict';

const ytdlp = require('./ytdlp');
const tiktok = require('./tiktok');
const fakings = require('./fakings');
const vimeo = require('./vimeo');
const reddit = require('./reddit');

/** Elige el extractor según el sitio ya validado (nunca según datos del cliente). */
function extractorFor(site) {
    if (site === 'tiktok') return tiktok;
    if (site === 'fakings') return fakings;
    if (site === 'vimeo') return vimeo;
    if (site === 'reddit') return reddit;
    return ytdlp;
}

module.exports = { extractorFor, ytdlp, tiktok, fakings, reddit };
