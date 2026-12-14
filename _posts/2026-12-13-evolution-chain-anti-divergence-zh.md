---
layout: post
date: 2026-12-13 21:35:00 +0800
project: Monash Tools
description: "记录 ed-web 与 ed-digest、wechat-bot 与 quotegate 沿单向演进链回流线上边角 Bug 的实践，以及如何用测试契约和不可变依赖锁定防止静默分叉。"
ref: evolution-chain-anti-divergence
lang: zh-Hans
source_repo: ed-web
source_checked: 2026-12-13
title: "单向演进链的防分叉实践：边角 Bug 回流与测试契约对齐"
tags: [Python, JavaScript, Testing, Architecture, Refactoring]
image: /assets/og/evolution-chain-anti-divergence-zh.png
---

很多个人项目都不是一开始就设计成标准分层架构的，而是先写了一个能跑的原型，后来为了支持更多功能，再从中拆出新仓库或公共库。跑上几个月后，问题就会浮出来：线上哪个服务先遇到边界情况，修复往往就先落到那个仓库里；如果忘了向上游或同源兄弟仓库回流，两条分支很快就会悄悄分叉。

这次年底全量体检里，最典型的两条回流环是 Ed 资料导出链（`ed-web`、`ed-digest` 到 [Study Kit](https://github.com/Waldo0926/monash-study-kit)）以及引用核验链（`wechat-bot` 与独立抽离包 `quotegate`）。

## 两条演进链是怎么分叉的

| 演进链 | 上游 / 核心库 | 下游 / 实际运行仓 | 出现分叉的具体位置 |
| :--- | :--- | :--- | :--- |
| Ed 课程导出 | [`ed-web`](https://github.com/Waldo0926/ed-web)（`app.js`） | `ed-digest` 与 `monash-study-mcp` | 章节排序、`01 Week ...` 编号与正文内嵌附件 |
| 摘句核验规则 | [`quotegate`](https://github.com/Waldo0926/quotegate) | [`wechat-bot`](https://github.com/Waldo0926/wechat-bot)（`reply_check.py`） | 中文代词误判、URL 问号断句与年份过滤器 |

在第一条链里，`ed-web` 是纯浏览器端、无后端的早期工具，后面的 `ed-digest` 和 `monash-study-kit` 吸收了它的抓取与打包思路，并在真实课程里率先修复了不少细节（如 `ed-digest` #36）。浏览器版本如果不同步，同学用网页端打包同一门课时就会漏掉文件。

在第二条链里，`quotegate` 原本就是从 `wechat-bot` 抽出来的通用 Python 摘句核验包。但后续很多真实问答里的边角问题先暴露在微信机器人的 `reply_check.py` 里，修完之后没有及时合回 `quotegate`。

## 把 `ed-digest#36` 的三个修复回流到 `ed-web`

对照两边的导出逻辑后，我们在 [`ed-web` PR #8](https://github.com/Waldo0926/ed-web/pull/8) 补齐了三处核心差异：

1. **按首课位置排周**：只看模块自身元数据的编号很容易和教师后期调整后的侧边栏顺序不一致。改为根据每个模块下第一节课的位置或时间戳排序，打包结果才能和网页看到的一致。
2. **编号周文件夹（`01 Week ...`）**：按顺序为导出目录加上两位数字前缀，下载解压后在 Finder 和文件管理器里默认就是按周排列的，不用手动改名。
3. **提取 `edusercontent.com` 正文页 `<file>` 附件**：很多老师不会单独发 slide 卡片，而是直接把 PDF 或补充讲义以 `<file url="..." filename="...">` 的 XML 标签插在 Lesson 正文里。补全 `app.js` 对正文 XML `<file>` 节点的解析和打包后，导出的 ZIP 才不会漏掉嵌在文章里的资料。

由于 `ed-web` 跑在浏览器 JS 环境，`ed-digest` 跑在 Python 环境，两边无法直接共享一份代码，防止再次分叉只能靠对等测试。这次同步后，`ed-web` 的 `tests/sync.test.mjs` 和 `tests/zip.test.mjs` 扩充到了 15 项 Node 单元测试，把章节顺序、编号目录和正文附件提取锁定为长期契约。

## 把 `wechat-bot` 的线上核验规则还给 `quotegate`

在 [`quotegate` PR #2](https://github.com/Waldo0926/quotegate/pull/2)（升至 `0.2.0`）里，我们系统梳理了 `wechat-bot` 的规则补丁并抽回核心包：

- **中文虚词消歧（`其(?!他|余|中)`）**：遇到“其他”“其余”“其中”时，不再把“其”误判成指代或否定限定信号。
- **分号切句与 URL 问号保护（`_is_url_qmark`）**：校验逐句摘录时把中文分号 `；` 也纳入断句边界，同时跳过带参数链接内部的 `?`（例如 `?id=123`），避免把一条完整 URL 从问号处截成两句导致核验失败。
- **实体与年份过滤器细分**：把课程代码、金额、文件大小、法规编号和普通数字拆开处理，并增加法规年份（`_ACT_YEAR`）与延续区间年份（`_ONGOING_YEAR`）白名单，防止机器人因为“条文里写了往年年份”而误杀合规引用。

跑 CI 时顺手还抓到一个跨仓库 Lint 差异：`quotegate` 启用的 `ruff` 规则 `FURB167` 不允许写简写 `re.I`，改成 `re.IGNORECASE` 后全平台 7 项 CI 矩阵和 17 项 pytest 测试全部通过；`wechat-bot` 的 1018 项 pytest 回归也保持全绿（[PR #137](https://github.com/Waldo0926/wechat-bot/pull/137)）。

## 临时 Git Commit 钉死与正式 PyPI 版本的切换节奏

当上游公共库刚合进 PR 还没正式发 PyPI 新版时，下游服务 `ed-digest` 和 `monash-study-mcp` 如果想先验证集成效果，可以在 `pyproject.toml` 的 `[tool.uv.sources]` 里临时锁定 40 位完整 Git commit SHA，而不是写一个会漂移的分支名。

但这种 Git 钉死只适合当过渡方案。一旦核心包通过 Trusted Publishing 发上 PyPI，就要立刻把下游切回精确的 `==版本号` 依赖并重新生成 `uv.lock`，这样既省去部署机拉 Git 仓库的复杂度，也能让客户端通过 `monash-study-mcp://version` 读到和 PyPI 完全一致的版本号。

只要项目之间存在演化先后关系，测试契约和更新日志同步就必须双向跟进，不然“同一套逻辑”很快就会变成两套互不兼容的实现。
