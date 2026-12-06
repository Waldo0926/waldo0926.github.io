---
layout: post
date: 2026-12-06 18:30:00 +0800
project: Monash Hub
description: "在 Monash Hub 上用 Cookie 做 SSR 无闪烁暗色模式、把 Google Fonts 从 5 套减到 2 套、清洗首页真实热搜脏词，以及用 87 文件 CI 脚本挡住 CSS 样式回退"
ref: hub-ssr-dark-mode-design-check
lang: zh-Hans
source_repo: monash-hub
source_checked: 2026-12-06
title: "Monash Hub 前端整理：SSR 暗色模式、CI 样式检查和热搜词清洗"
tags: [Nuxt, Vue, CSS, SSR, CI]
image: /assets/og/hub-ssr-dark-mode-design-check-zh.png
---

继上次[调整首页布局]({% post_url 2026-11-27-hub-home-layout-and-e2e-zh %})之后，我在 [PR #321](https://github.com/Waldo0926/monash-hub/pull/321) 里顺手把前端 44 个文件一起整理了一遍。肉眼能看到的改动主要是暗色模式、`Cmd/Ctrl + K` 全局搜索和手机端间距，但真正值得记下来的，是怎么防止后面继续加页面时把样式改乱。

## 用 Cookie 做 SSR 暗色模式，避免刷新闪白

如果把主题存在 `localStorage`，浏览器要等客户端 JS 跑起来才能切暗色，刷新页面总会白屏闪一下。我在 `frontend/composables/useTheme.ts` 里改用有效期一年的 `mh_theme` Cookie（取值 `auto`、`light` 或 `dark`，`sameSite: 'lax'`）。

`frontend/app.vue` 把这个值传进 `useHead({ htmlAttrs: { lang: htmlLang, 'data-theme': htmlTheme } })`。只要用户手动选过浅色或深色，Nuxt 在服务端渲染阶段就直接吐出 `<html data-theme="...">`，首屏绘制前主题就已经确定。选回 `auto` 时清掉 Cookie（置为 `null`）、不输出 `data-theme`，交给浏览器 `matchMedia('(prefers-color-scheme: dark)')` 跟随系统切换。

## 用 CI 脚本扫 87 个文件，防样式回退

把散落在各处的硬编码色值收进 `frontend/assets/css/tokens.css` 以后，光靠人记规则很容易在后续改页面时漏掉。我写了一个零依赖的 `frontend/scripts/check-design.mjs` 接进 CI，扫描 `assets/css`、`components`、`layouts` 和 `pages` 下的 87 个 `.vue`/`.css` 文件，提取 `<style>` 块，命中下面四类情况就直接报错：

- 写了 `transition: all`（要求明确写出要过渡的 CSS 属性）
- 在文本输入框（`input`、`.code-input`、`.composer-code`）之外写了 `text-transform: uppercase`
- 使用了装饰性的 `.eyebrow` 或 `.kicker` 标题前小字类名
- 在 `assets/css/tokens.css`、`components/GoogleSignIn.vue`（品牌 SVG）和 `@media print` 块之外直接写了 `#hex` 硬编码色值（脚本按大括号层数跟踪 `@media print`，保证打印样式仍能写纯黑纯白）

跑一次 `npm run check:design` 只要不到一秒，后面改组件时如果顺手写死了一个浅色色值，CI 会马上拦住，不会把暗色模式对比度破坏掉。

## 精简字体和清洗首页真实热搜

另外两处改动直接来自线上观察：

- **精简网络字体（`frontend/app.vue`）**：Google Fonts 从原来的 5 套减到 2 套（`IBM Plex Sans` 和 `Source Serif 4`），中文回退系统字体，数字对齐用 `tabular-nums` 替代第 3 套等宽字体。在国内只读模式（`cnReadonly`）下完全不加载 Google Fonts，避免页面卡在 `fonts.googleapis.com`。
- **过滤热搜里的长问句和错拼词（`frontend/utils/popularTerms.ts`）**：后端返回的高频搜索里偶尔会冒出整句提问（比如 `"去maybank办银行卡需要带什么材料?"`）或者打错的短词（比如 `"etx"`）。`isCleanPopularTerm` 会直接放行标准课程/学位代码（`CODE_RE`），丢弃带问号、感叹号或句号分号的句子，把中文字符按 2 倍宽度计重、超过 22 的过滤掉，并拦下不在 25 个常用缩写白名单（`ai`、`cs`、`wam`、`gpa`、`wes`、`emgs`、`sst` 等）里的 1 到 3 位小写字母拼写碎片。

## 手机端顺手修掉的几处交互问题

在 `390x844` 视口逐页验收时还顺手修了三件小事：

- 把 `SiteAssistant.vue` 从右下角悬浮按钮收进顶栏，不再遮挡页脚、`/marks` 算分结果和手机正文。
- `LanguageSwitcher.vue` 在 `onMounted` 和 `watch(locale)` 里主动同步原生 `<select>` 的 DOM 值，隐藏浏览器自带的重复下拉箭头（`appearance: none`、`::-ms-expand`、`::picker-icon`），切换语言后直接刷新以保证 SSR 顶栏链接和选择器语言一致。
- `useCampusPreference.ts` 把校区偏好存在 `mh_home_campus` Cookie（默认 `malaysia`，可选 `australia`），首页、课程列表和官方指南共享同一份设置；同时加了 `CommandPalette.vue` 支持 `Cmd/Ctrl + K` 全局搜索，并在首页顶部隐藏顶栏搜索框，避免出现两个搜索栏。

合入 [PR #321](https://github.com/Waldo0926/monash-hub/pull/321) 前，25 个前端测试文件（118 个用例）、`check-design.mjs`（87 个文件、0 问题）、`check-chinese-copy.mjs` 和 Playwright 浏览器测试全部通过。
