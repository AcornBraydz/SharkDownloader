'use strict';

const os = require('os');
const fs = require('fs');
const path = require('path');

const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'shark-test-'));
process.env.TEMP_DIR = TEMP;
process.env.LOG_LEVEL = 'error';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { InfoCache } = require('../src/services/infoCache');
const { JobManager } = require('../src/services/jobManager');

function makeJobs(runner) {
    return new JobManager({
        runner,
        tempDir: TEMP,
        maxConcurrent: 1,
        maxQueue: 2,
        maxPerClient: 2,
        minFreeDiskBytes: 0,
        completedFileTtlMs: 60000,
        jobTtlMs: 60000,
    });
}

async function startServer(options = {}) {
    const infoCache = options.infoCache || new InfoCache({ ttlMs: 60000 });
    const jobs = options.jobs || makeJobs(async job => {
        const file = path.join(TEMP, `${job.id}.mp4`);
        fs.writeFileSync(file, 'contenido-de-prueba');
        return file;
    });
    const app = createApp({ jobs, infoCache, accessPassword: options.password || '' });
    const server = await new Promise(resolve => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    return { base, server, jobs, infoCache, close: () => new Promise(r => server.close(r)) };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitForStatus(base, id, wanted) {
    for (let i = 0; i < 50; i++) {
        const res = await fetch(`${base}/api/jobs/${id}`);
        const body = await res.json();
        if (body.status === wanted) return body;
        await sleep(20);
    }
    throw new Error(`El job no llegó a ${wanted}`);
}

test.after(() => fs.rmSync(TEMP, { recursive: true, force: true }));

test('rutas /api desconocidas dan 404 en JSON', async () => {
    const s = await startServer();
    try {
        const res = await fetch(`${s.base}/api/no-existe`);
        assert.equal(res.status, 404);
        assert.equal((await res.json()).code, 'NOT_FOUND');
    } finally {
        await s.close();
    }
});

test('/api/info valida la URL antes de llamar a yt-dlp', async () => {
    const s = await startServer();
    try {
        const cases = [
            ['', 400, 'INVALID_URL'],
            ['--exec=calc.exe', 400, 'INVALID_URL'],
            ['file:///C:/Windows/win.ini', 400, 'INVALID_URL'],
            ['http://192.168.1.1/?x=tv.fakings.com', 422, 'UNSUPPORTED_SITE'],
        ];
        for (const [url, status, code] of cases) {
            const res = await fetch(`${s.base}/api/info?url=${encodeURIComponent(url)}`);
            assert.equal(res.status, status, url);
            assert.equal((await res.json()).code, code, url);
        }
    } finally {
        await s.close();
    }
});

test('no hay cabeceras CORS y sí hay CSP', async () => {
    const s = await startServer();
    try {
        const res = await fetch(`${s.base}/api/health`, { headers: { Origin: 'https://sitio-malicioso.example' } });
        assert.equal(res.headers.get('access-control-allow-origin'), null);
        const csp = res.headers.get('content-security-policy');
        assert.match(csp, /default-src 'self'/);
        assert.doesNotMatch(csp, /upgrade-insecure-requests/);
    } finally {
        await s.close();
    }
});

test('flujo completo: crear job con infoId, consultar estado, descargar archivo', async () => {
    const s = await startServer();
    try {
        const infoId = s.infoCache.set({
            url: 'https://www.youtube.com/watch?v=x',
            site: 'youtube',
            title: 'Mi video: prueba/1',
            formats: [{ id: '22', selector: '22', ext: 'mp4', label: 'HD (720p)' }],
        });

        const bad = await fetch(`${s.base}/api/jobs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ infoId, formatId: 'inventado' }),
        });
        assert.equal(bad.status, 400);
        assert.equal((await bad.json()).code, 'INVALID_FORMAT');

        const created = await fetch(`${s.base}/api/jobs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ infoId, formatId: '22' }),
        });
        assert.equal(created.status, 202);
        const { id } = await created.json();
        assert.match(id, /^[0-9a-f-]{36}$/);

        await waitForStatus(s.base, id, 'completed');

        const file = await fetch(`${s.base}/api/jobs/${id}/file`);
        assert.equal(file.status, 200);
        assert.equal(await file.text(), 'contenido-de-prueba');
        assert.match(file.headers.get('content-disposition'), /Mi video- prueba-1\.mp4/);

        // Se puede volver a pedir durante el margen de gracia
        const again = await fetch(`${s.base}/api/jobs/${id}/file`);
        assert.equal(again.status, 200);
        await again.text();
    } finally {
        await s.close();
    }
});

test('infoId inexistente o expirado responde 410', async () => {
    const s = await startServer();
    try {
        const res = await fetch(`${s.base}/api/jobs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ infoId: 'no-existe', formatId: '22' }),
        });
        assert.equal(res.status, 410);
        assert.equal((await res.json()).code, 'INFO_EXPIRED');
    } finally {
        await s.close();
    }
});

test('el polling de estado no se corta por el rate limit (150 consultas)', async () => {
    const s = await startServer();
    try {
        const infoId = s.infoCache.set({ url: 'https://youtube.com/x', site: 'youtube', title: 't', formats: [{ id: 'a', selector: 'a', ext: 'mp4' }] });
        const res = await fetch(`${s.base}/api/jobs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ infoId, formatId: 'a' }),
        });
        const { id } = await res.json();
        for (let i = 0; i < 150; i++) {
            const r = await fetch(`${s.base}/api/jobs/${id}`);
            assert.equal(r.status, 200, `consulta ${i}`);
            await r.arrayBuffer();
        }
    } finally {
        await s.close();
    }
});

test('se puede cancelar una descarga en curso', async () => {
    const jobs = makeJobs((job, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
    }));
    const s = await startServer({ jobs });
    try {
        const infoId = s.infoCache.set({ url: 'https://youtube.com/x', site: 'youtube', title: 't', formats: [{ id: 'a', selector: 'a', ext: 'mp4' }] });
        const res = await fetch(`${s.base}/api/jobs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ infoId, formatId: 'a' }),
        });
        const { id } = await res.json();
        await waitForStatus(s.base, id, 'downloading');
        const del = await fetch(`${s.base}/api/jobs/${id}`, { method: 'DELETE' });
        assert.equal(del.status, 204);
        const status = await waitForStatus(s.base, id, 'canceled');
        assert.equal(status.error.code, 'CANCELED');
    } finally {
        await s.close();
    }
});

test('límites: máximo de descargas por cliente', async () => {
    const jobs = makeJobs(() => new Promise(() => {}));
    jobs.create({ clientId: 'a', title: 't', ext: 'mp4', payload: {} });
    jobs.create({ clientId: 'a', title: 't', ext: 'mp4', payload: {} });
    assert.throws(() => jobs.create({ clientId: 'a', title: 't', ext: 'mp4', payload: {} }), { code: 'TOO_MANY_JOBS' });
    // 1 activa + cola de 2: la cuarta descarga ya no cabe
    jobs.create({ clientId: 'b', title: 't', ext: 'mp4', payload: {} });
    assert.throws(() => jobs.create({ clientId: 'c', title: 't', ext: 'mp4', payload: {} }), { code: 'QUEUE_FULL' });
    jobs.shutdown();
});

test('con contraseña, todo requiere autenticación', async () => {
    const s = await startServer({ password: 'tiburon-secreto' });
    try {
        const anon = await fetch(`${s.base}/api/health`);
        assert.equal(anon.status, 401);
        assert.match(anon.headers.get('www-authenticate'), /Basic/);

        const wrong = await fetch(`${s.base}/api/health`, { headers: { Authorization: `Basic ${Buffer.from('x:mala').toString('base64')}` } });
        assert.equal(wrong.status, 401);

        const ok = await fetch(`${s.base}/api/health`, { headers: { Authorization: `Basic ${Buffer.from('amigo:tiburon-secreto').toString('base64')}` } });
        assert.equal(ok.status, 200);
    } finally {
        await s.close();
    }
});
