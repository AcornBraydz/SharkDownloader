'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const ffmpegPath = require('ffmpeg-static');
const { SaxesParser } = require('saxes');
const config = require('../config');
const { AppError, appError } = require('../errors');
const { safeFetch } = require('../security/url');
const { downloadToFile } = require('../utils/download');
const { sampleThumbnail } = require('../utils/mediaProbe');
const { track } = require('../utils/process');
const { buildFormats } = require('./formats');
const ytdlp = require('./ytdlp');

const CDN = 'https://v.redd.it';
const MAX_MANIFEST_BYTES = 128 * 1024;

function durationSeconds(value) {
    const duration = value?.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/);
    if (!duration) return 0;
    const [, hours = 0, minutes = 0, seconds = 0] = duration;
    return Number(hours) * 3600 + Number(minutes) * 60 + (Number(seconds) || 0);
}

function parseManifest(xml, base) {
    const parser = new SaxesParser();
    const representations = [];
    let duration = 0;
    let adaptation = {};
    let representation;
    let baseText;
    let protectedContent = false;
    let staticManifest = false;
    let periods = 0;

    parser.on('doctype', () => { throw appError('NO_VIDEO', 422); });
    parser.on('opentag', ({ name, attributes }) => {
        if (name === 'MPD') {
            duration = durationSeconds(attributes.mediaPresentationDuration);
            staticManifest = attributes.type === 'static';
        }
        if (name === 'Period') periods++;
        if (name === 'ContentProtection') protectedContent = true;
        if (name === 'AdaptationSet') adaptation = attributes;
        if (name === 'Representation') representation = { ...adaptation, ...attributes, segmentBase: false };
        if (representation && name === 'BaseURL') baseText = '';
        if (representation && name === 'SegmentBase') representation.segmentBase = true;
    });
    parser.on('text', text => { if (baseText !== undefined) baseText += text; });
    parser.on('closetag', ({ name }) => {
        if (name === 'BaseURL' && representation && baseText !== undefined) representation.file = baseText.trim();
        if (name === 'BaseURL') baseText = undefined;
        if (name === 'Representation' && representation) {
            if (representation.segmentBase && /^[a-z0-9_-]+\.mp4$/i.test(representation.file || '') &&
                ['audio/mp4', 'video/mp4'].includes(representation.mimeType)) representations.push(representation);
            representation = undefined;
        }
        if (name === 'AdaptationSet') adaptation = {};
    });
    parser.write(xml).close();
    if (!staticManifest || protectedContent || periods !== 1) throw appError('NO_VIDEO', 422);

    const parts = representations.map(track => ({
        format_id: track.file,
        url: new URL(track.file, base).href,
        ext: track.mimeType === 'audio/mp4' ? 'm4a' : 'mp4',
        vcodec: track.mimeType === 'audio/mp4' ? 'none' : track.codecs,
        acodec: track.mimeType === 'audio/mp4' ? track.codecs : 'none',
        width: track.width,
        height: track.height,
        tbr: Number(track.bandwidth) / 1000 || 0,
        protocol: 'https',
    }));
    const audio = parts.filter(part => part.ext === 'm4a').sort((a, b) => b.tbr - a.tbr)[0];
    const formats = buildFormats({ duration, formats: parts }).map(format => ({
        ...format, direct: true, audioUrl: audio?.url,
    }));
    return { duration, formats };
}

async function getInfo(url, { signal } = {}) {
    const target = new URL(url);
    if (target.hostname !== 'v.redd.it') {
        try {
            return await ytdlp.getInfo(url, { signal });
        } catch (err) {
            if (err.code !== 'LOGIN_REQUIRED') throw err;
            throw new AppError('LOGIN_REQUIRED',
                'Reddit pide iniciar sesión para esta publicación. Si tienes el enlace directo público de v.redd.it, puedes pegarlo aquí.',
                422, err);
        }
    }
    const id = target.pathname.match(/^\/([a-z0-9]+)(?:\/(?:DASHPlaylist\.mpd|HLSPlaylist\.m3u8|[a-z0-9_-]+\.mp4)?)?$/i)?.[1];
    if (!id) throw appError('INVALID_URL', 400);

    const base = `${CDN}/${id}/`;
    const timeout = AbortSignal.timeout(8000);
    const readSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
        const response = await safeFetch(`${base}DASHPlaylist.mpd`, { signal: readSignal });
        if (!response.ok || !response.body) {
            await response.body?.cancel().catch(() => {});
            throw appError('UNAVAILABLE', 422);
        }
        const chunks = [];
        let length = 0;
        for await (const chunk of response.body) {
            length += chunk.length;
            if (length > MAX_MANIFEST_BYTES) throw appError('NO_VIDEO', 422);
            chunks.push(chunk);
        }
        const { duration, formats } = parseManifest(Buffer.concat(chunks).toString('utf8'), base);
        if (!formats.length) throw appError('NO_VIDEO', 422);
        const preview = formats.at(-1);
        return {
            title: `Video de Reddit ${id}`,
            thumbnail: await sampleThumbnail(preview.url, readSignal),
            duration,
            formats,
            preview: preview.audioUrl ? null : { url: preview.url, headers: {} },
        };
    } catch (err) {
        if (signal?.aborted) throw appError('CANCELED', 499, err);
        if (timeout.aborted) throw appError('TIMEOUT', 504, err);
        if (err instanceof AppError) throw err;
        throw appError('EXTRACTION_FAILED', 502, err);
    }
}

async function download(jobId, format, { signal, onProgress }) {
    const timeout = AbortSignal.timeout(config.jobTimeoutMs);
    const jobSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const output = path.join(config.tempDir, `${jobId}.mp4`);
    const video = path.join(config.tempDir, `${jobId}.video.mp4`);
    const audio = path.join(config.tempDir, `${jobId}.audio.mp4`);
    try {
        if (!format.audioUrl) return await downloadToFile(format.url, output, { signal: jobSignal, onProgress });
        await downloadToFile(format.url, video, { signal: jobSignal, onProgress: update =>
            onProgress({ ...update, progress: update.progress * 0.95 }) });
        const maxBytes = config.maxFileSizeBytes - (await fs.stat(video)).size;
        if (maxBytes <= 0) throw appError('TOO_LARGE', 413);
        await downloadToFile(format.audioUrl, audio, { signal: jobSignal, maxBytes, onProgress: update =>
            onProgress({ ...update, progress: 95 + update.progress * 0.05 }) });
        onProgress({ status: 'merging', progress: 100, progressKnown: true });
        await new Promise((resolve, reject) => {
            track(execFile(ffmpegPath, [
                '-v', 'error', '-nostdin', '-protocol_whitelist', 'file', '-f', 'mov', '-i', video,
                '-protocol_whitelist', 'file', '-f', 'mov', '-i', audio,
                '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-fs', String(config.maxFileSizeBytes + 1), output,
            ], { windowsHide: true, signal: jobSignal }, err => err ? reject(err) : resolve()));
        });
        if ((await fs.stat(output)).size > config.maxFileSizeBytes) throw appError('TOO_LARGE', 413);
        return output;
    } catch (err) {
        if (signal?.aborted) throw appError('CANCELED', 499, err);
        if (timeout.aborted) throw appError('TIMEOUT', 504, err);
        if (err instanceof AppError) throw err;
        throw appError('DOWNLOAD_FAILED', 502, err);
    } finally {
        await Promise.all([video, audio].map(file => fs.rm(file, { force: true }).catch(() => {})));
    }
}

module.exports = { download, getInfo, parseManifest };
