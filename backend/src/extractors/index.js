'use strict';

const ytdlp = require('./ytdlp');
const tiktok = require('./tiktok');
const fakings = require('./fakings');
const vimeo = require('./vimeo');
const reddit = require('./reddit');
const superporn = require('./superporn');
const muyzorras = require('./muyzorras');
const videospornogratisx = require('./videospornogratisx');
const erome = require('./erome');

/** Elige el extractor según el sitio ya validado (nunca según datos del cliente). */
function extractorFor(site) {
    if (site === 'tiktok') return tiktok;
    if (site === 'fakings') return fakings;
    if (site === 'vimeo') return vimeo;
    if (site === 'reddit') return reddit;
    if (site === 'superporn') return superporn;
    if (site === 'muyzorras') return muyzorras;
    if (site === 'videospornogratisx') return videospornogratisx;
    if (site === 'erome') return erome;
    return ytdlp;
}

module.exports = { extractorFor, ytdlp, tiktok, fakings, reddit };
