'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const ffmpeg = require('ffmpeg-static');
const security = require('../src/security/url');

test('mide el MP4 con el índice al final y un clip HLS con rangos de bytes', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'shark-medios-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const mp4Path = join(dir, 'video.mp4');
    const tsPath = join(dir, 'video.ts');
    const generate = ['-v', 'error', '-f', 'lavfi', '-i', 'color=size=640x352:rate=25', '-t', '0.4'];
    execFileSync(ffmpeg, [...generate, '-c:v', 'mpeg4', mp4Path]);
    execFileSync(ffmpeg, [...generate, '-c:v', 'mpeg2video', tsPath]);
    const mp4 = readFileSync(mp4Path);
    const moov = mp4.indexOf('moov') - 4;
    assert.ok(moov > 0);
    const padding = Buffer.alloc(300_000);
    padding.writeUInt32BE(padding.length);
    padding.write('free', 4);
    const padded = Buffer.concat([mp4.subarray(0, moov), padding, mp4.subarray(moov)]);
    const ts = readFileSync(tsPath);
    const prefix = Buffer.alloc(4096);
    const manifest = Buffer.from(`#EXTM3U\n#EXT-X-BYTERANGE:${ts.length}@${prefix.length}\n#EXTINF:0.4,\nvideo.ts\n#EXT-X-ENDLIST\n`);
    const assets = new Map([
        ['/video.mp4', padded], ['/index.m3u8', manifest], ['/video.ts', Buffer.concat([prefix, ts])],
    ]);
    const fetch = t.mock.method(security, 'safeFetch', async (url, { headers }) => {
        const asset = assets.get(new URL(url).pathname);
        assert.ok(asset);
        assert.equal(headers.Cookie, undefined);
        const [, start, end] = headers.Range.match(/bytes=(\d+)-(\d+)/);
        const bytes = asset.subarray(Number(start), Number(end) + 1);
        return new Response(bytes, { status: 206, headers: {
            'Content-Range': `bytes ${start}-${Number(start) + bytes.length - 1}/${asset.length}`,
        } });
    });
    const { probeMedia, probeLocalVideo } = require('../src/utils/mediaProbe');
    const { verifyDownload } = require('../src/services/downloadRunner');
    assert.deepEqual(await probeLocalVideo(mp4Path), { width: 640, height: 352 });
    assert.equal(await verifyDownload(mp4Path, { resolution: '640×352', height: 352 }), null);
    assert.equal(await verifyDownload(mp4Path, { height: 352 }), null);
    assert.deepEqual(await verifyDownload(mp4Path, { resolution: '1080×1920', height: 1080 }), {
        expected: '1080×1920', actual: '640×352',
    });
    assert.deepEqual(await verifyDownload(join(dir, 'missing.mp4'), { height: 720 }), {
        expected: '720p', actual: null,
    });
    assert.deepEqual(await probeMedia('https://cdn.example/video.mp4'), {
        width: 640, height: 352, filesize: padded.length,
    });
    assert.deepEqual(await probeMedia('https://cdn.example/index.m3u8', { hls: true, headers: { Cookie: 'privada' } }), {
        width: 640, height: 352, filesize: ts.length,
    });
    assert.equal(fetch.mock.calls[3].arguments[1].headers.Range, `bytes=4096-${4096 + ts.length - 1}`);
});
