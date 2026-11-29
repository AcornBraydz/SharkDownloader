'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeFilename } = require('../src/utils/files');
const { Semaphore } = require('../src/utils/semaphore');
const { extractPlayer, extractVideoUrl, extractTitle, extractThumbnail } = require('../src/extractors/fakings');
const superporn = require('../src/extractors/superporn');
const muyzorras = require('../src/extractors/muyzorras');
const videospornogratisx = require('../src/extractors/videospornogratisx');
const erome = require('../src/extractors/erome');

test('sanitizeFilename elimina caracteres peligrosos y nombres reservados', () => {
    assert.equal(sanitizeFilename('a/b\\c:d*e?f"g<h>i|j', 'mp4'), 'a-b-c-d-e-f-g-h-i-j.mp4');
    assert.equal(sanitizeFilename('con', 'mp4'), '_con.mp4');
    assert.equal(sanitizeFilename('  título\u0000 con\ncontrol...  ', 'webm'), 'título con control.webm');
    assert.equal(sanitizeFilename('', 'mp4'), 'video.mp4');
    assert.equal(sanitizeFilename('x'.repeat(400), 'mp4').length, 154);
    assert.equal(sanitizeFilename('ok', '../../evil'), 'ok.evil');
});

test('Semaphore limita concurrencia y rechaza cuando la espera está llena', async () => {
    const sem = new Semaphore(1, 1);
    const r1 = await sem.acquire();
    const pending = sem.acquire();
    await assert.rejects(sem.acquire(), { code: 'BUSY' });
    r1();
    const r2 = await pending;
    r2();
    assert.equal(sem.running, 0);
});

test('Fakings: prefiere og:video y descarta tráileres', () => {
    const html = `
        <meta property="og:title" content="Título real">
        <a href="https://cdn.example.com/trailer_123.mp4">trailer</a>
        <meta property="og:video" content="https://cdn.example.com/full_123.mp4?token=a\\u0026b=c">`;
    assert.equal(extractVideoUrl(html), 'https://cdn.example.com/full_123.mp4?token=a&b=c');
    assert.equal(extractTitle(html, 'https://tv.fakings.com/video/slug'), 'Título real');

    const noOg = '<script>var a="https://cdn.example.com/trailer.mp4"; var b="https://cdn.example.com/video.mp4";</script>';
    assert.equal(extractVideoUrl(noOg), 'https://cdn.example.com/video.mp4');
    assert.equal(extractVideoUrl('<p>nada</p>'), null);
});

test('Fakings: admite la portada relativa que usa el reproductor', () => {
    assert.equal(extractThumbnail('<video poster="/portadas/video.jpg?abc=1&amp;xyz=2"></video>',
        'https://tv.fakings.com/video/slug'), 'https://tv.fakings.com/portadas/video.jpg?abc=1&xyz=2');
});

test('Fakings: identifica el reproductor público de la ficha en los datos de Next.js', () => {
    const bunnyId = '12345678-1234-1234-1234-123456789abc';
    const selected = { videoSlug: 'ejemplo', product: 'fakings', videoType: 'tube', videoId: 7,
        videoUrl: 'https://player.faknetworks.com/tools/player?file=ejemplo', bunnyId };
    const unrelated = { ...selected, videoSlug: 'otro', videoId: 8 };
    const markup = player => `<script>self.__next_f.push(${JSON.stringify([1, JSON.stringify([unrelated, player])])})</script>`;
    const url = 'https://tv.fakings.com/video/ejemplo';

    assert.deepEqual(extractPlayer(markup(selected), url), { id: 7, bunnyId });
    assert.deepEqual(extractPlayer(markup({ ...selected, videoType: 'premium' }), url), { premium: true });
    assert.equal(extractPlayer(markup({ ...selected, bunnyId: '../otro' }), url), null);
});

test('Superporn: recoge solo MP4 válidos del reproductor principal', () => {
    const html = `
        <video id="preview"><source src="https://cdn.superporn.com/preview.mp4"></video>
        <video id="superporn_player" data-video-duration="80" poster="/cover.jpg">
            <source src="https://superporn.com.example.net/otro.mp4">
            <source src="https://cdn.superporn.com/video.mp4?token=abc&amp;expires=123">
            <source src="https://cdn.superporn.com/video.mp4?token=abc&amp;expires=123">
        </video>`;
    const info = superporn.extractPlayer(html, 'https://www.superporn.com/es/video/prueba');
    assert.deepEqual(info, {
        urls: ['https://cdn.superporn.com/video.mp4?token=abc&expires=123'],
        duration: 80, thumbnail: 'https://www.superporn.com/cover.jpg',
    });
});

test('MuyZorras: identifica el video incrustado de Pornhub e ignora otros iframes', () => {
    const page = 'https://www.muyzorras.com/videos/prueba.shtml';
    const html = `
        <iframe src="https://pornhub.com.example.net/embed/anuncio"></iframe>
        <iframe data-src="//pornhub.com/embed/abc123" src="about:blank"></iframe>`;
    assert.equal(muyzorras.extractEmbeddedVideo(html, page), 'https://www.pornhub.com/view_video.php?viewkey=abc123');
    assert.equal(muyzorras.extractEmbeddedVideo('<iframe src="https://pornhub.com/canales"></iframe>', page), null);
});

test('Videospornogratisx: encuentra el reproductor local y sus fuentes de video', () => {
    const page = 'https://www.videospornogratisx.net/prueba/';
    const html = `
        <iframe src="https://videospornogratisx.net.example/embed/12"></iframe>
        <iframe src="/embed/42"></iframe>`;
    const embed = videospornogratisx.extractEmbed(html, page);
    assert.equal(embed, 'https://www.videospornogratisx.net/embed/42');
    const player = `<script>var config = {
        video_url: '/get_file/3/test/?v-acctoken=a&amp;other=b',
        video_alt_url: 'https://cdn.example/get_file/ad/',
        video_alt_url2: '/get_file/3/test-hd/?v-acctoken=c',
        video_url_text: '480p'
    };</script>`;
    assert.deepEqual(videospornogratisx.extractSources(player, embed), [
        'https://www.videospornogratisx.net/get_file/3/test/?v-acctoken=a&other=b',
        'https://www.videospornogratisx.net/get_file/3/test-hd/?v-acctoken=c',
    ]);
});

test('Erome conserva el orden de los videos y une las fuentes de sus reproductores duplicados', () => {
    const html = `
        <video id="player-lg-12"><source src="https://v84.erome.com/clip.mp4?x=1&amp;y=2"></video>
        <video id="player-12">
            <source src="https://v84.erome.com/clip.mp4?x=1&amp;y=2">
            <source src="https://v84.erome.com/clip-hd.mp4">
        </video>
        <video id="player-13"><source src="https://v84.erome.com.example/ad.mp4"></video>
        <video id="player-14" src="https://v84.erome.com/another.mp4"></video>`;
    assert.deepEqual(erome.extractClips(html, 'https://es.erome.com/a/example'), [
        { id: '12', urls: ['https://v84.erome.com/clip.mp4?x=1&y=2', 'https://v84.erome.com/clip-hd.mp4'] },
        { id: '14', urls: ['https://v84.erome.com/another.mp4'] },
    ]);
});
