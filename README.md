# zhangsheng


## 掌声伴学管家

打开主页，点击「召唤伴学管家」即可使用默认形象。静态托管可以使用默认管家和两门课程。照片生图需要 Node.js 22+ 后端，使用以下命令运行整站。

```sh
node companion/server.mjs
```

浏览器访问 http://127.0.0.1:4173。要启用真实生图，请在服务端环境配置 `OPENAI_API_KEY` 后重启。默认使用 `gpt-image-2`，可通过 `COMPANION_IMAGE_MODEL` 配置兼容的模型。生成请求将用户主动提交的照片和默认形象发给 OpenAI Images API，提示词在 `companion/avatar-prompt.txt`。原始照片仅在该次任务内存中处理。提交成功后可关闭网页，同一浏览器重新打开会用本地保存的随机任务编号查询进度或取回结果。服务端保留生成形象和任务状态约七天。线上请将 `COMPANION_JOB_DIR` 指向持久磁盘，并以单服务进程运行。网页关闭后任务继续，服务进程重启时正在执行的任务需要重试。如果将服务部署到公网，设置 `COMPANION_ORIGIN` 为外部 HTTPS 站点的来源（例如 `https://example.com`），并在网关为生图接口设置访问控制及配额。服务进程内部另有并发与频率限制。

### 对话模型接入

主页打开管家时，会向 `document` 发出 `companion:open` 事件。`event.detail.panel` 是对话组件挂载区，`event.detail.avatar` 是当前管家图片元素。对话组件可监听该事件并在首次打开时挂载输入区，调用组员的服务端模型接口。关闭时会发出 `companion:close`，可用于停止语音或取消请求。照片生图和对话服务可独立部署。
