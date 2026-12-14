---
layout: post
date: 2026-12-14 21:25:00 +0800
project: Web & Showcase
description: "用 Next.js 15、Node 内置 node:sqlite、零 GPU 三语产品检索与 Cloudflare Tunnel 重建自托管三语官网的架构取舍与切域排障。"
ref: self-hosted-trilingual-nextjs-sqlite-zero-gpu
lang: zh-Hans
title: "用 Next.js 15、内置 node:sqlite 与零 GPU 检索重建自托管三语官网"
tags: [Next.js, SQLite, Docker, Cloudflare, SEO]
image: /assets/og/self-hosted-trilingual-nextjs-sqlite-zero-gpu-zh.png
---

> **脱敏说明**：本文中的主机地址、域名、目录名、产品型号与场景名称均已做泛化脱敏处理，不涉及具体企业、客户或内部业务数据。

上一篇记录了[如何把共享 NAS 目录自动建成 55 个三语静态产品页](/2026/12/13/nas-to-trilingual-static-catalog-pipeline-zh/)。资料页打通了，但公网主域名当时还挂着一条 301 跳转指向外包旧站，而且旧站存在四处硬伤：全站返回 `noindex` 且 `robots.txt` 写着 `Disallow: /`、`sitemap.xml` 为空、联系表单只会拉起 `mailto:` 邮件客户端、公开产品只有实际目录的四分之一。

与其在没有源码的打包产物上打补丁，不如直接用 Next.js 15 App Router 从零重写一套完整掌握源码的三语官网（`en`、`zh`、`ms`），以仅监听本机回环端口的 Docker 容器跑在办公服务器上。

## 1. 用 `node:sqlite` 实现零原生编译的防丢单后端

小团队官网的咨询表单最常丢单在两个环节：纯 `mailto:` 在手机端没配邮箱客户端时直接失效；而只调外部 Webhook 一旦遇到 `n8n` 或内部 CRM 重启，线索就会直接丢失。

为了在不额外拉起数据库容器的前提下做到可靠落库，`POST /api/inquiries` 接口采用两段式处理：先通过 Zod 校验、滑动窗口 IP 限流与隐形蜜罐检查，写入本地 SQLite 并生成 `REQ-YYYYMMDD-XXXX` 咨询编号，再带着 5 秒超时异步推送 JSON 给内网 `n8n` Webhook。即使下游流程暂时未启用或超时，记录仍保存在本地数据库里，状态标记为 `failed` 或 `skipped`。

在 Node 22 环境下直接调用内置 `node:sqlite`（`DatabaseSync`），省去了 `better-sqlite3` 在 macOS（Node 26）与 `node:22-alpine` 容器之间交叉编译 C++ 插件的麻烦。不过实际打包时踩到一个细节：Next.js 默认会尝试打包 `node:` 内置协议模块，必须在 `next.config.ts` 中显式声明外部包：

```ts
const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["node:sqlite"],
};
```

加上这一行之后，容器镜像保持极简体积，同时拥有完整的事务级本地持久化能力。

## 2. 保护共享单卡工作站：公网问答绝不直连本机 GPU

托管官网的办公服务器只有一张 20 GB 显存显卡，平时需要留给三维渲染、视频处理与内网知识库。如果把官网右下角的智能助手直接连到本机 Ollama，公网并发请求或长对话随时可能把显存打满，拖垮内部业务。

因此 `POST /api/assistant` 默认采用完全脱离 GPU 的三语检索推荐引擎：将用户输入按中英马同义词词典展开（打通大屏、录播、无人机、机器人、3D 展厅等跨语言关键词），在 55 款产品参数、4 大方案与 3D 展厅入口中加权排序，返回带直达链接的卡片，并固定附带「正式报价、库存与质保条款需由团队书面确认」的声明。代码里只预留了带每日调用上限（`ASSISTANT_DAILY_LLM_CAP`）的外部 API 开关，默认零费用、零显存占用、零幻觉乱报价。

## 3. 构建期防价格泄漏与预览域 `noindex` 隔离

从内部目录同步 55 款产品数据时，最大的安全边界是销售报价表往往和宣传画册放在同一层级。同步脚本 `scripts/sync-catalog.mjs` 在构建期用 Zod 强制过滤所有 `price_flag === true` 或 `tier > 0` 的文档（首轮同步直接剔除了 194 份内部文件），并由单元测试直接扫描生成的 JSON 产物，确保内部报价文字绝不进入版本库。

上线前还要解决另一个 SEO 隔离问题：预发布域名 `preview.example.com` 与正式主域指向同一个容器，如果都在页面里写死可收录，搜索引擎就会把预览站当成重复内容抓取。最终选择通过轻量级 `src/middleware.ts` 按请求头里的 `Host` 动态决定是否下发 `X-Robots-Tag`：

```ts
export function middleware(request: NextRequest) {
  const response = NextResponse.next();
  const host = (request.headers.get("host") || "").toLowerCase();
  if (host.startsWith("preview.")) {
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
  }
  return response;
}
```

这样主站保持全量 `index, follow` 与 237 条三语 `sitemap.xml`（带 `hreflang` 及结构化数据），而任何 `preview.` 开头的访问都会在响应头层面被禁止收录。此外，字体加载避开了编译期联网拉取的 `next/font/google`，改用标准字体样式表链接，保证在断网沙箱与 Docker 构建环境里也能 100% 稳定通过编译。

## 4. 无凭据发版与 DNS 缓存分叉排障

为了不在办公服务器上存放个人 GitHub 凭据，发版全部在开发机通过 `git archive` 打包指定分支，经 SSH 上传到 `/tmp` 解压重建容器，端口仅绑定在 `127.0.0.1` 上由 Cloudflare Zero Trust Tunnel 对外暴露。

正式切换主域时遇到一个典型排障现象：在控制台删掉旧 301 跳转并把根域名与 `www` 指向隧道后，本地 Chrome 打开却显示白屏并报证书不匹配（404）。分别向公共 DNS 查询后立刻定位出根因：`8.8.8.8` 已经返回 Cloudflare 边缘节点 IP 并稳定吐出 HTTP 200，而 `1.1.1.1` 和本机 Tailscale DNS 缓存里仍残留着旧托管商的 IP（`203.0.113.22`）。直接用 `curl --resolve` 绑定边缘 IP 验通所有路由与健康接口，再刷新本机 DNS 缓存，不到两分钟就确认服务端完全正常，避免了误判配置回滚。
