import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const photo = await readFile(new URL('companion/default.png', root));
const mockProvider = `globalThis.fetch = async () => {
  if (process.env.TEST_PROVIDER === 'pending') return new Promise(() => {});
  return Response.json({code:'Arrearage'}, {status:403});
};`;

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'avatar-tests-'));
  let server;
  async function stop() {
    if (server?.exitCode === null && !server.signalCode) {
      server.kill();
      await once(server, 'exit');
    }
  }
  t.after(async () => { await stop(); await rm(dir, { recursive: true }); });
  const samplePython = join(dir, 'sample-python');
  async function start(provider = '') {
    if (provider === 'pending') {
      await writeFile(samplePython, '#!/bin/sh\nprintf "70 120 160\\n"\n', { mode: 0o700 });
    }
    server = spawn(process.execPath, [
      '--import', 'data:text/javascript,' + encodeURIComponent(mockProvider), 'companion/server.mjs',
    ], {
      cwd: root, stdio: ['ignore', 'pipe', 'ignore'],
      env: {
        ...process.env, HOST: '127.0.0.1', PORT: '0', FAMILY_ADMIN_KEY: '',
        COMPANION_JOB_DIR: dir, PUBLIC_RECORDS_DB_PATH: join(dir, 'records.sqlite'),
        COMPANION_ORIGIN: '', COMPANION_PYTHON: provider === 'pending' ? samplePython : join(dir, 'missing-python'),
        DASHSCOPE_API_KEY: provider ? 'mock-provider-key' : '', TEST_PROVIDER: provider,
      },
    });
    const [line] = await once(server.stdout, 'data');
    const origin = 'http://127.0.0.1:' + String(line).trim().split(' ').at(-1);
    return (id, body) => fetch(origin + '/api/companion/avatar', {
      method: body ? 'POST' : 'GET',
      headers: { Origin: origin, 'X-Companion-Job': id, 'Content-Type': 'image/png', Connection: 'close' },
      body,
    });
  }
  return { dir, start, stop };
}

async function result(request, id) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const response = await request(id);
    if (response.status === 202) {
      await response.arrayBuffer();
      await new Promise(resolve => setTimeout(resolve, 20));
      continue;
    }
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('X-Companion-Source'), 'local-standing');
    const png = Buffer.from(await response.arrayBuffer());
    assert.equal(png.readUInt32BE(16), png.readUInt32BE(20));
    assert(png.includes(Buffer.from('tRNS')), 'a transparent standing PNG');
    return png;
  }
  throw new Error('Expected a saved avatar');
}

test('keeps a fresh standing avatar when the model and Python are unavailable', { timeout: 10000 }, async t => {
  const { dir, start } = await setup(t);
  const request = await start('reject');
  const first = 'a'.repeat(64);
  const second = 'b'.repeat(64);
  assert.equal((await request(first, photo)).status, 202);
  const firstAvatar = await result(request, first);
  assert.equal((await request(second, photo)).status, 202);
  const secondAvatar = await result(request, second);
  assert.notDeepEqual(firstAvatar, secondAvatar);
  assert.notDeepEqual(firstAvatar, photo);
  assert.equal((await request(first, photo)).status, 202);
  assert.deepEqual(await result(request, first), firstAvatar);
  assert.equal((await request('c'.repeat(64), Buffer.from('bad image'))).status, 400);
  assert.deepEqual((await readdir(dir)).filter(name => !name.startsWith('records.sqlite')).sort(),
    [first + '.png', second + '.png']);
});

test('restores a prepared avatar after a service restart and recovers legacy job markers', { timeout: 10000 }, async t => {
  const { dir, start, stop } = await setup(t);
  const original = await start('pending');
  const id = 'd'.repeat(64);
  assert.equal((await original(id, photo)).status, 202);
  assert.equal((await original(id)).status, 202);
  await stop();

  const request = await start();
  const afterRestart = await result(request, id);
  assert.deepEqual(afterRestart, await readFile(join(dir, id + '.png')));
  const localOnly = '0'.repeat(64);
  assert.equal((await request(localOnly, photo)).status, 202);
  await result(request, localOnly);
  const legacy = 'e'.repeat(64);
  await writeFile(join(dir, legacy + '.failed'), '');
  await result(request, legacy);
  assert.equal((await request('f'.repeat(64))).status, 404);
});
