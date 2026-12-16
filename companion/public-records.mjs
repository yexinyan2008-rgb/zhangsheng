import { mkdir, chmod } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { reply, fail, readJSON } from './json-http.mjs';

const metrics = ['total', 'clicks', 'minClicks', 'heardMs', 'totalMs', 'avgGapSec'];
const maxRecords = 200;

function publicRecord(input) {
  const { id, app, t } = input;
  if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id) ||
      !['wechat', 'alipay'].includes(app) || !Number.isSafeInteger(t) || t < 0 || t > Date.now() + 60000 ||
      !metrics.every(key => Number.isFinite(input[key]) && input[key] >= 0 && input[key] <= 1e9) ||
      !['total', 'clicks', 'minClicks'].every(key => Number.isInteger(input[key])) || input.total > 100) {
    fail(400, '练习记录格式无效。');
  }
  const record = { id, app, t };
  for (const key of metrics) record[key] = input[key];
  return record;
}

export async function createPublicRecords() {
  const path = resolve(process.env.PUBLIC_RECORDS_DB_PATH || join(homedir(), '.zhangsheng', 'public.sqlite'));
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  await chmod(path, 0o600);
  db.exec(`
    CREATE TABLE IF NOT EXISTS public_records (id TEXT PRIMARY KEY, t INTEGER NOT NULL, value TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS trim_public_records AFTER INSERT ON public_records BEGIN
      DELETE FROM public_records WHERE id IN (
        SELECT id FROM public_records ORDER BY t DESC, id DESC LIMIT -1 OFFSET ${maxRecords}
      );
    END;
  `);
  const insert = db.prepare('INSERT OR IGNORE INTO public_records VALUES (?, ?, ?)');
  const latest = db.prepare('SELECT value FROM public_records ORDER BY t DESC, id DESC');
  const writes = new Map();
  let resetAt = 0;
  let count = 0;

  return async function handle(req, res) {
    try {
      if (req.method === 'GET') {
        return reply(res, 200, { records: latest.all().map(row => JSON.parse(row.value)) });
      }
      if (req.method !== 'POST') fail(405, '请求方法不支持。');
      const origin = process.env.PUBLIC_RECORDS_ORIGIN || 'http://' + req.headers.host;
      if (req.headers.origin !== origin) fail(403, '请从本站提交练习记录。');
      const now = Date.now();
      if (now >= resetAt) {
        writes.clear();
        count = 0;
        resetAt = now + 60000;
      }
      const address = req.socket.remoteAddress;
      const attempts = writes.get(address) || 0;
      if (attempts >= 30 || count >= 300) fail(429, '提交过于频繁，请稍后重试。');
      writes.set(address, attempts + 1);
      count++;
      const record = publicRecord(await readJSON(req));
      insert.run(record.id, record.t, JSON.stringify(record));
      return reply(res, 200, {});
    } catch (error) {
      if (!res.destroyed) reply(res, error.status || 500, {
        error: error.status ? error.message : '公开练习记录暂时不可用。'
      });
    }
  };
}
