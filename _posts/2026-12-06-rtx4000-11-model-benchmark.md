---
layout: post
date: 2026-12-06 16:00:00 +0800
project: Infra & GPU Ops
description: "Benchmarking 11 local models on a 20 GB RTX 4000 Ada for latency, 200-question RAG evaluation and Chinese documentation translation, plus how VRAM is shared with embedding, reranker and image jobs."
ref: rtx4000-11-model-benchmark
lang: en
source_repo: isolated-local-ai-gateway
source_checked: 2026-12-06
title: "Benchmarking 11 local models on a shared 20 GB RTX 4000 Ada"
tags: [Ollama, LLM, Benchmark, RAG, Linux]
image: /assets/og/rtx4000-11-model-benchmark.png
---

In [the previous workstation post]({% post_url 2026-12-05-shared-gpu-isolated-stack %}), I left `qwen3:14b` and `qwen2.5:7b` on an isolated user-level Ollama instance (`127.0.0.1:11435`) because a 4K video batch was still running. Once the GPU went idle, I benchmarked 11 models on the 20 GB RTX 4000 Ada (~19.5 GiB usable, 62 GiB RAM) with `OLLAMA_FLASH_ATTENTION=1`, `OLLAMA_KV_CACHE_TYPE=q8_0` and `OLLAMA_KEEP_ALIVE=5m`. Older baselines ran on Ollama `0.40.13`, and the newer 2026 models ran on an isolated `0.40.21` binary. The full tables are in `docs/benchmarks/rtx-4000-ada-20gb.md`.

## Idle speed: daytime and nighttime choices

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/rtx4000-11-model-benchmark/vram-throughput-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/rtx4000-11-model-benchmark/vram-throughput-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Scatter plot of VRAM footprint versus throughput for eight full-GPU models on a 20 GB RTX 4000 Ada, highlighting MiniCPM5-15B-A2.5B at 9.2 GB and 141.4 tok/s as the daytime pick and gemma4:26b at 16.9 GiB and 69.7 tok/s as the nighttime pick">
    </picture>
  </div>
  <figcaption>Full-GPU idle measurements on the shared 20 GB RTX 4000 Ada (<code>reasoning_effort="none"</code>), split by whether 4K Cycles rendering headroom remains.</figcaption>
</figure>

Each model ran a short two-sentence Chinese university policy prompt (`max_tokens=120`, `temperature=0.0`, 1 warmup and 3 measured runs) with `reasoning_effort="none"`:

| Model | Memory footprint | GPU / RAM split | Warm median | Throughput | Safe with 4K render |
| --- | --- | --- | ---: | ---: | --- |
| `MiniCPM5-15B-A2.5B` (`Q4_K_M`, MoE) | 9.2 GB VRAM | 100% GPU | 0.36 s | 141.4 tok/s | Yes (~10 GB left) |
| `glm-4.7-flash` (MoE) | 19 GB VRAM | 100% GPU | 0.50 s | 90.2 tok/s | Solo only |
| `gemma4:26b` (MoE, multimodal) | ~16.9 GiB VRAM | 100% GPU | 0.90 s | 69.7 tok/s | Solo only |
| `qwen3.5:9b` (multimodal) | 5.5 GB VRAM | 100% GPU | 1.07 s | 52.3 tok/s | Yes (~14 GB left) |
| `qwen4:35b-a3b` (official MoE+PLE) | 32 GB total | 56% GPU / 44% RAM | 1.68 s | 46.5 tok/s | Solo only |
| `bonsai-2:27b` (ternary) | 8.0 GB VRAM | 100% GPU | 1.43 s | 35.6 tok/s | Yes (~11 GB left) |
| `qwen3:14b` (legacy) | 9.3 GB VRAM | 100% GPU | 1.57 s | 35.1 tok/s | Yes (~10 GB left) |
| `qwen3.8:27b` (dense) | ~15.8 GiB VRAM | 100% GPU | 1.80 s | 29.4 tok/s | Solo only |

Three other models finished the sweep: `qwen2.5:7b` (4.6 GB VRAM, 0.70 s, 68.2 tok/s), `Qwen4-35B-A3B-Uncensored` (32 GB total, 2.24 s, 53.5 tok/s) and `inkling-2-mini` (16 to 19 GB VRAM, 2.55 s, 62.8 tok/s). `inkling-2-mini` turned out unusable on Ollama `0.40.21` because `reasoning_effort="none"` returned an empty `content` string.

Two clear roles came out of this. `MiniCPM5-15B-A2.5B` is the daytime model: at 9.2 GB VRAM and 141.4 tok/s, it leaves ~10 GB free for 4K Cycles renders. `gemma4:26b` is the nighttime model when the card is free, using ~16.9 GiB VRAM at 69.7 tok/s.

## Short prompts hide hybrid GPU+RAM prefill lag

Next I ran a 200-question sample (180 answerable, 20 out-of-domain) from the 1,208-question bilingual university Q&A set, using strict quote-only verification and a 4-second webhook target (`WXBOT_LLM_TIMEOUT=8`). Each RAG prompt carries roughly 1,500 tokens of context.

In Round 1 (71% retrieval base), `qwen4:35b-a3b` looked fine on the short benchmark at 46.5 tok/s (53.5 tok/s for the uncensored build), but splitting its MoE+PLE layers across 56% GPU and 44% host RAM made long-context prefill slow on CPU memory bandwidth. Both `qwen4:35b-a3b` variants hit 3.0 to 3.1 s P50 latency and a 22% timeout rate, scoring only 38% (69/180) and 43% (78/180) on correct links. Dense `qwen3.8:27b` was even slower at 34% timeouts. Full-GPU `gemma4:26b` stayed at 1.8 s P50, 2% timeouts and 52% (93/180).

In Round 2 on the same codebase (67% retrieval base), I ran paired McNemar tests over the 180 answerable questions:

- `gemma4:26b` scored 53% correct links (96/180), 75% out-of-domain abstain (15/20), 0% uncited drops, 6% unsupported quotes, 1% timeout and P50/P95 of 1.4 s / 3.0 s (0% over 4 s).
- `MiniCPM5-15B-A2.5B` scored 52% (93/180), 60% abstain (12/20), 12% unsupported quotes, 2% timeout and P50/P95 of 1.5 s / 3.3 s (2% over 4 s).
- `glm-4.7-flash` dropped to 47% (84/180) with 9% timeouts, and `bonsai-2:27b` hit 39% (70/180) with 32% timeouts.

On paired McNemar (`N=180`), `gemma4:26b` beat `glm-4.7-flash` by 16 wins to 4 losses (`chi2 = 6.05`, `p = 0.0139`). Against `MiniCPM5-15B-A2.5B`, the link gap was 9 wins to 6 losses (`p = 0.61`), while `gemma4:26b` led abstain 3 to 0 (75% vs 60%) and halved unsupported quotes (6% vs 12%). `MiniCPM5-15B-A2.5B` also beat `glm-4.7-flash` 14 to 5 (`chi2 = 3.37`, `p = 0.0665`) at half the VRAM (9.2 GB vs 19 GB).

## Thinking toggle and translation checks

On Ollama `0.40+`, passing `/no_think` in the prompt did not disable thinking through `/v1/chat/completions`. On `qwen3:14b`, `/no_think` took 3.42 s warm median versus 3.43 s with default thinking, while `"reasoning_effort": "none"` dropped it to 1.57 s at the same 35.1 tok/s.

I also tested all 11 models on an 8-paragraph official-page translation task with glossary protection. Programmatic `facts_kept` checks caught `qwen2.5:7b` hallucinating 13 unit codes in paragraph 8 (7/8 pass) and `inkling-2-mini` returning empty output (0/8), but missed subtle errors. `qwen3.8:27b` passed 8/8 programmatically in 12.6 s yet flipped `off campus` into `on campus` in paragraph 4 and leaked `firsthand` in paragraph 5. Only `glm-4.7-flash` (4.5 s) and `gemma4:26b` (5.0 s) had zero English leakage, while `MiniCPM5-15B-A2.5B` finished fastest in 2.7 s with the most natural paragraph 4.

## Keeping VRAM at 0 GB when idle

The same 20 GB card also serves a FastAPI microservice (`services/rag_gpu_server.py` on `127.0.0.1:11436`) for `BAAI/bge-m3` embeddings and `BAAI/bge-reranker-v2-m3` reranking, plus occasional ComfyUI Flux jobs. Three rules keep them from fighting over memory:

1. `rag_gpu_server.py` loads both models lazily in fp16 on CUDA, checks idle time every 30 seconds, and frees them with `gc.collect()` and `torch.cuda.empty_cache()` after `RAG_IDLE_UNLOAD_SECONDS` (default 300 s). It also exposes `POST /unload` for immediate cleanup.
2. Ollama keeps `OLLAMA_KEEP_ALIVE=5m` and `OLLAMA_MAX_LOADED_MODELS=1`, so an idle LLM drops back to 0 GB.
3. ComfyUI jobs call `POST /free` with `{"unload_models": true, "free_memory": true}` inside a `finally` block so Flux does not stay pinned at ~16 GiB after finishing.

Even with idle cleanup, a 4K diffusion batch saturates the card (driving `qwen2.5:7b` to 34.2 s at 11.4 tok/s over the tunnel), so live webhook traffic still needs an explicit timeout and fallback rather than trusting the workstation alone.
