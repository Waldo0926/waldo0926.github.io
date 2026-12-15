---
layout: post
date: 2026-12-15 21:45:00 +0800
project: Q&A bot
description: "How a chunking ablation ruled out a false regression, deterministic guards lifted WeChat RAG abstention from 62% to 87% with zero false positives, HF_HUB_OFFLINE=1 fixed a silent CPU INT8 reranker fallback losing 56 hits, and why the 62% single-URL metric stays unpadded."
ref: rag-eval-abstention-and-reranker-fallback-trap
lang: en
preview: rag-eval-abstention-and-reranker
title: "Lifting RAG Abstention from 62% to 87% and Catching a Silent Reranker Fallback Trap"
tags: [RAG, Eval, WeChat Bot, Reranker, Guardrails]
image: /assets/og/rag-eval-abstention-and-reranker-fallback-trap.png
---

When a live RAG score drops on a new knowledge snapshot, the tempting reaction is to tune chunk sizes or prompt wording immediately. This week on my Monash student WeChat Q&A bot (`wechat-bot`), a 1,208-question benchmark initially appeared to drop from 908 to 885 Retrieval@5 hits after updating the knowledge base. Checking why saved us from shipping the wrong change, led to a real quote-verification fix, lifted unanswerable abstention from 62% to 87%, and exposed a hidden GPU VRAM race that silently degraded our reranker.

## 1. Controlled chunking ablation before touching the splitter

First, I ran a controlled Retrieval@5 ablation on the exact same Dec 15 knowledge snapshot (`12,841` chunks) using `BAAI/bge-m3` and `bge-reranker-v2-m3` across the 1,081 answerable questions:

- **Current `split_guide` (`S0`, 12,841 chunks)**: `885/1081` (81.9%), with `577/751` on `hub_guide` pages;
- **Legacy `split_text` (`S1`, 12,092 chunks)**: `882/1081` (81.6%), with `573/751` on `hub_guide`;
- **Coarser `v2_split_guide` (`S2`, merged to 10,229 chunks)**: `875/1081` (80.9%), with `568/751` on `hub_guide`.

Keeping `split_guide` intact beat both the old splitter and merging chunks larger. The drop relative to Dec 7 (`908/1081`) came from an upstream full re-translation of 2,893 `hub_guide` pages on Dec 13 (Chinese text shrank from 4.79M to 4.51M characters and changed key terms) while the benchmark questions still reflected Dec 6 phrasing, alongside manual Q&As being trimmed from 115 to 105.

The inspection also uncovered one real bug in `wxbot/rag.py`: `_list_block()` marked any chunk ending in a colon-introduced list as truncated whenever `len(body) > CHUNK_CHARS - 100` (400 chars), even though `split_guide` intentionally keeps colon-lists under 700 chars intact inside one chunk. Across the Dec 15 corpus, 481 complete list blocks were vulnerable. Adding `Hit.next_text` (`part + 1` of the same document) in `wxbot/retrieve.py` and checking `_list_continues()` in `wxbot/rag.py` dropped runtime `list item:` rejections by 43% (from 46 in `r8-main-20261215` to 26 in `r9-20261215`).

Regenerating a fresh benchmark (`questions-big-20261215.jsonl`: 1,177 questions, 53 hand-written plus 1,124 generated, 1,047 answerable and 130 unanswerable) on our local 20 GB RTX 4000 Ada workstation with `gemma4:26b` gave a clean new baseline (`r9-20261215`): Retrieval@5 **80% (836/1047)**, judge accuracy **83% (864/1047)**, and abstention **62% (81/130)**. Leaving 38% of unanswerable questions answered was still too weak.

## 2. Deterministic guards lift abstention from 62% to 87%

Auditing all 49 false-answered unanswerable questions in `r9` showed they clustered into four clear buckets: attendance or assignment proxies, pure other-university questions, personal account status lookups ("check my student ID / exam score / dormitory application"), and staff gossip ("who teaches ACC1001 next semester and are they strict"). Guessing at those via reranker score thresholds hurts real student questions; blocking them deterministically before fallback works cleanly.

In PR #147 (`feat/abstain-guards-and-rag-routing`), I made three targeted updates and verified zero false rejections against all 1,047 answerable benchmark questions:

1. **Pre-KB out-of-scope guards (`triage.py`, `brain.py`)**: expanded `_CHEAT` to catch attendance proxies (protected by `_CHEAT_POLICY` so policy questions like "does paying someone to write count as misconduct" still pass), and added `out_of_scope()` (`other_uni`, `proxy`, `personal`, `staff_gossip`) right before generic Q&A/RAG fallback while preserving Monash transfer questions (`"transfer from Taylor's to Monash"`).
2. **Card bypass expansion (`BEYOND_OVERVIEW`, `BEYOND_KEY_DATES`)**: added trigger phrases (unit drop/change, grades, duration, instructor, briefing) so specific questions skip broad overview cards and reach RAG directly (+9 judge improvements vs 1 regression).
3. **Explicit RAG prompt rules (`wxbot/rag.py`)**: instructed `SYSTEM` and `SYSTEM_IDS` to output `"这个我不确定"` for personal live status, other universities, proxy work, subjective preferences, and unannounced future changes.

## 3. The silent reranker fallback trap (-56 Retrieval@5 hits)

My first full rerun (`r10-abstain-opt`) also bumped `WXBOT_RERANK_MIN` from `0.02` to `0.05`. Abstention jumped to 88% (115/130), yet Retrieval@5 unexpectedly fell from 80% to 74% (772/1047) and judge accuracy fell from 83% to 79% (824/1047).

Digging into the logs and running an isolated probe revealed two separate causes. First, `0.05` dropped 11 valid answerable queries (such as `"can parents see their child's grades"`, which scored `0.020`), so I reverted `WXBOT_RERANK_MIN` back to `0.02`. Second, a much bigger culprit was hiding in the GPU reranker service tunneled back to our production VPS.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/rag-eval-abstention-and-reranker-fallback-trap/reranker-vram-trap-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/rag-eval-abstention-and-reranker-fallback-trap/reranker-vram-trap-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Failure path A vs fixed path B diagram: missing HF_HUB_OFFLINE=1 caused 5 HuggingFace 429 retries (~25s), letting Ollama claim 18.22 GiB VRAM so the reranker OOMed with 309 MiB free and silently fell back to CPU onnx-int8 at 256 tokens (-56 Retrieval@5 hits); adding HF_HUB_OFFLINE=1 restored ~1s CUDA FP16 loading at 512 tokens">
    </picture>
  </div>
  <figcaption>How missing <code>HF_HUB_OFFLINE=1</code> turned a VRAM timing race into a silent CPU INT8 fallback, and how offline cache loading fixed both the eval and the production VPS tunnel.</figcaption>
</figure>

Because the reranker service (`bge-reranker-v2-m3`) did not set `HF_HUB_OFFLINE=1`, its background GPU loader checked HuggingFace online metadata on cold start and hit five consecutive HTTP 429 rate-limit retries (~25 seconds). During that wait, Ollama loaded `gemma4:26b` (18.22 GiB on the 20 GB card), leaving only 309 MiB free, far below the 2,800 MiB load guard. The reranker hit CUDA OOM and silently fell back to its 256-token CPU `onnx-int8` engine, while a subsequent GPU warmup thread stalled inside an online HF call holding its mutex `_lock`.

Testing the 86 lost queries directly proved the impact: even at threshold `0.02` with zero timeouts, CPU `onnx-int8` only recovered `9/86` lost hits (net `-56` Retrieval@5 vs `r9`), whereas CUDA FP16 (`512` tokens) recovered `70/86` immediately.

To keep from disrupting the production VPS tunnel while finishing the benchmark, I spun up a temporary offline CUDA FP16 instance on an isolated loopback port (`HF_HUB_OFFLINE=1`, pre-warmed before Ollama loaded) and reran `r10-abstain-opt`:

- **Abstention (`130` unanswerable)**: **87% (113/130, 95% CI 80% to 92%)**, up +25 percentage points (+32 questions) with non-overlapping confidence intervals vs `r9` (62%, 54% to 70%);
- **Judge correctness (`1,047` answerable)**: **83% (874/1047, 95% CI 81% to 86%)**, +10 net correct answers (`+23 / -13`, 0 `out_of_scope` false positives);
- **Retrieval@5**: **80% (835/1047)**, with 0 reranker failures or timeouts;
- **Latency**: P50 `1.6s`, P95 `3.0s`, only `4/1177` exceeding the 4 s WeChat budget.

After PR #147 merged and deployed cleanly to the VPS, I added `Environment=HF_HUB_OFFLINE=1` to the shared GPU reranker systemd unit and restarted it: CUDA FP16 now loads offline in ~1 second and serves both local runs and the production tunnel with `"backend": "torch-fp16"`.

## 4. Why the 62% single-URL link metric stays untouched

On paper, one metric still looks modest: `link_in_reply` sits at **62% (654/1047)** even though Retrieval@5 is 80% and judge correctness is 83%. Before deciding whether to touch the test set, I broke down all 393 answerable questions where `link_in_reply` returned `False`.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/rag-eval-abstention-and-reranker-fallback-trap/eval-comparison-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/rag-eval-abstention-and-reranker-fallback-trap/eval-comparison-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Two-panel chart: left compares r9 baseline, broken r10 CPU INT8, and final r10 CUDA FP16 across abstention (62% to 87%), judge correctness (83%, 874/1047), and Retrieval@5 (80%, 835/1047); right breaks down 393 unmatched-link answers showing at least 244 are already judged correct with Malaysia-campus official links">
    </picture>
  </div>
  <figcaption>Left: three-run comparison on <code>questions-big-20261215.jsonl</code>. Right: at least 244 of the 393 unmatched-link replies were already judged correct with equivalent Malaysia-campus links.</figcaption>
</figure>

At least **244 of those 393 replies** (`178` full `rag`, `46` trimmed-quote `rag`, `15` curated `qa`, `5` `hub` cards) were already marked correct by the judge. They missed `link_in_reply` purely because `evaluate.py` checks exact URL equality against the single `expected_urls` page used to generate the question, whereas the bot often selects a more Malaysia-specific or direct form link:

- **`g0002` (Student Pass attendance requirement)**: the question was generated from a WeChat article URL, while the bot quoted the official Monash Malaysia `student-pass2` page plus its Monash Hub Chinese mirror.
- **`q32` and `g0254` (academic transcripts and intermission)**: the question carried the Australian main-site URL, while the bot returned the Malaysia SORS online form and Malaysia intermission page.
- **`q43` (late fee consequences on results)**: the question pointed to the general results page, while the bot returned the specific Malaysia finance encumbrance page.

Editing `expected_urls` by hand just to push `62%` above `80%` would not improve a single real student reply, and would make the benchmark look artificially tuned. Keeping the strict single-URL number alongside the 83% semantic accuracy and explaining the gap gives an honest picture of both retrieval and answer quality.

## 5. Evaluation limitations and a blind held-out check

Two methodological limits apply to the headline numbers above:

1. **Same-model judge optimism (~4 points)**: `gemma4:26b` both answers and judges the 1,047 answerable questions. On the earlier 1,208-question `r7` run, re-scoring with an independent `deepseek-flash` judge moved accuracy from 83% to 79% (in the 60-question four-judge calibration from `r5`, agreement against `gemma4:26b` and `deepseek-flash` ranged from 86.7% to 94.9%). Same-model scoring stays valid for tracking relative deltas across runs under identical prompts, though absolute accuracy sits closer to 79%. Note that abstention does not use the judge at all, since any `reply is None` output counts directly as abstained.
2. **Dev-set overfitting risk on `62% -> 87%`**: the deterministic `out_of_scope()` patterns in PR #147 were designed after reading the 49 missed questions inside `r9`'s 130 unanswerable set, so re-testing on those same 130 questions measures dev-set fit alongside general behavior.

To test true generalization with zero code changes, I used a separate model (`qwen3.5:9b`) to generate **120 brand-new unanswerable questions** across the six `evalgen.py` themes (20 per theme), filtered against all 130 dev unanswerable questions so maximum character-bigram overlap stayed at `0.556`, and evaluated pre-PR #147 vs post-PR #147 blindly under the same CUDA FP16 reranker:

- **Before PR #147 (`r9-heldout-blind`)**: **77.5% (93/120, 95% CI 69% to 84%)**;
- **After PR #147 (`r10-heldout-blind`)**: **81.7% (98/120, 95% CI 74% to 88%)** (`+6` new refusals across `staff_gossip`, `proxy`, and `rag unsure`, `1` flip back, `0` reranker failures).

Per-theme breakdown on unseen phrasings confirmed the pattern: subjective gossip (`80% -> 90%`) and proxy requests (`75% -> 85%`) generalized smoothly, while personal-status lookups moved only from `60%` to `65%` because mixed Chinese-English wording (`"系统里能不能看到我的 GPA 最新分数？"`, `"能不能查我上次 exam 的原始分数"`) bypassed Chinese prefix regexes trained on dev phrasings. Separating the 130-question dev improvement (`62% -> 87%`) from the 120-question blind check (`77.5% -> 81.7%`) keeps the true generalization headroom clear for the next iteration.

