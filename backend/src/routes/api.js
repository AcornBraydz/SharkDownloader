'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const config = require('../config');
const logger = require('../logger');
const { appError, AppError } = require('../errors');
const { validateUserUrl, safeFetch } = require('../security/url');
const { extractorFor } = require('../extractors');
const { toPublicFormat } = require('../extractors/formats');
const { sanitizeFilename } = require('../utils/files');
const { Semaphore } = require('../utils/semaphore');

const FIFTEEN_MIN = 15 * 60 * 1000;

function limiter(limit, windowMs = FIFTEEN_MIN) {
    return rateLimit({
        windowMs,
        limit,
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        message: { code: 'RATE_LIMITED', error: 'Demasiadas peticiones. Espera unos minutos e intenta de nuevo.' },
    });
}

/** Cabeceras que se reenvían al CDN para la vista previa. */
const FORWARD_HEADERS = ['user-agent', 'referer', 'origin', 'accept-language'];
const PASSTHROUGH_HEADERS = ['content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'];

function pickHeaders(headers = {}) {
    const out = {};
    for (const [key, value] of Object.entries(headers)) {
        if (FORWARD_HEADERS.includes(key.toLowerCase())) out[key] = value;
    }
    return out;
}

function createApiRouter({ jobs, infoCache }) {
    const router = express.Router();
    const infoSemaphore = new Semaphore(config.maxConcurrentInfo);
    const previewSemaphore = new Semaphore(config.maxConcurrentPreviews);

    // Límites por endpoint: el polling de estado tiene su propio margen amplio
    // para no cortar descargas largas.
    const infoLimiter = limiter(40);
    const jobLimiter = limiter(30);
    const statusLimiter = limiter(2000);
    const fileLimiter = limiter(60);
    const previewLimiter = limiter(200);

    router.get('/health', (req, res) => res.json({ ok: true }));

    router.get('/info', infoLimiter, async (req, res) => {
        const { href, site } = validateUserUrl(req.query.url);
        const controller = new AbortController();
        res.on('close', () => { if (!res.writableEnded) controller.abort(); });
        const progressive = site === 'tiktok' && req.query.progressive === '1';
        let infoId;
        const cachedFormats = new Map();
        const firstIds = new Map();
        const saveInfo = (info, pending = false) => {
            // Los resultados parciales pueden usarse mientras termina el análisis.
            const formats = info.formats.map(format => {
                if (pending && format.resolution) firstIds.set(format.resolution, format.id);
                const id = firstIds.get(format.resolution) || format.id;
                const current = id === format.id ? format : { ...format, id };
                cachedFormats.set(id, current);
                return current;
            });
            const data = { url: href, site, ...info, formats: [...cachedFormats.values()] };
            const previous = infoId && infoCache.get(infoId);
            if (previous) Object.assign(previous, data);
            else infoId = infoCache.set(data);
            return {
                infoId,
                site,
                title: info.title,
                thumbnail: info.thumbnail,
                duration: info.duration,
                previewAvailable: Boolean(info.preview),
                ...(info.incomplete && { incomplete: true }),
                formats: formats.map(toPublicFormat),
            };
        };
        const sendPartial = info => {
            res.set('Content-Type', 'application/x-ndjson; charset=utf-8');
            res.set('Cache-Control', 'no-store');
            res.write(`${JSON.stringify({ ...saveInfo(info, true), pending: true })}\n`);
        };
        try {
            const info = await infoSemaphore.run(() => {
                controller.signal.throwIfAborted();
                return extractorFor(site).getInfo(href, {
                    signal: controller.signal, onPartial: progressive ? sendPartial : undefined,
                });
            });
            if (controller.signal.aborted) return;
            const result = saveInfo(info);
            if (res.headersSent) res.end(`${JSON.stringify({ ...result, pending: false })}\n`);
            else res.json(result);
        } catch (err) {
            if (controller.signal.aborted) return;
            if (!res.headersSent) throw err;
            logger.warn('No se pudo completar el análisis de TikTok', err);
            res.end(`${JSON.stringify({ pending: false, incomplete: true })}\n`);
        }
    });

    router.post('/jobs', jobLimiter, (req, res) => {
        const { infoId, formatId } = req.body || {};
        if (typeof infoId !== 'string' || typeof formatId !== 'string') throw appError('INVALID_FORMAT', 400);

        const entry = infoCache.get(infoId);
        if (!entry) throw appError('INFO_EXPIRED', 410);
        const format = entry.formats.find(f => f.id === formatId);
        if (!format) throw appError('INVALID_FORMAT', 400);

        const job = jobs.create({
            clientId: req.ip,
            title: format.title || entry.title,
            ext: format.ext,
            payload: { url: entry.downloadUrl || entry.url, site: entry.site, format },
        });
        res.status(202).json(jobs.toPublic(job));
    });

    router.get('/jobs/:id', statusLimiter, (req, res) => {
        const job = jobs.get(req.params.id);
        if (!job) throw appError('JOB_NOT_FOUND', 404);
        res.json(jobs.toPublic(job));
    });

    router.delete('/jobs/:id', jobLimiter, (req, res) => {
        if (!jobs.cancel(req.params.id)) throw appError('JOB_NOT_FOUND', 404);
        res.status(204).end();
    });

    router.get('/jobs/:id/file', fileLimiter, (req, res, next) => {
        const job = jobs.get(req.params.id);
        if (!job || job.status !== 'completed' || !job.filePath) throw appError('FILE_NOT_READY', 404);

        const filename = sanitizeFilename(job.title, job.ext);
        res.download(job.filePath, filename, err => {
            if (err) {
                // No se borra: el usuario puede reintentar mientras no expire
                if (!res.headersSent) return next(err);
                logger.warn(`[Job ${job.id}] Envío interrumpido`, err);
                return;
            }
            jobs.markDelivered(job);
        });
    });

    /**
     * Vista previa: proxy del MP4 progresivo con soporte de Range, para que
     * el navegador pueda reproducir y adelantar. Si el sitio solo ofrece
     * HLS/DASH, se responde que no hay vista previa.
     */
    router.get('/preview/:infoId', previewLimiter, async (req, res) => {
        const entry = infoCache.get(req.params.infoId);
        if (!entry) throw appError('INFO_EXPIRED', 410);
        if (!entry.preview) throw appError('PREVIEW_UNAVAILABLE', 404);

        const release = await previewSemaphore.acquire();
        const controller = new AbortController();
        res.on('close', () => {
            controller.abort();
            release();
        });

        const headers = pickHeaders(entry.preview.headers);
        const range = req.get('range');
        if (range && /^bytes=\d*-\d*$/.test(range)) headers.Range = range;

        const upstream = await safeFetch(entry.preview.url, { headers, signal: controller.signal });
        if (![200, 206].includes(upstream.status) || !upstream.body) {
            if (upstream.body) await upstream.body.cancel().catch(() => {});
            throw appError('PREVIEW_UNAVAILABLE', 502);
        }

        res.status(upstream.status);
        const type = upstream.headers.get('content-type') || '';
        res.set('Content-Type', type.startsWith('video/') ? type : 'video/mp4');
        res.set('Cache-Control', 'no-store');
        for (const name of PASSTHROUGH_HEADERS) {
            const value = upstream.headers.get(name);
            if (value) res.set(name, value);
        }

        try {
            await pipeline(Readable.fromWeb(upstream.body), res);
        } catch (err) {
            // El usuario cerró la vista previa o cambió de video: es normal
            if (!controller.signal.aborted) logger.warn('Vista previa interrumpida', err);
        }
    });

    // Cualquier otra ruta /api/* es 404 en JSON (antes devolvía index.html)
    router.use((req, res) => {
        res.status(404).json({ code: 'NOT_FOUND', error: 'Ruta no encontrada.' });
    });

    // Manejador de errores del API
    // eslint-disable-next-line no-unused-vars
    router.use((err, req, res, _next) => {
        if (res.headersSent) {
            res.destroy(err);
            return;
        }
        if (err instanceof AppError) {
            if (err.status >= 500 && err.code !== 'BUSY') logger.warn(`${req.method} ${req.path} -> ${err.code}`, err.cause || err);
            return res.status(err.status).json({ code: err.code, error: err.message });
        }
        if (err && err.type === 'entity.parse.failed') {
            return res.status(400).json({ code: 'BAD_REQUEST', error: 'El cuerpo de la petición no es JSON válido.' });
        }
        logger.error(`${req.method} ${req.path} -> error inesperado`, err);
        return res.status(500).json({ code: 'INTERNAL', error: 'Error interno del servidor.' });
    });

    return router;
}

module.exports = { createApiRouter };
