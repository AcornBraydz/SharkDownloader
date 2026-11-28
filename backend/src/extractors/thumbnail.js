'use strict';

/** Devuelve una URL de miniatura que la interfaz puede cargar. */
function thumbnailUrl(value, base) {
    if (typeof value !== 'string' || !value.trim()) return '';
    try {
        const url = new URL(value, base);
        if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
    } catch {
        // Si la URL no sirve, el extractor puede intentar otra miniatura.
    }
    return '';
}

module.exports = { thumbnailUrl };
