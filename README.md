# zhangsheng

copyright 11


## 掌声伴学小管家

打开主页，点击「召唤伴学小管家」即可使用默认形象。静态托管可以使用默认小管家和两门课程。照片生图需要 Node.js 22+ 后端，使用以下命令运行整站。

```sh
node companion/server.mjs
```

浏览器访问 http://127.0.0.1:4173。透明动作图处理使用 Python 3 和 Pillow。先在服务端运行 `python3 -m pip install -r companion/requirements.txt`，如果使用虚拟环境，将 `COMPANION_PYTHON` 指向该环境的 Python。真实生图需要在服务端配置 `DASHSCOPE_API_KEY`。默认使用北京地域和 `qwen-image-2.0-pro`，可通过 `DASHSCOPE_API_BASE` 配置对应地域或业务空间域名。照片及两张参考图会发送给阿里云百炼。提交成功后可关闭网页，下次用同一浏览器查看。成功结果持久保存，失败记录保留约七天，正式部署请将 `COMPANION_JOB_DIR` 指向持久磁盘。

### 对话模型接入

主页打开小管家时，会向 `document` 发出 `companion:open` 事件。`event.detail.panel` 是对话组件挂载区，`event.detail.avatar` 是当前小管家图片元素。对话组件可监听该事件并在首次打开时挂载输入区，调用组员的服务端模型接口。关闭时会发出 `companion:close`，可用于停止语音或取消请求。照片生图和对话服务可独立部署。
