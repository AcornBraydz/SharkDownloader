'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const config = require('./config');
const { createAuthMiddleware } = require('./security/auth');
const { createApiRouter } = require('./routes/api');

/**
 * Crea la aplicación Express. Se separa de server.js para poder probarla
 * sin arrancar túneles ni tareas periódicas.
 */
function createApp({ jobs, infoCache, accessPassword = config.accessPassword, trustProxy = false } = {}) {
    const app = express();
    app.disable('x-powered-by');

    // Solo se confía en X-Forwarded-For cuando hay un túnel local delante.
    app.set('trust proxy', trustProxy);

    app.use(helmet({
        contentSecurityPolicy: {
            useDefaults: true,
            directives: {
                'default-src': ["'self'"],
                'img-src': ["'self'", 'data:', 'https:'],
                'media-src': ["'self'", 'blob:'],
                'connect-src': ["'self'"],
                'font-src': ["'self'"],
                'style-src': ["'self'"],
                'script-src': ["'self'"],
                'object-src': ["'none'"],
                'frame-ancestors': ["'none'"],
                // El servidor corre en http://localhost; forzar https rompería los recursos propios
                'upgrade-insecure-requests': null,
            },
        },
        // Las miniaturas vienen de CDNs externos
        crossOriginEmbedderPolicy: false,
        // Sin HTTPS local, HSTS no aplica
        strictTransportSecurity: false,
    }));

    // Sin CORS: el frontend se sirve desde el mismo origen. Así otras páginas
    // web no pueden usar este servidor local.

    app.use(createAuthMiddleware(accessPassword));
    app.use(express.json({ limit: '10kb' }));

    app.use('/api', createApiRouter({ jobs, infoCache }));

    // Frontend compilado
    const dist = config.frontendDist;
    const indexHtml = path.join(dist, 'index.html');
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    app.get(/.*/, (req, res) => {
        if (!fs.existsSync(indexHtml)) {
            return res
                .status(503)
                .type('text/plain; charset=utf-8')
                .send('El frontend no está compilado. Ejecuta "npm run build" en la carpeta frontend.');
        }
        res.set('Cache-Control', 'no-cache');
        return res.sendFile(indexHtml);
    });

    return app;
}

module.exports = { createApp };
