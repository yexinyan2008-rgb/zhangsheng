import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const digest = value => createHash('sha256').update(value).digest();
const hash = value => digest(value).toString('hex');
const cookieName = 'zhangsheng_family';
const metrics = ['total', 'clicks', 'minClicks', 'heardMs', 'totalMs', 'avgGapSec'];
const idPattern = /^[a-f0-9]{64}$/;
const minute = 60000;
const day = 1440 * minute;

function reply(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

async function readJSON(req) {
  if (req.headers['content-type'] !== 'application/json') fail(415, '请求格式无效。');
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 8192) { req.resume(); fail(413, '请求太大。'); }
    chunks.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks)); } catch { fail(400, '请求格式无效。'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, '请求格式无效。');
  return value;
}

export async function createFamilySync(jobDir) {
  const key = process.env.FAMILY_ADMIN_KEY;
  if (!key) return (_req, res) => reply(res, 503, { error: '此站点尚未开启家庭同步。' });
  const origin = new URL(process.env.FAMILY_ORIGIN || 'http://127.0.0.1:' + (process.env.PORT || '4173'));
  const secure = origin.protocol === 'https:';
  if (!secure && (origin.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname))) {
    throw new Error('FAMILY_ORIGIN must use HTTPS outside localhost.');
  }
  const localTest = process.env.FAMILY_LOCAL_TEST === '1'
    && origin.protocol === 'http:' && origin.hostname === '127.0.0.1'
    && (process.env.HOST || '127.0.0.1') === '127.0.0.1';
  if (key.length < 24 && !(localTest && /^\d{6}$/.test(key))) {
    throw new Error('FAMILY_ADMIN_KEY must be at least 24 characters outside loopback-only test mode.');
  }
  const elderPreview = localTest && process.env.FAMILY_ELDER_TEST_ORIGIN
    ? new URL(process.env.FAMILY_ELDER_TEST_ORIGIN) : null;
  if (elderPreview && (elderPreview.protocol !== 'http:' ||
      !/^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(elderPreview.hostname))) {
    throw new Error('FAMILY_ELDER_TEST_ORIGIN must be a private LAN address.');
  }
  if (!process.env.FAMILY_DB_PATH) throw new Error('Set FAMILY_DB_PATH outside the public site.');
  const path = resolve(process.env.FAMILY_DB_PATH);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path);
  await chmod(path, 0o600);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, device TEXT UNIQUE NOT NULL, role TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS family_invite (id INTEGER PRIMARY KEY CHECK (id=1), hash TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, t INTEGER NOT NULL, value TEXT NOT NULL);
  `);
  const adminDigest = digest(key);
  const attempts = new Map();
  const sessionFor = db.prepare('SELECT * FROM sessions WHERE token = ? AND expires > ?');
  const deleteSession = db.prepare('DELETE FROM sessions WHERE token = ?');
  const prune = db.prepare('DELETE FROM sessions WHERE expires <= ?');
  const putSetting = db.prepare('INSERT OR REPLACE INTO settings (name,value) VALUES (?,?)');
  const useInvite = db.prepare('DELETE FROM family_invite WHERE id=1 AND hash=? AND expires>? RETURNING id');

  function limit(req, action, max) {
    const now = Date.now();
    for (const [name, attempt] of attempts) if (attempt.until <= now) attempts.delete(name);
    for (const [name, cap] of [[action, max * 3], [action + ':' + req.socket.remoteAddress, max]]) {
      const attempt = attempts.get(name) || { count: 0, until: now + 10 * minute };
      if (attempt.count >= cap) fail(429, '尝试次数过多，请稍后再试。');
      attempt.count++;
      attempts.set(name, attempt);
    }
  }

  function setCookie(res, value, seconds) {
    res.setHeader('Set-Cookie', cookieName + '=' + value +
      '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + seconds + (secure ? '; Secure' : ''));
  }

  function startSession(res, existing, role) {
    const token = randomBytes(32).toString('hex');
    const ttl = (role === 'child' ? 30 : 180) * day;
    prune.run(Date.now());
    if (existing) deleteSession.run(existing.token);
    db.prepare('INSERT INTO sessions VALUES (?,?,?,?)').run(hash(token), randomUUID(), role, Date.now() + ttl);
    setCookie(res, token, ttl / 1000);
  }

  function getSession(req) {
    const token = req.headers.cookie?.match(/(?:^|;\s*)zhangsheng_family=([a-f0-9]{64})(?:;|$)/)?.[1];
    return token && sessionFor.get(hash(token), Date.now());
  }

  const handle = async (req, res, route) => {
    try {
      if (req.method !== 'GET' && req.headers.origin !== origin.origin) fail(403, '请从掌声网站操作。');
      const session = getSession(req);
      const role = session?.role || null;
      const action = req.method + ' ' + route;
      if (action === 'GET /session') {
        return reply(res, 200, { role, localLogin: localTest && req.headers['x-zhangsheng-lan'] !== '1' });
      }
      if (action === 'POST /local-login') {
        if (!localTest || req.socket.remoteAddress !== '127.0.0.1' ||
            req.headers['x-zhangsheng-lan'] === '1') fail(403, '请在电脑本机连接。');
        startSession(res, session, 'child');
        return reply(res, 200, { role: 'child' });
      }
      if (action === 'POST /login') {
        limit(req, 'login', 10);
        const { key } = await readJSON(req);
        if (typeof key !== 'string' || !timingSafeEqual(adminDigest, digest(key))) fail(401, '管理密钥不正确。');
        startSession(res, session, 'child');
        return reply(res, 200, { role: 'child' });
      }
      if (action === 'POST /join') {
        limit(req, 'join', 12);
        if (role) fail(409, '此浏览器已连接家庭，请先退出当前设备。');
        const { invite } = await readJSON(req);
        if (typeof invite !== 'string' || !idPattern.test(invite) || !useInvite.get(hash(invite), Date.now())) fail(400, '邀请链接无效、已使用或已过期。');
        startSession(res, session, 'elder');
        return reply(res, 200, { role: 'elder' });
      }
      if (!role) fail(401, '请先登录或通过邀请链接连接设备。');
      if (action === 'POST /logout') {
        deleteSession.run(session.token);
        setCookie(res, '', 0);
        return reply(res, 200, { role: null });
      }
      if (action === 'POST /invite' || action === 'DELETE /devices' || action === 'PATCH /settings') {
        if (role !== 'child') fail(403, '这项操作需要子女登录。');
      }
      if (action === 'POST /invite') {
        const invite = randomBytes(32).toString('hex');
        db.prepare('INSERT OR REPLACE INTO family_invite VALUES (1,?,?)').run(hash(invite), Date.now() + day);
        return reply(res, 200, { invite, ...(elderPreview && { elderOrigin: elderPreview.origin }) });
      }
      if (action === 'DELETE /devices') {
        db.exec("DELETE FROM sessions WHERE role='elder'; DELETE FROM family_invite;");
        return reply(res, 200, {});
      }
      if (action === 'PATCH /settings') {
        const changes = await readJSON(req);
        for (const [name, value] of Object.entries(changes)) {
          if (name === 'gender' && ['', 'female', 'male'].includes(value)) continue;
          if (name === 'avatar' && (value === '' || (typeof value === 'string' && idPattern.test(value) &&
              (await stat(join(jobDir, value + '.png')).catch(() => null))?.isFile()))) continue;
          fail(400, '设置无效，或该形象尚未生成。');
        }
        db.exec('BEGIN');
        try {
          for (const [name, value] of Object.entries(changes)) putSetting.run(name, value);
          db.exec('COMMIT');
        } catch (error) { db.exec('ROLLBACK'); throw error; }
      }
      if (action === 'GET /settings' || action === 'PATCH /settings') {
        return reply(res, 200, { settings: Object.fromEntries(db.prepare('SELECT * FROM settings').all().map(row => [row.name, row.value])) });
      }
      if (action === 'POST /records') {
        if (role !== 'elder') fail(403, '请在已连接家庭的长辈设备完成练习。');
        const record = await readJSON(req);
        if (typeof record.id !== 'string' || !/^[a-f0-9]{32}$/.test(record.id) ||
            !['wechat', 'alipay'].includes(record.app) || !Number.isSafeInteger(record.t) ||
            record.t < 0 || record.t > Date.now() + day ||
            !metrics.every(name => Number.isFinite(record[name]) && record[name] >= 0 && record[name] <= 1e9)) {
          fail(400, '学习记录格式无效。');
        }
        const clean = { id: record.id, app: record.app, t: record.t };
        for (const name of metrics) clean[name] = record[name];
        if (typeof record.comment === 'string') clean.comment = record.comment.slice(0, 450);
        db.prepare('INSERT OR IGNORE INTO records VALUES (?,?,?)').run(clean.id, clean.t, JSON.stringify(clean));
        return reply(res, 200, {});
      }
      if (action === 'GET /records') {
        const records = db.prepare('SELECT value FROM records ORDER BY t DESC, id DESC LIMIT 200').all();
        return reply(res, 200, { records: records.map(row => JSON.parse(row.value)) });
      }
      fail(404, '接口不存在。');
    } catch (error) {
      if (!error.status) console.error('Family sync:', error.name);
      if (!res.destroyed) reply(res, error.status || 500, { error: error.status ? error.message : '家庭同步暂时不可用。' });
    }
  };
  const sharedAvatar = db.prepare("SELECT value FROM settings WHERE name='avatar'");
  handle.canReadAvatar = (req, id) => typeof id === 'string' && idPattern.test(id) &&
    getSession(req)?.role === 'elder' && sharedAvatar.get()?.value === id;
  return handle;
}
