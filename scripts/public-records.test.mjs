import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { runInNewContext } from 'node:vm';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('anonymous devices share only validated practice metrics across restarts', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'practice-'));
  let child;
  async function start() {
    child = spawn(process.execPath, ['companion/server.mjs'], {
      cwd: new URL('../', import.meta.url),
      env: { HOST: '127.0.0.1', PORT: '0', COMPANION_JOB_DIR: dir, PUBLIC_RECORDS_DB_PATH: join(dir, 'test.sqlite') },
      stdio: ['ignore', 'pipe', 'inherit']
    });
    const [line] = await once(child.stdout, 'data');
    return 'http://127.0.0.1:' + String(line).trim().split(' ').at(-1);
  }
  async function stop() {
    if (child.exitCode === null && !child.signalCode) {
      child.kill();
      await once(child, 'exit');
    }
  }
  t.after(async () => { await stop(); await rm(dir, { recursive: true }); });
  let origin = await start();
  const url = () => origin + '/api/public/records';
  const read = async () => {
    const response = await fetch(url());
    assert.equal(response.status, 200);
    return (await response.json()).records;
  };
  const post = (record, source = origin) => fetch(url(), {
    method: 'POST', headers: { Origin: source, 'Content-Type': 'application/json' }, body: JSON.stringify(record)
  });
  const record = { id: 'a'.repeat(32), t: Date.now(), app: 'wechat', total: 90,
    clicks: 10, minClicks: 8, heardMs: 100, totalMs: 200, avgGapSec: 1 };
  assert.deepEqual(await read(), []);
  assert.equal((await post(record, 'https://example.org')).status, 403);
  assert.equal((await post({ ...record, total: 101 })).status, 400);
  assert.equal((await post({ ...record, comment: 'private', name: 'private' })).status, 200);
  assert.equal((await post(record)).status, 200);
  assert.deepEqual(await read(), [record]);
  await stop();
  origin = await start();
  const second = { ...record, id: 'b'.repeat(32), app: 'alipay', t: Date.now() };
  assert.equal((await post(second)).status, 200);
  assert.deepEqual(await read(), [second, record]);

  const script = await (await fetch(origin + '/learning-records.js')).text();
  const visitor = makeBrowser(script, origin);
  const learner = makeBrowser(script, origin);
  visitor.click('#site-records-button');
  await visitor.rendered();
  assert.equal(visitor.cards().length, 2);
  learner.records.save('wechat', { ...record, total: 99 });
  await learner.records.syncPending();
  visitor.refresh();
  await visitor.rendered();
  assert.equal(visitor.cards().length, 3);
  visitor.click('#site-summary-button');
  assert.match(visitor.summary(), /共完成 3 次练习，平均 93 分，最高 99 分/);
  visitor.click('#personal-records');
  assert.equal(visitor.cards().length, 0);
});

test('only new results are queued publicly, offline retries omit comments and private history', async () => {
  const code = await readFile(new URL('../learning-records.js', import.meta.url), 'utf8');
  const score = { total: 95, clicks: 2, minClicks: 2, heardMs: 50, totalMs: 100, avgGapSec: 1 };
  const old = { ...score, t: 123, id: 'c'.repeat(32), app: 'wechat', comment: 'private' };
  const storage = new Map([['zhangsheng.records', JSON.stringify([old])]]);
  const sent = [];
  let offline = true;
  function load(enabled) {
    const location = { protocol: 'http:' };
    const window = { location, addEventListener() {}, localStorage: {
      getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)
    }};
    window.parent = window;
    const document = { documentElement: { dataset: enabled ? { publicRecords: 'enabled' } : {} },
      querySelector: () => null, querySelectorAll: () => [] };
    runInNewContext(code, { window, document, location, crypto, AbortSignal, setInterval() {},
      fetch: async (path, options) => {
        if (offline) throw new Error('offline');
        sent.push([path, JSON.parse(options.body)]);
        return { ok: true, status: 200 };
      } });
    return window.learningRecords;
  }
  const first = load(true);
  first.save('alipay', { ...score, comment: 'private' });
  await first.syncPending();
  offline = false;
  const reloaded = load(true);
  await reloaded.syncPending();
  await reloaded.syncPending();
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], '/api/public/records');
  assert.equal(sent[0][1].app, 'alipay');
  assert.equal('comment' in sent[0][1], false);
  const offlineCopy = load(false);
  offlineCopy.save('wechat', score);
  await offlineCopy.syncPending();
  await reloaded.syncPending();
  assert.equal(sent.length, 1);
});

// Independent storage, events and timers for each simulated visitor.
function makeBrowser(script, origin) {
  const storage = new Map();
  const nodes = new Map();
  const timers = [];
  let rendered;
  function element() {
    return {
      children: [], setAttribute() {}, showModal() { this.open = true; },
      addEventListener(event, handler) { this[event] = handler; },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) {
        this.children = children;
        if (this === nodes.get('#site-records-list')) rendered?.();
      }
    };
  }
  function select(selector) {
    if (!nodes.has(selector)) nodes.set(selector, element());
    return nodes.get(selector);
  }
  const document = { documentElement: { dataset: {} }, querySelector: select, querySelectorAll: () => [],
    createElement: element };
  const location = new URL(origin);
  const window = { location, addEventListener() {}, localStorage: {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)
  }};
  window.parent = window;
  runInNewContext(script, { window, document, location, crypto, AbortSignal, AbortController,
    setTimeout, clearTimeout, setInterval(fn, ms) { if (ms === 10000) timers.push(fn); },
    fetch: (path, options) => fetch(origin + path, { ...options, headers: { ...options.headers, Origin: origin } })
  });
  return {
    records: window.learningRecords,
    click: selector => select(selector).click(),
    refresh: () => timers.forEach(fn => fn()),
    rendered: () => new Promise(resolve => { rendered = resolve; }),
    cards: () => select('#site-records-list').children.filter(node => node.className === 'records-item'),
    summary: () => select('#site-summary-body').children[0].textContent
  };
}
