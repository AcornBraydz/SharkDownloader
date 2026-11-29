'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const logger = require('../logger');
const { appError, AppError } = require('../errors');
const { removeQuietly, freeDiskBytes, filesForJob } = require('../utils/files');

const ACTIVE_STATES = new Set(['pending', 'downloading', 'merging', 'retrying', 'verifying']);

/**
 * Cola de descargas con límites:
 *  - máximo de descargas simultáneas,
 *  - tamaño máximo de la cola,
 *  - máximo de descargas activas por cliente,
 *  - espacio libre mínimo en disco,
 *  - cancelación y expiración de archivos.
 */
class JobManager {
    constructor({ runner, verify, tempDir, maxConcurrent, maxQueue, maxPerClient, minFreeDiskBytes, completedFileTtlMs, jobTtlMs }) {
        this.runner = runner;
        this.verify = verify;
        this.tempDir = tempDir;
        this.maxConcurrent = maxConcurrent;
        this.maxQueue = maxQueue;
        this.maxPerClient = maxPerClient;
        this.minFreeDiskBytes = minFreeDiskBytes;
        this.completedFileTtlMs = completedFileTtlMs;
        this.jobTtlMs = jobTtlMs;

        this.jobs = new Map();
        this.queue = [];
        this.running = new Set();
    }

    create({ clientId, title, ext, payload }) {
        if (this.queue.length >= this.maxQueue) throw appError('QUEUE_FULL', 503);

        const clientActive = [...this.jobs.values()].filter(j => j.clientId === clientId && ACTIVE_STATES.has(j.status)).length;
        if (clientActive >= this.maxPerClient) throw appError('TOO_MANY_JOBS', 429);

        const free = freeDiskBytes(this.tempDir);
        if (free !== null && free < this.minFreeDiskBytes) throw appError('DISK_FULL', 507);

        const job = {
            id: crypto.randomUUID(),
            clientId,
            title,
            ext,
            status: 'pending',
            progress: 0,
            progressKnown: true,
            error: null,
            filePath: null,
            createdAt: Date.now(),
            completedAt: null,
            controller: new AbortController(),
            payload,
        };
        this.jobs.set(job.id, job);
        this.queue.push(job);
        this._next();
        return job;
    }

    get(id) {
        return this.jobs.get(id) || null;
    }

    queuePosition(job) {
        if (job.status !== 'pending') return 0;
        return this.queue.indexOf(job) + 1;
    }

    cancel(id) {
        const job = this.jobs.get(id);
        if (!job) return false;
        if (job.status === 'pending') {
            this.queue = this.queue.filter(j => j !== job);
            this._fail(job, appError('CANCELED', 499));
        } else if (ACTIVE_STATES.has(job.status)) {
            job.controller.abort(appError('CANCELED', 499));
        } else {
            this.remove(job);
        }
        return true;
    }

    remove(job) {
        this.jobs.delete(job.id);
        this._deleteFiles(job);
    }

    _next() {
        while (this.running.size < this.maxConcurrent && this.queue.length) {
            const job = this.queue.shift();
            const running = this._run(job).finally(() => {
                this.running.delete(running);
                this._next();
            });
            this.running.add(running);
        }
    }

    async _run(job) {
        job.status = 'downloading';
        const onProgress = update => {
            if (!ACTIVE_STATES.has(job.status)) return;
            if (update.status) job.status = update.status;
            if (typeof update.progress === 'number') job.progress = update.progress;
            if (typeof update.progressKnown === 'boolean') job.progressKnown = update.progressKnown;
        };
        try {
            const { signal } = job.controller;
            const filePath = await this.runner(job, { signal, onProgress });
            signal.throwIfAborted();
            job.filePath = filePath;
            const format = job.payload?.format;
            if (this.verify && (format?.resolution || format?.height)) {
                job.status = 'verifying';
                job.verification = await this.verify(filePath, format, signal);
                signal.throwIfAborted();
            }
            job.ext = path.extname(filePath).slice(1) || job.ext;
            job.status = 'completed';
            job.progress = 100;
            job.completedAt = Date.now();
            logger.info(`[Job ${job.id}] Completado (${path.basename(filePath)})`);
        } catch (err) {
            const error = job.controller.signal.aborted ? appError('CANCELED', 499, err) : err;
            this._fail(job, error);
        }
    }

    _fail(job, err) {
        const appErr = err instanceof AppError ? err : appError('DOWNLOAD_FAILED', 500, err);
        job.status = appErr.code === 'CANCELED' ? 'canceled' : 'error';
        job.error = { code: appErr.code, message: appErr.message };
        job.completedAt = Date.now();
        if (appErr.code !== 'CANCELED') {
            logger.error(`[Job ${job.id}] ${appErr.code}`, appErr.cause || appErr);
        }
        this._deleteFiles(job);
    }

    _deleteFiles(job) {
        for (const file of filesForJob(this.tempDir, job.id)) removeQuietly(file);
    }

    /** Marca el archivo como entregado y lo borra pasado un margen (por si el navegador reintenta). */
    markDelivered(job, graceMs = 60 * 1000) {
        if (job.deliveryTimer) return;
        job.deliveryTimer = setTimeout(() => this.remove(job), graceMs);
        job.deliveryTimer.unref?.();
    }

    cleanup() {
        const now = Date.now();
        for (const job of this.jobs.values()) {
            const age = now - job.createdAt;
            const sinceDone = job.completedAt ? now - job.completedAt : 0;
            if (job.status === 'completed' && sinceDone > this.completedFileTtlMs) {
                this.remove(job);
            } else if (!ACTIVE_STATES.has(job.status) && sinceDone > this.completedFileTtlMs) {
                this.jobs.delete(job.id);
            } else if (age > this.jobTtlMs && ACTIVE_STATES.has(job.status)) {
                this.cancel(job.id);
            }
        }
        // Archivos huérfanos (de jobs que ya no existen). Se consulta el mapa en
        // el momento de borrar para no tocar archivos de jobs recién creados.
        fs.readdir(this.tempDir, { withFileTypes: true }, (err, files) => {
            if (err) return;
            for (const file of files) {
                if (!file.isFile()) continue;
                const jobId = file.name.split('.')[0];
                if (!this.jobs.has(jobId)) removeQuietly(path.join(this.tempDir, file.name));
            }
        });
    }

    shutdown() {
        this.queue = [];
        for (const job of this.jobs.values()) {
            if (ACTIVE_STATES.has(job.status)) job.controller.abort(appError('CANCELED', 499));
        }
        return Promise.allSettled(this.running);
    }

    toPublic(job) {
        return {
            id: job.id,
            status: job.status,
            progress: Math.round(job.progress * 10) / 10,
            progressKnown: job.progressKnown,
            queuePosition: this.queuePosition(job),
            ext: job.ext,
            error: job.error,
            verification: job.verification || null,
        };
    }
}

module.exports = { JobManager, ACTIVE_STATES };
