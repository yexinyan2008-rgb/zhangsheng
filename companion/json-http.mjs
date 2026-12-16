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

export { reply, fail, readJSON };
