'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const library = require('@tobyg74/tiktok-api-dl');
const mediaProbe = require('../src/utils/mediaProbe');
const ytdlp = require('../src/extractors/ytdlp');

test('TikTok combina y ordena calidades sin sustituirlas por el archivo de 576p', async t => {
    const url = 'https://www.tiktok.com/@test/video/123';
    const directUrl = 'https://example.com/no-watermark.mp4';
    const direct = t.mock.method(library, 'Downloader', async () => ({
        status: 'success', result: { type: 'video', video: { playAddr: [directUrl] }, desc: 'De respaldo' },
    }));
    t.mock.method(mediaProbe, 'probeMedia', async () => ({ width: 576, height: 1024, filesize: 42 }));
    const variant = (format_id, width, height, extra = {}) => ({
        format_id, width, height, ext: 'mp4', acodec: 'aac', vcodec: 'h264', filesize: 100, ...extra,
    });
    const raw = t.mock.method(ytdlp, 'getRawInfo', async () => ({
        title: 'TikTok', formats: [
            variant('low', 360, 640),
            variant('watermarked-hd', 1080, 1920, { format_note: 'watermarked' }),
            variant('hd', 1080, 1920, { vcodec: 'h265' }),
            variant('medium', 576, 1024),
            variant('720', 720, 1280, { format_note: 'watermarked' }),
            variant('unsupported', 2160, 3840, { format_note: 'UNPLAYABLE' }),
        ],
    }));
    const { getInfo } = require('../src/extractors/tiktok');

    const info = await getInfo(url);
    assert.deepEqual(info.formats.map(({ id, height, note }) => [id, height, note]), [
        ['hd', 1080, undefined],
        ['720', 720, 'Con marca de agua'],
        ['tiktok_direct', 576, 'Sin marca de agua'],
        ['low', 360, undefined],
    ]);
    assert.equal(info.formats[0].selector, 'hd');
    assert.equal(info.preview.url, directUrl);

    raw.mock.mockImplementationOnce(async () => { throw new Error('yt-dlp no disponible'); });
    assert.deepEqual((await getInfo(url)).formats.map(format => format.id), ['tiktok_direct']);

    direct.mock.mockImplementationOnce(async () => ({ status: 'error' }));
    assert.deepEqual((await getInfo(url)).formats.map(format => format.id), ['hd', '720', 'medium', 'low']);
});
