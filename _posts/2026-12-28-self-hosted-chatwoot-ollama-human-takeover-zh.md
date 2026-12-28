---
layout: post
date: 2026-12-28 07:30:00 +0800
project: Web & Showcase
description: "记录我如何用自托管 Chatwoot 4.21 配本地 Ollama 给网站加上带人工接管的客服系统：确定性路由加原文核查、只放行 /api/chat 的最小模型网关、HMAC 5 分钟窗口验签与幂等去重、人工接管与归还状态机，以及目录不可写导致表单静默失效的排障。"
ref: self-hosted-chatwoot-ollama-human-takeover
lang: zh-Hans
source_checked: 2026-12-28
title: "自托管 Chatwoot 加本地 Ollama 客服：人工接管状态机、Webhook 验签与降级"
tags: [Chatwoot, Ollama, Webhook, Docker, SQLite, Nginx]
image: /assets/og/self-hosted-chatwoot-ollama-human-takeover-zh.png
---

> **脱敏说明**：本文记录我在实习期间给网站搭建自托管客服与人工接管系统的通用工程做法，已隐去公司名称、产品名、域名、服务器别名、内部端口、真实路径与私有仓库信息，配置和代码均改写为通用示例。

12 月下旬排查网站表单时，我发现询价表单已经连续十天提交失败，原因只是容器对挂载的 `data/` 目录没有写权限，而当时的 `/api/health` 根本没查磁盘是否可写。同时网站原本的聊天窗口只会做简单关键词匹配，答不上来既没法转给真人，同事也没有统一收件箱回复。

修掉写权限并在 `/api/health` 里加上「`data/` 不可写即返回 `503`」之后，我顺手把整套客服重做了一遍：后端用自托管 Chatwoot 4.21（Rails、Sidekiq、带 pgvector 的 PostgreSQL 和 Redis）当人工收件箱，用本地 Ollama 12B 模型回答开放式产品咨询，再用一套状态机和签名 Webhook 把机器人和真人接起来。

## 1. 先分流，再给本地 Ollama 套一层最小网关

并不是所有问题都该扔给大模型。我在网站后端 `/api/chat` 前面先做了一层确定性分流：

- 价格、保修、办公地址、联系方式和标准 FAQ 直接读结构化目录数据，目录里没写保修条款就照实说明并提供转人工入口，不让模型猜。
- 报障、维修和明确的「转人工」请求直接给固定提示并立刻把会话转给人工。
- 只有开放式产品咨询才会去检索目录并调用本地 Ollama 模型，而且输出必须经过逐字原文核查，模型只能引用已核实目录里的句子，通不过核查就退回普通搜索结果。连续两轮没答上也会在界面上放出转人工按钮。

本地模型跑在宿主机回环地址上，如果直接把 Ollama 的完整端口暴露给网站容器或局域网，容器里一旦被注入就能调模型拉取或删除接口。我在 Docker 桥接网卡上起了一层极薄的 nginx 网关，只允许容器网段访问，并且只放行 `POST /api/chat`：

```nginx
server {
    listen 172.17.0.1:18080;
    server_tokens off;

    allow 172.16.0.0/12;
    deny all;

    client_max_body_size 256k;

    location = /api/chat {
        limit_except POST { deny all; }
        proxy_pass http://127.0.0.1:11434;
        proxy_http_version 1.1;
        proxy_set_header Host 127.0.0.1;
        proxy_read_timeout 60s;
    }

    location / {
        return 404;
    }
}
```

局域网访问不到这个网关，网站容器也只能发起受限于 256 KB 请求体和 60 秒超时的对话请求，其他路径一律返回 `404`。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/self-hosted-chatwoot-ollama-human-takeover/chatwoot-ollama-architecture-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/self-hosted-chatwoot-ollama-human-takeover/chatwoot-ollama-architecture-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="自托管客服架构图：访客经网站后端确定性路由、最小 nginx 模型网关和原文核查获得回答，对话同步至内部网络的 Chatwoot 4.21，同事回复经签名 Webhook 写回 SQLite 并由前端轮询展示。">
    </picture>
  </div>
  <figcaption>整套链路：确定性分流加只放行 <code>/api/chat</code> 的最小模型网关，以及与 Chatwoot 双向同步。</figcaption>
</figure>

## 2. 人工接管与归还状态机，以及 Chatwoot 挂掉时的退路

机器人和真人共用一个会话最容易撞车：要么同事已经接手了，机器人还在下面抢答；要么同事处理完了，机器人再也不开口。靠 Chatwoot 自带的三个会话状态（`pending`、`open`、`resolved`）就能把控制权划清楚：

1. 普通机器人对话创建在 `pending` 状态，同步进收件箱留档，但不打扰值班同事。
2. 访客点「转人工」或报修时，会话从 `pending` 切到 `open`，自动贴上 `需人工` 标签（报障再加售后标签），并附一条内部备注写明当前页面、语言和最近几轮对话，同事立刻收到通知。
3. 不用等访客点按钮也能接管：只要同事在 Chatwoot 网页或手机 App 里直接回复了一句、把会话分配给自己，或者手动把状态改成 `open`，机器人就立即停止在这条会话里发言。
4. 同事把会话标成 `resolved`（或切回 `pending`），控制权自动交回给机器人，前端窗口同时提示同事已结束本次人工对话。

真人接管期间，聊天窗口打开时每 4 秒轮询一次 `/api/chat/messages`，收起后降频到每 15 秒一次。另外我把嵌入脚本 `/embed/chat.js` 做成了单域名白名单 CORS，方便同系列静态展示页共用同一套客服窗口和语言切换。

如果 Chatwoot 容器本身临时挂了，不能让网站聊天跟着白屏，也不能假装「已转人工」让访客干等。现在的降级逻辑是：机器人照常基于本地目录和 Ollama 回答；如果访客点转人工，后端明确返回未连通状态，窗口直接给出电话等备用联系方式。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/self-hosted-chatwoot-ollama-human-takeover/takeover-state-machine-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/self-hosted-chatwoot-ollama-human-takeover/takeover-state-machine-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="左图展示 pending、open、resolved 三态人工接管与归还流程，以及 Chatwoot 不可用时的降级分支；右图展示 HMAC-SHA256 5 分钟窗口验签、X-Chatwoot-Delivery 幂等去重和 SQLite 消息同步状态。">
    </picture>
  </div>
  <figcaption>左：机器人与人工的接管及归还状态机；右：Webhook 验签、去重与每条消息的同步状态机。</figcaption>
</figure>

## 3. Webhook 验签、去重和消息状态落盘

网站后端暴露了 `/api/chat/webhook` 和 `/api/chat/agent-bot` 两个回调地址给内部网络上的 Chatwoot 调用。为了防止伪造回调和重试重复写库，两条入口都加了三道检查：

- 签名校验与防重放：Chatwoot 用 `sha256=HMAC(secret, "<timestamp>.<body>")` 生成 `X-Chatwoot-Signature`。缺少签名、签名不匹配，或者时间戳超过 5 分钟窗口，一律返回 `401` 拒绝。
- 幂等去重：把 `X-Chatwoot-Delivery` 存进 SQLite 的 `webhook_events` 表，遇到相同投递 ID 直接吞掉，避免网络抖动时客户端看到重复的同事回复。
- 每条消息单独记同步状态：访客和机器人的消息在本地 `chat.sqlite` 里记录 `synced`、`sync_failed` 或 `local_only`，同事回复记录 `new` 到 `delivered`。出问题时直接查一条 SQL 就能捞出没同步到 Chatwoot 的消息，不用翻一整天日志。

另外通过 `agent-bot` 入口，Chatwoot 里以后新加其他官方渠道收件箱时，只要把同一个机器人挂上去就能复用整套回答和转人工逻辑。部署初始化时还踩了一个小细节：在 SSH 管道脚本里跑 `docker compose run --rm chatwoot-rails bundle exec rails db:chatwoot_prepare` 会吞掉标准输入，导致后面脚本提前中断，必须显式加上 `< /dev/null`。

## 4. 验证情况和还没补齐的部分

代码层面跑通了 lint、类型检查、构建和 47 项单元测试（含 14 项聊天与 Webhook 新增测试），并在测试环境实测了价格、保修与产品回答、转人工加标签与内部备注、同事签名回复回显、伪造 Webhook 返回 `401`、重复投递被丢弃，以及 `/api/health` 对两个 SQLite 数据库可写性的检查。

还有几项收尾工作留在待办里：

- 给 Chatwoot 配好 SMTP 才能发邮件邀请和离线邮件提醒。
- 把 Chatwoot 的 PostgreSQL 数据和附件目录纳入定期自动备份。
- 后续接入即时通讯渠道时只走官方 API 收件箱，不再使用容易触发封号限制的非官方桥接工具。
