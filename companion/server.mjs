import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, stat, mkdir, writeFile, rm, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const key = process.env.OPENAI_API_KEY;
const model = process.env.COMPANION_IMAGE_MODEL || 'gpt-image-2';
const maxBytes = 5 * 1024 ** 2;
const [prompt, reference] = await Promise.all([
  readFile(new URL('avatar-prompt.txt', import.meta.url), 'utf8'),
  readFile(new URL('default.png', import.meta.url)),
]);
const photoTypes = new Map([
  ['image/jpeg', { suffix: 'jpg', valid: bytes => bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 }],
  ['image/png', { suffix: 'png', valid: bytes => bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) }],
  ['image/webp', { suffix: 'webp', valid: bytes => bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' }],
]);
const staticTypes = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8', jpg: 'image/jpeg', png: 'image/png', wav: 'audio/wav',
};
const jobDir = resolve(process.env.COMPANION_JOB_DIR || join(tmpdir(), 'zhangsheng-companion'));
await mkdir(jobDir, { recursive: true, mode: 0o700 });
const activeJobs = new Set();
let busy = false;
const retentionMs = 7 * 24 * 60 * 60 * 1000;

async function removeExpiredJobs() {
  for (const name of await readdir(jobDir)) {
    if (!/^[a-f0-9]{64}\.(pending|png|failed)$/.test(name) || activeJobs.has(name.split('.')[0])) continue;
    const path = join(jobDir, name);
    const info = await stat(path).catch(() => null);
    if (info && Date.now() - info.mtimeMs > retentionMs) await rm(path, { force: true });
  }
}
const prune = () => removeExpiredJobs().catch(error => console.error('Job cleanup:', error.name));
await prune();
setInterval(prune, 60 * 60 * 1000).unref();
const recentStarts = [];

function json(res, status, error) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ error }));
}

async function generate(req, res, id) {
  if (!key) return json(res, 503, '暂未启用照片生图，您可以继续使用默认管家。');
  const origin = req.headers.origin;
  const allowedOrigin = process.env.COMPANION_ORIGIN || 'http://' + req.headers.host;
  if (origin !== allowedOrigin) return json(res, 403, '请从掌声主页提交照片。');

  const type = req.headers['content-type'];
  const format = photoTypes.get(type);
  if (!format) return json(res, 415, '请选择 JPEG、PNG 或 WebP 照片。');
  if (Number(req.headers['content-length']) > maxBytes) return json(res, 413, '照片不能超过 5 MB。');

  const now = Date.now();
  while (recentStarts.length && now - recentStarts[0] >= 60_000) recentStarts.shift();
  if (busy || recentStarts.length >= 3) return json(res, 429, '生图服务正忙，请稍后再试。');
  busy = true;
  try {
    const chunks = [];
    let length = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      length += chunk.length;
      if (length > maxBytes) {
        res.setHeader('Connection', 'close');
        req.resume();
        return json(res, 413, '照片不能超过 5 MB。');
      }
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (!format.valid(bytes)) return json(res, 400, '无法读取这张照片，请换一张。');

    const input = new FormData();
    input.set('model', model);
    input.append('image[]', new Blob([bytes], { type }), 'photo.' + format.suffix);
    input.append('image[]', new Blob([reference], { type: 'image/png' }), 'style.png');
    input.set('prompt', prompt);
    input.set('size', '1024x1024');
    input.set('quality', 'medium');
    input.set('output_format', 'png');

    const pending = join(jobDir, id + '.pending');
    if (await stat(join(jobDir, id + '.png')).catch(() => null)
      || await stat(join(jobDir, id + '.failed')).catch(() => null)) {
      return json(res, 409, '请重新提交照片。');
    }
    try {
      await writeFile(pending, '', { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code === 'EEXIST') return json(res, 409, '这张照片已提交。');
      throw error;
    }
    activeJobs.add(id);
    recentStarts.push(Date.now());
    void completeJob(id, pending, input);
    res.writeHead(202, { 'Cache-Control': 'no-store' });
    res.end();
  } catch (error) {
    console.error('Avatar submission failed:', error.name);
    if (!res.destroyed) json(res, 500, '未能提交照片，请稍后再试。');
  } finally {
    if (!activeJobs.has(id)) busy = false;
  }
}

async function completeJob(id, pending, input) {
  try {
    const upstream = await fetch('https://api.openai.com/v1/images/edits', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key },
      body: input,
      signal: AbortSignal.timeout(120_000),
    });
    if (!upstream.ok) {
      await upstream.body?.cancel();
      throw new Error('Image API status ' + upstream.status);
    }
    const result = await upstream.json();
    const png = Buffer.from(result.data?.[0]?.b64_json || '', 'base64');
    if (!photoTypes.get('image/png').valid(png)) throw new Error('Invalid image response');
    await writeFile(join(jobDir, id + '.png'), png, { mode: 0o600 });
  } catch (error) {
    console.error('Avatar job failed:', error.message);
    await writeFile(join(jobDir, id + '.failed'), '', { mode: 0o600 }).catch(() => {});
  } finally {
    await rm(pending, { force: true }).catch(() => {});
    activeJobs.delete(id);
    busy = false;
  }
}

async function jobResult(res, id) {
  if (activeJobs.has(id)) {
    res.writeHead(202, { 'Cache-Control': 'no-store' });
    return res.end();
  }
  try {
    const png = await readFile(join(jobDir, id + '.png'));
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
    return res.end(png);
  } catch (error) {
    if (error.code !== 'ENOENT') return json(res, 500, '暂时无法读取形象，请稍后再试。');
  }
  for (const suffix of ['failed', 'pending']) {
    if (await stat(join(jobDir, id + '.' + suffix)).catch(() => null)) {
      return json(res, 422, '上次生成没有完成，请重新提交照片。');
    }
  }
  return json(res, 404, '生成记录已过期，请重新提交照片。');
}

const server = createServer(async (req, res) => {
  const path = req.url.split('?')[0];
  if (path === '/api/companion/avatar') {
    const id = req.headers['x-companion-job'];
    if (!/^[a-f0-9]{64}$/.test(id || '')) return json(res, 400, '生成编号无效。');
    if (req.method === 'POST') return generate(req, res, id);
    if (req.method === 'GET') return jobResult(res, id);
    return json(res, 405, '请从主页提交照片。');
  }
  const file = path === '/' ? '/index.html' : path;
  const publicFile = /^\/(?:index\.html|wechat\.html|alipay\.html|wechat-icon\.jpg|alipay-icon\.png|companion\/(?:companion\.(?:css|js)|default\.png)|audio\/[\w-]+\.wav)$/;
  if (!['GET', 'HEAD'].includes(req.method) || !publicFile.test(file)) {
    return json(res, 404, '没有找到这个页面。');
  }
  try {
    const url = new URL('..' + file, import.meta.url);
    const info = await stat(url);
    res.writeHead(200, {
      'Content-Type': staticTypes[file.split('.').pop()],
      'Content-Length': info.size,
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') return res.end();
    const stream = createReadStream(url);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  } catch {
    json(res, 404, '没有找到这个页面。');
  }
});
server.requestTimeout = 30_000;
server.listen(Number(process.env.PORT || 4173), process.env.HOST || '127.0.0.1', () => {
  console.log('掌声已启动，端口', server.address().port);
});
