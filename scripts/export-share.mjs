import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Script } from 'node:vm';

const root = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
const dataUri = (file, type) => 'data:' + type + ';base64,' +
  readFileSync(new URL(file, root)).toString('base64');

const output = process.argv[2];
if (!output) throw new Error('用法：node scripts/export-share.mjs <输出 HTML 路径>');

const actionImages = Array.from({ length: 5 }, (_, i) =>
  dataUri('companion/default-action-' + i + '.png', 'image/png'));
const companion = read('companion/companion.js')
  .replace("'companion/jump-poses.png?v=2'", JSON.stringify(dataUri('companion/jump-poses.png', 'image/png')))
  .replace("'companion/default-action-' + index + '.png'", 'offlineActionImages[index]');

const recordsTag = '<script src="learning-records.js"></script>';
const recordsSource = read('learning-records.js');
const conversationData = read('chat/conversation-data.js');
const chat = read('chat/index.html').replace('<script src="conversation-data.js"></script>',
  () => '<script>' + conversationData + '</script>');
const offlineChatVoice = Array.from({ length: 5 }, (_, index) =>
  dataUri('chat/voice-' + index + '.m4a', 'audio/mp4'));
const companionChat = read('chat/companion-chat.js')
  .replace("'chat/voice-' + action + '.m4a'", 'offlineChatVoice[action]');
const offlineChat = 'const offlineChatVoice = ' + JSON.stringify(offlineChatVoice) + ';\n' + companionChat;
for (const [, script] of chat.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) new Script(script);
const chatAttribute = chat.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  .replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const home = read('index.html')
  .replace('<script defer src="family-sync.js"></script>', '')
  .replace('<script defer src="chat/conversation-data.js"></script>', '')
  .replace('<script defer src="chat/companion-chat.js?v=2"></script>', '')
  .replace('<link rel="stylesheet" href="chat/companion-chat.css">', () =>
    '<style>' + read('chat/companion-chat.css') + '</style>')
  .replace(/<section id="family-sync"[\s\S]*?<\/section>/, '')
  .replace('src="chat/index.html"', () => 'srcdoc="' + chatAttribute + '"')
  .replace('<script defer src="learning-records.js"></script>', '')
  .replace(/<link rel="stylesheet" href="companion\/companion\.css[^"]*">/, () =>
    '<style>' + read('companion/companion.css') + '</style>')
  .replace(/<script defer src="companion\/companion\.js[^"]*"><\/script>/, '')
  .replace('companion/default.png?v=2', () => dataUri('companion/default.png', 'image/png'))
  .replace('wechat-icon.jpg', () => dataUri('wechat-icon.jpg', 'image/jpeg'))
  .replace('alipay-icon.png', () => dataUri('alipay-icon.png', 'image/png'))
  .replace('id="site-remake-companion" type="button">重置小管家', 'id="site-remake-companion" type="button" disabled>重置小管家（需在线服务）')
  .replace('<details id="companion-creation">', '<details id="companion-creation" hidden>');

const courses = Object.fromEntries(['wechat', 'alipay'].map(name => [
  name,
  read(name + '.html')
    .replace(recordsTag, () => '<script>' + recordsSource + '</script>')
    .replace(/audio\/[a-f0-9]{20}\.wav/g, file => dataUri(file, 'audio/wav'))
    .replace('class="settle-home" href="./index.html"', 'class="settle-home" href="#home" onclick="parent.postMessage(\'zhangsheng-home\', \'*\'); return false;"'),
]));

const player = `
const courses = JSON.parse(document.querySelector('#offline-courses').textContent);
const frame = document.querySelector('#offline-course');
const homepage = document.body.querySelectorAll(':scope > header, :scope > main, :scope > footer');
function renderCourse() {
  const name = location.hash.slice(1);
  const active = Object.hasOwn(courses, name);
  homepage.forEach(section => { section.hidden = active; });
  frame.hidden = !active;
  frame.title = name === 'wechat' ? '微信教学' : '支付宝教学';
  frame.srcdoc = active ? courses[name] : '';
}
for (const link of document.querySelectorAll('.course a')) {
  link.href = '#' + link.getAttribute('href').replace('.html', '');
}
window.addEventListener('hashchange', renderCourse);
window.addEventListener('message', event => {
  if (event.source !== frame.contentWindow) return;
  if (event.data === 'zhangsheng-home') location.hash = 'home';
  if (event.data?.type === 'zhangsheng-record') {
    const course = location.hash.slice(1);
    const record = event.data.record;
    if (record?.app === course) window.learningRecords.save(course, record);
  }
});
renderCourse();
`;

const offlineCompanion = `{
  const offlineActionImages = ${JSON.stringify(actionImages)};
  // Some browsers block storage for local files. Keep settings for the open page in that case.
  const memory = new Map();
  const prefix = 'zhangsheng.share.';
  const localStorage = {
    getItem(key) {
      try { return window.localStorage.getItem(prefix + key); }
      catch { return memory.get(key) ?? null; }
    },
    setItem(key, value) {
      try { window.localStorage.setItem(prefix + key, value); }
      catch { memory.set(key, value); }
    },
    removeItem(key) {
      try { window.localStorage.removeItem(prefix + key); }
      catch { memory.delete(key); }
    }
  };
  ${companion}
}`;
for (const script of [offlineCompanion, conversationData, offlineChat, recordsSource, player]) new Script(script);
for (const html of Object.values(courses)) {
  for (const [, script] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) new Script(script);
}

const bundle = home.replace('</body>', () => `
<style>[hidden]{display:none!important}</style>
<iframe id="offline-course" hidden allow="autoplay; microphone" style="position:fixed;inset:0;width:100%;height:100%;border:0;background:white"></iframe>
<script type="application/json" id="offline-courses">${JSON.stringify(courses).replaceAll('<', '\\u003c')}</script>
<script>${offlineCompanion}\n${conversationData}\n${offlineChat}\n${recordsSource}\n${player}</script>
</body>`);
writeFileSync(resolve(output), bundle, { flag: 'wx' });
