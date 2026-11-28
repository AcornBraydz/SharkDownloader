'use strict';

/**
 * Actualiza el binario de yt-dlp que usa la app (npm run update-ytdlp).
 * YouTube y TikTok cambian seguido; una versión vieja deja de funcionar.
 */
const { execFileSync } = require('child_process');
const { YOUTUBE_DL_PATH } = require('yt-dlp-exec/src/constants');

try {
    const before = execFileSync(YOUTUBE_DL_PATH, ['--version'], { encoding: 'utf8' }).trim();
    console.log(`Versión actual de yt-dlp: ${before}`);
    execFileSync(YOUTUBE_DL_PATH, ['-U'], { stdio: 'inherit' });
    const after = execFileSync(YOUTUBE_DL_PATH, ['--version'], { encoding: 'utf8' }).trim();
    console.log(before === after ? 'yt-dlp ya estaba actualizado.' : `yt-dlp actualizado a ${after}.`);
} catch (err) {
    console.error('No se pudo actualizar yt-dlp:', err.message);
    process.exitCode = 1;
}
