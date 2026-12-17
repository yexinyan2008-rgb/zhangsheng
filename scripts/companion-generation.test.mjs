import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const photo = await readFile(new URL('companion/default.png', root));
const mockProvider = `import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const { TEST_PROVIDER: mode, COMPANION_JOB_DIR: directory } = process.env;
let mainRequests = 0;
const actions = ['挥手', '鼓掌', '鞠躬', '竖大拇指', '思考'];
globalThis.fetch = async (input, options) => {
  if (mode === 'pending') return new Promise(() => {});
  if (mode === 'reject') return Response.json({code:'Arrearage'}, {status:403});
  const url = new URL(input);
  if (url.hostname === 'mock-avatar.aliyuncs.com') {
    return new Response(await readFile('companion/' + url.pathname.slice(1)));
  }
  const prompt = JSON.parse(options.body).input.messages[0].content.at(-1).text;
  const index = actions.findIndex(action => prompt.includes('指定动作：' + action));
  let name;
  if (index < 0) {
    mainRequests++;
    name = mode === 'standing' ? 'default-action-0.png' : 'jump-poses.png';
  } else {
    if (index === 2) return Response.json({code:'Throttling'}, {status:429});
    if (index === 4) {
      await writeFile(join(directory, 'waiting-for-last-action'), String(mainRequests));
      while (!existsSync(join(directory, 'finish-last-action'))) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }
    name = 'default-action-' + index + '.png';
  }
  return Response.json({output:{choices:[{message:{content:[{image:'https://mock-avatar.aliyuncs.com/'+name}]}}]}});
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
    if (provider && provider !== 'reject') {
      const fakePython = `#!/bin/sh
case "$2" in
  clothing-color) printf "70 120 160\\n";;
  jump) if [ "$TEST_PROVIDER" = "standing" ]; then exit 1; fi; cat;;
  *) cat;;
esac
`;
      await writeFile(samplePython, fakePython, { mode: 0o700 });
    }
    server = spawn(process.execPath, [
      '--import', 'data:text/javascript,' + encodeURIComponent(mockProvider), 'companion/server.mjs',
    ], {
      cwd: root, stdio: ['ignore', 'pipe', 'ignore'],
      env: {
        ...process.env, HOST: '127.0.0.1', PORT: '0', FAMILY_ADMIN_KEY: '',
        COMPANION_JOB_DIR: dir, PUBLIC_RECORDS_DB_PATH: join(dir, 'records.sqlite'),
        COMPANION_ORIGIN: '', COMPANION_PYTHON: provider && provider !== 'reject' ? samplePython : join(dir, 'missing-python'),
        DASHSCOPE_API_KEY: provider ? 'mock-provider-key' : '', TEST_PROVIDER: provider,
      },
    });
    const [line] = await once(server.stdout, 'data');
    const origin = 'http://127.0.0.1:' + String(line).trim().split(' ').at(-1);
    return (id, body, path = 'avatar') => fetch(origin + '/api/companion/' + path, {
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

for (const mode of ['partial', 'standing']) {
  test(`publishes the ${mode} batch only after its last action settles`, { timeout: 10000 }, async t => {
    const { dir, start, stop } = await setup(t);
    let request = await start(mode);
    const id = '1'.repeat(64);
    assert.equal((await request(id, photo)).status, 202);
    async function waitForBatch() {
      for (let attempt = 0; attempt < 100; attempt++) {
        const marker = await readFile(join(dir, 'waiting-for-last-action'), 'utf8').catch(() => null);
        if (marker) return marker;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.fail('The fifth action did not start');
    }
    assert.equal(await waitForBatch(), mode === 'standing' ? '2' : '1');
    assert.equal((await request(id)).status, 202);
    assert.equal((await request(id, undefined, 'actions/0')).status, 202);
    assert.deepEqual((await readdir(dir)).filter(name => name.endsWith('.avatar')), []);
    await writeFile(join(dir, 'finish-last-action'), '');

    let response;
    for (let attempt = 0; attempt < 100; attempt++) {
      response = await request(id);
      if (response.status !== 202) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('X-Companion-Source'), 'generated');
    const expected = [200, 200, 404, 200, 200];
    const getStatuses = async () => Promise.all(expected.map(async (_, index) => {
      const action = await request(id, undefined, 'actions/' + index);
      await action.arrayBuffer();
      return action.status;
    }));
    assert.deepEqual(await getStatuses(), expected);
    await stop();
    request = await start();
    assert.equal((await request(id)).headers.get('X-Companion-Source'), 'generated');
    assert.deepEqual(await getStatuses(), expected);
  });
}
