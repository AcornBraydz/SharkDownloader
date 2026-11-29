'use strict';

/**
 * Error con código estable y mensaje en español apto para mostrar al usuario.
 */
class AppError extends Error {
    constructor(code, message, status = 400, cause) {
        super(message);
        this.name = 'AppError';
        this.code = code;
        this.status = status;
        if (cause) this.cause = cause;
    }
}

const MESSAGES = {
    INVALID_URL: 'La URL no es válida. Debe empezar con http:// o https://.',
    UNSUPPORTED_SITE: 'Este sitio no está soportado.',
    BLOCKED_ADDRESS: 'La dirección apunta a una red privada y no está permitida.',
    PRIVATE_VIDEO: 'El video es privado o requiere iniciar sesión.',
    UNAVAILABLE: 'El video no está disponible (eliminado, bloqueado en tu región o inexistente).',
    LOGIN_REQUIRED: 'La plataforma pide iniciar sesión o verificar que no eres un bot. Intenta más tarde.',
    UPSTREAM_RATE_LIMIT: 'La plataforma está limitando las peticiones. Intenta en unos minutos.',
    UPSTREAM_UNAVAILABLE: 'La plataforma no pudo entregar el video completo. Intenta de nuevo más tarde.',
    NO_VIDEO: 'No se encontró un video descargable en ese enlace.',
    TIMEOUT: 'La operación tardó demasiado y se canceló.',
    TOO_LARGE: 'El archivo supera el tamaño máximo permitido.',
    QUEUE_FULL: 'La cola de descargas está llena. Intenta en unos minutos.',
    TOO_MANY_JOBS: 'Ya tienes demasiadas descargas en curso. Espera a que terminen.',
    DISK_FULL: 'El servidor no tiene espacio suficiente en disco.',
    INFO_EXPIRED: 'La información del video expiró. Vuelve a analizar la URL.',
    INVALID_FORMAT: 'El formato elegido no es válido para este video.',
    FORMAT_UNAVAILABLE: 'Ese formato ya no está disponible. Vuelve a analizar el video o elige otra calidad.',
    JOB_NOT_FOUND: 'La descarga no existe o ya expiró.',
    FILE_NOT_READY: 'El archivo todavía no está listo o ya expiró.',
    CANCELED: 'Descarga cancelada.',
    PREVIEW_UNAVAILABLE: 'La vista previa no está disponible para este video.',
    DOWNLOAD_FAILED: 'La descarga falló.',
    EXTRACTION_FAILED: 'No se pudo obtener la información del video.',
    BUSY: 'El servidor está ocupado. Intenta en unos segundos.',
};

function appError(code, status, cause) {
    return new AppError(code, MESSAGES[code] || MESSAGES.DOWNLOAD_FAILED, status, cause);
}

/**
 * Traduce el stderr de yt-dlp a un AppError entendible.
 */
function fromYtDlpError(err, fallbackCode = 'EXTRACTION_FAILED') {
    if (err instanceof AppError) return err;
    if (err && err.timedOut) return appError('TIMEOUT', 504, err);
    if (err && err.isCanceled) return appError('CANCELED', 499, err);
    const text = `${(err && err.stderr) || ''} ${(err && err.message) || ''}`;
    if (/private video|this video is private|login required|account is private/i.test(text)) return appError('PRIVATE_VIDEO', 422, err);
    if (/sign in to confirm|confirm you.?re not a bot|cookies/i.test(text)) return appError('LOGIN_REQUIRED', 422, err);
    if (/HTTP Error 429|too many requests/i.test(text)) return appError('UPSTREAM_RATE_LIMIT', 503, err);
    if (/unsupported url|no suitable extractor/i.test(text)) return appError('UNSUPPORTED_SITE', 422, err);
    if (/requested format is not available/i.test(text)) return appError('FORMAT_UNAVAILABLE', 409, err);
    if (/no video (?:could be )?found in this (?:post|tweet)/i.test(text)) return appError('NO_VIDEO', 422, err);
    if (/HTTP Error 50[0234]|fragment \d+ not found, unable to continue|could not resolve host|connection (?:reset|timed out|aborted)|unable to download (?:video data|fragment).*HTTP Error (?:401|403|404|410)/i.test(text)) {
        return appError('UPSTREAM_UNAVAILABLE', 502, err);
    }
    if (/video unavailable|not available|has been removed|does not exist|HTTP Error 404|geo.?restrict/i.test(text)) return appError('UNAVAILABLE', 422, err);
    if (/File is larger than max-filesize/i.test(`${text} ${err?.stdout || ''}`)) return appError('TOO_LARGE', 413, err);
    return appError(fallbackCode, 502, err);
}

module.exports = { AppError, appError, fromYtDlpError, MESSAGES };
