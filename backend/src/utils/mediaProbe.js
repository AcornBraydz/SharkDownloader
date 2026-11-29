'use strict';

const { execFile } = require('node:child_process');
const ffmpegPath = require('ffmpeg-static');
const { safeFetch } = require('../security/url');
const { track } = require('./process');

const SAMPLE_BYTES = 256 * 1024;
const PROBE_TIMEOUT_MS = 5000;
const MEDIA_HEADERS = new Set(['user-agent', 'referer', 'origin', 'accept', 'accept-language']);

async function readSample(url, { headers, signal, start = 0, length = SAMPLE_BYTES }) {
    const response = await safeFetch(url, {
        signal,
        headers: { ...headers, Range: `bytes=${start}-${start + length - 1}`, 'Accept-Encoding': 'identity' },
    });
    const range = response.headers.get('content-range')?.match(/^bytes (\d+)-\d+\/(\d+|\*)$/i);
    if (!response.body) return null;
    if (!(response.status === 206 && Number(range?.[1]) === start) && !(response.status === 200 && !start)) {
        await response.body.cancel().catch(() => {});
        return null;
    }

    const reader = response.body.getReader();
    const chunks = [];
    let remaining = length;
    try {
        while (remaining) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = value.subarray(0, remaining);
            chunks.push(chunk);
            remaining -= chunk.length;
        }
    } finally {
        await reader.cancel().catch(() => {});
    }
    const total = Number(range?.[2] || (response.status === 200 && response.headers.get('content-length')));
    return { bytes: Buffer.concat(chunks), filesize: total > 0 ? total : null, url: response.url || url };
}

function probeDimensions(bytes, signal) {
    if (!ffmpegPath || !bytes.length || signal.aborted) return Promise.resolve({});
    return new Promise(resolve => {
        // FFmpeg recibe bytes acotados por stdin. Todas las peticiones de red pasan por safeFetch.
        const child = track(execFile(ffmpegPath, [
            '-hide_banner', '-protocol_whitelist', 'pipe', '-i', 'pipe:0',
            '-map', '0:v:0', '-frames:v', '1', '-c', 'copy', '-f', 'null', '-',
        ], { windowsHide: true, signal, timeout: 2000 }, (_err, _stdout, stderr) => {
            resolve(videoDimensions(stderr));
        }));
        child.stdin.on('error', () => {});
        child.stdin.end(bytes);
    });
}

function videoDimensions(output) {
    const video = output.match(/^[ \t]*Stream #.*Video:.*(?:\r?\n(?![ \t]*Stream #).*)*/m)?.[0];
    const size = video?.split('\n')[0].match(/\b([1-9]\d{1,4})x([1-9]\d{1,4})\b/);
    if (!size) return {};
    const width = Number(size[1]);
    const height = Number(size[2]);
    const rotation = Number(video.match(/displaymatrix: rotation of (-?\d+(?:\.\d+)?)/)?.[1]);
    return Math.abs(rotation % 180) === 90 ? { width: height, height: width } : { width, height };
}

/** Lee las dimensiones del video descargado usando solo el archivo local. */
function probeLocalVideo(file, signal) {
    if (!ffmpegPath || signal?.aborted) return Promise.resolve({});
    return new Promise(resolve => {
        track(execFile(ffmpegPath, [
            '-hide_banner', '-nostdin', '-protocol_whitelist', 'file',
            '-format_whitelist', 'mov,matroska,webm,avi,flv,mpegts,mpeg,ogg,asf', '-i', file,
            '-map', '0:v:0', '-frames:v', '1', '-c', 'copy', '-f', 'null', '-',
        ], { windowsHide: true, signal, timeout: 5000 }, (err, _stdout, stderr) => {
            resolve(err ? {} : videoDimensions(stderr));
        }));
    });
}

function* mp4Boxes(bytes) {
    for (let offset = 0; offset + 8 <= bytes.length;) {
        const type = bytes.toString('ascii', offset + 4, offset + 8);
        let size = bytes.readUInt32BE(offset);
        const headerSize = size === 1 ? 16 : 8;
        if (offset + headerSize > bytes.length) return;
        if (size === 1) size = Number(bytes.readBigUInt64BE(offset + 8));
        if (size === 0) size = bytes.length - offset;
        const end = offset + size;
        if (size < headerSize || !Number.isSafeInteger(end)) return;
        yield { type, end, data: bytes.subarray(offset + headerSize, end) };
        offset = end;
    }
}

function findBox(bytes, type) {
    for (const box of mp4Boxes(bytes)) if (box.type === type) return box;
    return null;
}

function mp4Dimensions(moov) {
    for (const track of mp4Boxes(moov)) {
        if (track.type !== 'trak') continue;
        const header = findBox(track.data, 'tkhd')?.data;
        const media = findBox(track.data, 'mdia')?.data;
        const handler = media && findBox(media, 'hdlr')?.data;
        if (handler?.toString('ascii', 8, 12) !== 'vide' || !header) continue;
        const matrix = header[0] === 1 ? 52 : 40;
        if (header.length < matrix + 44) continue;
        const mediaInfo = findBox(media, 'minf')?.data;
        const sampleTable = mediaInfo && findBox(mediaInfo, 'stbl')?.data;
        const descriptions = sampleTable && findBox(sampleTable, 'stsd')?.data;
        const entry = descriptions && mp4Boxes(descriptions.subarray(8)).next().value?.data;
        // stsd contiene píxeles codificados. tkhd puede contener el tamaño de presentación.
        const storedWidth = entry?.length >= 28 ? entry.readUInt16BE(24) : 0;
        const storedHeight = entry?.length >= 28 ? entry.readUInt16BE(26) : 0;
        const width = storedWidth || header.readUInt16BE(matrix + 36);
        const height = storedHeight || header.readUInt16BE(matrix + 40);
        if (!width || !height) continue;
        const rotated = header.readInt32BE(matrix) === 0 && header.readInt32BE(matrix + 16) === 0;
        return rotated ? { width: height, height: width } : { width, height };
    }
    return {};
}

async function probeFile(sample, options) {
    if (sample.bytes.toString('ascii', 4, 8) !== 'ftyp') {
        return { ...await probeDimensions(sample.bytes, options.signal), filesize: sample.filesize };
    }
    let next = 0;
    for (const box of mp4Boxes(sample.bytes)) {
        if (box.type === 'moov') return { ...mp4Dimensions(box.data), filesize: sample.filesize };
        next = box.end;
    }
    // mdat puede ocupar casi todo el archivo. Pide solo el inicio del cuadro siguiente.
    const tail = next >= sample.bytes.length && next < sample.filesize
        ? await readSample(sample.url, { ...options, start: next }).catch(() => null)
        : null;
    const moov = tail && findBox(tail.bytes, 'moov');
    return { ...(moov ? mp4Dimensions(moov.data) : {}), filesize: sample.filesize };
}

async function probeHls(sample, options) {
    const playlist = sample.bytes.toString('utf8');
    if (!playlist.startsWith('#EXTM3U') || /#EXT-X-STREAM-INF:|#EXT-X-KEY:(?!METHOD=NONE)/.test(playlist)) return {};

    const lines = playlist.split(/\r?\n/).map(line => line.trim());
    const first = lines.findIndex(line => line && !line.startsWith('#'));
    if (first < 0) return {};
    const firstTags = lines.slice(0, first);
    const map = firstTags.find(line => line.startsWith('#EXT-X-MAP:'));
    const init = map?.match(/\bURI="([^"]+)"/)?.[1];
    const segment = init ?? lines[first];
    const range = init ? map.match(/\bBYTERANGE="(\d+)(?:@(\d+))?"/) :
        firstTags.find(line => line.startsWith('#EXT-X-BYTERANGE:'))?.match(/:(\d+)(?:@(\d+))?$/);
    const start = Number(range?.[2] || 0);
    const length = Math.min(Number(range?.[1] || SAMPLE_BYTES), SAMPLE_BYTES);
    if (!length || !Number.isSafeInteger(start + length)) return {};

    const media = await readSample(new URL(segment, sample.url).href, { ...options, start, length });
    const ranges = lines.filter(line => line.startsWith('#EXT-X-BYTERANGE:'));
    const segmentCount = lines.filter(line => line && !line.startsWith('#')).length;
    const size = lines.includes('#EXT-X-ENDLIST') && ranges.length === segmentCount
        ? ranges.reduce((sum, line) => sum + Number(line.match(/:(\d+)/)?.[1]), 0)
        : null;
    return {
        ...(media ? (init ? await probeFile(media, options) : await probeDimensions(media.bytes, options.signal)) : {}),
        filesize: Number.isSafeInteger(size) && size > 0 ? size : null,
    };
}

/** Lee una muestra del archivo o del primer segmento. Abandona si el origen no coopera. */
async function probeMedia(url, { headers = {}, signal, hls = false } = {}) {
    const timeout = AbortSignal.timeout(PROBE_TIMEOUT_MS);
    const mediaHeaders = Object.fromEntries(Object.entries(headers).filter(([name]) => MEDIA_HEADERS.has(name.toLowerCase())));
    const options = { headers: mediaHeaders, signal: signal ? AbortSignal.any([signal, timeout]) : timeout };
    try {
        const sample = await readSample(url, options);
        if (!sample) return {};
        return hls ? await probeHls(sample, options) : await probeFile(sample, options);
    } catch {
        return {};
    }
}

/** Obtiene una portada cuando un MP4 público no trae una miniatura propia. */
async function sampleThumbnail(url, signal) {
    if (!ffmpegPath || signal?.aborted) return '';
    const timeout = AbortSignal.timeout(PROBE_TIMEOUT_MS);
    const sampleSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const sample = await readSample(url, { signal: sampleSignal }).catch(() => null);
    if (!sample?.bytes.length || sampleSignal.aborted) return '';
    return new Promise(resolve => {
        const child = track(execFile(ffmpegPath, [
            '-v', 'error', '-protocol_whitelist', 'pipe', '-threads', '1', '-max_pixels', '16777216',
            '-f', 'mov', '-i', 'pipe:0',
            '-map', '0:v:0', '-frames:v', '1', '-vf', 'scale=480:480:force_original_aspect_ratio=decrease',
            '-c:v', 'mjpeg', '-f', 'image2pipe', 'pipe:1',
        ], { windowsHide: true, signal: sampleSignal, encoding: 'buffer', maxBuffer: 128 * 1024 }, (err, jpeg) => {
            resolve(!err && jpeg.length ? `data:image/jpeg;base64,${jpeg.toString('base64')}` : '');
        }));
        child.stdin.on('error', () => {});
        child.stdin.end(sample.bytes);
    });
}

module.exports = { probeMedia, probeLocalVideo, sampleThumbnail };
