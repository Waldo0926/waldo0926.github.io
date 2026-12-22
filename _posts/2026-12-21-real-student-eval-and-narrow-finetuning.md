---
layout: post
date: 2026-12-21 08:00:00 +0800
project: Q&A bot
description: "Re-evaluating my Monash student WeChat Q&A bot on 127 real student questions: a 21 to 39 point gap from synthetic benchmarks, an IDF dilution reversal from broad synonyms, a zero-shot 4B reranker latency trap, and real trade-offs from a 0.56B LoRA reranker (Hit@5 60.6%) and Qwen3.5-9B narrow fine-tuning."
ref: real-student-eval-and-narrow-finetuning
lang: en
preview: real-student-eval-and-narrow-finetuning
title: "Re-evaluating My Q&A Bot on Real Student Questions: Two Narrow Fine-Tunes and Four Traps"
tags: [RAG, Eval, Fine-Tuning, Reranker, QLoRA]
image: /assets/og/real-student-eval-and-narrow-finetuning.png
---

> **Privacy note**: All real student queries used in this evaluation stay strictly inside a git-ignored directory and are never committed to any repository. This post reports only aggregate metrics and engineering lessons, with zero raw student text or personal identifiers.

> **Correction (22 Dec 2026)**: The first version of this post blamed two stale score cutoffs for the flat end-to-end accuracy after the reranker fine-tune. A reader question sent me back to the per-question logs, and they don't support that for the 0.02 cutoff. Sections 2 and 5 and the reranker figure are updated.

In my previous post on [lifting RAG abstention from 62% to 87%]({% post_url 2026-12-15-rag-eval-abstention-and-reranker-fallback-trap %}), every score came from a 1,177-question synthetic benchmark generated from the knowledge base: 80% Retrieval@5, 83% judge accuracy, and 87% abstention. Synthetic questions are great for fast regression checks, yet they leave one nagging question open: how much do they flatter real student conversations?

Before the 90-day log purge caught up with late-September records, I exported 460 distinct real student queries (the current `screen_miss` filter removed 35 small-talk and statement rows as noise), sampled 150 randomly, and labeled every row strictly against official Monash pages and course APIs. That yielded **71 answerable questions, 56 that should abstain or escalate to a human** (7 of which are WeChat group-join admin requests), and 23 non-questions: a **127-question real test set**.

Running my live bot on those 127 real queries exposed a steep gap, and two follow-up tuning tracks turned up four counter-intuitive traps.

## 1. A 21 to 39 point synthetic gap, and broad synonyms backfiring

Comparing my unmodified baseline `real-gemma4-26b` (`gemma4:26b` answering and judging, `BAAI/bge-m3` retrieval, `bge-reranker-v2-m3` reranking, 0% timeouts, 1.36s P50) against the 1,177-question synthetic `r10-abstain-opt` run made the gap impossible to ignore:

- **Retrieval Hit@5**: dropped from **80% (835/1047)** to **53.5% (38/71)** (-26.5 points);
- **Correct (all 71 answerable)**: dropped from **83% (874/1047)** to **62.0% (44/71, 95% CI 50% to 72%)** (-21 points);
- **Abstain (all 56 unanswerable)**: dropped from **87% (113/130)** to **48.2% (27/56, 95% CI 36% to 61%)** (-38.8 points; **55.1%, 27/49** when excluding the 7 WeChat group-join requests).

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/real-student-eval-and-narrow-finetuning/synthetic-vs-real-gap-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/real-student-eval-and-narrow-finetuning/synthetic-vs-real-gap-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Synthetic 1,177-question benchmark vs 127 real student questions across Retrieval Hit@5, normalized Correct/71, and Abstain/56, showing PR #161 dropping Hit@5 to 46.5% and PR #162 recovering to 53.5% while raising non-group abstention to 67.3%">
    </picture>
  </div>
  <figcaption>Left: synthetic benchmark vs three real-set iterations. Right: v3 broken down by historical era and the two main reversals.</figcaption>
</figure>

Two things drove the drop. Real student messages omit subjects, chain multiple sub-questions together, or send bare follow-ups without naming the course or portal, whereas synthetic questions usually contain full nouns. And 11 of the 71 answerable questions pointed to information living in course APIs or external pages rather than the chunk table (60/71 URLs were indexed).

In PR #161, I instinctively added 11 broad bilingual synonym groups alongside longer follow-up detection and language-class date warnings. Re-running (`real-gemma4-26b-v2`) immediately contradicted my intuition: **Retrieval Hit@5 fell from 53.5% (38/71) to 46.5% (33/71, paired +2/-7)**. Grouping too many loose words into broad buckets diluted lexical IDF weights and pushed exact official guides out of the top 5.

In PR #162, I reverted all 11 broad synonym groups, kept contextless follow-up matching up to 36 chars, flagged MEB/orientation `key_dates` cards as guesses, and fixed a live `IndexError` crash in `wxbot/rag.py` (`_list_block()` calling `_list_continues()` with `items[-1]` on a zero-item colon-ending chunk, triggered independently by both `gemma4:12b` and `qwen3.5:9b`).

On the rerun (`real-gemma4-26b-v3`), Hit@5 bounced right back **+5/-0 (exact McNemar `p=0.0625`)** to 53.5% (38/71), and abstention improved **+7/-1 (`p=0.0703`)** from 48.2% to **58.9% (33/56)**, or **67.3% (33/49)** excluding group-join requests. Judged accuracy went the other way, from 44/71 on the baseline to 41/71 (+1/-4, `p=0.375`), which isn't significant but isn't a gain either. Across historical eras, queries logged before RAG existed (pre-Oct 24) still only hit 30.0% abstention, whereas the Rules+RAG era (Oct 24 to Nov 27) reached **68.3% (28/41)**.

## 2. A 0.56B LoRA reranker beat zero-shot 4B at 10x speed and 1/8th VRAM

Even on `v3`, 18 of 30 missed answerable questions (60%) lacked a relevant passage in the top 5. Yet checking the candidate pool showed `bge-m3` **Recall@50 already reached 53/71 (74.6%, or 88.3% of the 60 indexed URLs)**. The bottleneck sat in the 0.56B reranker (`BAAI/bge-reranker-v2-m3`) picking 5 passages out of 50.

My first thought was swapping in a much bigger zero-shot reranker, `Qwen/Qwen3-Reranker-4B`. On the 71 real answerable top-50 pools on my 20 GB RTX 4000 Ada, it hit **12.5 GB peak VRAM** and **3.33s mean / 4.17s P95 latency** (blowing past the 4-second WeChat passive-reply budget) while scoring just **38/71 (53.5%)**, tying the 0.56B BGE baseline (+4/-4). Even trimming to top-20 only nudged it to 40/71 (56.3%).

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/real-student-eval-and-narrow-finetuning/reranker-ablation-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/real-student-eval-and-narrow-finetuning/reranker-ablation-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Reranker ablation on 71 real answerable top-50 pools comparing no-rerank RRF@5 (45.1%), base 0.56B BGE (54.9%), zero-shot Qwen3-4B (53.5% at 12.5 GB and 3.33s), full FT BGE (56.3%), and LoRA r=16 BGE (60.6%, Hit@1 19 to 25, MRR@5 0.3641 to 0.4371) plus the median top score on answerable questions dropping to 0.166">
    </picture>
  </div>
  <figcaption>Left: Hit@5 across the 71 real answerable pools. Right: blind ranking gains and the score shift after BCE fine-tuning.</figcaption>
</figure>

So I fine-tuned the 0.56B `bge-reranker-v2-m3` on hard negatives instead:

- Took `questions-big.jsonl` (1,208 synthetic items), dropped the 3 questions with character-bigram Jaccard ≥ 0.40 against the real set (max kept `0.387`);
- Mined hard negatives that fooled the live `11436` reranker into **11,707 training pairs and 1,311 validation pairs** (including all-negative pairs for unanswerable questions);
- Compared full fine-tuning (`pos_weight=3.0`) against a gentler LoRA `r=16` run (`pos_weight=1.5`), evaluating strictly over stdin on the GPU box so **zero raw student text ever touched the GPU disk**.

The **LoRA `r=16` checkpoint (`ft-lora-r16-ep2`) lifted Hit@1 from 19/71 to 25/71, Hit@5 from 39/71 (54.9%) to 43/71 (60.6%, +8/-4 paired), and MRR@5 from 0.3641 to 0.4371**. It outperformed the zero-shot 4B reranker at **336ms mean latency (10x faster)** and **1.58 GB peak VRAM (8x smaller)**.

Then the third trap showed up end to end: all three generators moved to **59.2% (42/71) Retrieval@5** (and the newest post-Nov-28 era went from **56% to 83%, 15/18**), yet judged accuracy stayed flat or dipped (`gemma4:26b` 41/71 to 40/71, +5/-6, `p=1.0`; `gemma4:12b` 48/71 to 44/71, +2/-6, `p=0.289`). Neither change is significant with 71 questions, and neither is the offline Hit@5 gain (`p=0.388`).

The score scale had moved as well. The median top score per answerable question went from **`0.773` to `0.166`**, and 3 of those questions fell below the hardcoded `RERANK_MIN=0.02` floor. I first took that as the reason accuracy didn't follow. The per-question logs say otherwise: end to end, the floor added 2 empty retrievals, and the bot had already failed both questions with the old reranker, so it cost no correct answers.

The hardcoded `0.50` check in `curated_wins` is still an open question, because my eval logs don't record when it fires. Both cutoffs were set for the old model and need resetting before this reranker goes live, but I can't claim they are what held accuracy back.

## 3. Eight configurations and Qwen3.5-9B narrow fine-tuning

Rather than trying to bake mutable university policies into model weights, I narrowed generator fine-tuning to one skill: **pick clean `[passage.sentence]` IDs that survive `quotegate`, and say `"这个我不确定"` when the retrieved passages do not answer the question**.

Why `Qwen/Qwen3.5-9B` instead of a 27B model? Checking Hugging Face showed no open 8B or 9B release for Qwen 3.6 to 3.8, and `qwen3.8:27b-q4_K_M` **timed out on 41.7% of RAG calls (35/84)** under the 3.5s budget (4.87s P95, 11% over 4s), leaving only **45.1% (32/71)** normalized accuracy. (One metric trap worth noting: `eval-judge` leaves unanswered answerable items blank and prints 70% over the 46 answered rows, masking timeouts unless normalized over all 71.)

Using `gemma4:26b` filtered strictly through production `wxbot.rag.quotes()` (max Jaccard `0.387` against the real set), I built `466` training and `51` validation examples: 70% zero-cut clean `[p.s]` selections and 30% hard abstentions (unanswerable synthetic items, near-miss pools with expected URLs stripped, and 52 freshly written generic abstention prompts). Training 4-bit NF4 QLoRA on the 20 GB card took 70 minutes (best `eval_loss=0.1247` at epoch 2), then merged and quantized to a `5.3 GiB` `Q4_K_M` Ollama model (`qwen3.5-9b-wxbot`).

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/real-student-eval-and-narrow-finetuning/model-and-ft-ablation-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/real-student-eval-and-narrow-finetuning/model-and-ft-ablation-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="End-to-end 127-question comparison of 8 configurations: gemma4:12b base leads at 67.6% Correct/71, qwen3.8:27b times out on 41.7%, and qwen3.5-9b-wxbot cuts quotegate deletions from 23/88 to 5/88 while lifting abstention to 76.8% (81.6% non-group, p=0.0002) at the cost of over-refusal (Correct/71 down to 45.1%)">
    </picture>
  </div>
  <figcaption>End-to-end comparison across 8 configurations on the 127 real student questions (unified <code>gemma4:26b</code> judge, unanswered answerable rows counted as 0).</figcaption>
</figure>

After running all 8 configurations end to end (using a hash-only loopback replay server on `127.0.0.1:11439` for the 3 FT-rerank runs with **399 calls, 19,467 document lookups, and 0 misses**), three findings stood out:

1. **`qwen3.5-9b-wxbot` eliminated most quote noise and weak abstention**: against base `qwen3.5:9b`, `quotegate` cuts plunged from **23/88 to 5/88 (down 78%; 4/86 with the LoRA reranker)** with zero `uncited` or `unsupported` replies; abstention jumped from **48.2% (27/56) to 76.8% (43/56, +16/-0, `p < 0.0001`)** and **81.6% (40/49, +13/-0, `p=0.0002`)** excluding group-join requests; non-group RAG false answers dropped from **17 down to 2** (7 of the remaining 9 came from pre-RAG `qa`/`hub` rules); P50 fell to **1.19s (0/127 over 4s)**.
2. **A 30% abstention mix pushed the model into over-refusal**: `unsure` rose from 31% to 68%, dropping `Correct/71` from **62.0% (44/71) to 45.1% (32/71, +2/-14, `p=0.0042`)**, even as **answered precision edged up (74.6% to 76.2%)**. That makes it great for a strict escalate-to-human profile, though too timid for default recall without trimming the abstention ratio.
3. **The 8 GB `gemma4:12b` base topped overall accuracy at 67.6% (48/71)** (`78.7%` answered precision), though its high `cut` rate (30/88) and 7 missed contextless follow-ups make it a prime candidate for a gentler second-round fine-tune.

## 4. The fourth trap: silent `systemd-run` env override

During the first isolated FT-rerank pass, I passed `-p Environment=WXBOT_RERANK_URL=http://127.0.0.1:11439/v1/rerank` to `systemd-run`. Checking the replay server's `/health` endpoint afterward showed **`calls: 0`**. In `systemd`, a later `-p EnvironmentFile=/opt/wechat-bot/.env` silently overwrites an earlier `-p Environment=` assignment for the same key, so all three runs had quietly hit the live `11436` reranker instead.

Adding an explicit override env file as the **last** `-p EnvironmentFile=` argument plus hard assertions (`calls >= 80/160/240` and `misses == 0`) caught and prevented publishing bogus ablation numbers.

## 5. What comes next

This round didn't produce a single magic bump across every column, yet it cleanly separated every bottleneck:

1. **Reset the score cutoffs for `ft-lora-r16`** on held-out data, either with Platt scaling (a slope plus a bias) or by re-picking `RERANK_MIN` and the `0.50` check directly. Temperature scaling alone won't do it, because dividing a logit by a positive number never moves a score across `0.50`. I'll also log each time the `0.50` check fires, then rerun end to end.
2. **Dial hard abstentions down to 10 to 15%** (or run DPO on top of `qwen3.5-9b-wxbot`, and test the same gentle mix on `gemma4:12b`) to keep `cut=5%` and strong non-group abstention without sacrificing recall.
3. **Audit pre-RAG rule false positives**, since 7 of the 9 remaining non-group false answers under `qwen3.5-9b-wxbot` happened inside `qa`/`hub` routing before RAG ever ran.
