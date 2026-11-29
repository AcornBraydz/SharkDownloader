'use strict';

const path = require('path');

function int(name, fallback) {
    const raw = process.env[name];
    if (raw === undefined || raw === '') return fallback;
    const value = Number.parseInt(raw, 10);
    return Number.isFinite(value) ? value : fallback;
}

function bool(name, fallback = false) {
    const raw = process.env[name];
    if (raw === undefined || raw === '') return fallback;
    return ['1', 'true', 'yes', 'si', 'sí'].includes(raw.trim().toLowerCase());
}

function list(name) {
    return (process.env[name] || '')
        .split(',')
        .map(s => s.trim().toLowerCase())
        .filter(Boolean);
}

const MINUTE = 60 * 1000;

const config = {
    port: int('PORT', 3001),
    // Por defecto solo escucha en la propia máquina. El túnel se conecta por localhost,
    // así que no hace falta abrir el puerto a toda la red local.
    host: process.env.HOST || '127.0.0.1',
    isProduction: process.env.NODE_ENV === 'production',
    openBrowser: bool('OPEN_BROWSER', false),
    desktopApp: bool('SHARK_DESKTOP_APP', false),

    // Acceso público (opcional y explícito)
    enableTunnel: bool('ENABLE_TUNNEL', false),
    accessPassword: process.env.ACCESS_PASSWORD || '',

    // Directorios
    tempDir: process.env.TEMP_DIR || path.join(__dirname, '..', 'temp_downloads'),
    frontendDist: path.join(__dirname, '..', '..', 'frontend', 'dist'),

    // Sitios permitidos (además de los incluidos por defecto)
    extraAllowedHosts: list('EXTRA_ALLOWED_HOSTS'),

    // Límites de recursos
    maxConcurrentDownloads: int('MAX_CONCURRENT_DOWNLOADS', 3),
    maxQueueLength: int('MAX_QUEUE_LENGTH', 20),
    maxJobsPerClient: int('MAX_JOBS_PER_CLIENT', 3),
    maxConcurrentInfo: int('MAX_CONCURRENT_INFO', 4),
    maxConcurrentPreviews: int('MAX_CONCURRENT_PREVIEWS', 4),
    maxFileSizeBytes: int('MAX_FILE_SIZE_MB', 4096) * 1024 * 1024,
    minFreeDiskBytes: int('MIN_FREE_DISK_MB', 2048) * 1024 * 1024,

    // Tiempos
    fetchTimeoutMs: int('FETCH_TIMEOUT_MS', 15 * 1000),
    infoTimeoutMs: int('INFO_TIMEOUT_MS', 60 * 1000),
    jobTimeoutMs: int('JOB_TIMEOUT_MS', 60 * MINUTE),
    infoCacheTtlMs: int('INFO_CACHE_TTL_MIN', 30) * MINUTE,
    completedFileTtlMs: int('COMPLETED_FILE_TTL_MIN', 30) * MINUTE,
    jobTtlMs: int('JOB_TTL_MIN', 120) * MINUTE,
    cleanupIntervalMs: 10 * MINUTE,
};

module.exports = config;
