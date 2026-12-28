---
layout: post
date: 2026-12-28 02:20:00 +0800
project: Monash Tools
description: "Moving Chinese and English video voiceovers to local Kokoro-82M while keeping Malay on edge-tts, fixing a PyTorch 2.16 spaCy crash along the way, and adding lazy, theme-aware Mermaid diagrams to Astro Starlight without putting Chromium in CI."
ref: kokoro-tts-and-starlight-mermaid
lang: en
source_checked: 2026-12-28
preview: kokoro-tts-and-starlight-mermaid
title: "Local Kokoro-82M TTS for Trilingual Videos, and Lazy Mermaid in Astro Starlight"
tags: [Python, TTS, Kokoro, Astro, Starlight, Mermaid]
image: /assets/og/kokoro-tts-and-starlight-mermaid.png
---

> **Anonymization note**: Product names, client material, and internal video folders are omitted. The voiceover pipeline described here uses generic language tracks (`zh`, `en`, `bm`), and the documentation changes live in the public `monash-tools-docs` repository (PR #52).

Two small tooling annoyances finally lined up on the same night. My trilingual demo video scripts (`zh`, `en`, `bm`) were still calling `uvx edge-tts` line by line over the network, complete with six backoff intervals because online endpoints occasionally throttle or drop connections. On the documentation side, `docs.sxwen.com` (built with Astro Starlight) had no clean way to render text-defined flowcharts without pulling Chromium into GitHub Actions.

I tackled both in one pass: deployed Kokoro-82M locally for Chinese and English voiceovers, and wired a lazy, theme-aware Mermaid loader into `monash-tools-docs`.

## 1. Local Kokoro-82M, and two setup bugs on Apple Silicon

Kokoro-82M is an 82M-parameter Apache 2.0 text-to-speech model. On an Apple Silicon Mac it runs fast enough on CPU that I do not even need to fight MPS operator edge cases, and once the 327 MB `kokoro-v1_0.pth` checkpoint and voice packs are cached, synthesis works offline with no rate limits.

I put it in a dedicated Python 3.12 virtual environment (`~/.local/share/kokoro-tts`) via `uv`, installed `espeak-ng 1.52.0` through Homebrew, and installed `kokoro==0.9.4`, `misaki[zh,en]`, and `soundfile`. Mandarin synthesis worked on the first try. English failed twice in a row.

The first error was a missing spaCy model (`OSError: [E050] Can't find model 'en_core_web_sm'`). `misaki` tried to auto-download `en_core_web_sm` by shelling out to `uv`, which resolved a different default `.venv` in my home directory instead of the Kokoro environment. Installing the `en_core_web_sm-3.8.0` wheel explicitly with `--python ~/.local/share/kokoro-tts/bin/python` cleared that.

The second error showed up immediately afterwards:

```text
File ".../curated_transformers/models/output.py", line 9, in <module>
    @torch.jit.script
AttributeError: module 'torch.jit' has no attribute 'script'.
```

`torch==2.16.0` removed `torch.jit.script`. Even though `en_core_web_sm` is a CNN pipeline and Kokoro's `KPipeline` defaults to `trf=False`, spaCy eagerly imports every installed `spacy_factories` entry point when loading a language class. That pulled in `spacy-curated-transformers` and crashed before English G2P even ran. Uninstalling `spacy-curated-transformers` and `curated-transformers` from the Kokoro venv fixed it immediately, and all four pre-warmed voices (`zm_yunyang`, `zf_xiaoxiao`, `am_michael`, `af_heart`) produced clean 24 kHz WAV output.

## 2. Batch loading once per language, and why Malay stays on `edge-tts`

Calling a standalone CLI once per subtitle cue wastes most of the runtime reloading PyTorch and the 327 MB checkpoint. A 25-cue script would pay that startup cost 25 times.

I added a `--batch-json` mode to my `kokoro-tts` wrapper so `synthesize_vo.py` hands all missing cues for a language to a single invocation. The model loads once, synthesizes every cue in sequence (two test cues finished in about a second after dictionary warmup), and writes 24 kHz WAVs that `ffmpeg` normalizes to 48 kHz stereo at `-15 LUFS`.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/kokoro-tts-and-starlight-mermaid/tts-routing-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/kokoro-tts-and-starlight-mermaid/tts-routing-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Trilingual voiceover routing diagram: Chinese and English cues go to a single-load local kokoro-tts batch process with automatic fallback to edge-tts, while Malay cues route directly to edge-tts, and all outputs merge into ffmpeg 48 kHz loudnorm and manifest.json">
    </picture>
  </div>
  <figcaption>Voiceover routing in <code>synthesize_vo.py</code> under <code>--engine auto</code>. Local Kokoro handles Chinese and English in one batch load; Malay stays on <code>edge-tts</code>.</figcaption>
</figure>

The one hard boundary is language coverage. Kokoro-82M supports Mandarin Chinese and English well, but it has no official Bahasa Melayu (Malay) checkpoint. Passing Malay text through English fallback rules produces heavily accented output that is unusable for demos.

So `--engine auto` splits by language: `zh` and `en` default to local Kokoro (mapping to male defaults `zm_yunyang` and `am_michael`, overridable in `copy/{lang}.json`), and fall back to `uvx edge-tts` if the local binary fails. `bm` routes straight to `edge-tts`. Existing cached cue files stay untouched unless `--force` is passed, so already-rendered videos do not accidentally change timing.

## 3. Lazy, theme-aware Mermaid in Astro Starlight without Chromium in CI

`monash-tools-docs` builds on GitHub Actions with `npm ci && npm run build` and publishes static HTML to `gh-pages`. Adding `rehype-mermaid` with build-time inline SVG would require installing Playwright and Chromium in CI just to turn a few text diagrams into SVG.

I went with a build-time marker plus client-side lazy loading instead, shipped in `monash-tools-docs` PR #52:

1. A 34-line remark plugin (`src/plugins/remark-mermaid.mjs`) runs before Expressive Code highlights code fences. Any ```` ```mermaid ```` block becomes `<div class="mermaid-diagram" data-mermaid-diagram><pre class="mermaid">...</pre></div>` with HTML-escaped source inside.
2. `Footer.astro` runs `renderMermaidDiagrams()` on load and on `astro:page-load`. If `document.querySelectorAll('.mermaid-diagram')` is empty, it returns immediately and never fetches the code-split `mermaid` bundle. Pages without diagrams pay zero extra JavaScript.
3. When a page does have diagrams, it runs `await import('mermaid')` from the local Vite bundle (so nothing depends on a third-party CDN), caches the raw diagram text in `data-mermaid-source`, and passes color variables matching Starlight's light or dark tokens.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/kokoro-tts-and-starlight-mermaid/starlight-mermaid-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/kokoro-tts-and-starlight-mermaid/starlight-mermaid-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Astro Starlight Mermaid pipeline diagram showing build-time remark plugin rewriting mermaid fences without Playwright, and browser-side lazy import plus MutationObserver re-rendering when data-theme toggles between dark and light">
    </picture>
  </div>
  <figcaption>Build-time remark rewriting paired with browser-side lazy import and live <code>data-theme</code> re-rendering in <code>monash-tools-docs</code>.</figcaption>
</figure>

Theme switching needed two small details. Starlight flips `data-theme` on `<html>`, so a `MutationObserver` watches that attribute and re-renders from `data-mermaid-source` (since Mermaid replaces the inner `<pre>` with `<svg>` on the first render). A monotonic `mermaidRenderSeq` counter discards stale async results if a reader clicks the theme toggle twice quickly.

I added a bilingual data-flow diagram to the Study Kit privacy pages (`study-kit/privacy.md` and `zh-cn/study-kit/privacy.md`) to exercise both locales. `npm run check` finished with 0 errors and 0 warnings, `npm run build` generated all 64 pages in 2.88 seconds, and `scripts/check_links.py` passed with no broken links.

## What is still open

Astro 7 printed a deprecation notice for `markdown.remarkPlugins`, pointing to `unified({...})` in `@astrojs/markdown-remark`. Keeping `markdown.remarkPlugins` worked cleanly with Starlight 0.42.7 across both `.md` and `.mdx` files, so I left the migration until Starlight settles its Astro 7 hook guidance. On the audio side, Malay voiceovers still rely on `edge-tts` whenever I rebuild `bm` tracks; if a clean local Malay TTS voice becomes reliable enough to self-host, swapping it into the router will be a small change.
