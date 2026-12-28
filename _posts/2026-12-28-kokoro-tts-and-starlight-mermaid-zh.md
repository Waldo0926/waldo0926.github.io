---
layout: post
date: 2026-12-28 02:20:00 +0800
project: Monash Tools
description: "把三语演示视频的中英文配音切到本地 Kokoro-82M 并保留马来语走 edge-tts，顺带排掉 PyTorch 2.16 下 spaCy 的报错，再给 Astro Starlight 文档站加上不拖累 CI 的懒加载 Mermaid 明暗主题渲染"
ref: kokoro-tts-and-starlight-mermaid
lang: zh-Hans
source_checked: 2026-12-28
title: "给三语视频接本地 Kokoro-82M 配音，顺手给 Astro Starlight 加上懒加载 Mermaid"
tags: [Python, TTS, Kokoro, Astro, Starlight, Mermaid]
image: /assets/og/kokoro-tts-and-starlight-mermaid-zh.png
---

> **脱敏说明**：文中不涉及具体公司名、产品名与内部目录结构，视频配音链路统一用通用的三语轨道（`zh`、`en`、`bm`）指代；文档站改动来自公开仓库 `monash-tools-docs` 的 PR #52。

两个攒了一阵子的工具链小毛病正好在同一晚一起处理掉了。我做三语演示视频（中文、英文、马来语）时，配音脚本一直逐句调在线的 `uvx edge-tts`，为了防限流和断连，脚本里硬写了 6 档退避重试。另一边，`docs.sxwen.com`（Astro Starlight 搭建）里想画几张纯文本数据流向图，但又不想为了 Mermaid 往 GitHub Actions 里塞一套无头浏览器。

于是我顺手把两件事都做了：在本机部署 Kokoro-82M 接管中英文配音，并给 `monash-tools-docs` 加上了按需懒加载、自动跟明暗主题重绘的 Mermaid 支持。

## 1. 在 Apple Silicon 上装 Kokoro-82M，连续踩了两个坑

Kokoro-82M 只有 8200 万参数，Apache 2.0 协议。在 Apple Silicon 上直接跑 CPU 速度就够快，省得去踩 MPS 算子兼容性的坑；327 MB 的主权重 `kokoro-v1_0.pth` 和音色文件缓存到本地后，断网也能批处理，不会再碰上接口限流。

我用 `uv` 单独建了一个 Python 3.12 虚拟环境（`~/.local/share/kokoro-tts`），通过 Homebrew 装了 `espeak-ng 1.52.0`，再装上 `kokoro==0.9.4`、`misaki[zh,en]` 和 `soundfile`。中文第一遍就出声了，英文却连着报了两次错。

第一次是找不到 spaCy 模型（`OSError: [E050] Can't find model 'en_core_web_sm'`）。原因是 `misaki` 自动调 `uv` 下载模型时，命中了我家目录下另一个默认的 `.venv`，没有装进 Kokoro 自己的环境里。指定 `--python ~/.local/share/kokoro-tts/bin/python` 直接装 `en_core_web_sm-3.8.0` 的 wheel 就解决了。

紧接着第二次报错：

```text
File ".../curated_transformers/models/output.py", line 9, in <module>
    @torch.jit.script
AttributeError: module 'torch.jit' has no attribute 'script'.
```

`torch==2.16.0` 移除了 `torch.jit.script`。虽然 `en_core_web_sm` 只是普通 CNN 管线，Kokoro 的 `KPipeline` 默认也是 `trf=False`，但 spaCy 加载语言类时会把所有已安装的 `spacy_factories` 入口都导一遍，结果一启动就撞上了 `spacy-curated-transformers`。在 Kokoro 的虚拟环境里卸掉 `spacy-curated-transformers` 和 `curated-transformers` 后，英文立刻跑通，预热的 4 个常用音色（`zm_yunyang`、`zf_xiaoxiao`、`am_michael`、`af_heart`）都正常输出了 24 kHz WAV。

## 2. 按语言单次加载批处理，以及为什么马来语留在 `edge-tts`

如果每条字幕都单独起一次 CLI 进程，大部分时间都会耗在反复加载 PyTorch 和 327 MB 权重上。一个 25 句的视频脚本就得重复加载 25 遍。

我给封装脚本 `kokoro-tts` 加了 `--batch-json` 模式，`synthesize_vo.py` 会把同一种语言里待生成的句子打包成一份 JSON 一次传进去。模型只加载一次，顺序合成所有句子（词典预热后两条测试句一共只花了 1 秒左右），再由 `ffmpeg` 统一转成 48 kHz 立体声并做 `-15 LUFS` 响度标准化。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/kokoro-tts-and-starlight-mermaid/tts-routing-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/kokoro-tts-and-starlight-mermaid/tts-routing-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="三语配音路由示意图：中英文句子走单次加载的本地 kokoro-tts 批量进程，失败自动回退 edge-tts；马来语句子直接走 edge-tts；全部音频汇入 ffmpeg 48 kHz 响度标准化并生成 manifest.json">
    </picture>
  </div>
  <figcaption><code>synthesize_vo.py</code> 在 <code>--engine auto</code> 下的配音路由。中英文由本地 Kokoro 单次批量合成，马来语保留给 <code>edge-tts</code>。</figcaption>
</figure>

语言覆盖范围是个硬边界。Kokoro-82M 的中文普通话和英文效果都很稳，但官方目前没有马来语（Bahasa Melayu）权重。把马来语文本硬塞给英文回退规则，读出来的口音完全没法用在演示视频里。

因此 `--engine auto` 直接按语言分流：`zh` 和 `en` 默认走本地 Kokoro（男声默认用 `zm_yunyang` 和 `am_michael`，可在 `copy/{lang}.json` 里覆盖），本地命令异常时自动回退到 `uvx edge-tts`；`bm` 则直接走 `edge-tts`。另外脚本默认保留已有缓存音频，不传 `--force` 就不会动已经渲染好的旧轨道，避免把成片时间轴搞乱。

## 3. 给 Astro Starlight 加懒加载 Mermaid，CI 里不装浏览器

`monash-tools-docs` 靠 GitHub Actions 跑 `npm ci && npm run build` 后把静态产物推到 `gh-pages`。如果用构建期转内联 SVG 的 `rehype-mermaid`，就得为了几张流程图在 CI 里拉一整套 Playwright 和 Chromium。

我改成了「构建期占位 + 浏览器按需懒加载」的做法，提在 `monash-tools-docs` 的 PR #52 里：

1. 写了一个 34 行的 remark 插件（`src/plugins/remark-mermaid.mjs`），赶在 Expressive Code 做语法高亮之前拦截 ```` ```mermaid ```` 代码块，把它改写成 `<div class="mermaid-diagram" data-mermaid-diagram><pre class="mermaid">...</pre></div>`，里面的源码做 HTML 转义。
2. 在 `Footer.astro` 里挂上 `renderMermaidDiagrams()`，页面加载和 `astro:page-load` 时先查 `.mermaid-diagram`。页面里没图就直接返回，根本不会去拉代码拆分出来的 `mermaid` 包，普通文档页零额外 JS 开销。
3. 页面里有图时，再动态 `await import('mermaid')`（直接打在本地 Vite 产物里，不依赖第三方 CDN），把原始图源码存进 `data-mermaid-source`，再按 Starlight 当前的 `data-theme` 传入配套配色渲染成 SVG。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/kokoro-tts-and-starlight-mermaid/starlight-mermaid-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/kokoro-tts-and-starlight-mermaid/starlight-mermaid-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Astro Starlight Mermaid 渲染链路图：构建期由 remark 插件改写代码块且不引入 Playwright，浏览器端按需动态加载 mermaid 并通过 MutationObserver 监听 data-theme 切换实时重绘">
    </picture>
  </div>
  <figcaption><code>monash-tools-docs</code> 里的 Mermaid 渲染链路：构建期只做标签改写，浏览器端按需加载并跟随 <code>data-theme</code> 实时重绘。</figcaption>
</figure>

明暗主题切换有两个小细节。Starlight 切换主题时会改 `<html>` 上的 `data-theme` 属性，但 Mermaid 首次渲染会把 `<pre>` 替换成 `<svg>`，所以我先用 `data-mermaid-source` 把原文本留住，再挂一个 `MutationObserver` 监听属性变化自动重绘；同时加了一个递增序号 `mermaidRenderSeq`，防止读者连续快速切两次主题时，早先未完成的异步渲染把后一次覆盖掉。

改动顺手用在中英文隐私页（`study-kit/privacy.md` 和 `zh-cn/study-kit/privacy.md`）的数据流转图上。本地跑完 `npm run check`（0 错误 0 警告）、`npm run build`（64 页耗时 2.88 秒）以及 `scripts/check_links.py` 全部通过。

## 还没动的部分

Astro 7 构建时会给 `markdown.remarkPlugins` 打印一条弃用提示，建议改用 `@astrojs/markdown-remark` 的 `unified({...})` 写法。目前在 Starlight 0.42.7 下，`markdown.remarkPlugins` 对 `.md` 和 `.mdx` 都稳定生效，我准备等 Starlight 对 Astro 7 的文档写法定型后再迁移。配音这边，重做马来语轨道时还是得靠 `edge-tts`，以后如果出现质量足够稳的开源本地马来语 TTS，再直接接进这个路由就行。
