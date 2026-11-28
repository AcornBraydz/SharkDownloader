'use strict';

const { spawn } = require('child_process');
const logger = require('./logger');
const { track } = require('./utils/process');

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

        let announced = false;
        const onOutput = chunk => {
            const match = chunk.toString().match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
            if (match && !announced) {
                announced = true;
                console.log('\n===================================================');
                console.log(' Enlace público para compartir:');
                console.log(` ${match[0]}`);
                console.log(' Quien lo abra deberá escribir la contraseña de acceso.');
                console.log('===================================================\n');
                resolve({ url: match[0], child });
            }
        };
        child.stdout.on('data', onOutput);
        child.stderr.on('data', onOutput);

        child.on('error', err => {
            if (err.code === 'ENOENT') {
                logger.error('No se encontró "cloudflared". Instálalo con:  winget install --id Cloudflare.cloudflared');
            } else {
                logger.error('Error en el túnel', err);
            }
            resolve(null);
        });
        child.on('exit', code => {
            if (announced) logger.warn(`El túnel se cerró (código ${code}). El enlace público ya no funciona.`);
            else resolve(null);
        });
    });
}

module.exports = { startTunnel };
