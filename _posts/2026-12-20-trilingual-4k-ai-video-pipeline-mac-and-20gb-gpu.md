---
layout: post
date: 2026-12-20 00:40:00 +0800
project: Infra & GPU Ops
description: "Engineering notes from pairing a Mac M4 with a 20 GB RTX 4000 Ada Linux workstation to deliver three independent true 4K campus promo videos in Chinese, English and Bahasa Melayu: Wan 2.2 14B MoE image-to-video, GPU 2x SPAN upscaling, 17.6 s forward crossfade loops, Frame 0 cover fixes, stray-CJK checks, and ebur128 loudness gates."
ref: trilingual-4k-ai-video-pipeline-mac-and-20gb-gpu
lang: en
title: "Building a Trilingual 4K AI Promo Video Pipeline Across Mac and a 20 GB GPU"
tags: [Video, GPU, ComfyUI, Wan2.2, HyperFrames]
image: /assets/og/trilingual-4k-ai-video-pipeline-mac-and-20gb-gpu.png
preview: trilingual-4k-ai-video-pipeline-mac-and-20gb-gpu
---

> **Redaction note**: Product names, brand marks, internal storage paths, hostnames, and campus footage identifiers in this post are generalized for public reading. The sample frames shown below are unbranded AI-generated school scenes with no proprietary or client data.

In [Single-GPU 20 GB Workstation Governance]({% post_url 2026-12-13-single-gpu-workstation-governance-and-tunnel-boundaries %}) and [Benchmarking 9 Local LLMs on a 20 GB GPU]({% post_url 2026-12-19-20gb-gpu-nine-local-llms-benchmark %}), I covered how one RTX 4000 Ada (`20475 MiB` VRAM) shares space across team services and local inference experiments. This week I put the same card to a very different job: building a reproducible pipeline that turns one hardware kit spec into three fully independent true 4K (`3840×2160`, `30 fps`) campus promo videos in Chinese, English, and Bahasa Melayu.

The goal was not a single master video with swapped audio tracks. Each language needed its own on-screen text, voiceover, subtitles (with Bahasa Melayu plus English dual captions on the Malay cut), and live-motion school scenes covering sports days, cultural performances, school anniversaries, fundraising concerts, graduation ceremonies, robotics competitions, and classroom recording.

## 1. Splitting work between Mac M4 and a 20 GB Linux GPU

Trying to run everything on one machine immediately creates bottlenecks. A 14B diffusion video model needs CUDA and `20 GB` VRAM, while HTML/CSS/GSAP timeline composition, neural TTS caching, FFmpeg audio mixing, and browser-based 4K frame capture are cleaner and faster to iterate on locally.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/trilingual-4k-ai-video-pipeline-mac-and-20gb-gpu/pipeline-architecture-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/trilingual-4k-ai-video-pipeline-mac-and-20gb-gpu/pipeline-architecture-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Two-machine architecture diagram splitting heavy Wan 2.2 14B MoE image-to-video and 2xNomosUni SPAN GPU upscaling on a 20 GB RTX 4000 Ada Linux workstation from loop assembly, trilingual voiceover, HyperFrames builds, and true 4K 30 fps renders on a Mac M4.">
    </picture>
  </div>
  <figcaption>Division of labour between the 20 GB Linux GPU node (left) and the Mac M4 orchestration and 4K render node (right), with measured v2 deliverable specs below.</figcaption>
</figure>

The split settled into two clean stages:

1. **20 GB RTX 4000 Ada (Linux)**: Generates 7 live-motion clips from unbranded `16:9` school reference stills using ComfyUI with **Wan 2.2 14B MoE** plus a 4-step **LightX2V LoRA** (`960×544`, `81` frames at `16 fps`), then runs `2xNomosUni_span_multijpg` GPU super-resolution to bring all 7 clips up to `1920×1080`.
2. **Mac M4 (local)**: Assembles smooth `17.6 s` `30 fps` forward-crossfaded loops, generates cached trilingual `edge-tts` voiceovers with cue-level subtitles, builds three independent HyperFrames `16:9` projects, enforces `check --json` and stray-character checks, and renders three true 4K UHD MP4s plus standalone 4K cover posters.

Because the Linux workstation also runs local LLM evaluations, unloading ComfyUI's VRAM cache after each batch became mandatory. Once the upscale pass finished, freeing the cache returned VRAM straight back to `1,035 MiB` used (`18,975 MiB` free), letting other jobs resume immediately without touching resident services.

## 2. Five engineering pitfalls and how they were fixed

### Pitfall 1: Messaging apps grab Frame 0 and expose animated fades

My first 4K renders opened with a clean fade-in title card. Played inside QuickTime they looked fine, but sent into WeChat or WhatsApp, or viewed inside Finder, all three videos showed a nearly empty dark gradient rectangle with a play button. Those clients do not pick a keyframe in the middle of the video; they snapshot `t = 0.00 s`.

At the same time, the first draft headlines leaned too heavily on generic AI marketing phrasing. Rewriting the intro so the full poster is opaque on Frame 0 and replacing slogans with plain hardware facts fixed both issues at once.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/trilingual-4k-ai-video-pipeline-mac-and-20gb-gpu/frame0-cover-comparison-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/trilingual-4k-ai-video-pipeline-mac-and-20gb-gpu/frame0-cover-comparison-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Before and after comparison showing an empty dark gradient video thumbnail at t = 0.00 s versus a complete redacted Frame 0 poster displaying plain hardware facts, spec badges, and five unbranded campus preview thumbnails.">
    </picture>
  </div>
  <figcaption>Animated fade-in intro at t = 0.00 s (left) versus the complete Frame 0 poster using a generic label and unbranded stills (right).</figcaption>
</figure>

Each language build also exports Frame 0 directly as a standalone 4K JPG poster for YouTube or deck thumbnails, keeping cover art and video startup frame strictly identical.

### Pitfall 2: Fitting Wan 2.2 14B MoE comfortably inside 20 GB VRAM

Running a 14B video diffusion model alongside a large text encoder leaves very little headroom on a `20 GB` card. Offloading the `umt5_xxl` text encoder to the host's `62 GB` system RAM while keeping the 4-step LightX2V LoRA active on the GPU kept generation predictable at `960×544`, `81` frames (`5.06 s`) in roughly 2.5 to 3.5 minutes per clip.

A small Python script piped the decoded frames straight through `2xNomosUni_span_multijpg` inside the same ComfyUI container using `numpy`, `torch`, `spandrel`, and `ffmpeg` (avoiding an OpenCV dependency that was missing inside the container). All 7 clips upscaled to `1920×1080` in `42` seconds total, roughly `6` seconds per clip.

### Pitfall 3: Ping-pong loops break human motion

Voiceover beats run `12` to `18` seconds, while each raw Wan 2.2 clip runs `5.06` seconds. The tempting shortcut is a ping-pong loop (forward then reverse). That works for ocean waves or neon dust, but fails immediately on people: sprinters run backward on the track and stage dancers abruptly yank their fans back.

Instead, every upscaled clip went through a 5-frame QA strip first, checking faces, hands, tripods, and background geometry, and was then assembled into a `17.6 s` `30 fps` **forward crossfade loop**: four forward passes joined with `0.8 s` dissolves. All motion stays strictly forward, and every beat covers its voiceover with room to spare.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/trilingual-4k-ai-video-pipeline-mac-and-20gb-gpu/wan22-motion-and-loop-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/trilingual-4k-ai-video-pipeline-mac-and-20gb-gpu/wan22-motion-and-loop-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Two 5-frame Wan 2.2 14B progression strips for a school track sprint and cultural fan dance, paired with a timeline diagram contrasting ping-pong reverse looping against a 17.6 second forward crossfade loop.">
    </picture>
  </div>
  <figcaption>Real 5-frame progression strips from two unbranded AI clips (top) and the forward crossfade loop layout used instead of ping-pong reversal (bottom).</figcaption>
</figure>

### Pitfall 4: `edge-tts` rate limits and stray CJK characters

Generating `60` neural voiceover cues across three languages in a tight loop quickly tripped `edge-tts` WebSocket `1006` disconnects. Adding a `1.1 s` inter-request pause, exponential backoff, per-cue local caching, and fallback voice IDs turned regeneration into a reliable incremental step: tweaking one sentence only re-synthesizes that single cue.

Keeping the English and Bahasa Melayu editions visually isolated also needed an automated check rather than relying on eyeballing rendered video. Scanning the generated HTML and JSON payloads for any CJK Unicode range guarantees zero leftover Chinese labels on the EN and BM screens before a 7-minute 4K render starts.

### Pitfall 5: Deterministic render gates and audio loudness

Before launching any 4K encode, every project had to pass `hyperframes check --json` (lint, runtime errors, layout overlap, contrast, and audio presence) with zero errors. One subtle catch was a fullscreen wipe curtain that initially defaulted to visible on Frame 0, which the checker caught immediately as `gsap_fullscreen_overlay_starts_visible`. Setting `opacity: 0` cleanly fixed it.

Every output video was also audited with `ffprobe`, `ffmpeg ebur128` loudness measurement, and a 12-frame full-video contact sheet before calling the run done.

## 3. Measured 4K v2 deliverable specs

All three editions rendered sequentially on the Mac M4 using delivery-quality `3840×2160` H.264 encoding at `30 fps`, roughly `7` to `8` minutes per language cut:

| Edition | On-screen & subtitle scope | Duration | Size / bitrate | Measured loudness | True peak |
| :--- | :--- | ---: | ---: | ---: | ---: |
| Chinese (`ZH`) | Chinese UI, voiceover & subtitles | `2m 16.7s` | `338 MB` / `20.7 Mbps` | `-16.5 LUFS` | `-1.0 dBFS` |
| English (`EN`) | Zero CJK chars, EN voiceover & subtitles | `2m 23.9s` | `348 MB` / `20.3 Mbps` | `-15.4 LUFS` | `-1.1 dBFS` |
| Bahasa Melayu (`BM`) | Zero CJK chars, BM voiceover, BM + EN dual subs | `2m 29.6s` | `355 MB` / `19.9 Mbps` | `-15.1 LUFS` | `-1.1 dBFS` |

Every track sits cleanly near web-delivery loudness targets (`-16.5` to `-15.1 LUFS`) with zero clipping (`-1.1` to `-1.0 dBFS` true peak). Note that loudness and peaks were verified via `ebur128`, not speaker playback alone.

## 4. What I would automate next

The pipeline already reuses all 7 upscaled `1080p` school clips across all three language builds and future decks. Two upgrades are still worth adding next time:

1. **Automated 1080p chat transcode**: `340` to `355 MB` 4K masters are great for YouTube and auditorium displays, but heavy for messaging groups. Emitting a paired `1080p` CRF `24` share copy right after `ebur128` QA saves manual compression later.
2. **Unified scene manifest**: Connecting the GPU generation script and the Mac loop builder via a single JSON manifest with content hashes would let a single re-run swap one bad AI clip without touching the other six.

Keeping the heavy diffusion step isolated on the `20 GB` Linux box and treating the rest of the video like a tested static site build made the whole workflow predictable enough to iterate on copies and covers without waiting on GPUs every time.
