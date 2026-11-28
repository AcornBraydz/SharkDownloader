'use strict';

const { spawn } = require('child_process');
const config = require('./src/config');
const logger = require('./src/logger');
const { createApp } = require('./src/app');
const { InfoCache } = require('./src/services/infoCache');
const { JobManager } = require('./src/services/jobManager');
const { runDownload } = require('./src/services/downloadRunner');
const { ensureDir, emptyDir } = require('./src/utils/files');
const { killAll } = require('./src/utils/process');
const { startTunnel } = require('./src/tunnel');
const { runStartupChecks } = require('./src/startupChecks');

// Un error no previsto se registra en lugar de pasar desapercibido.
process.on('unhandledRejection', err => logger.error('Promesa rechazada sin manejar', err));
process.on('uncaughtException', err => {
    logger.error('Excepción no capturada; cerrando el servidor', err);
    shutdown(1);
});

if (config.enableTunnel && !config.accessPassword) {
    logger.error('ENABLE_TUNNEL=1 requiere ACCESS_PASSWORD. No se abrirá un enlace público sin contraseña.');
    process.exit(1);
}

ensureDir(config.tempDir);
emptyDir(config.tempDir); // restos de una sesión anterior que se cerró de golpe

const infoCache = new InfoCache({ ttlMs: config.infoCacheTtlMs });
const jobs = new JobManager({
    runner: runDownload,
    tempDir: config.tempDir,
    maxConcurrent: config.maxConcurrentDownloads,
    maxQueue: config.maxQueueLength,
    maxPerClient: config.maxJobsPerClient,
    minFreeDiskBytes: config.minFreeDiskBytes,
    completedFileTtlMs: config.completedFileTtlMs,
    jobTtlMs: config.jobTtlMs,
});

// Con túnel, las peticiones llegan desde cloudflared en 127.0.0.1 con la IP
// real en X-Forwarded-For; solo en ese caso se confía en esa cabecera.
const app = createApp({ jobs, infoCache, trustProxy: config.enableTunnel ? 'loopback' : false });

const cleanupTimer = setInterval(() => {
    infoCache.prune();
    jobs.cleanup();
}, config.cleanupIntervalMs);
cleanupTimer.unref();

const server = app.listen(config.port, config.host, async () => {
    const localUrl = `http://localhost:${config.port}`;
    logger.info(`SharkDownloader en ${localUrl}`);
    if (config.accessPassword) logger.info('Acceso protegido con contraseña.');

    await runStartupChecks();
    if (shuttingDown) return;

    if (config.openBrowser && process.platform === 'win32') {
        spawn('cmd', ['/c', 'start', '', localUrl], { windowsHide: true, stdio: 'ignore', detached: true }).unref();
    }
    if (config.enableTunnel) {
        logger.info('Abriendo enlace público con Cloudflare...');
        await startTunnel(config.port);
    }
});

server.on('error', err => {
    if (err.code === 'EADDRINUSE') {
        logger.error(`El puerto ${config.port} ya está en uso. ¿Hay otra ventana de SharkDownloader abierta?`);
    } else {
        logger.error('No se pudo iniciar el servidor', err);
    }
    process.exit(1);
});

let shuttingDown = false;
function shutdown(code = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('\n[SharkDownloader] Cerrando: cancelando descargas y limpiando temporales...');
    try {
        jobs.shutdown();
        killAll(); // yt-dlp, ffmpeg y cloudflared
        server.close();
    } catch (err) {
        logger.error('Error al cerrar', err);
    }
    // Dar un momento a que Windows libere los archivos antes de borrarlos
    setTimeout(() => {
        emptyDir(config.tempDir);
        process.exit(code);
    }, 1500);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('SIGHUP', () => shutdown(0));
