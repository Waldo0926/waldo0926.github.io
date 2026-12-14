---
layout: post
date: 2026-12-13 23:20:00 +0800
project: Web & Showcase
description: "不用前端构建框架整合多个独立静态展示站：用几十行原生 JS 加上统一三语顶栏、跨页面同步 localStorage 语言状态，以及通过 ?solo=1 在单客链接下自动隐藏其余入口。"
ref: frameworkless-multi-site-static-navigation
lang: zh-Hans
title: "无框架整合多个静态展示站：统一顶栏、跨站三语同步与 ?solo=1 单客模式"
tags: [JavaScript, HTML, CSS, Nginx, UX]
image: /assets/og/frameworkless-multi-site-static-navigation-zh.png
---

> **脱敏说明**：本文中的主机地址、域名、目录名、产品型号与场景名称均已做泛化脱敏处理，不涉及具体企业、客户或内部业务数据。

团队对外展示的页面往往不是一次性用同一个前端工程写出来的，而是随着需求陆续长出来的几套独立静态站点，最后挂在同一个域名（例如 `showcase.example.com`）的不同路径下：

- `/hub/`：3D 空间案例大厅（`index.html` + `projects.json` + 注入式 `switcher.js`）
- `/p/products/`：Python 脚本每晚从 NAS 自动生成的三语产品资料中心
- `/p/interactive-demo/`：单文件 HTML 写成的交互设备在线体验页

各站自己跑得都挺好，但体验上有两个割裂点：进了一个子站不知道另外两个的存在；刚在产品中心切好英文或马来语，点进另一个子站又跳回默认中文。为了加个导航去把几套静态页面塞进同一个 Vite/React 工程显然太重，用几十行原生 JS 和统一的 CSS 约定反而最稳。

## 1. 统一门户页 + 轻量胶囊导航栏

把根路径 `/` 改造成三卡片汇总门户页后，再给三个子站的页头都加上结构一致的胶囊导航（展示首页、3D 空间大厅、产品资料中心、在线试用）。其中 `/p/products/` 是 Python 脚本每天定时重建的，直接把顶栏拼进 `build_site.py` 的 `head()` 模板，保证夜间自动构建后导航不会丢。

至于各单校 3D 页面里已经引入的 `switcher.js` 下拉组件，只需要在下拉菜单底部追加两个小按钮，就能在看单套 3D 场景时随时跳回 `/` 或 `/p/products/`，完全不用逐个修改十套 3D 页面的 HTML。

## 2. 跨站三语记忆与同步

老站点历史原因用了两套不同的 `localStorage` 键名（产品中心用 `site-lang`，老 3D 大厅用另一套键名）。没必要去大改老代码，只需在每个站点的语言初始化与切换函数里做到「先读 URL 参数 `?lang=`，再兜底读两个键名；切换时同时写回两个键并同步更新 `<html lang>`」：

```js
function detectLang() {
  const qp = new URLSearchParams(location.search).get('lang');
  if (qp && I18N[qp]) return qp;
  try {
    const s = localStorage.getItem('site-lang') || localStorage.getItem('legacy_scene_lang');
    if (s && I18N[s]) return s;
  } catch {}
  return 'zh';
}
```

而在 `switcher.js` 这类外挂脚本里，用 `MutationObserver` 监听 `<html lang>` 属性变化，页面语言一点切换，下拉菜单和跳转链接立刻跟着切到对应语言，零侵入：

```js
new MutationObserver(render).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ['lang'],
});
```

## 3. 保住 `?solo=1` 单客纯享隔离

对外发链接时还有一条硬约束：业务员把某套定制 3D 方案的二维码发给学校 A 时，客户手机打开只能看到学校 A 自己，不能从顶栏顺手点进学校 B 或其他项目的列表。

`switcher.js` 本身就支持 `?solo=1` 模式，给新加到在线体验页和各子场景顶部的跨站导航条补上 `data-cross-project="1"` 属性即可复用同一段逻辑：

```js
const SOLO = new URLSearchParams(location.search).get('solo') === '1';

if (SOLO) {
  document.querySelectorAll('.space-link, [data-cross-project]').forEach(el => {
    el.style.display = 'none';
  });
  return;
}
```

只要链接带上 `?solo=1`，脚本一开场就把跨站入口全部隐藏并直接 `return`，连 `projects.json` 都不会去请求。内部演示时四处互通跳转，对外单客分享时干干净净。
