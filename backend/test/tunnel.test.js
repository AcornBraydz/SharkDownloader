'use strict';

const assert = require('node:assert/strict');
const cp = require('node:child_process');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const test = require('node:test');

test('anuncia el enlace solo cuando cloudflared registra la conexión', async t => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    t.after(() => {
        child.stdout.end();
        child.stderr.end();
        child.emit('exit', 0);
    });
    t.mock.method(cp, 'spawn', () => child);
    const output = t.mock.method(console, 'log', () => {});
    const { startTunnel } = require('../src/tunnel');
    const starting = startTunnel(3001);

    child.stderr.write('Tunnel URL https://prueba-');
    child.stderr.write('local.trycloudflare.com\r\n');
    assert.equal(output.mock.callCount(), 0);
    child.stderr.write('INF Registered tunnel connection connIndex=0\r\n');
    assert.equal((await starting).url, 'https://prueba-local.trycloudflare.com');
    assert.ok(output.mock.calls.some(call => call.arguments[0].includes('Enlace público')));
});
