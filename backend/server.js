'use strict';

const { spawn } = require('child_process');
const { createServer } = require('node:http');
const config = require('./src/config');
const logger = require('./src/logger');
const { createApp } = require('./src/app');
const { InfoCache } = require('./src/services/infoCache');
const { JobManager } = require('./src/services/jobManager');
const { runDownload, verifyDownload } = require('./src/services/downloadRunner');
const { ensureDir, emptyDir } = require('./src/utils/files');
const { killAll } = require('./src/utils/process');
const { startTunnel } = require('./src/tunnel');
const { runStartupChecks } = require('./src/startupChecks');

if (config.enableTunnel && !config.accessPassword) {
    logger.error('ENABLE_TUNNEL=1 requiere ACCESS_PASSWORD. No se abrirá un enlace público sin contraseña.');
    process.exit(1);
}

const infoCache = new InfoCache({ ttlMs: config.infoCacheTtlMs });
const jobs = new JobManager({
    runner: runDownload,
    verify: verifyDownload,
    tempDir: config.tempDir,
    maxConcurrent: config.maxConcurrentDownloads,
    maxQueue: config.maxQueueLength,
    maxPerClient: config.maxJobsPerClient,
    minFreeDiskBytes: config.minFreeDiskBytes,
    completedFileTtlMs: config.completedFileTtlMs,
    jobTtlMs: config.jobTtlMs,
});

// Con túnel, las peticiones llegan desde cloudflared en 127.0.0.1 con la IP
// real en X-Forwarded-For. Solo en ese caso se confía en esa cabecera.
const app = createApp({ jobs, infoCache, trustProxy: config.enableTunnel ? 'loopback' : false });
const startup = new AbortController();
let shuttingDown = false;
let ownsTempDir = false;

const cleanupTimer = setInterval(() => {
    infoCache.prune();
    jobs.cleanup();
}, config.cleanupIntervalMs);
cleanupTimer.unref();

const server = createServer((req, res) => {
    if (!shuttingDown) return app(req, res);
    res.writeHead(503, { Connection: 'close' });
    res.end();
});

server.on('listening', async () => {
    if (shuttingDown) return;
    ensureDir(config.tempDir);
    ownsTempDir = true;
    emptyDir(config.tempDir);

    const port = server.address().port;
    const localUrl = 'http://localhost:' + port;
    logger.info('SharkDownloader en ' + localUrl);
    if (config.desktopApp) console.log('SHARK_DESKTOP_READY ' + port);
    if (config.accessPassword) logger.info('Acceso protegido con contraseña.');

    await runStartupChecks(startup.signal);
    if (shuttingDown) return;

    if (config.openBrowser && process.platform === 'win32') {
        spawn('cmd', ['/c', 'start', '', localUrl], { windowsHide: true, stdio: 'ignore', detached: true }).unref();
    }
    if (config.enableTunnel) {
        logger.info('Abriendo enlace público con Cloudflare...');
        await startTunnel(port);
    }
});

server.on('error', err => {
    if (err.code === 'EADDRINUSE') {
        logger.error('El puerto ' + config.port + ' ya está en uso. ¿Hay otra ventana de SharkDownloader abierta?');
    } else {
        logger.error('No se pudo iniciar el servidor', err);
    }
    shutdown(1);
});

async function shutdown(code = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    startup.abort();
    clearInterval(cleanupTimer);
    console.log('\n[SharkDownloader] Cerrando: cancelando descargas y limpiando temporales...');
    let deadline;
    try {
        server.closeAllConnections();
        await Promise.race([
            Promise.allSettled([jobs.shutdown(), killAll()]),
            new Promise(resolve => { deadline = setTimeout(resolve, 3200); }),
        ]);
    } catch (err) {
        logger.error('Error al cerrar', err);
        code ||= 1;
    } finally {
        clearTimeout(deadline);
        if (ownsTempDir) emptyDir(config.tempDir);
    }

    // Conserva reservado el puerto hasta que esta sesión haya limpiado sus archivos.
    server.close(() => {
        if (!code) console.log('[SharkDownloader] Cierre completado.');
        process.exit(code);
    });
    server.closeAllConnections();
}

process.on('unhandledRejection', err => logger.error('Promesa rechazada sin manejar', err));
process.on('uncaughtException', err => {
    logger.error('Excepción no capturada; cerrando el servidor', err);
    shutdown(1);
});
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(signal, () => shutdown());
if (config.desktopApp) {
    // La ventana de Windows es dueña de la entrada del servidor.
    process.stdin.once('end', () => shutdown());
    process.stdin.resume();
}
server.listen(config.port, config.host);
