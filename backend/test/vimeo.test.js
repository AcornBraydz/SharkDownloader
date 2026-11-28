'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { appError } = require('../src/errors');
const security = require('../src/security/url');
const ytdlp = require('../src/extractors/ytdlp');

test('Vimeo usa el reproductor público anunciado para el mismo video', async t => {
    const page = 'https://vimeo.com/123';
    const player = 'https://player.vimeo.com/video/123?app_id=1';
    const thumbnail = 'https://i.vimeocdn.com/video/123.jpg';
    let published = player;

    const extract = t.mock.method(ytdlp, 'getInfo', async url => {
        if (url !== player) throw appError('LOGIN_REQUIRED', 422);
        return { title: 'Video público', formats: [] };
    });
    const oembed = t.mock.method(security, 'safeFetch', async url => {
        const endpoint = new URL(url);
        assert.equal(endpoint.origin, 'https://vimeo.com');
        assert.equal(endpoint.pathname, '/api/oembed.json');
        assert.equal(endpoint.searchParams.get('url'), page);
        return Response.json({ video_id: 123, thumbnail_url: thumbnail, html: `<iframe src="${published}"></iframe>` });
    });
    const { getInfo } = require('../src/extractors/vimeo');
    assert.deepEqual(await getInfo(page), { title: 'Video público', formats: [], thumbnail, downloadUrl: player });

    published = 'https://player.vimeo.com/video/456';
    await assert.rejects(getInfo(page), { code: 'LOGIN_REQUIRED' });
    await assert.rejects(getInfo(`${page}/clave-privada`), { code: 'LOGIN_REQUIRED' });
    assert.equal(oembed.mock.callCount(), 2);
    assert.deepEqual(extract.mock.calls.map(call => call.arguments[0]), [page, player, page, `${page}/clave-privada`]);
});
