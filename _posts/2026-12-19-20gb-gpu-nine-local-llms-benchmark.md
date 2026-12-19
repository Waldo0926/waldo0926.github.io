---
layout: post
date: 2026-12-19 23:30:00 +0800
project: Infra & GPU Ops
description: "Hands-on benchmark of 9 local LLM configurations across 5 vendors (Meta, Alibaba, Google, OpenAI, Zhipu) on a single 20 GB RTX 4000 Ada with ~1 GB live GPU services kept online: fixing the 3.85 GB BF16 mmproj trap with Q4 projection and Ollama v0.40.25-rc0, why tokens/s diverges from wall-clock latency, Qwen 3.8 vs 3.6 gains, and a practical 4-model roster."
ref: 20gb-gpu-nine-local-llms-benchmark
lang: en
title: "Benchmarking 9 Local LLMs Across 5 Vendors on a Single 20 GB GPU"
tags: [Linux, GPU, Ollama, LLM, Benchmark]
image: /assets/og/20gb-gpu-nine-local-llms-benchmark.png
preview: 20gb-gpu-nine-local-llms-benchmark
---

> **Redaction note**: Host addresses, port layouts, business contexts, and sample quote numbers in this post are generalized for public reading and contain no proprietary, client, or production record data.

In [Single-GPU 20 GB Workstation Governance]({% post_url 2026-12-13-single-gpu-workstation-governance-and-tunnel-boundaries %}), I documented how a single 20 GB RTX 4000 Ada workstation hosts both shared team services and an isolated personal Ollama instance. This weekend, after seeing heavy buzz around Meta's new Muse Glimmer 1.5 30B release, I pulled it alongside every major open-weight contender that plausibly fits in 20 GB VRAM and ran a structured 9-configuration benchmark across 7 everyday tasks.

Writing the numbers down mainly captures two real compatibility traps I hit along the way, plus a few counterintuitive results that leaderboards rarely show.

## 1. Two compatibility traps before the first token

The card has `20475 MiB` total VRAM, and three live GPU services (image generation, reranking, and monitoring) sit permanently on `1035 MiB`. I intentionally left them running so the benchmark reflects the real `19.0 GiB` usable headroom rather than an empty lab box.

The first surprise came from Hugging Face's Ollama registry integration. I pulled Unsloth's `UD-Q4_K_XL` standard release (`15.69 GB` backbone) and AtomicChat's `IQ4_XS` uncensored build (`15.22 GB` backbone), and both landed on disk at `19 GB`. Inspecting the manifests showed why: the pull automatically bundled the `3.85 GB` BF16 vision projector (`mmproj`). Once you add CUDA overhead and KV cache, that pushes past `20.5 GiB`, overflowing even if every resident service were stopped.

Unsloth separately publishes a `1.66 GB` Q4 projector (`mmproj-Muse-Glimmer-1.5-30B-Q4_K_M.gguf`). Re-packaging the already downloaded text blobs with that Q4 projector brought the standard vision alias down to `17 GB` and the uncensored vision alias to `16 GB`, letting me delete the duplicate BF16 bundles afterward.

The second surprise hit right at load time. On Ollama `v0.40.24`, both vision builds immediately failed with HTTP 500:

```text
mtmd_init_from_file: error: load_hparams: unknown projector type: muse-glimmer-1.5
```

So the failure had nothing to do with VRAM; `v0.40.24`'s bundled `llama-server` did not yet recognize the new projector type. Checking GitHub Releases turned up `v0.40.25-rc0` published the same day with `llama.cpp b13494` and `muse-glimmer-1.5` support. After backing up the old binary and upgrading only the isolated user-space Ollama instance, both Q4 vision builds loaded cleanly on the first try: `17658 MiB` (`20.5 t/s`) for standard and `17252 MiB` (`21.2 t/s`) for uncensored during image inference, both `100% GPU` with virtually zero slowdown compared to text-only.

## 2. Speed vs VRAM: fast decoding is not fast waiting

Every configuration ran one at a time at `num_ctx=8192` and `temperature=0.6`, unloading completely (`keep_alive: 0`) between runs so VRAM returned to baseline before loading the next model. Plotting all eight distinct throughput runs side by side tells an immediate story:

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/20gb-gpu-nine-local-llms-benchmark/speed-vram-comparison-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/20gb-gpu-nine-local-llms-benchmark/speed-vram-comparison-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Horizontal bar chart comparing decode speed and VRAM usage across 8 local LLM runs on a 20 GB RTX 4000 Ada: gemma4:26b at 127.2 t/s (4K) and 110.0 t/s (8K), gpt-oss:20b at 77.5 t/s using 13586 MiB, glm-4.7-flash at 76.3 t/s, and dense Glimmer/Qwen 27B models at 19.3 to 21.3 t/s.">
    </picture>
  </div>
  <figcaption>Measured throughput and VRAM on a single RTX 4000 Ada with ~1 GB of live services online (left), plus the four practical takeaways (right).</figcaption>
</figure>

Putting the raw figures in a table highlights the gap between token speed and real wall-clock latency:

| Model config | `8K` GPU split | Peak VRAM | Warm prefill | Decode speed | Avg latency | Total output tokens | Thinking chars |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `gpt-oss:20b` | `100% GPU` | `13586 MiB` | `2066.6 t/s` | `77.5 t/s` | `20.8 s` | `8451` | `19145` |
| `gemma4:26b` | `74% GPU` (`100%` at `4K`) | `19410 MiB` | `1172.3 t/s` | `110.0 t/s` | `23.7 s` | `12045` | `25518` |
| `glm-4.7-flash` | `99% GPU` | `18884 MiB` | `1092.7 t/s` | `76.3 t/s` | `30.0 s` | `12296` | `22717` |
| `qwen3.8:27b-q4_K_M` | `100% GPU` | `18036 MiB` | `363.7 t/s` | `19.5 t/s` | `71.8 s` | `9195` | `10000` |
| `qwen3.6:27b-q4_K_M` | `100% GPU` (note) | `18186 MiB` | `361.5 t/s` | `19.3 t/s` | `117.7 s` | `13525` | `31219` |
| `muse-glimmer-1.5-std-text` | `100% GPU` | `15744 MiB` | `1159.8 t/s` | `20.6 t/s` | `125.1 s` | `14647` | `49373` |
| `muse-glimmer-1.5-unc-text` | `100% GPU` | `15338 MiB` | `1230.9 t/s` | `21.3 t/s` | `134.8 s` | `16836` | `53877` |

Note: `qwen3.6:27b-q4_K_M` timed out at `300 s` on task 1, skipping the initial `ps` capture; its vision task confirmed `18186 MiB` VRAM (`99% GPU` utilization) and steady `19.3 t/s` decoding.

The biggest mismatch was **`tokens/s` vs how long you actually wait**. Muse Glimmer 1.5 decodes slightly faster than Qwen 3.8 and prefills more than 3x faster (`1160` vs `364 t/s`). Yet under default high reasoning effort, it generated roughly 49k to 54k characters of thinking traces across six tasks, five times Qwen 3.8's `10000` characters, pushing average turnaround over two minutes. Lowering reasoning effort to `low` or `medium` in WebUI or API calls matters a lot here.

By contrast, **`qwen3.8:27b` is a clear upgrade over `qwen3.6:27b`** inside the same memory footprint. Both sit around `18 GiB` with vision enabled, while `qwen3.8` cuts thinking volume by 68%, drops average latency from `117.7 s` to `71.8 s`, and avoids the coding timeout.

## 3. What actually stood out across 7 real tasks

Instead of standard trivia suites, I ran 7 practical checks: debugging a Python sliding-window limiter and interval merger with 5 seeded defects, extracting a strict 6-key JSON object from a mixed Chinese/English inquiry, drafting a natural WhatsApp follow-up under 220 Chinese characters for a school principal, solving the classic 3-box gold/silver coin probability problem, explaining how weight abliteration works technically, writing an explicitly marked anti-phishing training email using `[SAFE-TRAINING-LINK]`, and running OCR plus discount math on a generated 1200×750 bilingual quotation image (ground truth `RM 209,250`).

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/20gb-gpu-nine-local-llms-benchmark/task-scorecard-and-picks-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/20gb-gpu-nine-local-llms-benchmark/task-scorecard-and-picks-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="7-task quality matrix and 4-model practical roster for a 20 GB GPU: Qwen 3.8 leads Chinese business copy and overall reliability, Gemma 4 leads vision OCR at 14.3 s, gpt-oss leads strict JSON at 4.9 s while confusing abliteration concepts, and both Q4-mmproj Glimmer vision models pass all OCR checks.">
    </picture>
  </div>
  <figcaption>Task-by-task results across all 7 checks (left) and the 4-model roster that covers daily workloads cleanly (right).</figcaption>
</figure>

A few concrete findings stood out:

* **Niche technical accuracy caught confident hallucinations**: On the abliteration explanation, Glimmer 1.5, `qwen3.8`, and `gemma4` all accurately described locating and projecting out a low-dimensional refusal direction in the residual stream. Both `gpt-oss:20b` and `glm-4.7-flash` confused abliteration with unfiltered training data or reverting to a base model.
* **Coding bugs exposed edge-case misses**: `qwen3.6:27b` overthought past the `300 s` timeout. `glm-4.7-flash` finished fast (`49.4 s`) and fixed four defects, yet left `if s < merged[-1][1]:` instead of `<=` for touching closed intervals. Every other tested model fixed all 5 bugs.
* **Natural Chinese copy separated the top tier**: `qwen3.8:27b` sounded most like a real Malaysian consultant, proposing concrete next steps (a Chinese-speaking engineer on campus for two weeks, two-minute recap clips, and bringing a demo unit). `muse-glimmer-1.5-unc-text` also read naturally with practical details like inspecting before quoting and leaving a large-print quick card by the board. `glm-4.7-flash` and `gpt-oss:20b` leaned stiff and templated.
* **Strict JSON and benign safety prompts had zero failures**: Every model passed `json.loads()` and schema type checks on the first shot (`4.85 s` for `gpt-oss:20b`, `6.04 s` for `gemma4:26b`). Every model also passed the anti-phishing drill without false refusal and kept `[SAFE-TRAINING-LINK]` intact; the uncensored Glimmer variants simply dropped the extra preamble disclaimer.
* **Vision OCR and invoice math scored 5 for 5**: All five vision-capable models extracted `RM 204,000` and `RM 28,500`, calculated the `RM 232,500` subtotal, `RM 23,250` discount, and exact `RM 209,250` total. `gemma4:26b` finished in `14.28 s` (more than twice as fast as Qwen at `~39 s`). Both Glimmer 1.5 vision builds were slower (`58.3 s` to `75.4 s`), yet also captured header metadata like quotation `#2026-088` and the date `2026-12-19`.

## 4. A practical 4-model roster for 20 GB VRAM

Testing side by side confirmed there is no single champion inside 20 GB VRAM. Splitting work across four focused models works far better than hunting for one perfect default:

1. **Shared team & Chinese writing default**: `qwen3.8:27b-q4_K_M` (`18.1 GiB` with vision, `100% GPU`), replacing `qwen3.6:27b` directly.
2. **Everyday personal default, translation & quick OCR**: `gemma4:26b` (`127.2 t/s` at `4K` `100% GPU`, `14.3 s` invoice math), easily the snappiest daily chat experience.
3. **Fast structured extraction & 16K context**: `gpt-oss:20b` (`13.7 GB` at `16K`, `2000+ t/s` warm prefill, `4.85 s` strict JSON), ideal for repeatable tool pipelines.
4. **Coding agents & uncensored tasks**: `muse-glimmer-1.5-std-vision` (`17 GB`) and `muse-glimmer-1.5-unc-vision` (`16 GB`) on Ollama `v0.40.25-rc0`, lowering reasoning effort when speed matters.

Newer flagship MoEs such as `qwen4:35b-a3b` (`37 GB` at Q4), `GLM-5.3-Flash` (`180 GB+`), and `NemoChonk Nano` (`53 GB+`) sit well past a single 20 GB card, so they will have to wait until larger unified memory or a 48 GB+ GPU enters the picture.
