'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateUserUrl, isPrivateAddress, detectSite, safeFetch, guardedLookup } = require('../src/security/url');

test('acepta URLs de sitios soportados y normaliza', () => {
    const r = validateUserUrl('  https://www.youtube.com/watch?v=abc  ');
    assert.equal(r.site, 'youtube');
    assert.equal(r.href, 'https://www.youtube.com/watch?v=abc');
    assert.equal(validateUserUrl('https://vm.tiktok.com/ZM123/').site, 'tiktok');
    assert.equal(validateUserUrl('https://tv.fakings.com/video/x').site, 'fakings');
    assert.equal(validateUserUrl('https://kick.com/video/1').site, 'kick');
    assert.equal(validateUserUrl('https://www.pornhub.com/view_video.php?viewkey=abc123').site, 'pornhub');
    assert.equal(validateUserUrl('https://www.xnxx.com/video-abc123').site, 'xnxx');
    assert.equal(validateUserUrl('https://www.superporn.com/es/video/prueba').site, 'superporn');
    assert.equal(validateUserUrl('https://ar.xhamster.com/videos/prueba').site, 'xhamster');
    assert.equal(validateUserUrl('https://www.muyzorras.com/videos/prueba.shtml').site, 'muyzorras');
    assert.equal(validateUserUrl('https://www.videospornogratisx.net/prueba/').site, 'videospornogratisx');
    assert.equal(validateUserUrl('https://es.erome.com/a/example').site, 'erome');
});

test('XVideos conserva el dominio de la ficha al validar enlaces regionales', () => {
    for (const host of ['www.xvideos.es', 'xvideos.es', 'www.xvideos.com']) {
        const url = `https://${host}/video.abc123/prueba`;
        assert.deepEqual(validateUserUrl(url), { href: url, hostname: host, site: 'xvideos' });
    }
    assert.throws(() => validateUserUrl('https://xvideos.es.example.net/video.abc123/prueba'), { code: 'UNSUPPORTED_SITE' });
});

test('normaliza el dominio español de XNXX y conserva la ruta del video', () => {
    for (const host of ['www.xnxx.es', 'xnxx.es', 'video.xnxx.es', 'xnxx.com']) {
        assert.deepEqual(validateUserUrl(`https://${host}/video-abc123/prueba?from=home`), {
            href: 'https://www.xnxx.com/video-abc123/prueba?from=home',
            hostname: 'www.xnxx.com',
            site: 'xnxx',
        });
    }
    assert.equal(validateUserUrl('https://video.xnxx.com/video-abc123/prueba').hostname, 'video.xnxx.com');
});

test('rechaza inyección de argumentos de yt-dlp', () => {
    for (const bad of ['--exec=calc.exe', '-o C:\\x', '--config-locations=\\\\host\\share\\x.conf', '--batch-file=C:\\a']) {
        assert.throws(() => validateUserUrl(bad), { code: 'INVALID_URL' }, bad);
    }
});

test('rechaza protocolos y URLs inválidas', () => {
    for (const bad of ['file:///C:/Windows/win.ini', 'ftp://youtube.com/x', 'javascript:alert(1)', '', 'no es una url', 'https://user:pass@youtube.com/']) {
        assert.throws(() => validateUserUrl(bad), err => ['INVALID_URL'].includes(err.code), bad);
    }
    assert.throws(() => validateUserUrl(42), { code: 'INVALID_URL' });
    assert.throws(() => validateUserUrl(`https://youtube.com/${'a'.repeat(3000)}`), { code: 'INVALID_URL' });
});

test('no se deja engañar por el nombre del sitio dentro de la URL (SSRF)', () => {
    const tricks = [
        'http://192.168.1.1/admin?x=tv.fakings.com',
        'http://localhost:8080/tiktok.com',
        'https://tiktok.com.evil.example/video',
        'https://eviltiktok.com/video',
        'http://127.0.0.1/?u=youtube.com',
        'http://[::1]/youtube.com',
        'https://fakings.com.attacker.net/',
        'https://pornhub.com.example.net/view_video.php?viewkey=abc123',
        'https://notxnxx.com/video-abc123',
        'https://xnxx.es.example.net/video-abc123',
    ];
    for (const url of tricks) {
        assert.throws(() => validateUserUrl(url), { code: 'UNSUPPORTED_SITE' }, url);
    }
});

test('detectSite usa coincidencia exacta o de subdominio', () => {
    assert.equal(detectSite('m.youtube.com'), 'youtube');
    assert.equal(detectSite('youtube.com.'), 'youtube');
    assert.equal(detectSite('notyoutube.com'), null);
    assert.equal(detectSite('www.tiktok.com'), 'tiktok');
});

test('isPrivateAddress detecta rangos internos, incluidos IPv4 mapeados en IPv6', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.0.10', '169.254.169.254', '0.0.0.0', '100.64.0.1', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:c0a8:101']) {
        assert.equal(isPrivateAddress(ip), true, ip);
    }
    for (const ip of ['8.8.8.8', '142.250.72.14', '2606:4700:4700::1111']) {
        assert.equal(isPrivateAddress(ip), false, ip);
    }
});

test('guardedLookup rechaza IPs privadas al momento de conectar (anti DNS rebinding)', async () => {
    const lookup = host => new Promise(resolve => guardedLookup(host, { all: false }, (err, address) => resolve({ err, address })));
    for (const host of ['127.0.0.1', '10.0.0.5', '::1']) {
        const { err } = await lookup(host);
        assert.equal(err && err.code, 'BLOCKED_ADDRESS', host);
    }
    const { err, address } = await lookup('8.8.8.8');
    assert.equal(err, null);
    assert.equal(address, '8.8.8.8');
});

test('safeFetch bloquea direcciones privadas antes de conectar', async () => {
    await assert.rejects(safeFetch('http://127.0.0.1:1/'), { code: 'BLOCKED_ADDRESS' });
    await assert.rejects(safeFetch('http://localhost/'), { code: 'BLOCKED_ADDRESS' });
    await assert.rejects(safeFetch('http://[::ffff:7f00:1]/'), { code: 'BLOCKED_ADDRESS' });
    await assert.rejects(safeFetch('file:///etc/passwd'), { code: 'INVALID_URL' });
});
