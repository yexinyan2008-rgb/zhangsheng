import AppKit
import WebKit
import ImageIO
import UniformTypeIdentifiers

struct Scene {
    let action: String
    let title: String
    let detail: String
    let wait: TimeInterval
}

let kind = CommandLine.arguments.dropFirst().first ?? "alipay"
let sets: [String: [Scene]] = [
    "alipay": [
        Scene(action: "var b = document.querySelector('#page-home [data-bill=water]'); var r = b.getBoundingClientRect(); var hit = document.elementFromPoint(r.x+r.width/2,r.y+r.height/2); if(b.contains(hit)) throw Error('Guide did not cover wrong target'); hit.click(); if(!document.querySelector('#page-home.active')) throw Error('Wrong click advanced');", title: "点错了，先留在这一步", detail: "点红框以外，教学不会跳到下一步", wait: 0.45),
        Scene(action: "document.querySelector('#page-home [data-nav=life]').click(); if(!document.querySelector('#page-life.active')) throw Error('Correct click did not advance');", title: "点对了，再继续", detail: "选择「生活缴费」后，才进入下一步", wait: 0.6),
        Scene(action: "document.querySelector('#alipay-language').click();", title: "普通话、闽南语来回切换", detail: "当前一句播完，下一句用新选的语言", wait: 0.45),
        Scene(action: "demoCongratulate();", title: "学完还可以重来", detail: "完成页提供「再来一次」", wait: 0.55),
        Scene(action: "document.querySelector('#btn-restart').click(); if(!document.querySelector('#page-home.active')) throw Error('Restart did not return home'); demoShowGuide();", title: "从第一步再练一遍", detail: "清空模拟缴费进度，重新开始", wait: 0.6)
    ],
    "home": [
        Scene(action: "document.body.style.zoom='.88';", title: "今天想学哪一门？", detail: "主页汇集微信和支付宝两个入口", wait: 0.35),
        Scene(action: "document.querySelector('a[href=\"wechat.html\"]').style.outline='4px solid #e07722';", title: "选微信，练联系亲友", detail: "扫码加好友、打视频、发消息", wait: 0.35),
        Scene(action: "document.querySelector('a[href=\"wechat.html\"]').style.outline=''; document.querySelector('a[href=\"alipay.html\"]').style.outline='4px solid #e07722'; document.querySelector('a[href=\"alipay.html\"]').scrollIntoView({block:'nearest'});", title: "选支付宝，练交水电费", detail: "查看账单，体验模拟缴费", wait: 0.35)
    ],
    "wechat": [
        Scene(action: "tutStart(1,3); tutRun();", title: "扫码添加新朋友", detail: "看清头像，再点「添加到通讯录」", wait: 0.65),
        Scene(action: "tutQuit(false); tutHome(); openChat(CHATS[0].id); tutStart(3,5); tutRun();", title: "给家人打视频", detail: "跟着红框找到「视频通话」", wait: 0.65),
        Scene(action: "tutQuit(false); closeAVSheet(); tutHome(); openMoments(); tutStart(4,4); tutRun();", title: "在朋友圈回应亲友", detail: "从同一个菜单点赞、留言", wait: 0.75),
        Scene(action: "actBtn('点赞')?.click(); tutStart(4,6); tutRun();", title: "在朋友圈回应亲友", detail: "从同一个菜单点赞、留言", wait: 0.65),
        Scene(action: "document.querySelector('#tutExit').click(); if (document.querySelector('#tutResume').hidden) throw Error('Resume missing');", title: "想自己试，先退出教学", detail: "关闭红框提示，自由练习", wait: 0.65),
        Scene(action: "document.querySelector('#tutResume').click(); if (!document.querySelector('#tut').classList.contains('on')) throw Error('Resume failed');", title: "卡住了，点继续教学", detail: "回到刚才的步骤，红框重新出现", wait: 0.65)
    ]
]
let scenes = sets[kind]!
let labels = ["alipay": "支付宝模拟教学", "home": "手机课程主页", "wechat": "微信模拟教学"]
let headings = ["alipay": "安全练习，学会再缴费", "home": "听熟悉的话，自己练", "wechat": "和亲友联系，自己就会"]
let outputLabels = ["alipay": "支付宝功能展示", "home": "主页课程选择", "wechat": "微信功能展示"]

let app = NSApplication.shared
let browser = WKWebView(frame: NSRect(x: 0, y: 0, width: 410, height: 844))
let window = NSWindow(contentRect: browser.frame, styleMask: [.borderless], backing: .buffered, defer: false)
window.contentView = browser
window.orderBack(nil)
let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let output = root.appendingPathComponent("outputs/掌声-\(outputLabels[kind]!).gif")
let dest = CGImageDestinationCreateWithURL(output as CFURL, UTType.gif.identifier as CFString, scenes.count + (kind == "alipay" ? 15 : 0), nil)!
CGImageDestinationSetProperties(dest, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]] as CFDictionary)

func color(_ hex: Int) -> NSColor {
    NSColor(red: CGFloat((hex >> 16) & 255) / 255, green: CGFloat((hex >> 8) & 255) / 255,
            blue: CGFloat(hex & 255) / 255, alpha: 1)
}

func text(_ value: String, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat, _ hex: Int, bold: Bool = false) {
    (value as NSString).draw(at: NSPoint(x: x, y: y), withAttributes: [
        .font: NSFont.systemFont(ofSize: size, weight: bold ? .bold : .medium), .foregroundColor: color(hex)
    ])
}

func frame(_ snapshot: NSImage, scene: Scene, index: Int) -> CGImage {
    let canvas = NSImage(size: NSSize(width: 860, height: 590))
    canvas.lockFocus()
    color(0xEAF3FF).setFill()
    NSBezierPath(rect: NSRect(x: 0, y: 0, width: 860, height: 590)).fill()
    color(0xFFFFFF).setFill()
    NSBezierPath(roundedRect: NSRect(x: 552, y: 18, width: 286, height: 554), xRadius: 20, yRadius: 20).fill()
    snapshot.draw(in: NSRect(x: 561, y: 24, width: 268, height: 542), from: .zero,
                  operation: .sourceOver, fraction: 1)
    text("掌声  /  \(labels[kind]!)", 42, 525, 23, 0x17519A, bold: true)
    text(headings[kind]!, 42, 433, 38, 0x102C4D, bold: true)
    let counter: String
    if kind == "wechat" {
        counter = "亮点\([1, 2, 3, 3, 4, 5][index])/5"
    } else if kind == "alipay" {
        counter = "亮点\(index + 1)/\(scenes.count)"
    } else {
        counter = "步骤 \(index + 1) / \(scenes.count)"
    }
    text(counter, 44, 337, 20, 0x17519A, bold: true)
    text(scene.title, 42, 272, 37, 0x102C4D, bold: true)
    text(scene.detail, 44, 224, 23, 0x344F65)
    text("红框引导  ·  普通话 / 台语播报", 44, 92, 20, 0x344F65)
    let footer = kind == "wechat" ? "还可练习亮码加好友、发文字和语音" :
        (kind == "alipay" ? "模拟账单和支付，全程不会扣款" : "真实教程界面 · 模拟练习")
    text(footer, 44, 53, 18, 0x344F65)
    canvas.unlockFocus()
    var rect = NSRect(origin: .zero, size: canvas.size)
    return canvas.cgImage(forProposedRect: &rect, context: nil, hints: nil)!
}

final class Capture: NSObject, WKNavigationDelegate {
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        record(0)
    }

    func record(_ i: Int) {
        guard i < scenes.count else {
            if !CGImageDestinationFinalize(dest) { exit(1) }
            exit(0)
        }
        let perform = {
            let scene = scenes[i]
            browser.evaluateJavaScript("; " + scene.action) { _, error in
                if let error { print(error); exit(2) }
                DispatchQueue.main.asyncAfter(deadline: .now() + scene.wait) {
                    let save = {
                        self.snapshot(i, delay: kind == "alipay" ? 3.3 : 2.2) { self.record(i + 1) }
                    }
                    if kind == "alipay" && i == 3 {
                        self.pulse(i, target: "#btn-restart", phase: 0, then: save)
                    } else { save() }
                }
            }
        }
        if kind == "alipay", let target = [
            0: "#page-home [data-bill=water]",
            1: "#page-home [data-nav=life]",
            2: "#alipay-language",
            4: "#btn-restart"
        ][i] {
            pulse(i, target: target, phase: 0, then: perform)
        } else { perform() }
    }

    func pulse(_ i: Int, target: String, phase: Int, then: @escaping () -> Void) {
        let js = """
            document.querySelector('#gif-pointer')?.remove();
            if (\(phase) < 3) {
              const button = document.querySelector('\(target)');
              const b = button.getBoundingClientRect();
              const pointer = document.createElement('div');
              pointer.id = 'gif-pointer';
              pointer.style = 'position:fixed;pointer-events:none;z-index:2147483647;filter:drop-shadow(0 2px 3px #21104399);left:'+(b.x+b.width/2-26)+'px;top:'+(b.y+b.height/2-26)+'px';
              pointer.innerHTML = '<svg width="76" height="76" viewBox="0 0 76 76"><g opacity="\(phase == 1 ? 0 : 1)"><circle cx="26" cy="26" r="21" fill="#EAD9FF99" stroke="white" stroke-width="8"/><circle cx="26" cy="26" r="21" fill="none" stroke="#9B35F2" stroke-width="4"/></g><path d="M26 26 L29 64 L38 55 L48 66 L55 60 L44 49 L57 46 Z" fill="#771CE2" stroke="white" stroke-width="4" stroke-linejoin="round"/></svg>';
              document.body.appendChild(pointer);
            }
            """
        browser.evaluateJavaScript(js + "; void 0;") { _, error in
            if let error { print(error); exit(2) }
            if phase == 3 { then(); return }
            self.snapshot(i, delay: phase == 1 ? 0.25 : 0.55) {
                self.pulse(i, target: target, phase: phase + 1, then: then)
            }
        }
    }

    func snapshot(_ i: Int, delay: Double, then: @escaping () -> Void) {
        browser.takeSnapshot(with: WKSnapshotConfiguration()) { result, err in
            guard let result else { print(err as Any); exit(3) }
            let props = [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFDelayTime: delay]]
            CGImageDestinationAddImage(dest, frame(result, scene: scenes[i], index: i), props as CFDictionary)
            then()
        }
    }
}

let capture = Capture()
browser.navigationDelegate = capture
let filename = kind == "home" ? "index" : kind
let source = root.appendingPathComponent("outputs/安心学堂/\(filename).html")
var html = try String(contentsOf: source, encoding: .utf8)
if kind == "alipay" {
    html = html.replacingOccurrences(of: "  render(initial);\n  introStart();",
        with: "  render(initial); window.demoCongratulate = function(){ state.paidKeys = {ele:true,water:true}; renderStep(); go('congrats'); }; window.demoShowGuide = function(){ introStop(); render('home'); };")
} else if kind == "wechat" {
    html = html.replacingOccurrences(of: "setTimeout(welcomeStart, 400)", with: "void 0")
} else {
    for icon in ["wechat-icon.jpg", "alipay-icon.png"] {
        let data = try Data(contentsOf: source.deletingLastPathComponent().appendingPathComponent(icon))
        let mime = icon.hasSuffix(".jpg") ? "jpeg" : "png"
        html = html.replacingOccurrences(of: icon, with: "data:image/\(mime);base64,\(data.base64EncodedString())")
    }
}
browser.loadHTMLString(html, baseURL: source.deletingLastPathComponent())
DispatchQueue.main.asyncAfter(deadline: .now() + 30) { exit(4) }
app.run()
