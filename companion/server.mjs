import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, stat, mkdir, mkdtemp, writeFile, rename, rm, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createPublicRecords } from './public-records.mjs';
import { createFamilySync } from './family-sync.mjs';
import { isLocalStanding, makeLocalStanding } from './local-standing.mjs';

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

function processPoseImage(png, mode, timeout = 20_000) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.env.COMPANION_PYTHON || 'python3', [transparencyScript, mode], {
      encoding: 'buffer', maxBuffer: 12 * 1024 ** 2, timeout,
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

const legacyActionPath = (id, index) => join(jobDir, id + '.grounded-v3-' + index + '.png');
const bundlePath = id => join(jobDir, id + '.avatar');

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
const acceptingJobs = new Set();
let busy = false;
const retentionMs = 7 * 24 * 60 * 60 * 1000;

async function removeExpiredJobs() {
  for (const name of await readdir(jobDir)) {
    const temporaryBatch = /^[a-f0-9]{64}\.batch-[A-Za-z0-9]+$/.test(name);
    if ((!temporaryBatch && !/^[a-f0-9]{64}\.(pending|failed)$/.test(name)) || activeJobs.has(name.split('.')[0])) continue;
    const path = join(jobDir, name);
    const info = await stat(path).catch(() => null);
    if (info && Date.now() - info.mtimeMs > retentionMs) {
      await rm(path, { force: true, recursive: temporaryBatch });
    }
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
  const origin = req.headers.origin;
  const allowedOrigin = process.env.COMPANION_ORIGIN || 'http://' + req.headers.host;
  if (origin !== allowedOrigin) return json(res, 403, '请从掌声主页提交照片。');

  const type = req.headers['content-type'];
  const format = photoTypes.get(type);
  if (!format) return json(res, 415, '请选择 JPEG、PNG 或 WebP 照片。');
  if (Number(req.headers['content-length']) > maxBytes) return json(res, 413, '照片不能超过 5 MB。');

  if (activeJobs.has(id) || acceptingJobs.has(id)) {
    return res.writeHead(202, { 'Cache-Control': 'no-store' }).end();
  }
  if (acceptingJobs.size >= 8) return json(res, 429, '上传较多，暂时无法接收照片。');
  acceptingJobs.add(id);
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

    const portrait = join(jobDir, id + '.png');
    if (await stat(portrait).then(() => true, error => {
      if (error.code === 'ENOENT') return false;
      throw error;
    })) return res.writeHead(202, { 'Cache-Control': 'no-store' }).end();

    const sample = await processPoseImage(bytes, 'clothing-color', 1500).catch(error => {
      console.error('Using local standing avatar:', avatarReason(error));
      return null;
    });
    const sampledColor = sample?.toString().trim().split(/\s+/).map(Number);
    const color = sampledColor?.length === 3 && sampledColor.every(value =>
      Number.isInteger(value) && value >= 0 && value <= 255) ? sampledColor : undefined;
    const now = Date.now();
    while (recentStarts.length && now - recentStarts[0] >= 60_000) recentStarts.shift();
    const useModel = Boolean(key && color && !busy && recentStarts.length < 3);
    if (useModel) {
      busy = true;
      activeJobs.add(id);
    }
    const fallback = makeLocalStanding(id, color);
    try {
      await saveJobImage(portrait, fallback);
    } catch (error) {
      if (useModel) {
        activeJobs.delete(id);
        busy = false;
      }
      throw error;
    }
    if (useModel) {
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
      recentStarts.push(Date.now());
      void completeJob(id, input, fallback);
    }
    res.writeHead(202, { 'Cache-Control': 'no-store' });
    res.end();
  } catch (error) {
    console.error('Avatar submission failed:', error.name);
    if (!res.destroyed) json(res, 500, '未能提交照片，请稍后再试。');
  } finally {
    bytes?.fill(0);
    for (const chunk of chunks) chunk.fill(0);
    acceptingJobs.delete(id);
  }
}

async function requestSprite(input, signal = AbortSignal.timeout(120_000)) {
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
  const signal = AbortSignal.timeout(120_000);
  try {
    const strip = await requestSprite(input, signal);
    try {
      return { image: await processPoseImage(strip, 'jump'), hasJump: true };
    } catch (error) {
      if (error.reason !== 'POSE_PROCESSING_FAILED') throw error;
      const standingPrompt = prompt.split('输出一张横向四格')[0]
        + '只输出一个独立的全身站姿角色。完整头脚，四周留空，使用均匀纯洋红色 #FF00FF 背景供去底。没有阴影、文字或边框。';
      const standing = await requestSprite({
        ...input,
        input: { messages: [{ role: 'user', content: [...content.slice(0, -1), { text: standingPrompt }] }] },
        parameters: { ...input.parameters, size: '1024*1024' },
      }, signal);
      return { image: await processPoseImage(standing, 'single'), hasJump: false };
    }
  } finally {
    content.shift();
  }
}

async function generateGroundedPose(standingReference, motion, signal) {
  const actionInput = {
    model,
    input: { messages: [{ role: 'user', content: [
      standingReference,
      { text: groundedPrompt.replace('{动作}', motion) },
    ] }] },
    parameters: { n: 1, size: '1024*1024', prompt_extend: false, watermark: false },
  };
  const pose = await requestSprite(actionInput, signal);
  try {
    return await processPoseImage(pose, 'pose');
  } catch (error) {
    if (error.reason !== 'POSE_PROCESSING_FAILED') throw error;
    return processPoseImage(await requestSprite(actionInput, signal), 'pose');
  }
}

async function saveJobImage(path, bytes) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, bytes, { mode: 0o600 });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

async function saveAvatarBundle(id, image, actions) {
  const temporary = await mkdtemp(join(jobDir, id + '.batch-'));
  try {
    for (const [index, result] of actions.entries()) {
      if (result.status === 'fulfilled') {
        await writeFile(join(temporary, 'action-' + index + '.png'), result.value, { mode: 0o600 });
      }
    }
    await writeFile(join(temporary, 'portrait.png'), image, { mode: 0o600 });
    await rename(temporary, bundlePath(id));
  } catch (error) {
    await rm(temporary, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function completeJob(id, input, fallback) {
  try {
    const { image, hasJump } = await generateAvatar(input).catch(error => {
      console.error('Using local standing avatar:', {
        reason: avatarReason(error), stage: error.avatarStage, mode: error.mode,
        providerStatus: error.providerStatus, providerCode: error.providerCode,
      });
      return { image: fallback, hasJump: false };
    });
    let actions = [];
    try {
      const standing = hasJump ? await processPoseImage(image, 'standing') : image;
      const reference = asImage(standing, 'image/png');
      const signal = AbortSignal.timeout(120_000);
      actions = await Promise.allSettled(groundedActions.map(motion =>
        generateGroundedPose(reference, motion, signal)));
      for (const [index, result] of actions.entries()) {
        if (result.status === 'rejected') {
          console.error('Optional avatar action failed:', index, avatarReason(result.reason));
        }
      }
    } catch (error) {
      console.error('Optional avatar actions unavailable:', avatarReason(error));
    }
    if (image !== fallback || actions.some(action => action.status === 'fulfilled')) {
      await saveAvatarBundle(id, image, actions);
    }
  } catch (error) {
    console.error('Using local standing avatar:', avatarReason(error));
  } finally {
    activeJobs.delete(id);
    busy = false;
  }
}

async function readJobImage(path) {
  try {
    return await readFile(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

function sendPortrait(res, image) {
  res.writeHead(200, {
    'Content-Type': 'image/png', 'Cache-Control': 'no-store',
    'X-Companion-Source': isLocalStanding(image) ? 'local-standing' : 'generated',
  });
  res.end(image);
}

async function jobResult(res, id) {
  if (activeJobs.has(id) || acceptingJobs.has(id)) {
    return res.writeHead(202, { 'Cache-Control': 'no-store' }).end();
  }
  const portrait = join(jobDir, id + '.png');
  try {
    const image = await readJobImage(join(bundlePath(id), 'portrait.png')) || await readJobImage(portrait);
    if (activeJobs.has(id) || acceptingJobs.has(id)) {
      return res.writeHead(202, { 'Cache-Control': 'no-store' }).end();
    }
    if (image) return sendPortrait(res, image);
  } catch {
    return json(res, 500, '暂时无法读取形象。');
  }

  // Older accepted jobs can still be restored without access to the original photo.
  try {
    const legacy = await stat(join(jobDir, id + '.failed')).catch(() => null)
      || await stat(join(jobDir, id + '.pending')).catch(() => null);
    if (legacy) {
      const image = makeLocalStanding(id);
      await saveJobImage(portrait, image);
      return sendPortrait(res, image);
    }
  } catch {
    return json(res, 500, '暂时无法保存形象。');
  }
  return json(res, 404, '当前服务找不到这次生成记录。');
}

async function actionResult(req, res, id, index) {
  if (req.method !== 'GET' || !index) return res.writeHead(405).end();
  if (activeJobs.has(id) || acceptingJobs.has(id)) {
    return res.writeHead(202, { 'Cache-Control': 'no-store' }).end();
  }
  try {
    const image = await readJobImage(join(bundlePath(id), 'action-' + index + '.png'))
      || await readJobImage(legacyActionPath(id, index));
    if (activeJobs.has(id) || acceptingJobs.has(id)) {
      return res.writeHead(202, { 'Cache-Control': 'no-store' }).end();
    }
    if (!image) return res.writeHead(404, { 'Cache-Control': 'no-store' }).end();
    return res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }).end(image);
  } catch {
    return json(res, 500, '暂时无法读取动作。');
  }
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
