---
layout: post
date: 2026-12-28 06:30:00 +0800
project: Q&A bot
description: "有人在提问面板输入“转人工”，机器人却回了学校总机号码。我改了转交规则，也给网站和 App 加了收回复的入口。"
ref: qa-bot-human-handoff-across-three-clients
lang: zh-Hans
source_checked: 2026-12-28
title: "在网站上说“转人工”，为什么收到的是总机号码？"
tags: [Python, WeChat Bot, FastAPI, React Native, UX]
image: /assets/og/qa-bot-human-handoff-across-three-clients-zh.png
---

马莫百科的问答机器人最早只跑在微信公众号里。遇到查不到或者没把握的问题，机器人会把原问题塞进我的「待答」列表，我回复以后顺着微信发回去。

网站和安卓 App 接入同一个 `POST /web/ask` 接口后，机器人答不上来，学生还得去公众号再问一次。有人直接在提问面板输入「转人工」，机器人把这三个字当成了搜索词，回了一串学校总机号码。

12 月 27 日，我改了 `wechat-bot`（#171、#172）、`monash-hub`（#390、#391、#392）和安卓 App，让三个入口都能把问题送到同一份待答列表。

## 先识别“转人工”

要让网站和 App 都能直接复用公众号那套待答队列，后端不能拆两套逻辑，又必须兼容还没更新的旧版客户端。我在 `wechat-bot` 的 `POST /web/ask`（只由 Monash Hub 后端带 `WXBOT_WEB_SECRET` 调用，浏览器不能直连）上加了三个默认关闭的可选字段：

- `forward: true`：网站和机器人都没答上（`route == "miss"`）时，把问题记入我的待答列表，返回 `route: "forwarded"`。旧版 App 不传这个字段，行为保持不变，所以机器人可以先上线。
- `human: true`：用户明确点「转人工」或每条回答下面的「没解决？转给作者」时传入，直接跳过全部检索和模型，把问题原样转发。
- `replies: true`：带同一个访客编号拉取过去 30 天内我写好的回复，同时返回 `waiting` 标记表示还有没有待回复的留言。

同时我把 `human_request()` 放到了检索最前面，只要用户发的是要求找真人的说法，一律不再去查资料：

- 发「转人工 具体问题」直接转进待答列表。
- 在网站或 App 里只发「转人工」两个字，返回 `route: "human"` 提示先写清楚问题再发；在微信里只发「转人工」且前面没问过问题，就把下一条消息直接转给我。
- 闲聊、广告和「你好」「你是谁」不会转发。特别是「你好」「你是谁」，接口直接返回 `route: "intro"`，让网站和 App 按当前页面语言自己做自我介绍，避免把公众号那套介绍话术搬到网页上。
- 返回给网页和 App 的回复还会过一遍 `for_web()`，去掉只在微信里有效的「回复人工」尾巴和「Monash Hub 上查看更多」链接。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/qa-bot-human-handoff-across-three-clients/three-client-handoff-flow-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/qa-bot-human-handoff-across-three-clients/three-client-handoff-flow-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="三端转人工流转架构图：微信、Monash Hub 网站和安卓 App 汇入同一套待答队列，经过访客 SHA-256 哈希、每日 5 条限额与 10 分钟汇总通知，作者回复后再按渠道回传。">
    </picture>
  </div>
  <figcaption>微信、网站和 App 共用一套待答队列，靠访客哈希隔离身份，回复按各自通道送回。</figcaption>
</figure>

网站和 App 没有微信那样的 `openid`，只会在本地生成一个随机访客编号。为了不把客户端传来的原值写进日志，也不和微信的 `openid` 撞车，`wechat-bot` 收到后先算一道前缀哈希：

```python
def visitor_id(raw: str) -> str:
    return "web:" + hashlib.sha256(raw.encode()).hexdigest()[:16]
```

我给转交和通知分别设了限制。单个访客每天最多转 5 条，和公众号一致；但所有网页访客之间不设全局总上限，避免一个人把别人的名额用完。为了避免十几条提问同时触发通知，网页和 App 来的通知按 `WXBOT_WEB_NOTE_GAP_S`（默认 10 分钟）合并，间隔内新进来的问题攒成一张清单一次发给我。

## 没有推送时，用红点提示新回复

微信公众号里我回复完可以直接推给对方，但匿名浏览器标签页收不到服务端推送。

网站侧（`monash-hub` #390、#391）的办法很朴素：后端加一个 `POST /api/v1/assistant/replies`（每个 IP 每小时最多 600 次），前端把转出去的问题和拿回来的回复存在 `localStorage` 里保留 30 天。只要有还没看过的回复，页面上的「提问」按钮就亮起小红点，同时在转交卡片里把接下来三步写清楚（问题已送到、等回复、亮红点），顺便附带可一键复制的微信号。

在 #392 改提问面板样式时，我还发现一个交互 bug：发给作者的消息如果网络失败，点「重试」之前竟然会走回普通搜索，现在改回继续走 `human: true` 重发。

安卓 App 这边多走了一步。除了打开 App、切回前台和停在提问页每分钟查一次回复之外，我希望 App 关着时同学也能收到本地通知。

我引入了 `expo-background-task` 和 `expo-task-manager`，原生运行时版本从 4 升到 5（需要新安装包 `1.2.0`）。策略尽量克制：只有真正转过问题的手机才会登记后台任务，最短间隔 30 分钟；通知权限也不在打开 App 时乱要，只有同学点转交卡片上的「有回复时通知我」才申请。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/qa-bot-human-handoff-across-three-clients/human-route-and-bg-task-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/qa-bot-human-handoff-across-three-clients/human-route-and-bg-task-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="左图对比输入转人工在修复前后分别落入知识库检索和直接拦截的路径；右图对比 React Native 后台任务注册在页面组件里与注册在入口 index.js 里的冷启动差异。">
    </picture>
  </div>
  <figcaption>左：把「转人工」拦截提到检索之前；右：React Native 后台任务必须注册在入口文件 <code>index.js</code>。</figcaption>
</figure>

这里踩了一个 React Native 后台任务的常见坑：如果只在提问页组件里 `import` 并定义后台任务，App 在前台或内存里时一切正常；一旦系统把 App 进程清掉，后台重新拉起 JS 引擎时根本没渲染提问页，系统就找不到已注册的任务处理函数。把任务登记移到最顶层的启动入口 `index.js` 后，在安卓 15 模拟器上用模拟回复服务测过，杀掉 App 进程后后台确实弹出了回复通知，点击直接跳进提问页。

## 模拟回复和真机通知

- 网站端的 `inbox.spec.ts` 和 `ask.spec.ts`、`wechat-bot` 的单元测试，以及安卓 15 模拟器里的杀进程通知测试都是通过的，但网站和 App 的测试都用了模拟的机器人接口。
- 发布后我在自己的一加 12 上试过后台回复通知，可以收到（12 月 30 日补记）。如果手机系统主动停掉后台任务，本地通知弹不出来，但打开 App 后的红点和提问页里的留言记录仍然正常。
- `wechat-bot` 合并即部署。我也在一加 12 上走过一遍转人工：App 里提问，我在微信私聊里收到并回复，回复再回到 App（12 月 30 日补记）。
