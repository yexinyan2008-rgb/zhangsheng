import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, stat, mkdir, writeFile, rename, rm, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createPublicRecords } from './public-records.mjs';
import { createFamilySync } from './family-sync.mjs';

const key = process.env.DASHSCOPE_API_KEY;
const model = process.env.DASHSCOPE_IMAGE_MODEL || 'qwen-image-2.0-pro';
const apiBase = process.env.DASHSCOPE_API_BASE || 'https://dashscope.aliyuncs.com';
const endpoint = new URL('/api/v1/services/aigc/multimodal-generation/generation', apiBase);
const asImage = (bytes, type) => ({ image: 'data:' + type + ';base64,' + bytes.toString('base64') });
const transparencyScript = fileURLToPath(new URL('transparent-png.py', import.meta.url));

function avatarFailure(reason, userMessage, details = {}) {
  return Object.assign(new Error(reason), { reason, userMessage, ...details });
}

// Never log raw subprocess output, signed download URLs or provider responses.
function avatarReason(error) {
  return error.reason || error.cause?.code || error.code || error.name;
}

function processPoseImage(png, mode) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.env.COMPANION_PYTHON || 'python3', [transparencyScript, mode], {
      encoding: 'buffer', maxBuffer: 12 * 1024 ** 2, timeout: 20_000,
    }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      let reason = 'POSE_PROCESSING_FAILED';
      if (error.code === 'ENOENT') reason = 'PYTHON_NOT_FOUND';
      else if (error.killed) reason = 'PYTHON_TIMEOUT';
      else if (stderr?.toString().includes("No module named 'PIL'")) reason = 'PILLOW_MISSING';
      else if (mode === '--check') reason = 'PYTHON_CHECK_FAILED';
      reject(avatarFailure(reason, '服务器暂时无法处理头像，请稍后再试。', {
        avatarStage: 'image-processing', mode, code: error.code
      }));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(png);
  });
}

const actionPathFor = (id, index) => join(jobDir, id + '.grounded-v3-' + index + '.png');

const maxBytes = 5 * 1024 ** 2;
const [prompt, groundedPrompt, proportionsReference, faceStyleReference] = await Promise.all([
  readFile(new URL('avatar-prompt.txt', import.meta.url), 'utf8'),
  readFile(new URL('grounded-action-prompt.txt', import.meta.url), 'utf8'),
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
  js: 'text/javascript; charset=utf-8', jpg: 'image/jpeg', png: 'image/png', wav: 'audio/wav', m4a: 'audio/mp4',
};
const jobDir = resolve(process.env.COMPANION_JOB_DIR || join(tmpdir(), 'zhangsheng-companion'));
await mkdir(jobDir, { recursive: true, mode: 0o700 });
const listenHost = process.env.HOST || '0.0.0.0';
const familySync = await createFamilySync(jobDir, listenHost);
const publicRecords = await createPublicRecords();
const recordsScript = Buffer.from("document.documentElement.dataset.publicRecords = 'enabled';\n" +
  await readFile(new URL('../learning-records.js', import.meta.url), 'utf8'));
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
  if (!key) return json(res, 503, '暂未启用照片生图，您可以继续使用默认小管家。');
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
  const chunks = [];
  let bytes;
  try {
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
    bytes = Buffer.concat(chunks);
    if (!format.valid(bytes)) return json(res, 400, '无法读取这张照片，请换一张。');

    try {
      await processPoseImage(Buffer.alloc(0), '--check');
    } catch (error) {
      console.error('Avatar preflight failed:', avatarReason(error));
      return json(res, 503, error.userMessage || '服务器暂时无法处理头像。');
    }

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
    bytes?.fill(0);
    for (const chunk of chunks) chunk.fill(0);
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
    throw avatarFailure('DASHSCOPE_HTTP_' + upstream.status, failure, {
      avatarStage: 'provider-response', providerStatus: upstream.status,
      providerCode: /^[a-z0-9_.-]{1,64}$/i.test(code) ? code : undefined,
    });
  }
  const image = result.output?.choices?.[0]?.message?.content?.find(item => item.image)?.image;
  if (!image || !URL.canParse(image)) throw avatarFailure('DASHSCOPE_MISSING_IMAGE', undefined, { avatarStage: 'provider-response' });
  const downloadUrl = new URL(image);
  if (downloadUrl.protocol !== 'https:' || !downloadUrl.hostname.endsWith('.aliyuncs.com')) {
    throw avatarFailure('UNEXPECTED_IMAGE_HOST', undefined, { avatarStage: 'image-download' });
  }
  const download = await fetch(downloadUrl, { signal, redirect: 'error' });
  if (!download.ok) {
    throw avatarFailure('IMAGE_DOWNLOAD_HTTP_' + download.status, undefined, {
      avatarStage: 'image-download', providerStatus: download.status,
    });
  }
  const png = Buffer.from(await download.arrayBuffer());
  if (!photoTypes.get('image/png').valid(png)) throw avatarFailure('INVALID_IMAGE_FORMAT', undefined, { avatarStage: 'image-download' });
  return png;
}

const groundedActions = [
  '挥手：右手举到脸旁，掌心向前，左手放松',
  '鼓掌：双手在胸前拍合，手掌相对',
  '鞠躬：腰部前倾、低头，双手交叠于身前',
  '竖大拇指：一只手竖起拇指，另一只手放松',
  '思考：一只手食指轻抵下巴、微微歪头，另一只手放松',
];

async function generateAvatar(input) {
  const content = input.input.messages[0].content;
  try {
    const strip = await requestSprite(input);
    try {
      return { image: await processPoseImage(strip, 'legacy-strip'), hasJump: true };
    } catch (error) {
      if (error.reason !== 'POSE_PROCESSING_FAILED') throw error;
      const standingPrompt = prompt.split('输出一张横向四格')[0]
        + '只输出一个独立的全身站姿角色。完整头脚，四周留空，使用均匀纯洋红色 #FF00FF 背景供去底。没有阴影、文字或边框。';
      const standing = await requestSprite({
        ...input,
        input: { messages: [{ role: 'user', content: [...content.slice(0, -1), { text: standingPrompt }] }] },
        parameters: { ...input.parameters, size: '1024*1024' },
      });
      return { image: await processPoseImage(standing, 'single'), hasJump: false };
    }
  } finally {
    content.shift();
  }
}

async function generateGroundedPose(standing, motion) {
  const actionInput = {
    model,
    input: { messages: [{ role: 'user', content: [
      asImage(standing, 'image/png'),
      { text: groundedPrompt.replace('{动作}', motion) },
    ] }] },
    parameters: { n: 1, size: '1024*1024', prompt_extend: false, watermark: false },
  };
  const pose = await requestSprite(actionInput);
  try {
    return await processPoseImage(pose, 'pose');
  } catch (error) {
    if (error.reason !== 'POSE_PROCESSING_FAILED') throw error;
    return processPoseImage(await requestSprite(actionInput), 'pose');
  }
}

async function saveJobImage(path, bytes) {
  const temporary = path + '.tmp';
  try {
    await writeFile(temporary, bytes, { mode: 0o600 });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

async function completeJob(id, pending, input) {
  try {
    const { image, hasJump } = await generateAvatar(input);
    await saveJobImage(join(jobDir, id + '.png'), image);
    if (!hasJump) return;

    try {
      const standing = await processPoseImage(image, 'standing');
      for (const [index, motion] of groundedActions.entries()) {
        try {
          const pose = await generateGroundedPose(standing, motion);
          await saveJobImage(actionPathFor(id, index), pose);
        } catch (error) {
          console.error('Optional avatar action failed:', index, avatarReason(error));
        }
      }
    } catch (error) {
      console.error('Optional avatar actions unavailable:', avatarReason(error));
    }
  } catch (error) {
    const failure = error.userMessage || '这次未能制作出可用的小管家形象，已保留当前形象。';
    console.error('Avatar job failed:', {
      reason: avatarReason(error), stage: error.avatarStage, mode: error.mode, error: error.name, code: error.cause?.code || error.code,
      providerStatus: error.providerStatus, providerCode: error.providerCode,
    });
    await writeFile(join(jobDir, id + '.failed'), failure, { mode: 0o600 }).catch(() => {});
  } finally {
    await rm(pending, { force: true }).catch(() => {});
    activeJobs.delete(id);
    busy = false;
  }
}

async function jobResult(res, id) {
  // A lookup started while generation was active can miss a result published just afterward.
  const wasActive = activeJobs.has(id);
  try {
    const png = await readFile(join(jobDir, id + '.png'));
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
    return res.end(png);
  } catch (error) {
    if (error.code !== 'ENOENT') return json(res, 500, '暂时无法读取形象，请稍后再试。');
  }
  if (wasActive || activeJobs.has(id)) {
    res.writeHead(202, { 'Cache-Control': 'no-store' });
    return res.end();
  }
  const failure = await readFile(join(jobDir, id + '.failed'), 'utf8').catch(() => null);
  if (failure !== null) return json(res, 422, failure || '上次生成没有完成，请重试。');
  if (await stat(join(jobDir, id + '.pending')).catch(() => null)) {
    return json(res, 422, '后台服务重启了，请重新提交照片。');
  }
  return json(res, 404, '当前服务找不到这次生成记录。');
}

async function actionResult(req, res, id, index) {
  if (req.method !== 'GET' || !index) return res.writeHead(405).end();
  const wasActive = activeJobs.has(id);
  const png = await readFile(actionPathFor(id, index)).catch(() => null);
  if (!png) return res.writeHead(wasActive || activeJobs.has(id) ? 202 : 404, { 'Cache-Control': 'no-store' }).end();
  res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }).end(png);
}

const server = createServer(async (req, res) => {
  const path = req.url.split('?')[0];
  if (path === '/api/public/records') return publicRecords(req, res);
  // Only the Node site offers public records. Static and single-file copies stay local.
  if (path === '/learning-records.js' && ['GET', 'HEAD'].includes(req.method)) {
    res.writeHead(200, { 'Content-Type': staticTypes.js, 'Content-Length': recordsScript.length,
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.end(req.method === 'HEAD' ? undefined : recordsScript);
  }
  if (path.startsWith('/api/family/')) return familySync(req, res, path.slice('/api/family'.length));
  if (req.headers['x-zhangsheng-lan'] === '1' && path.startsWith('/api/companion/') &&
      !familySync.canReadAvatar?.(req, req.headers['x-companion-job'])) {
    return json(res, 403, '请先连接家庭，再查看当前小管家。');
  }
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
  const publicFile = /^\/(?:index\.html|wechat\.html|alipay\.html|family-sync\.js|chat\/(?:index\.html|conversation-data\.js|companion-chat\.(?:css|js)|voice-[0-4]\.m4a)|wechat-icon\.jpg|alipay-icon\.png|companion\/(?:companion\.(?:css|js)|(?:default|jump-poses|default-action-[0-4])\.png)|audio\/[\w-]+\.wav)$/;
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
server.listen(Number(process.env.PORT || 4173), listenHost, () => {
  console.log('掌声已启动，端口', server.address().port);
});
