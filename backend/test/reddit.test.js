'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { parseManifest } = require('../src/extractors/reddit');
const { toPublicFormat } = require('../src/extractors/formats');

const BASE = 'https://v.redd.it/example/';
const mpd = contents => `<MPD type="static" mediaPresentationDuration="PT34S"><Period>${contents}</Period></MPD>`;
const video = file => `<AdaptationSet mimeType="video/mp4">
    <Representation width="480" height="270" codecs="avc1.4d401e" bandwidth="330574">
        <BaseURL>${file}</BaseURL><SegmentBase/>
    </Representation></AdaptationSet>`;
const audio = `<AdaptationSet mimeType="audio/mp4">
    <Representation codecs="mp4a.40.2" bandwidth="67986"><BaseURL>CMAF_AUDIO_64.mp4</BaseURL><SegmentBase/></Representation>
    <Representation codecs="mp4a.40.2" bandwidth="133417"><BaseURL>CMAF_AUDIO_128.mp4</BaseURL><SegmentBase/></Representation>
    </AdaptationSet>`;

test('Reddit conserva las dimensiones y selecciona el audio de mayor bitrate', () => {
    const { formats: [format], duration } = parseManifest(mpd(video('CMAF_270.mp4') + audio), BASE);
    assert.equal(duration, 34);
    assert.equal(format.height, 270);
    assert.equal(format.resolution, '480×270');
    assert.equal(format.url, `${BASE}CMAF_270.mp4`);
    assert.equal(format.audioUrl, `${BASE}CMAF_AUDIO_128.mp4`);
    assert.equal(format.filesizeApprox, true);
    assert.equal(toPublicFormat(format).audioUrl, undefined);
});

test('Reddit descarta archivos de otro origen y manifiestos protegidos', () => {
    for (const path of ['https://cdn.example/track.mp4', '//cdn.example/track.mp4', '../otro.mp4']) {
        assert.deepEqual(parseManifest(mpd(video(path)), BASE).formats, []);
    }
    assert.throws(() => parseManifest(mpd('<ContentProtection/>' + video('DASH_270.mp4')), BASE), { code: 'NO_VIDEO' });
    assert.throws(() => parseManifest('<!DOCTYPE MPD>' + mpd(video('DASH_270.mp4')), BASE), { code: 'NO_VIDEO' });
});
