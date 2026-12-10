import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import vm from "node:vm";

const source = "outputs/安心学堂";
const root = "outputs/安心学堂-Qoder-Sites";
mkdirSync(root + "/audio", { recursive: true });
for (const name of ["index.html", "wechat-icon.jpg", "alipay-icon.png"]) {
  copyFileSync(source + "/" + name, root + "/" + name);
}

function replace(html, from, to) {
  if (!html.includes(from)) throw new Error("Cannot locate " + from);
  return html.replace(from, to);
}

for (const name of ["wechat.html", "alipay.html"]) {
  let html = readFileSync(source + "/" + name, "utf8");
  let count = 0;
  html = html.replace(/data:audio\/wav;base64,([a-zA-Z0-9+/=]+)/g, (_, encoded) => {
    const data = Buffer.from(encoded, "base64");
    if (data.toString("ascii", 0, 4) !== "RIFF") throw new Error("Invalid WAV");
    const pathname = "audio/" + createHash("sha256").update(data).digest("hex").slice(0, 20) + ".wav";
    writeFileSync(root + "/" + pathname, data);
    count++;
    return pathname;
  });
  if (!count) throw new Error("Audio missing in " + name);
  if (name === "wechat.html") {
    html = replace(html, "function vB64(b64) {", `async function loadLessonAudio(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("Audio unavailable: " + response.status);
  return response.arrayBuffer();
}
function vB64(b64) {`);
    html = replace(html,
      "ctx.decodeAudioData(vB64(voiceAsset(text)), function (buf) { vBufs[text] = buf; ok(); }, function () { fail(); });",
      "loadLessonAudio(voiceAsset(text)).then(bytes => ctx.decodeAudioData(bytes)).then(buf => { vBufs[text] = buf; ok(); }, fail);");
    html = replace(html, "vCtx.decodeAudioData(vB64(uri), (buffer) => {",
      "loadLessonAudio(uri).then(bytes => vCtx.decodeAudioData(bytes)).then((buffer) => {");
  } else {
    html = replace(html, `          var b64 = src.split(',')[1];
          var bin = atob(b64);
          var bytes = new Uint8Array(bin.length);
          for(var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          var actx = decodeCtx = new (window.AudioContext || window.webkitAudioContext)();
          actx.decodeAudioData(bytes.buffer, function(buf){ waBuf = buf; }, function(){ waFail = true; });`,
    `          var actx = decodeCtx = new (window.AudioContext || window.webkitAudioContext)();
          fetch(src).then(function(response){
            if (!response.ok) throw new Error('Audio unavailable: ' + response.status);
            return response.arrayBuffer();
          }).then(function(bytes){ return actx.decodeAudioData(bytes); })
            .then(function(buf){ waBuf = buf; }, function(){ waFail = true; });`);
  }
  for (const [, script] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) new vm.Script(script);
  writeFileSync(root + "/" + name, html);
  console.log(name, count + " audio references", Buffer.byteLength(html) + " bytes");
}
