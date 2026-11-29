'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const ffmpegPath = require('ffmpeg-static');
const config = require('./config');
const logger = require('./logger');
const { getVersion } = require('./extractors/ytdlp');
const { track } = require('./utils/process');

const MAX_YTDLP_AGE_DAYS = 45;

function commandExists(cmd) {
    return new Promise(resolve => {
        track(execFile(cmd, ['--version'], { windowsHide: true, timeout: 5000 }, err => resolve(!err)));
    });
}

/** Avisos al arrancar: frontend compilado, ffmpeg, versión de yt-dlp, Deno. */
async function runStartupChecks(signal) {
    if (!fs.existsSync(path.join(config.frontendDist, 'index.html'))) {
        logger.warn('No existe frontend/dist. Ejecuta "npm run build" dentro de la carpeta frontend.');
    }
    if (!ffmpegPath || !fs.existsSync(ffmpegPath)) {
        logger.warn('No se encontró ffmpeg; no se podrán unir video y audio. Reinstala con "npm ci".');
    }

    const version = await getVersion();
    if (signal?.aborted) return;
    if (!version) {
        logger.warn('No se pudo ejecutar yt-dlp. Reinstala dependencias con "npm ci".');
    } else {
        const m = version.match(/^(\d{4})\.(\d{2})\.(\d{2})/);
        const ageDays = m ? (Date.now() - Date.UTC(+m[1], +m[2] - 1, +m[3])) / 86400000 : 0;
        if (ageDays > MAX_YTDLP_AGE_DAYS) {
            logger.warn(`yt-dlp ${version} tiene ${Math.floor(ageDays)} días. Actualízalo con "npm run update-ytdlp" para evitar fallos en YouTube/TikTok.`);
        } else {
            logger.info(`yt-dlp ${version}`);
        }
    }

    if (!(await commandExists('deno')) && !signal?.aborted) {
        logger.warn('No se encontró Deno. Las versiones recientes de yt-dlp lo usan para YouTube; si YouTube falla, instálalo con:  winget install DenoLand.Deno');
    }
}

module.exports = { runStartupChecks };
