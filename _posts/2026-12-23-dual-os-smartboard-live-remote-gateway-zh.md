---
layout: post
date: 2026-12-23 22:25:00 +0800
project: Infra & GPU Ops
description: "给会议室双系统交互大屏自建零月费网页远程演示网关的排障记录：用 scrcpy 3.1 与 Apache Guacamole 打通 Android 14 与 Windows OPS，修复 adb forward 占位字节竞态、32 位 scid 符号溢出、RDP 双连互踢和任务栏点击偏移。"
ref: dual-os-smartboard-live-remote-gateway
lang: zh-Hans
title: "双系统大屏网页远程演示：scrcpy、Guacamole 与六处排障"
tags: [Node.js, Docker, scrcpy, Guacamole, WebCodecs, Nginx]
image: /assets/og/dual-os-smartboard-live-remote-gateway-zh.png
---

> **脱敏说明**：本文已隐去所有公司名、产品与上游厂商名、真实域名、内网 IP、MAC 地址、自定义端口及访问口令，文中地址仅作通用局域网示意。

会议室那台交互大屏装着两套系统：内置的 Android 14 主板，以及插在背槽里的 Windows OPS 电脑模块。我想把它接到网页上，方便外出演示时直接远程操控。先去看了厂商配套的云端 MDM 后台，查到远程控制总额度只有 10 小时（已经用掉了 0.79 小时），流量上限 22 GB，而且同一时间只能连一个人。高频演示肯定扛不住。

好在那台大屏和办公室里现有的 Linux 主机接在同一个有线局域网上，ping 延迟约 0.94 ms。打开开发者选项后，Android 端开了 `5555` 网络 ADB，Windows OPS 也在同一网段。两间屋子不在一块，拉 HDMI 采集线既麻烦又只能单向看画面，不能回传鼠标点击。直接在这台 Linux 主机上跑一层零月费的局域网网关，算是最省事的做法。

## 1. 网关结构：一条 Android 裸流配一条 HTML5 RDP

整套服务放在一个 Docker Compose 目录里，只有两个容器。`guacd` 只挂在内部 Docker 网络，负责把 RDP 或 VNC 转成 Guacamole 指令。另一个 Node.js 网关同时打包了 `adb`、`scrcpy-server` v3.1、`guacamole-lite` 和口令鉴权，把 ADB 密钥持久化挂载在宿主机目录里，容器重启后不用重新去大屏上点允许调试。

前面用 Nginx 终结 HTTPS 并代理两条 WebSocket 路径（Android 二进制 H.264 帧和 Guacamole 文本帧）。浏览器这边，Android 画面优先交给 `WebCodecs VideoDecoder` 硬解，老浏览器回退到 `JMuxer`；Windows OPS 画面由自托管的 `guacamole-common.min.js` 渲染。页面顶部做了三个标签（Android 实时大屏、OPS Windows、双屏并排），同时加了单人控屏锁和 2 小时有效的只读围观二维码。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/dual-os-smartboard-live-remote-gateway/dual-os-gateway-topology-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/dual-os-smartboard-live-remote-gateway/dual-os-gateway-topology-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="四列工程拓扑图：浏览器端包含 Android 画布和 Windows OPS 画布，经 Nginx WSS 反向代理接入 Docker Compose 内的 Node.js 网关和 guacd，再通过办公室内网分别连接 Android 14 大屏的 ADB 5555 端口和 Windows OPS 的 RDP 3389 端口。">
    </picture>
  </div>
  <figcaption>图 1：双系统真机远程演示网关结构。控制锁和只读围观口令在 Node.js 网关校验，guacd 不暴露到公网。</figcaption>
</figure>

## 2. 联调 scrcpy 踩到的三个底层坑

大屏首次授权 ADB 之后，我本以为拉起 `scrcpy-server` 就能看到画面，结果连着踩了三个协议层的坑。

第一个坑是 `adb forward` 抢先建连导致的 EOF 竞态。刚连上公网 WebSocket 就反复报 `video socket closed`。原因是 `adb forward` 加上 `tunnel_forward=true` 之后，宿主机转发端口会在 `scrcpy-server` 绑定抽象 Socket 之前就先接受 TCP 连接，随即直接返回 EOF。旧逻辑只重试 `net.createConnection()`，没等服务端发出的 1 字节 `0x00` 占位字节。我改成了 `connectVideoWithDummyByte()` 循环重试，直到真正读出那个 `0x00` 再立刻去连 `control` Socket，同时合并捕获 `adb shell` 的 `stdout` 和 `stderr`。改完以后冷启动首帧约 1.38 s，5.5 s 内收到 104 个包（252 KB，SPS `avc1.42c020`），连续在 `1280×720` 和 `1920×1080` 之间切换三次都很稳。

第二个坑是大约 50% 概率触发的 `scid` 符号溢出。有的时候一连上就会报下面这段 Java 异常，重启一次又好了：

```text
java.lang.NumberFormatException: For input string: "acf9dedb"
    at com.genymobile.scrcpy.Server.internalMain(Server.java:218)
```

罪魁祸首是 `crypto.randomBytes(4).toString('hex')` 生成了 32 位无符号十六进制数。最高位 bit 31 为 `1` 的时候（大概一半概率），Java 的有符号 `Integer.parseInt(scid, 16)` 会直接溢出。把最高位掩掉就行：

```js
const scid = ((crypto.randomBytes(4).readUInt32BE(0) & 0x7fffffff) || 1)
  .toString(16)
  .padStart(8, '0');
```

第三个坑是中文输入。`scrcpy` 的 `INJECT_TEXT`（控制消息 `type=1`）只认 ASCII，打中文会被静默吞掉。我在网关里加了 `sendClipboardPaste()`，走 `scrcpy 3.1` 的 `SET_CLIPBOARD`（`type=9`，`paste=1`）直接塞 UTF-8 文本并触发粘贴。Windows 锁屏密码框不接受剪贴板粘贴，所以在 OPS 那边我保留了直发按键码的通道。

## 3. 接通 OPS Windows：防崩溃、双连互踢与任务栏点不到

Windows 端用 `guacd` 1.5.5 搭配 `guacamole-lite@1.2.0` 接通得挺快，真正花时间的是三个看起来毫无关联的异常。

刚做安全测试时，随便发一个非法 Token 过去，整个 Node.js 网关容器直接崩掉退出。翻源码发现 `guacamole-lite@1.2.0` 在 Token 解密失败时依然会往下调用 `ClientConnection.prototype.connect()`，而里面的 `this.connectionSettings` 是 `undefined`。我在启动时给原型包了一层守卫：缺少 `connectionSettings.connection` 就直接返回，不继续建连。再测非法 Token 会返回干净的 `INVALID_TOKEN` 错误帧，进程不再重启。

接着在网页配置表单里点「保存并连接」，频繁出现 `[520] Aborted`，看 `guacd` 日志是 `Disconnected by other connection`。查下来是两件事叠在了一起：提交回调里连续调了 `switchTab('ops')` 和 `ensureOpsConnected(true)`，同时发起了两条 RDP 连接，在单会话 Windows Pro 上互相踢掉。我加了一个递增的 `opsConnectSeq` 序号锁，丢弃过期连接回调。另外，有人把会议室物理大屏切到 OPS 信号源进入桌面时，也会抢走同一控制台会话，把网页 RDP 挤下线。所以现场演示时最稳妥的做法是让物理大屏停留在 Android 画面，网页端开双屏并排。

最后一个问题最隐蔽：OPS Windows 的桌面图标都能正常点开，偏偏底下的任务栏和开始菜单怎么点都没反应。排查发现三个原因叠加在一起：

1. 全局样式写了 `.sb-viewport canvas { width: 100%; height: 100%; object-fit: contain; }`，误伤了 `#sb-ops-display` 里 Guacamole 的多层内部 `<canvas>` 和光标图层。
2. `.sb-ops-display-wrap > div` 上的 `transform-origin: center center` 和 Guacamole 内部计算的 `0 0` 原点冲突。
3. `Guacamole.Mouse` 还是用老式 `offsetLeft` / `offsetTop` 递归算坐标，套在 flexbox 居中容器里会产生纵向偏移 `Δy`，点细长的底部任务栏就落到了下面。

修复方式是把 `object-fit` 样式严格限定在 `#sb-android-vp` 里面，在 `#sb-ops-display canvas` 上设 `max-width: none`，移除冲突的 `transform-origin`，再改用 `getBoundingClientRect()` 直接映射鼠标、触屏、滚轮和右键坐标：

```js
function mapOpsPointer(ev, dispEl, client) {
  const rect = dispEl.getBoundingClientRect();
  const disp = client.getDisplay();
  const dw = disp.getWidth(), dh = disp.getHeight();
  if (!dw || !dh || !rect.width || !rect.height) return null;
  return {
    x: Math.max(0, Math.min(dw - 1, Math.round((ev.clientX - rect.left) * dw / rect.width))),
    y: Math.max(0, Math.min(dh - 1, Math.round((ev.clientY - rect.top) * dh / rect.height))),
  };
}
```

顺便在后端把 RDP 分辨率按 `w & ~3` 和 `h & ~1` 对齐并固定 24-bit 色深，在前端底栏补了一个直接发送 `0xffeb` 的 Win 开始键。改完之后，任务栏和开始菜单都能精准点开。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/dual-os-smartboard-live-remote-gateway/scrcpy-handshake-and-ops-coords-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/dual-os-smartboard-live-remote-gateway/scrcpy-handshake-and-ops-coords-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="左右分栏技术示意图：左侧展示 adb forward 抢先建连返回 EOF、重试读取 0x00 占位字节以及 32 位 scid 最高位符号溢出位图；右侧展示 flex 居中容器内 offsetParent 纵向偏移 Δy 导致任务栏点空，以及改用 getBoundingClientRect 直接映射的坐标公式。">
    </picture>
  </div>
  <figcaption>图 2：左为 scrcpy 握手竞态与 31 位 scid 掩码；右为 Guacamole 任务栏点击偏移原因与直接映射公式。</figcaption>
</figure>

## 4. 删掉 91 KB 前端假模拟页与口令收紧

最开始我还保留了一个 91 KB 的纯前端假模拟大屏（假时钟、假应用网格、假白板），打算未登录时给访客点着玩。真机双系统跑通之后，发现那个假页面反而显得很鸡肋，干脆全删了，只留一个约 180 行的页面壳：未登录时直接居中显示口令解锁卡，带 `?spectator=` 参数打开时免口令直进只读围观画面。

安全方面，我在重构时顺手把 `server.js` 里写死的默认回退口令删掉了，改成未配置环境变量时直接拒绝登录，然后轮换了生产 `.env` 里的演示口令。实测旧口令返回 `401`，新口令返回 `200`。

## 还没做完的事

- 还没把 Android 端系统声音转发接过来，目前只传 H.264 视频和反向触控。
- 两名演示人员同时打开控制台时，控屏锁还只能靠手动释放，准备加个更顺手的抢占确认流程。
- 手机热点弱网下的 WebSocket 重连目前是固定间隔，后续想改成带上限的指数退避。
- 会话日志里还没记每次登录与围观链接的进出审计，后面有空补到结构化日志里。
