import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = new URL('../', import.meta.url);
test('avatar submission checks Python before contacting provider and preserves a local result and reports safe diagnostics', { timeout: 20000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'avatar-check-'));
  let calls = 0;
  const provider = createServer((req, res) => {
    calls++;
    req.resume();
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 'Throttling', message: 'private provider detail' }));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const children = [];
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode === null && !child.signalCode) {
        child.kill();
        await once(child, 'exit');
      }
    }
    provider.close();
    await rm(dir, { recursive: true });
  });
  async function submit(python) {
    const child = spawn(process.execPath, ['companion/server.mjs'], {
      cwd: root, env: {
        PATH: process.env.PATH, HOME: process.env.HOME, HOST: '127.0.0.1', PORT: '0',
        COMPANION_JOB_DIR: dir, COMPANION_PYTHON: python, PUBLIC_RECORDS_DB_PATH: join(dir, 'test.sqlite'),
        DASHSCOPE_API_KEY: randomBytes(16).toString('hex'),
        DASHSCOPE_API_BASE: 'http://127.0.0.1:' + provider.address().port
      }
    });
    children.push(child);
    let logs = '';
    child.stderr.on('data', chunk => { logs += chunk; });
    const [line] = await once(child.stdout, 'data');
    const origin = 'http://127.0.0.1:' + String(line).trim().split(' ').at(-1);
    const url = origin + '/api/companion/avatar';
    const headers = { Origin: origin, 'X-Companion-Job': randomBytes(32).toString('hex'), 'Content-Type': 'image/png' };
    const response = await fetch(url, { method: 'POST', headers, body: await readFile(new URL('companion/default.png', root)) });
    return { response, poll: () => fetch(url, { headers }), logs: () => logs };
  }
  const missing = await submit(join(dir, 'missing-python'));
  assert.equal(missing.response.status, 202);
  const local = await missing.poll();
  assert.equal(local.status, 200);
  assert.equal(local.headers.get('X-Companion-Source'), 'local-standing');
  assert.match(missing.logs(), /PYTHON_NOT_FOUND/);
  assert.equal(calls, 0);
  const throttled = await submit(process.env.COMPANION_PYTHON || 'python3');
  assert.equal(throttled.response.status, 202);
  let result;
  do {
    await delay(50);
    result = await throttled.poll();
  } while (result.status === 202);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('X-Companion-Source'), 'local-standing');
  assert.match(throttled.logs(), /DASHSCOPE_HTTP_429/);
  assert.doesNotMatch(throttled.logs(), /private provider detail/);
  assert.equal(calls, 6);
});
