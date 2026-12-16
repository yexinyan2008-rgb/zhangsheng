import { createServer, request } from 'node:http';

const [address, rawPort = '4186'] = process.argv.slice(2);
const port = Number(rawPort);
const privateIPv4 = /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/;
if (!address || !privateIPv4.test(address) || !Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('Use: node scripts/preview-family-lan.mjs <private Wi-Fi IPv4> [port]');
}
const mediaPath = /^\/api\/companion\/(?:avatar|actions(?:\/[0-4])?)$/;
const publicOrigin = 'http://' + address + ':' + port;
const localOrigin = 'http://127.0.0.1:' + port;
const allowedRoutes = new Set([
  'GET /api/public/records', 'POST /api/public/records',
  'GET /api/family/session', 'GET /api/family/settings', 'GET /api/family/records',
  'POST /api/family/records', 'POST /api/family/join', 'POST /api/family/logout',
]);

const server = createServer((req, res) => {
  const path = req.url.split('?')[0];
  const authorized = (path.startsWith('/api/family/') || path.startsWith('/api/public/'))
    ? allowedRoutes.has(req.method + ' ' + path)
    : path.startsWith('/api/')
      ? req.method === 'GET' && mediaPath.test(path)
      : ['GET', 'HEAD'].includes(req.method);
  if (req.headers.host !== address + ':' + port || !privateIPv4.test(req.socket.remoteAddress) ||
      !authorized || (req.method === 'POST' && req.headers.origin !== publicOrigin)) {
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ error: '此测试地址只允许同一局域网内的长辈设备访问。' }));
  }

  const headers = { ...req.headers, host: '127.0.0.1:' + port, 'x-zhangsheng-lan': '1' };
  if (req.method === 'POST') headers.origin = localOrigin;
  const upstream = request({
    hostname: '127.0.0.1', port, path: req.url, headers, method: req.method, timeout: 30_000
  }, incoming => {
    res.writeHead(incoming.statusCode, { ...incoming.headers, 'X-Zhangsheng-Elder-Preview': '1' });
    incoming.on('error', () => res.destroy());
    incoming.pipe(res);
  });
  upstream.on('timeout', () => upstream.destroy());
  upstream.on('error', () => {
    if (res.headersSent) return res.destroy();
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: '电脑上的掌声测试服务尚未启动。' }));
  });
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
});

server.listen(port, address, () => console.log('长辈手机测试地址：' + publicOrigin));
