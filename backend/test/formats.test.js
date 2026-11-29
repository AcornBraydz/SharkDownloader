'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { qualityLabel, buildFormats, pickPreviewFormat, toPublicFormat } = require('../src/extractors/formats');

test('qualityLabel usa nombres estándar y conserva las resoluciones no estándar', () => {
    assert.equal(qualityLabel(2160), '4K (2160p)');
    assert.equal(qualityLabel(1080), 'Full HD (1080p)');
    assert.equal(qualityLabel(1072), '1072p');
    assert.equal(qualityLabel(2048), '2048p');
    assert.equal(qualityLabel(720), 'HD (720p)');
    assert.equal(qualityLabel(160), '160p');
    assert.equal(qualityLabel(100), '100p');
    assert.equal(qualityLabel(0), 'Resolución desconocida');
    assert.equal(qualityLabel(undefined), 'Resolución desconocida');
});

test('conserva formatos vertical y horizontal con el mismo lado corto', () => {
    const formats = buildFormats({ formats: [
        { format_id: 'horizontal', resolution: '1920 × 1080', ext: 'mp4' },
        { format_id: 'vertical', width: 1080, height: 1920, ext: 'mp4' },
    ] });
    assert.deepEqual(formats.map(f => f.label), [
        'Full HD (1080p) · 1920×1080',
        'Full HD (1080p) · 1080×1920',
    ]);
});

test('un video vertical 1080x1920 es 1080p, no 2K', () => {
    const [f] = buildFormats({ duration: 10, formats: [{ format_id: 'a', width: 1080, height: 1920, vcodec: 'avc1', acodec: 'mp4a', ext: 'mp4', filesize: 1000 }] });
    assert.equal(f.label, 'Full HD (1080p)');
});

test('resolución "1920x1080" sin height se lee como 1080p', () => {
    const [f] = buildFormats({ formats: [{ format_id: 'a', resolution: '1920x1080', vcodec: 'avc1', acodec: 'mp4a', ext: 'mp4' }] });
    assert.equal(f.label, 'Full HD (1080p)');
});

test('un format_id con bitrate (hls-2176) ya no se etiqueta como 4K', () => {
    const [f] = buildFormats({ formats: [{ format_id: 'hls-2176', vcodec: 'avc1', acodec: 'mp4a', ext: 'mp4', url: 'https://x/sd/y.m3u8', protocol: 'm3u8_native' }] });
    assert.equal(f.label, 'Resolución desconocida');
    assert.equal(f.height, null);
});

test('formatos solo-video se combinan con el mejor audio y suman su tamaño', () => {
    const formats = buildFormats({
        duration: 100,
        formats: [
            { format_id: '140', vcodec: 'none', acodec: 'mp4a.40.2', ext: 'm4a', filesize: 1_000_000, abr: 128 },
            { format_id: '137', vcodec: 'avc1.640028', acodec: 'none', ext: 'mp4', height: 1080, width: 1920, filesize: 50_000_000 },
        ],
    });
    assert.equal(formats.length, 1);
    assert.equal(formats[0].selector, '137+bestaudio[ext=m4a]/137+bestaudio/137');
    assert.equal(formats[0].filesize, 51_000_000);
    assert.equal(formats[0].filesizeApprox, true);
    assert.equal(formats[0].ext, 'mp4');
});

test('Vimeo combina el audio aunque el manifiesto no indique su códec', () => {
    const [format] = buildFormats({ formats: [
        { format_id: 'audio-high-English', vcodec: 'none', protocol: 'm3u8_native', ext: 'mp4' },
        { format_id: 'hls-360', height: 360, acodec: 'none', protocol: 'm3u8_native', ext: 'mp4' },
    ] });
    assert.equal(format.selector, 'hls-360+bestaudio[ext=m4a]/hls-360+bestaudio/hls-360');
});

test('sin pista de audio separada no se pide "+bestaudio" (caso Instagram)', () => {
    const formats = buildFormats({
        formats: [
            { format_id: '0', ext: 'mp4', protocol: 'https', acodec: 'none', url: 'https://cdn/0.mp4' },
            { format_id: 'dash-1v', ext: 'mp4', protocol: 'https', vcodec: 'avc1', acodec: 'none', width: 640, height: 640, url: 'https://cdn/d.mp4' },
        ],
    });
    for (const f of formats) {
        assert.doesNotMatch(f.selector, /bestaudio/, f.id);
        assert.equal(f.hasAudio, true, f.id);
    }
    const preview = pickPreviewFormat({ formats: [{ format_id: '0', ext: 'mp4', protocol: 'https', acodec: 'none', height: 640, url: 'https://cdn/0.mp4' }] });
    assert.equal(preview.url, 'https://cdn/0.mp4');
});

test('el selector con audio siempre tiene respaldo al video solo', () => {
    const [f] = buildFormats({ formats: [
        { format_id: 'a', vcodec: 'none', acodec: 'mp4a', ext: 'm4a' },
        { format_id: 'v', vcodec: 'avc1', acodec: 'none', ext: 'mp4', height: 720 },
    ] });
    assert.equal(f.selector, 'v+bestaudio[ext=m4a]/v+bestaudio/v');
});

test('un tamaño conocido solo para el video no se publica como tamaño de la fusión', () => {
    const [f] = buildFormats({ formats: [
        { format_id: 'a', vcodec: 'none', acodec: 'mp4a', ext: 'm4a' },
        { format_id: 'v', vcodec: 'avc1', acodec: 'none', ext: 'mp4', height: 1080, filesize: 2500 },
    ] });
    assert.equal(f.filesize, null);
    assert.equal(f.filesizeApprox, true);
});

test('por cada calidad se prefiere H.264 y luego mayor bitrate', () => {
    const formats = buildFormats({
        formats: [
            { format_id: 'av1', vcodec: 'av01.0.08M', acodec: 'none', height: 1080, tbr: 3000, ext: 'mp4' },
            { format_id: 'vp9', vcodec: 'vp9', acodec: 'none', height: 1080, tbr: 2500, ext: 'webm' },
            { format_id: 'h264-low', vcodec: 'avc1', acodec: 'none', height: 1080, tbr: 2000, ext: 'mp4' },
            { format_id: 'h264-high', vcodec: 'avc1', acodec: 'none', height: 1080, tbr: 4000, ext: 'mp4' },
            { format_id: '720', vcodec: 'avc1', acodec: 'none', height: 720, tbr: 1500, ext: 'mp4' },
        ],
    });
    assert.deepEqual(formats.map(f => f.id), ['h264-high', '720']);
});

test('se conserva la extensión real de formatos con audio incluido', () => {
    const [f] = buildFormats({ formats: [{ format_id: '43', vcodec: 'vp8', acodec: 'vorbis', ext: 'webm', height: 360 }] });
    assert.equal(f.ext, 'webm');
});

test('excluye storyboards y mhtml; tamaño sin datos queda en null', () => {
    const formats = buildFormats({
        formats: [
            { format_id: 'sb0', ext: 'mhtml', vcodec: 'none', acodec: 'none', format_note: 'storyboard' },
            { format_id: 'x', vcodec: 'avc1', acodec: 'mp4a', ext: 'mp4', height: 480 },
        ],
    });
    assert.deepEqual(formats.map(f => f.id), ['x']);
    assert.equal(formats[0].filesize, null);
});

test('estima tamaño con bitrate y duración, marcado como aproximado', () => {
    const [f] = buildFormats({ duration: 60, formats: [{ format_id: 'x', vcodec: 'avc1', acodec: 'mp4a', ext: 'mp4', height: 720, tbr: 1000 }] });
    assert.equal(f.filesize, 7_500_000);
    assert.equal(f.filesizeApprox, true);
});

test('vista previa: MP4 progresivo por HTTP, cercano a 480p; nada si solo hay HLS', () => {
    const preview = pickPreviewFormat({
        formats: [
            { format_id: '18', vcodec: 'avc1', acodec: 'mp4a', ext: 'mp4', height: 360, protocol: 'https', url: 'https://cdn/18' },
            { format_id: '22', vcodec: 'avc1', acodec: 'mp4a', ext: 'mp4', height: 720, protocol: 'https', url: 'https://cdn/22' },
            { format_id: '137', vcodec: 'avc1', acodec: 'none', ext: 'mp4', height: 1080, protocol: 'https', url: 'https://cdn/137' },
        ],
    });
    assert.equal(preview.url, 'https://cdn/18');
    assert.equal(pickPreviewFormat({ formats: [{ format_id: 'hls', vcodec: 'avc1', acodec: 'mp4a', ext: 'mp4', protocol: 'm3u8_native', url: 'https://x/a.m3u8' }] }), null);
});

test('miniatura: usa thumbnail, luego thumbnails[], y reconstruye la de Twitch', () => {
    const { pickThumbnail } = require('../src/extractors/ytdlp');
    assert.equal(pickThumbnail({ thumbnail: 'https://a/t.jpg' }), 'https://a/t.jpg');
    assert.equal(pickThumbnail({ thumbnail: 'http://a/t.jpg', thumbnails: [{ url: 'https://a/f.jpg' }] }), 'https://a/f.jpg');
    assert.equal(pickThumbnail({ thumbnails: [{ url: 'https://a/1.jpg' }, { url: 'https://a/2.jpg' }] }), 'https://a/2.jpg');
    assert.equal(
        pickThumbnail({ extractor_key: 'TwitchVod', formats: [{ url: 'https://d2nvs31859zcd8.cloudfront.net/abc123_canal_456/chunked/index-dvr.m3u8' }] }),
        'https://static-cdn.jtvnw.net/cf_vods/d2nvs31859zcd8/abc123_canal_456/thumb/thumb0-640x360.jpg',
    );
    assert.equal(pickThumbnail({ extractor_key: 'Youtube', formats: [] }), '');
});

test('usa la miniatura pública de un VOD de Kick si yt-dlp no la devuelve', () => {
    const { pickThumbnail } = require('../src/extractors/ytdlp');
    const id = '01a22350-c2a8-7a62-a71a-3155aa811a75';
    assert.equal(pickThumbnail({ extractor_key: 'KickVOD', id, thumbnails: [{}] }),
        `https://web.kick.com/api/v1/videos/${id}/thumbnail.jpeg`);
    assert.equal(pickThumbnail({ extractor_key: 'KickVOD', id: '../otro' }), '');
    assert.equal(pickThumbnail({ extractor_key: 'KickClip', id }), '');
});

test('toPublicFormat no expone URLs ni selectores internos', () => {
    const [f] = buildFormats({ formats: [{ format_id: 'x', vcodec: 'avc1', acodec: 'none', ext: 'mp4', height: 720, url: 'https://secret/cdn' }] });
    const pub = toPublicFormat(f);
    assert.equal(pub.url, undefined);
    assert.equal(pub.selector, undefined);
    assert.equal(pub.headers, undefined);
});
