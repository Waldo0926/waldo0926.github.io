---
layout: post
date: 2026-12-26 00:40:00 +0800
project: Monash Hub
description: "不引入任何第三方组件库，把马莫百科微信小程序全部 24 个页面迁到 Skyline 和 glass-easel，包体控制在 1.295 MB。记录这次改版的层级取舍，以及 6 个真实踩坑：Shadow Root 盒模型溢出、进度环斜切变弦、Flex 零宽度塌陷、WebView 底栏变量丢失、首屏卡片抖动，以及只在安卓真机复现的底栏空 slot 打包陷阱。"
ref: skyline-redesign-24-miniprogram-pages
lang: zh-Hans
source_checked: 2026-12-26
title: "把 24 页微信小程序迁到 Skyline：界面改版与六个真实踩坑"
tags: [WeChat Mini Program, Skyline, TypeScript, CSS, UI]
image: /assets/og/skyline-redesign-24-miniprogram-pages-zh.png
---

刚做马莫百科微信小程序的时候，我只顾着把数据跑通：校历倒计时、2025 到 2027 年课程手册、本地排课、WAM 和 GPA 计算、学费查询、官方政策指南。24 个页面攒下来，几乎每一页都是灰底细边框配表单卡片。功能都在，但在手机小屏上看长篇政策或者翻学期排课，读起来很挤。

这周我把 24 个页面全部迁到了微信的 Skyline 渲染引擎和 `glass-easel` 组件框架，换上了悬浮毛玻璃自定义底栏和 `open-container` 卡片展开过渡，同时保留 WebView 降级兼容。整个过程没有引入 Vant 或 TDesign 这类第三方 UI 库，`miniprogram/` 目录总大小是 **1.295 MB**（低于微信 2 MB 主包上限，不需要拆包），后端接口和原有本地缓存键（`mamo_course_plan_v1`、`mamo_marks_entries_v1`）保持不变，14 个测试文件共 44 项单测全部通过。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/skyline-redesign-24-miniprogram-pages/showcase-light-dark-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/skyline-redesign-24-miniprogram-pages/showcase-light-dark-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="马莫百科小程序 v2 实拍：Skyline 浅色模式下的首页、学业规划、WAM 与 GPA 页面，以及安卓真机上的悬浮毛玻璃底栏实拍">
    </picture>
  </div>
  <figcaption>从左到右：Skyline 浅色模式下的首页、学业规划与 WAM/GPA 页；最右为 PR #26 后的安卓真机实拍，展示悬浮毛玻璃底栏。</figcaption>
</figure>

## 1. 先理信息层级，再做动效

改版里最省力也最明显的一步，其实是做减法。

- **五组低饱和粉彩色块只用在核心摘要卡**。嫩绿给重要日期和完成进度，浅蓝给排课与学位，蜜桃色给 WAM 与费用总额，浅粉给文章与指南，奶黄给学费工具和课程页头。真正需要安静阅读的长正文（官方指南详情、课程简介、家长入口里的政策说明）保持白底黑字（深色模式为深灰蓝底），不堆色块。
- **一个页面壳 + 13 个自建轻量组件**。不再让 24 个页面各自写状态栏高度和弹窗遮罩，我抽了一层 `page-shell`（处理状态栏与胶囊对齐、`<scroll-view type="list">` 列表滚动，以及给底部弹层和固定按钮留出 `overlay` 插槽），再配上 12 个基础组件（`hero-card`、`stat-card`、`list-row`、`chip-row`、`segment`、`rolling-number`、`progress-ring`、`bar-chart`、`check-item`、`empty-state`、`error-state`、`bottom-sheet`）。
- **不破坏老用户的本地缓存**。之前排过课或录过分的同学，数据已经存在 `mamo_course_plan_v1` 和 `mamo_marks_entries_v1` 里。这次只新增了两个可选键：`mamo_plan_degree_v1` 存选定的目标学位，`mamo_plan_credits_v1` 存经接口校验后的真实总学分。首页排课卡只有在拿到已核验学分且选定了学位时才画进度环，未校验前老老实实显示门数，不再拿 `门数 × 6` 硬猜。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/skyline-redesign-24-miniprogram-pages/skyline-architecture-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/skyline-redesign-24-miniprogram-pages/skyline-architecture-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="24 页 Skyline 与 WebView 双端分层架构，以及实测修掉的四类 Skyline 渲染坑">
    </picture>
  </div>
  <figcaption>左：不引入第三方组件库、把 24 页压在 1.295 MB 内的四层结构；右：Skyline 实测修掉的四类样式差异。</figcaption>
</figure>

## 2. 在开发者工具里踩到的五个 Skyline 坑

把页面切成 `"renderer": "skyline"` 并打开 `"defaultDisplayBlock": true`、`"defaultContentBox": true` 之后，有五处表现和 WebView 完全不一样。

### 1. Shadow Root 不认全局标签盒模型重置
在 `app.wxss` 里写 `view, text { box-sizing: border-box; }`，WebView 下通常没问题；但切到 `glass-easel` 后，自定义组件的 Shadow Root 不会干净继承这条标签规则。第一版跑起来时，几乎所有带 `width: 100%` 和左右内边距的卡片都往右侧溢出一截。最后给每个带内边距的类显式写上 `box-sizing: border-box` 才彻底齐边。

### 2. 圆角半色边框在 Skyline 下会斜切变弦
第一版 `progress-ring` 用了前端常见的 CSS 技巧：正方形加 `border-radius: 50%`，两条边透明、两条边上色，再按百分比旋转。WebView 下画出来是圆弧，Skyline 下却会把变色交界处折成一条斜穿圆心的直弦。后来改用两个实心旋转半圆扇形包在裁切容器里，中间叠一层和卡片底色一致的实心圆遮罩，Skyline 和 WebView 渲染出来就一致了。

### 3. Flex 子组件塌成零宽，无定高 `scroll-view` 压扁弹层
接入真实数据后又撞上两处容器塌陷：

- WAM 卡片里的 `<bar-chart>` 放进 Flex 行后，在 Skyline 下宽度直接缩成 0，给组件补上 `:host { display: block; width: 100%; }` 才撑开。
- 底部弹层 `bottom-sheet` 一开始把内容区包在带 `max-height` 的 `<scroll-view>` 里，Skyline 下没有明确 `height` 时滚动区会塌陷，整个弹层只剩顶上一条标题栏。改为默认用普通 `<view>` 自适应内容，只有真正需要长列表滚动（比如选学位、搜课程）时才传 `scrollable` 并给明确高度 `56vh`。

### 4. WebView 降级时 `custom-tab-bar` 读不到 `page` 变量
切回 WebView 验证降级路径时，底部毛玻璃栏整条变成了透明。原因是 WebView 下 `custom-tab-bar` 挂载在 `page` 节点之外，写在 `page` 上的 CSS 变量传不进去。把浅色和深色两套底栏变量直接写进 `.ctb-shell` 自包含，两个渲染引擎下就都正常了。

### 5. 首屏卡片高度跳动和双击重复进页
首页顶部日期卡在加载中、断网和正常显示三种状态之间原本高度不齐，断网重连时下方卡片会上下跳。统一最小高度后，实测加载态和断网态高度都是 `255.2px`。另外快速连点 `open-container` 卡片会把同一个子页压进页面栈两次，在 `utils/nav.ts` 里加了短时跳转锁，并在直接从分享卡片点进子页时把返回按钮兜底到首页。

## 3. 第六个坑：只在安卓真机上复现的空 `<slot>`

24 页在开发者工具里都跑通之后，我把分支合进 `main`，用一台安卓真机（一加，微信 `8.0.76`，基础库 `3.18.3`，深色模式）扫码实测。

页面深色配色和卡片对比度都正常，但底部的「首页、课程、指南、工具、马莫」整条不见了，上下怎么滑都没有。

我第一反应是 Skyline 定位规则问题：微信官方文档写着 Skyline 下的 `custom-tab-bar` 要用 `position: absolute` 和 `pointer-events: auto`，不能只靠 `fixed`，而且 `this.getTabBar()` 在 Skyline 下是异步回调。按这套改完提了 PR #24 再扫码，真机底栏还是空的。

直接开真机调试，在远程 WXML 面板里点开 `<custom-tab-bar/index>` 的 `#shadow-root`，两秒就看到真相了：

```html
<custom-tab-bar/index>
  #shadow-root
    <slot></slot>
</custom-tab-bar/index>
```

里面既没有 `.ctb-shell` 也没有图标，只剩一个空的 `<slot></slot>`。在 `glass-easel` 里，这意味着组件模板压根没注册进去，引擎只能落回空壳占位。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/skyline-redesign-24-miniprogram-pages/tabbar-real-device-bug-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/skyline-redesign-24-miniprogram-pages/tabbar-real-device-bug-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="真机底栏消失排查对比：左侧为上传过滤无依赖文件与缺少全局 glass-easel 导致空 slot，右侧为三步修复方案">
    </picture>
  </div>
  <figcaption>左：为什么模拟器一直正常，上真机却只剩空 <code>&lt;slot&gt;</code>；右：PR #25 里的三步修复。</figcaption>
</figure>

最后查出是两个配置叠加在一起：

1. **`project.config.json` 开着 `ignoreUploadUnusedFiles: true`（上传时过滤无依赖文件）**。`custom-tab-bar/index` 是微信底层隐式挂载的，不会出现在任何页面的 `usingComponents` 里。本地模拟器直接读磁盘文件、不跑这个过滤，所以始终能看见底栏；一到真机调试或预览上传，静态分析把它当成无依赖文件整块剔掉了。
2. **`app.json` 全局漏了 `"componentFramework": "glass-easel"`**。我把这行写进了全部 24 个单页配置，却没写在根配置 `app.json` 里，全局挂载的底栏没有和页面走同一套 `glass-easel` 编译。

把 `project.config.json` 里的 `ignoreUploadUnusedFiles` 和 `ignoreDevUnusedFiles` 设为 `false`，在 `app.json` 顶层补上 `"componentFramework": "glass-easel"`，再配合按渲染器区分定位（Skyline 用 `absolute`，WebView 留 `fixed`），重新扫码后安卓真机深色模式下的悬浮毛玻璃底栏立刻就出来了。

## 4. 留给真机手动检查的两件事

自动化脚本虽然能批量截完 24 页 Skyline 浅色图并检查本地缓存读写，但有两项还是得靠真机过一遍：一是开发者工具自动化接口切不了模拟器深色开关，深色模式对比度必须上真机看；二是小屏换行和信息顺序，很多时候拿手机自己滑一屏比看模拟器直观得多。比如真机滑到首页最底部时，一眼就能觉得「试试搜」跟顶部的搜索框离得太远，而且点进搜索页第一屏本来就有热词，干脆在 PR #26 里顺手删掉了。
