'use strict';

const crypto = require('crypto');

const MAX_FAILURES = 10;
const BLOCK_MS = 15 * 60 * 1000;

function digest(value) {
    return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

/**
 * Autenticación HTTP Basic con una contraseña compartida.
 * El navegador muestra su propio cuadro de usuario/contraseña; el usuario
 * puede ser cualquiera, solo se valida la contraseña.
 * Tras 10 intentos fallidos, la IP queda bloqueada 15 minutos.
 */
function createAuthMiddleware(password) {
    if (!password) return (req, res, next) => next();

    const expected = digest(password);
    const failures = new Map(); // ip -> { count, blockedUntil }

    return function basicAuth(req, res, next) {
        const ip = req.ip || 'desconocida';
        const now = Date.now();
        const record = failures.get(ip);
        if (record && record.blockedUntil > now) {
            res.set('Retry-After', String(Math.ceil((record.blockedUntil - now) / 1000)));
            return res.status(429).json({ code: 'AUTH_BLOCKED', error: 'Demasiados intentos fallidos. Intenta más tarde.' });
        }

        const header = req.get('authorization') || '';
        const match = header.match(/^Basic\s+(.+)$/i);
        if (match) {
            const decoded = Buffer.from(match[1], 'base64').toString('utf8');
            const sep = decoded.indexOf(':');
            const given = sep >= 0 ? decoded.slice(sep + 1) : '';
            if (crypto.timingSafeEqual(digest(given), expected)) {
                failures.delete(ip);
                return next();
            }
            const updated = { count: (record?.count || 0) + 1, blockedUntil: 0 };
            if (updated.count >= MAX_FAILURES) updated.blockedUntil = now + BLOCK_MS;
            failures.set(ip, updated);
            if (failures.size > 10000) failures.clear(); // evita crecer sin límite
        }

        res.set('WWW-Authenticate', 'Basic realm="SharkDownloader", charset="UTF-8"');
        return res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Se necesita la contraseña de acceso.' });
    };
}

module.exports = { createAuthMiddleware };
