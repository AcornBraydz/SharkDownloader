'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const config = require('../src/config');
const { appError } = require('../src/errors');
const { ytdlp } = require('../src/extractors');
const { runDownload } = require('../src/services/downloadRunner');

test('reintenta una sola vez, conserva el selector y elimina el archivo parcial', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shark-retry-'));
    const previousDir = config.tempDir;
    config.tempDir = dir;
    t.after(() => {
        config.tempDir = previousDir;
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const partial = path.join(dir, 'job.mp4.part');
    const failure = appError('UPSTREAM_UNAVAILABLE', 502);
    const download = t.mock.method(ytdlp, 'download', async () => {
        assert.equal(fs.existsSync(partial), false);
        fs.writeFileSync(partial, 'incompleto');
        throw failure;
    });
    const job = { id: 'job', payload: { url: 'https://www.youtube.com/watch?v=123', site: 'youtube', format: { selector: '137' } } };
    const states = [];
    await assert.rejects(runDownload(job, { onProgress: state => states.push(state.status) }), failure);
    assert.deepEqual(states, ['retrying']);
    assert.deepEqual(download.mock.calls.map(call => call.arguments[0].selector), ['137', '137']);
});
