import { readFileSync, writeFileSync } from "node:fs";
import vm from "node:vm";

const folder = "outputs/安心学堂";
const exportCourse = (source, dest, original, replacement) => {
  const html = readFileSync("outputs/" + source, "utf8");
  if (html.split(original).length !== 2) throw new Error("Course return control missing: " + source);
  const updated = html.replace(original, replacement);
  for (const [, script] of updated.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) new vm.Script(script);
  writeFileSync(folder + "/" + dest, updated);
};
exportCourse(
  "微信教程-双语版-第一课更新.html", "wechat.html",
  '/* 占位按钮：跳转目标后续再定，点击无任何效果，只保留按压变色 */',
  'location.assign("./index.html");',
);
exportCourse(
  "支付宝缴费教程-普通话与台语双语版.html", "alipay.html",
  '<button class="btn-primary" id="btn-home">回到首页</button>',
  '<a class="btn-primary" id="btn-home" href="./index.html" style="display:grid;place-items:center;text-decoration:none">回到首页</a>',
);
const homepage = readFileSync(folder + "/index.html", "utf8");
for (const [, dest] of homepage.matchAll(/href="([^"]+)"/g)) {
  if (!readFileSync(folder + "/" + dest, "utf8").includes("data:audio/wav;base64")) {
    throw new Error("Missing audio in " + dest);
  }
}
