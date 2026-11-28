'use strict';

const { appError } = require('../errors');

/**
 * Limita cuántas operaciones pesadas (yt-dlp, proxys de video) corren a la vez.
 * Si ya hay demasiadas esperando, rechaza de inmediato con BUSY.
 */
class Semaphore {
    constructor(max, maxWaiting = max * 4) {
        this.max = max;
        this.maxWaiting = maxWaiting;
        this.running = 0;
        this.waiting = [];
    }

    async acquire() {
        if (this.running < this.max) {
            this.running++;
            return this._releaser();
        }
        if (this.waiting.length >= this.maxWaiting) throw appError('BUSY', 503);
        await new Promise(resolve => this.waiting.push(resolve));
        this.running++;
        return this._releaser();
    }

    _releaser() {
        let released = false;
        return () => {
            if (released) return;
            released = true;
            this.running--;
            const next = this.waiting.shift();
            if (next) next();
        };
    }

    async run(fn) {
        const release = await this.acquire();
        try {
            return await fn();
        } finally {
            release();
        }
    }
}

module.exports = { Semaphore };
