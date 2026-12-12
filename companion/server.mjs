import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, stat, mkdir, writeFile, rm, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const key = process.env.DASHSCOPE_API_KEY;
const model = process.env.DASHSCOPE_IMAGE_MODEL || 'qwen-image-2.0-pro';
const apiBase = process.env.DASHSCOPE_API_BASE || 'https://dashscope.aliyuncs.com';
const endpoint = new URL('/api/v1/services/aigc/multimodal-generation/generation', apiBase);
const asImage = (bytes, type) => ({ image: 'data:' + type + ';base64,' + bytes.toString('base64') });
const transparencyScript = fileURLToPath(new URL('transparent-png.py', import.meta.url));

function makeTransparent(png, single = false) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.env.COMPANION_PYTHON || 'python3', [transparencyScript, ...(single ? ['single'] : [])], {
      encoding: 'buffer', maxBuffer: 12 * 1024 ** 2, timeout: 20_000,
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin.on('error', () => {});
    child.stdin.end(png);
  });
}

const actionScript = fileURLToPath(new URL('action-references.py', import.meta.url));
const actionSheet = await readFile(new URL('extra-poses.png', import.meta.url));
const actionVersion = 'grounded-v2';

function extractActionReferences(png, mode) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.env.COMPANION_PYTHON || 'python3', [actionScript, mode], {
      maxBuffer: 12 * 1024 ** 2, timeout: 20_000,
    }, (error, json) => {
      if (error) return reject(error);
      try { resolve(JSON.parse(json)); } catch (parseError) { reject(parseError); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(png);
  });
}

const actionPathFor = (id, index) => join(jobDir, id + '.' + actionVersion + '-' + index + '.png');

const maxBytes = 5 * 1024 ** 2;
const [prompt, proportionsReference, faceStyleReference] = await Promise.all([
  readFile(new URL('avatar-prompt.txt', import.meta.url), 'utf8'),
  readFile(new URL('references/proportion-guide.png', import.meta.url)),
  readFile(new URL('references/face-style.png', import.meta.url)),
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
    if (!/^[a-f0-9]{64}\.(pending|failed)$/.test(name) || activeJobs.has(name.split('.')[0])) continue;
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

    const input = {
      model,
      input: { messages: [{ role: 'user', content: [
        asImage(bytes, type),
        asImage(proportionsReference, 'image/png'),
        asImage(faceStyleReference, 'image/png'),
        { text: prompt },
      ] }] },
      parameters: { n: 1, size: '2048*1024', prompt_extend: false, watermark: false },
    };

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

async function requestSprite(input) {
  const signal = AbortSignal.timeout(120_000);
  const upstream = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    signal,
  });
  const result = await upstream.json().catch(() => ({}));
  if (!upstream.ok || result.code) {
    const code = String(result.code || '');
    let failure;
    if ([401, 403].includes(upstream.status) || /InvalidApiKey|AccessDenied/i.test(code)) {
      failure = '百炼拒绝了请求，请检查 API Key、地域和模型权限。';
    } else if (/quota|balance|arrear/i.test(code)) {
      failure = '百炼账户额度不足，请检查余额和用量。';
    } else if (upstream.status === 429 || /throttl|ratelimit/i.test(code)) {
      failure = '百炼生图请求太频繁，请稍后再试。';
    } else if (/moderation|sensitive/i.test(code)) {
      failure = '百炼未接受这张照片，请换一张。';
    }
    throw Object.assign(new Error('DashScope HTTP ' + upstream.status + ' (' + code + ')'), { userMessage: failure });
  }
  const image = result.output?.choices?.[0]?.message?.content?.find(item => item.image)?.image;
  const downloadUrl = new URL(image);
  if (downloadUrl.protocol !== 'https:' || !downloadUrl.hostname.endsWith('.aliyuncs.com')) {
    throw new Error('Unexpected DashScope image host');
  }
  const download = await fetch(downloadUrl, { signal, redirect: 'error' });
  if (!download.ok) throw new Error('DashScope image download failed');
  const png = Buffer.from(await download.arrayBuffer());
  if (!photoTypes.get('image/png').valid(png)) throw new Error('Invalid image response');
  return png;
}

async function completeJob(id, pending, input) {
  let failure = '上次生成没有完成，请重试。';
  try {
    const png = await requestSprite(input);
    const transparentPng = await makeTransparent(png).catch(error => {
      failure = '这次没能得到透明背景的动作图，请重新生成。';
      throw error;
    });
    await writeFile(join(jobDir, id + '.png'), transparentPng, { mode: 0o600 });
  } catch (error) {
    if (error.name === 'TimeoutError') {
      failure = '生图服务等待超时，请稍后再试。';
    } else if (error instanceof TypeError && error.cause) {
      failure = '后台连不上生图服务，请检查网络后重试。';
    }
    failure = error.userMessage || failure;
    console.error('Avatar job failed:', error.message, error.cause?.code || '');
    await writeFile(join(jobDir, id + '.failed'), failure, { mode: 0o600 }).catch(() => {});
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
  const failure = await readFile(join(jobDir, id + '.failed'), 'utf8').catch(() => null);
  if (failure !== null) return json(res, 422, failure || '上次生成没有完成，请重试。');
  if (await stat(join(jobDir, id + '.pending')).catch(() => null)) {
    return json(res, 422, '后台服务重启了，请重新提交照片。');
  }
  return json(res, 404, '生成记录已过期，请重新提交照片。');
}

const actions = [
  '挥手：抬手到脸旁、向外挥、收回',
  '拍手：双掌张开、在胸前拍合、再张开',
  '鞠躬：双手交叠站直、弯腰低头、直起身',
  '点赞：收拳、竖起拇指、笑着保持',
  '思考：抬食指、托腮歪头、竖起食指',
];
const actionJobs = new Set();

async function generateActions(id, reference) {
  actionJobs.add(id);
  try {
    const [idle, templates] = await Promise.all([
      extractActionReferences(reference, 'idle'),
      extractActionReferences(actionSheet, 'poses'),
    ]);
    async function createMotion(motion, index) {
      const path = actionPathFor(id, index);
      if (await stat(path).catch(() => null)) return;
      const text = '只输出一个全身角色和一个姿势，不要多格或多个角色。沿用图1的脸、服装、画风和比例。'
        + '图2只参考中间一格的身体和手部姿势，不继承其中的红斗篷和人物外观。'
        + '只画这个动作的关键姿势：' + motion
        + '。双脚着地，绝不腾空、跳跃或加入其他动作。'
        + '纯洋红色 #FF00FF 均匀背景，无地面、阴影、装饰和文字，四周留白。';
      try {
        const png = await requestSprite({
          model,
          input: { messages: [{ role: 'user', content: [
            { image: 'data:image/png;base64,' + idle },
            { image: 'data:image/png;base64,' + templates[index] },
            { text },
          ] }] },
          parameters: { n: 1, size: '1024*1024', prompt_extend: false, watermark: false },
        });
        await writeFile(path, await makeTransparent(png, true), { mode: 0o600 });
      } catch (error) {
        console.error('Companion action rejected:', index, error.message);
      }
    }
    for (let offset = 0; offset < actions.length; offset += 2) {
      await Promise.all(actions.slice(offset, offset + 2).map((motion, index) => createMotion(motion, offset + index)));
    }
  } catch (error) {
    console.error('Companion action reference rejected:', error.name);
  } finally {
    actionJobs.delete(id);
  }
}

async function actionResult(req, res, id, index) {
  if (req.method === 'POST') {
    if (!key) return json(res, 503, '生图服务暂未启用。');
    if (req.headers.origin !== (process.env.COMPANION_ORIGIN || 'http://' + req.headers.host)) {
      return json(res, 403, '请从掌声主页制作动作。');
    }
    if (actionJobs.has(id)) return res.writeHead(202).end();
    if (actionJobs.size) return json(res, 429, '正在制作其他动作，请稍后再试。');
    const reference = await readFile(join(jobDir, id + '.png')).catch(() => null);
    if (!reference) return json(res, 404, '没有找到保存的管家。');
    if (actionJobs.has(id)) return res.writeHead(202).end();
    if (actionJobs.size) return json(res, 429, '正在制作其他动作，请稍后再试。');
    void generateActions(id, reference);
    return res.writeHead(202).end();
  }
  if (req.method !== 'GET' || !/^[0-4]$/.test(index || '')) return res.writeHead(405).end();
  const png = await readFile(actionPathFor(id, index)).catch(() => null);
  if (!png) return res.writeHead(actionJobs.has(id) ? 202 : 404, { 'Cache-Control': 'no-store' }).end();
  res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }).end(png);
}

const server = createServer(async (req, res) => {
  const path = req.url.split('?')[0];
  const actionPath = /^\/api\/companion\/actions(?:\/([0-4]))?$/.exec(path);
  if (actionPath) {
    const id = req.headers['x-companion-job'];
    if (!/^[a-f0-9]{64}$/.test(id || '')) return json(res, 400, '生成编号无效。');
    return actionResult(req, res, id, actionPath[1]);
  }
  if (path === '/api/companion/avatar') {
    const id = req.headers['x-companion-job'];
    if (!/^[a-f0-9]{64}$/.test(id || '')) return json(res, 400, '生成编号无效。');
    if (req.method === 'POST') return generate(req, res, id);
    if (req.method === 'GET') return jobResult(res, id);
    return json(res, 405, '请从主页提交照片。');
  }
  const file = path === '/' ? '/index.html' : path;
  const publicFile = /^\/(?:index\.html|wechat\.html|alipay\.html|wechat-icon\.jpg|alipay-icon\.png|companion\/(?:companion\.(?:css|js)|(?:default|jump-poses|extra-poses)\.png)|audio\/[\w-]+\.wav)$/;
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
