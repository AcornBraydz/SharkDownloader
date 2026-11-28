'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeFilename } = require('../src/utils/files');
const { Semaphore } = require('../src/utils/semaphore');
const { extractVideoUrl, extractTitle, extractThumbnail } = require('../src/extractors/fakings');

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
