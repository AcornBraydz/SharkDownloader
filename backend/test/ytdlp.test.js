'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const ytDlp = require('yt-dlp-exec');
const config = require('../src/config');
const { fromYtDlpError } = require('../src/errors');
const { download, infoFromRaw } = require('../src/extractors/ytdlp');

const twitchVod = 'https://www.twitch.tv/videos/123';

test('una publicación sin video se informa como NO_VIDEO', () => {
    const err = fromYtDlpError(new Error('[twitter] No video could be found in this tweet'));
    assert.equal(err.code, 'NO_VIDEO');
    assert.equal(err.status, 422);
});

test('un fragmento ausente no se confunde con un video eliminado', () => {
    const err = fromYtDlpError(new Error('fragment 1 not found, unable to continue'), 'DOWNLOAD_FAILED');
    assert.equal(err.code, 'UPSTREAM_UNAVAILABLE');
});

test('xHamster conserva las calidades y evita duplicar los MP4 sin ancho declarado', async () => {
    const common = { ext: 'mp4', vcodec: 'h264', acodec: 'aac', filesize: 20 };
    const info = await infoFromRaw({ extractor_key: 'XHamster', formats: [
        { ...common, format_id: 'http-720', url: 'https://cdn.example/720.mp4', height: 720 },
        { ...common, format_id: 'hls-720', url: 'https://cdn.example/720.m3u8', protocol: 'm3u8_native', width: 1280, height: 720 },
        { ...common, format_id: 'http-240', url: 'https://cdn.example/240.mp4', height: 240 },
    ] });
    assert.deepEqual(info.formats.map(({ id, height, resolution }) => [id, height, resolution]), [
        ['hls-720', 720, '1280×720'], ['http-240', 240, null],
    ]);
});

function fakeChild(run) {
    const child = Promise.resolve().then(run);
    const events = new EventEmitter();
    child.once = events.once.bind(events);
    child.stdout = new PassThrough();
    return child;
}

test('un VOD de Twitch con varios fragmentos de inicialización se reintenta con FFmpeg', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shark-vod-'));
    const { tempDir, maxFileSizeBytes } = config;
    t.after(() => {
        Object.assign(config, { tempDir, maxFileSizeBytes });
        fs.rmSync(dir, { recursive: true, force: true });
    });
    Object.assign(config, { tempDir: dir, maxFileSizeBytes: 32 });
    const partial = path.join(dir, 'job.mp4.part');
    const final = path.join(dir, 'job.mp4');
    const exec = t.mock.method(ytDlp, 'exec', (_url, flags) => fakeChild(() => {
        assert.equal(flags.concurrentFragments, 4);
        assert.equal(flags.abortOnUnavailableFragments, true);
        if (!flags.downloader) {
            fs.writeFileSync(partial, 'incompleto');
            throw Object.assign(new Error('yt-dlp --max-filesize 32'), {
                stderr: 'ERROR: Initialization fragment found after media fragments, unable to download',
            });
        }
        assert.equal(fs.existsSync(partial), false);
        assert.equal(flags.downloader, 'm3u8:ffmpeg');
        assert.ok(flags.downloaderArgs.includes('ffmpeg_o:-fs 33'));
        fs.writeFileSync(final, Buffer.alloc(16));
    }));
    assert.equal(await download({ url: twitchVod, selector: '160p', jobId: 'job', onProgress() {} }), final);
    assert.equal(exec.mock.callCount(), 2);
});

test('un error de descarga con la opción --max-filesize conserva su código real', async t => {
    const exec = t.mock.method(ytDlp, 'exec', () => fakeChild(() => {
        throw Object.assign(new Error('yt-dlp --max-filesize 32'), { stderr: 'ERROR: Error de conexión' });
    }));
    await assert.rejects(download({ url: twitchVod, selector: '160p', jobId: 'job', onProgress() {} }),
        { code: 'DOWNLOAD_FAILED' });
    assert.equal(exec.mock.callCount(), 1);
});
