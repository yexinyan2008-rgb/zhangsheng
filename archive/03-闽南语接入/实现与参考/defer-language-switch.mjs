import { readFileSync, writeFileSync } from "node:fs";
import vm from "node:vm";

for (const filename of ["安心学堂/wechat.html", "微信教程-双语版-第一课更新.html"]) {
  const path = "outputs/" + filename;
  let html = readFileSync(path, "utf8");
  html = html.replace(/    label\(\);\n    stopPlay\(\);[\s\S]*?\n  \}\);/, "    label();\n  });");
  html = html.replace('e.target.closest(".tut-card, .tut-exit")', 'e.target.closest(".tut-card, .tut-exit, #teachingLanguage")');
  const start = html.indexOf("function wWa(ep)");
  if (start < 0 || !html.includes("let wDeadline = null;")) throw new Error(filename);
  html = html.slice(0, start) + html.slice(start).replaceAll("teachingVoiceKey(WELCOME_TEXT)", "welcomeVoiceKey");
  html = html.replace("let wDeadline = null;", "let wDeadline = null;\nlet welcomeVoiceKey = null;");
  html = html.replace("function unlockGo() {", "function unlockGo() {\n  if (!welcomeVoiceKey) welcomeVoiceKey = teachingVoiceKey(WELCOME_TEXT);");
  html = html.replace("  else welcomePlay(ep);", "  else {\n    welcomeVoiceKey = teachingVoiceKey(WELCOME_TEXT);\n    welcomePlay(ep);\n  }");
  check(html);
  writeFileSync(path, html);
}
for (const filename of ["安心学堂/alipay.html", "支付宝缴费教程-普通话与台语双语版.html"]) {
  const path = "outputs/" + filename;
  let html = readFileSync(path, "utf8");
  html = html.split("\n").filter(line => !line.includes("replayNarration")).join("\n");
  check(html);
  writeFileSync(path, html);
}

function check(html) {
  for (const [, script] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) new vm.Script(script);
}
