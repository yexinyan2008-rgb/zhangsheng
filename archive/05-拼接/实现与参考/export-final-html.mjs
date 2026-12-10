import fs from "node:fs";
import vm from "node:vm";

const root = "outputs/安心学堂/";
const read = name => fs.readFileSync(root + name, "utf8");
let home = read("index.html");
for (const [file, mime] of [["wechat-icon.jpg", "jpeg"], ["alipay-icon.png", "png"]]) {
  home = home.replace(file, "data:image/" + mime + ";base64," + fs.readFileSync(root + file).toString("base64"));
}
const courses = {
  "wechat.html": read("wechat.html").replace('location.assign("./index.html");', 'parent.postMessage("zhangsheng-home", "*");'),
  "alipay.html": read("alipay.html").replace('href="./index.html"', 'href="#" onclick="parent.postMessage(\'zhangsheng-home\', \'*\'); return false;"'),
};
for (const html of [home, ...Object.values(courses)]) {
  for (const [, script] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) new vm.Script(script);
}
if (!Object.values(courses).every(html => html.includes("zhangsheng-home") && html.includes("data:audio/wav;base64"))) throw Error("Course assets or navigation missing");
const player = `
const courses = ${JSON.stringify(courses).replaceAll("<", "\\u003c")};
const frame = document.getElementById("course");
const homepage = Array.from(document.body.children).filter(node => ["HEADER","MAIN","FOOTER"].includes(node.tagName));
function renderCourse() {
  const file = history.state?.course;
  const active = Object.hasOwn(courses, file);
  homepage.forEach(node => { node.hidden = active; });
  frame.hidden = !active;
  if (active) {
    frame.title = file === "wechat.html" ? "微信教学" : "支付宝教学";
    frame.srcdoc = courses[file];
  } else {
    frame.srcdoc = "";
  }
}
for (const link of document.querySelectorAll(".course a")) {
  const file = link.getAttribute("href");
  link.href = "#" + file.replace(".html", "");
  link.addEventListener("click", event => {
    event.preventDefault();
    history.pushState({course: file}, "", link.hash);
    renderCourse();
  });
}
window.addEventListener("popstate", renderCourse);
window.addEventListener("message", event => {
  if (event.source === frame.contentWindow && event.data === "zhangsheng-home" && history.state?.course) history.back();
});
renderCourse();
`;
new vm.Script(player);
home = home.replace("</body>", '<iframe id="course" hidden allow="autoplay" style="position:fixed;inset:0;width:100%;height:100%;border:0;background:white"></iframe><script>' + player + '</script></body>');
fs.writeFileSync("outputs/掌声-最终成品.html", home);
