'use strict';

const { spawn } = require('child_process');
const { createInterface } = require('node:readline');
const logger = require('./logger');
const { track, killTree } = require('./utils/process');

const STARTUP_TIMEOUT_MS = 45_000;

/**
 * Túnel público con Cloudflare (cloudflared). Reemplaza a localtunnel, que
 * está abandonado y depende de una versión vulnerable de axios.
 * Requiere tener cloudflared instalado:  winget install --id Cloudflare.cloudflared
 */
function startTunnel(port) {
    return new Promise(resolve => {
        let child;
        try {
            child = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], {
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'pipe'],
            });
        } catch (err) {
            logger.error('No se pudo iniciar cloudflared', err);
            return resolve(null);
        }
        track(child);

        let publicUrl;
        let connected = false;
        let announced = false;
        let expired = false;
        let lastError;
        const startupTimer = setTimeout(() => {
            expired = true;
            logger.error('Cloudflare no confirmó la conexión del túnel.', lastError);
            killTree(child);
            resolve(null);
        }, STARTUP_TIMEOUT_MS);
        startupTimer.unref();

        const onOutput = line => {
            if (announced || expired) return;
            publicUrl ||= line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i)?.[0];
            connected ||= /Registered tunnel connection/i.test(line);
            if (/\b(?:ERR|ERROR)\b/i.test(line)) lastError = line;
            if (!publicUrl || !connected) return;
            announced = true;
            clearTimeout(startupTimer);
            console.log('\n===================================================');
            console.log(' Enlace público para compartir:');
            console.log(` ${publicUrl}`);
            console.log(' Quien lo abra deberá escribir la contraseña de acceso.');
            console.log('===================================================\n');
            resolve({ url: publicUrl, child });
        };
        for (const input of [child.stdout, child.stderr]) {
            createInterface({ input, crlfDelay: Infinity }).on('line', onOutput);
        }

        child.on('error', err => {
            clearTimeout(startupTimer);
            if (err.code === 'ENOENT') {
                logger.error('No se encontró "cloudflared". Instálalo con:  winget install --id Cloudflare.cloudflared');
            } else {
                logger.error('Error en el túnel', err);
            }
            resolve(null);
        });
        child.on('exit', code => {
            clearTimeout(startupTimer);
            if (announced) logger.warn(`El túnel se cerró (código ${code}). El enlace público ya no funciona.`);
            else if (!expired) logger.error(`No se pudo abrir el túnel de Cloudflare (código ${code}).`, lastError);
            resolve(null);
        });
    });
}

module.exports = { startTunnel };
