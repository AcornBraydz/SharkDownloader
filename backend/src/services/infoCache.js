'use strict';

const crypto = require('crypto');

/**
 * Guarda en el servidor lo que se obtuvo al analizar un video (URL validada,
 * sitio, título, formatos con sus URLs internas). El navegador solo recibe un
 * `infoId`, así no puede mandar una URL, título o selector de formato distinto
 * al que se analizó.
 */
class InfoCache {
    constructor({ ttlMs, maxEntries = 500 }) {
        this.ttlMs = ttlMs;
        this.maxEntries = maxEntries;
        this.entries = new Map();
    }

    set(data) {
        const id = crypto.randomUUID();
        this.entries.set(id, { ...data, id, createdAt: Date.now() });
        while (this.entries.size > this.maxEntries) {
            const oldest = this.entries.keys().next().value;
            this.entries.delete(oldest);
        }
        return id;
    }

    get(id) {
        const entry = this.entries.get(id);
        if (!entry) return null;
        if (Date.now() - entry.createdAt > this.ttlMs) {
            this.entries.delete(id);
            return null;
        }
        return entry;
    }

    prune() {
        const now = Date.now();
        for (const [id, entry] of this.entries) {
            if (now - entry.createdAt > this.ttlMs) this.entries.delete(id);
        }
    }
}

module.exports = { InfoCache };
