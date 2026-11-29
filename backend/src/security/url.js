'use strict';

const net = require('net');
const dnsCallback = require('dns');
const dns = dnsCallback.promises;
const { Agent, fetch: undiciFetch } = require('undici');
const config = require('../config');
const { appError } = require('../errors');

/**
 * Sitios soportados. La detección se hace por hostname exacto o subdominio,
 * nunca buscando el texto dentro de la URL (eso permitía SSRF con
 * URLs como http://192.168.1.1/?x=tiktok.com).
 */
const SITES = [
    { id: 'youtube', hosts: ['youtube.com', 'youtu.be', 'youtube-nocookie.com'] },
    { id: 'tiktok', hosts: ['tiktok.com'] },
    { id: 'twitch', hosts: ['twitch.tv'] },
    { id: 'kick', hosts: ['kick.com'] },
    { id: 'instagram', hosts: ['instagram.com'] },
    { id: 'facebook', hosts: ['facebook.com', 'fb.watch'] },
    { id: 'twitter', hosts: ['twitter.com', 'x.com'] },
    { id: 'reddit', hosts: ['reddit.com', 'redd.it'] },
    { id: 'vimeo', hosts: ['vimeo.com'] },
    { id: 'dailymotion', hosts: ['dailymotion.com', 'dai.ly'] },
    { id: 'fakings', hosts: ['tv.fakings.com'] },
    { id: 'pornhub', hosts: ['pornhub.com'] },
    { id: 'xnxx', hosts: ['xnxx.com', 'xnxx.es'] },
    { id: 'xvideos', hosts: ['xvideos.com', 'xvideos.es'] },
    { id: 'superporn', hosts: ['superporn.com'] },
    { id: 'xhamster', hosts: ['xhamster.com'] },
    { id: 'muyzorras', hosts: ['muyzorras.com'] },
    { id: 'videospornogratisx', hosts: ['videospornogratisx.net'] },
    { id: 'erome', hosts: ['erome.com'] },
];

const MAX_URL_LENGTH = 2048;

function hostMatches(hostname, base) {
    return hostname === base || hostname.endsWith(`.${base}`);
}

function detectSite(hostname) {
    const host = hostname.toLowerCase().replace(/\.$/, '');
    for (const site of SITES) {
        if (site.hosts.some(base => hostMatches(host, base))) return site.id;
    }
    if (config.extraAllowedHosts.some(base => hostMatches(host, base))) return 'other';
    return null;
}

/**
 * Valida la URL que manda el usuario antes de pasarla a yt-dlp o a fetch.
 * Devuelve la URL normalizada (siempre empieza con "http"), así que nunca
 * puede interpretarse como una opción de línea de comandos de yt-dlp.
 */
function validateUserUrl(input) {
    if (typeof input !== 'string') throw appError('INVALID_URL', 400);
    const raw = input.trim();
    if (!raw || raw.length > MAX_URL_LENGTH || raw.startsWith('-')) throw appError('INVALID_URL', 400);

    let parsed;
    try {
        parsed = new URL(raw);
    } catch {
        throw appError('INVALID_URL', 400);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw appError('INVALID_URL', 400);
    if (parsed.username || parsed.password) throw appError('INVALID_URL', 400);

    const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(hostname)) throw appError('UNSUPPORTED_SITE', 422);

    const site = detectSite(hostname);
    if (!site) throw appError('UNSUPPORTED_SITE', 422);

    // yt-dlp reconoce los enlaces de XNXX en www.xnxx.com y video.xnxx.com.
    if (site === 'xnxx' && !['www.xnxx.com', 'video.xnxx.com'].includes(hostname)) {
        parsed.protocol = 'https:';
        parsed.hostname = 'www.xnxx.com';
        parsed.port = '';
    }

    return { href: parsed.href, hostname: parsed.hostname, site };
}

// ---------------------------------------------------------------------------
// Bloqueo de direcciones privadas (SSRF)
// ---------------------------------------------------------------------------

const blockList = new net.BlockList();
[
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
    ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
    ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
    ['224.0.0.0', 4], ['240.0.0.0', 4],
].forEach(([addr, prefix]) => blockList.addSubnet(addr, prefix, 'ipv4'));
[
    ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
    ['64:ff9b::', 96], ['100::', 64], ['2001:db8::', 32],
].forEach(([addr, prefix]) => blockList.addSubnet(addr, prefix, 'ipv6'));

/** Convierte ::ffff:7f00:1 o ::ffff:127.0.0.1 a 127.0.0.1. */
function unmapIpv4(address) {
    const lower = address.toLowerCase();
    const dotted = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (dotted) return dotted[1];
    const hex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hex) {
        const hi = parseInt(hex[1], 16);
        const lo = parseInt(hex[2], 16);
        return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
    }
    return null;
}

function isPrivateAddress(address) {
    const mapped = unmapIpv4(address);
    if (mapped) return blockList.check(mapped, 'ipv4');
    const family = net.isIP(address);
    if (family === 4) return blockList.check(address, 'ipv4');
    if (family === 6) return blockList.check(address, 'ipv6');
    return true; // Si no es una IP válida, se trata como no permitida
}

async function assertPublicHost(hostname) {
    const host = hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host)) {
        if (isPrivateAddress(host)) throw appError('BLOCKED_ADDRESS', 403);
        return;
    }
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
        throw appError('BLOCKED_ADDRESS', 403);
    }
    let addresses;
    try {
        addresses = await dns.lookup(host, { all: true, verbatim: true });
    } catch (err) {
        throw appError('UNAVAILABLE', 502, err);
    }
    if (!addresses.length || addresses.some(a => isPrivateAddress(a.address))) {
        throw appError('BLOCKED_ADDRESS', 403);
    }
}

/**
 * Resolución DNS que se ejecuta en el momento de abrir el socket. Al validar
 * aquí (y no solo antes de llamar a fetch) se cierra la ventana de DNS
 * rebinding: la IP comprobada es exactamente la IP a la que se conecta.
 */
function guardedLookup(hostname, options, callback) {
    if (typeof options === 'function') {
        callback = options;
        options = {};
    }
    dnsCallback.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
        if (err) return callback(err);
        if (!addresses.length || addresses.some(a => isPrivateAddress(a.address))) {
            return callback(appError('BLOCKED_ADDRESS', 403));
        }
        if (options && options.all) return callback(null, addresses);
        return callback(null, addresses[0].address, addresses[0].family);
    });
}

const guardedAgent = new Agent({ connect: { lookup: guardedLookup } });

/** Busca un AppError dentro de la cadena de causas que arma undici. */
function findAppError(err) {
    for (let e = err, depth = 0; e && depth < 5; e = e.cause, depth++) {
        if (e.name === 'AppError') return e;
    }
    return null;
}

/**
 * fetch que solo habla con direcciones públicas (validadas al conectar),
 * revisa cada redirección y tiene timeout hasta recibir las cabeceras.
 */
async function safeFetch(url, options = {}) {
    const {
        method = 'GET',
        headers = {},
        signal,
        maxRedirects = 5,
        timeoutMs = config.fetchTimeoutMs,
    } = options;

    const controller = new AbortController();
    const onAbort = () => controller.abort(signal.reason);
    if (signal) {
        if (signal.aborted) controller.abort(signal.reason);
        else signal.addEventListener('abort', onAbort, { once: true });
    }

    let current = url;
    for (let hop = 0; hop <= maxRedirects; hop++) {
        let parsed;
        try {
            parsed = new URL(current);
        } catch {
            throw appError('INVALID_URL', 400);
        }
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw appError('INVALID_URL', 400);
        await assertPublicHost(parsed.hostname);

        const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
        let response;
        try {
            response = await undiciFetch(parsed.href, {
                method,
                headers,
                redirect: 'manual',
                signal: controller.signal,
                dispatcher: guardedAgent,
            });
        } catch (err) {
            const blocked = findAppError(err);
            if (blocked) throw blocked;
            if (signal && signal.aborted) throw appError('CANCELED', 499, err);
            if (controller.signal.aborted) throw appError('TIMEOUT', 504, err);
            throw appError('UNAVAILABLE', 502, err);
        } finally {
            clearTimeout(timer);
        }

        if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
            if (response.body) await response.body.cancel().catch(() => {});
            current = new URL(response.headers.get('location'), parsed).href;
            continue;
        }
        return response;
    }
    throw appError('UNAVAILABLE', 502, new Error('Demasiadas redirecciones'));
}

module.exports = {
    SITES,
    detectSite,
    validateUserUrl,
    isPrivateAddress,
    assertPublicHost,
    guardedLookup,
    safeFetch,
};
