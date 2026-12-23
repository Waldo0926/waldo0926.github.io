---
layout: post
date: 2026-12-21 08:00:00 +0800
project: Q&A bot
description: "Re-evaluating my Monash student WeChat Q&A bot on 127 real student questions: a 17 to 42 point gap from synthetic benchmarks, a CPU fallback that skewed my first results, a zero-shot 4B reranker latency trap, and real trade-offs from a 0.56B LoRA reranker (Hit@5 60.6%) and Qwen3.5-9B narrow fine-tuning."
ref: real-student-eval-and-narrow-finetuning
lang: en
preview: real-student-eval-and-narrow-finetuning
title: "Re-evaluating My Q&A Bot on Real Student Questions: Two Narrow Fine-Tunes and Four Traps"
tags: [RAG, Eval, Fine-Tuning, Reranker, QLoRA]
image: /assets/og/real-student-eval-and-narrow-finetuning.png
---

> **Privacy note**: All real student queries used in this evaluation stay strictly inside a git-ignored directory and are never committed to any repository. This post reports only aggregate metrics and engineering lessons, with no raw student text or personal identifiers.

> **Correction (22 Dec 2026)**: The first version of this post blamed two stale score cutoffs for the flat end-to-end accuracy after the reranker fine-tune. A reader question sent me back to the per-question logs, and they don't support that for the 0.02 cutoff. Sections 2 and 5 and the reranker figure are updated.

> **Correction (24 Dec 2026)**: Several of my 20 Dec runs were partly or fully scored by the reranker's int8 CPU fallback, because the GPU model hadn't loaded yet. I reran the affected ones with GPU scores. Baseline accuracy goes up from 62.0% to 66.2%, the damage I blamed on synonyms mostly disappears, and the reranker comparison for `gemma4:26b` changes from 41 vs 40 to 47 vs 43. Sections 1, 2, 3 and 5 and all three figures use the new numbers.

In my previous post on [lifting RAG abstention from 62% to 87%]({% post_url 2026-12-15-rag-eval-abstention-and-reranker-fallback-trap %}), every score came from a 1,177-question synthetic benchmark generated from the knowledge base: 80% Retrieval@5, 83% judge accuracy, and 87% abstention. Synthetic questions are handy for quick regression checks, but I didn't know how much they overstated the bot's performance with real students.

Before the 90-day log purge caught up with late-September records, I exported 460 distinct real student queries (the current `screen_miss` filter removed 35 small-talk and statement rows as noise), sampled 150 randomly, and labeled every row strictly against official Monash pages and course APIs. That yielded **71 answerable questions, 56 that should abstain or escalate to a human** (7 of which are WeChat group-join admin requests), and 23 non-questions: a **127-question real test set**.

The live bot did much worse on those 127 questions, and I ran into four traps while trying to improve it.

## 1. A 17 to 42 point synthetic gap, and a CPU fallback that skewed my runs

Here is my unmodified baseline (`gemma4:26b` answering and judging, `BAAI/bge-m3` retrieval, `bge-reranker-v2-m3` reranking, 1.54s P50) against the 1,177-question synthetic `r10-abstain-opt` run:

- **Retrieval Hit@5**: dropped from **80% (835/1047)** to **54.9% (39/71)** (-25.1 points);
- **Correct (all 71 answerable)**: dropped from **83% (874/1047)** to **66.2% (47/71, 95% CI 55% to 76%)** (-16.8 points);
- **Abstain (all 56 unanswerable)**: dropped from **87% (113/130)** to **44.6% (25/56, 95% CI 32% to 58%)** (-42.4 points; **51.0%, 25/49** when excluding the 7 WeChat group-join requests).

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/real-student-eval-and-narrow-finetuning/synthetic-vs-real-gap-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/real-student-eval-and-narrow-finetuning/synthetic-vs-real-gap-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Synthetic 1,177-question benchmark vs 127 real student questions across Retrieval Hit@5, normalized Correct/71, and Abstain/56, showing Hit@5 at 54.9%, 52.1% and 54.9% across the three versions and non-group abstention rising to 65.3%">
    </picture>
  </div>
  <figcaption>Left: synthetic benchmark vs three real-set iterations. Right: v3 broken down by historical era, plus what the rerun changed.</figcaption>
</figure>

Two things drove the drop. Real student messages omit subjects, chain multiple sub-questions together, or send bare follow-ups without naming the course or portal, whereas synthetic questions usually contain full nouns. And 11 of the 71 answerable questions pointed to information living in course APIs or external pages rather than the chunk table (60/71 URLs were indexed).

In PR #161, I added 11 broad bilingual synonym groups alongside longer follow-up detection and language-class date warnings. My first rerun showed Hit@5 falling from 38/71 to 33/71 (paired +2/-7), and I blamed the synonyms for diluting the lexical IDF weights.

That was mostly wrong. My reranker service starts on an int8 CPU model and switches to the GPU one when it can. Its log shows the GPU model never loaded during my first baseline, and only loaded about three minutes into the next two `gemma4:26b` runs. With GPU scores throughout, the synonyms cost **2 questions, 39/71 to 37/71 (+0/-2, `p=0.5`)**.

In PR #162, I reverted all 11 broad synonym groups, kept contextless follow-up matching up to 36 chars, flagged MEB/orientation `key_dates` cards as guesses, and fixed a live `IndexError` crash in `wxbot/rag.py` (`_list_block()` calling `_list_continues()` with `items[-1]` on a zero-item colon-ending chunk, triggered independently by both `gemma4:12b` and `qwen3.5:9b`).

With GPU scores, that version (v3) is back at **39/71** on Hit@5, and abstention goes from 44.6% to **57.1% (32/56, +7/-0, exact McNemar `p=0.016`)**, or **65.3% (32/49)** excluding group-join requests. Accuracy stays the same at 47/71. I ran every `gemma4:26b` version twice, and accuracy and abstention never differed by more than one question between the two runs. Across historical eras, queries logged before RAG existed (pre-Oct 24) only hit 20.0% abstention (2/10), whereas the Rules+RAG era (Oct 24 to Nov 27) reached **68.3% (28/41)**.

## 2. A 0.56B LoRA reranker beat zero-shot 4B at 10x speed and 1/8th VRAM

Even on v3, 16 of 24 missed answerable questions (67%) lacked a relevant passage in the top 5. Yet checking the candidate pool showed `bge-m3` **Recall@50 already reached 53/71 (74.6%, or 88.3% of the 60 indexed URLs)**. The bottleneck was the 0.56B reranker (`BAAI/bge-reranker-v2-m3`) picking 5 passages out of 50.

My first thought was swapping in a much bigger zero-shot reranker, `Qwen/Qwen3-Reranker-4B`. On the 71 real answerable top-50 pools on my 20 GB RTX 4000 Ada, it hit **12.5 GB peak VRAM** and **3.33s mean / 4.17s P95 latency** (P95 is over the 4-second WeChat passive-reply budget) while scoring just **38/71 (53.5%)**, tying the 0.56B BGE baseline (+4/-4). Even trimming to top-20 only nudged it to 40/71 (56.3%).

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
- Compared full fine-tuning (`pos_weight=3.0`) against a gentler LoRA `r=16` run (`pos_weight=1.5`), evaluating strictly over stdin on the GPU box so **no raw student text was written to the GPU disk**.

The **LoRA `r=16` checkpoint (`ft-lora-r16-ep2`) lifted Hit@1 from 19/71 to 25/71, Hit@5 from 39/71 (54.9%) to 43/71 (60.6%, +8/-4 paired), and MRR@5 from 0.3641 to 0.4371**. It outperformed the zero-shot 4B reranker at **336ms mean latency (10x faster)** and **1.58 GB peak VRAM (8x smaller)**.

Then the third trap showed up end to end: all three generators moved from 39/71 to **59.2% (42/71) Retrieval@5** (and the newest post-Nov-28 era went from **56% to 83%, 15/18**), yet judged accuracy didn't follow. `gemma4:26b` went from 47/71 to 43/71 (+2/-6, `p=0.289`), and `gemma4:12b` from 48/71 to 44/71 (+2/-6, `p=0.289`). Neither change is significant with 71 questions, and neither is the offline Hit@5 gain (`p=0.388`), but both accuracy numbers lean the wrong way.

The score scale had moved as well. The median top score per answerable question went from **`0.773` to `0.166`**, and my two hardcoded cutoffs were set for the old model. I first blamed them for the lost accuracy, so I checked both:

- `RERANK_MIN=0.02`: 3 answerable questions fell below it offline. End to end it added 2 empty retrievals, and the bot had already failed both with the old reranker.
- The `0.50` check in `curated_wins`: I added logging and reran `gemma4:26b`. It decided 4 questions on its own with the old reranker and 5 with the new one, and none of them lost a correct answer.

The same 6 answers were lost in both reruns, and neither cutoff was involved. In 3 of them the model said it wasn't sure, 2 were answered wrongly even though the right page was retrieved, and 1 no longer had the right page in the top 5. Both cutoffs still need resetting before this reranker goes live.

## 3. Eight configurations and Qwen3.5-9B narrow fine-tuning

University policies keep changing, so I didn't want them in the model weights. I fine-tuned the generator for one job: **pick clean `[passage.sentence]` IDs that survive `quotegate`, and say `"这个我不确定"` when the retrieved passages do not answer the question**.

Why `Qwen/Qwen3.5-9B` instead of a 27B model? Checking Hugging Face showed no open 8B or 9B release for Qwen 3.6 to 3.8, and `qwen3.8:27b-q4_K_M` **timed out on 63.6% of RAG calls (56/88)** under the 3.5s budget (5.54s P95, 17% over 4s), leaving only **45.1% (32/71)** normalized accuracy. (One metric trap worth noting: `eval-judge` leaves unanswered answerable items blank and prints 80% over the 40 answered rows, masking timeouts unless normalized over all 71.)

Using `gemma4:26b` filtered strictly through production `wxbot.rag.quotes()` (max Jaccard `0.387` against the real set), I built `466` training and `51` validation examples: 70% zero-cut clean `[p.s]` selections and 30% hard abstentions (unanswerable synthetic items, near-miss pools with expected URLs stripped, and 52 freshly written generic abstention prompts). Training 4-bit NF4 QLoRA on the 20 GB card took 70 minutes (best `eval_loss=0.1247` at epoch 2), then merged and quantized to a `5.3 GiB` `Q4_K_M` Ollama model (`qwen3.5-9b-wxbot`).

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/real-student-eval-and-narrow-finetuning/model-and-ft-ablation-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/real-student-eval-and-narrow-finetuning/model-and-ft-ablation-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="End-to-end 127-question comparison of 8 configurations: gemma4:12b (67.6% Correct/71) and gemma4:26b (66.2%) are level, qwen3.8:27b times out on 63.6%, and qwen3.5-9b-wxbot cuts quotegate deletions from 23/88 to 5/88 while lifting abstention to 76.8% (81.6% non-group, p=0.0002) at the cost of over-refusal (Correct/71 down to 45.1%)">
    </picture>
  </div>
  <figcaption>End-to-end comparison across 8 configurations on the 127 real student questions (unified <code>gemma4:26b</code> judge, unanswered answerable rows counted as 0).</figcaption>
</figure>

After running all 8 configurations end to end (using a hash-only loopback replay server on `127.0.0.1:11439` for the 3 FT-rerank runs with **399 calls, 19,467 document lookups, and 0 misses**), three findings stood out. The `gemma4:26b` and `qwen3.8:27b` rows are the 23 to 24 December reruns:

1. **`qwen3.5-9b-wxbot` made far fewer bad quotes and abstained more often**: against base `qwen3.5:9b`, `quotegate` cuts fell from **23/88 to 5/88 (down 78%; 4/86 with the LoRA reranker)** with zero `uncited` or `unsupported` replies; abstention rose from **48.2% (27/56) to 76.8% (43/56, +16/-0, `p < 0.0001`)** and **81.6% (40/49, +13/-0, `p=0.0002`)** excluding group-join requests; non-group RAG false answers dropped from **17 down to 2** (7 of the remaining 9 came from pre-RAG `qa`/`hub` rules); P50 fell to **1.19s (0/127 over 4s)**.
2. **A 30% abstention mix made the model refuse too much**: `unsure` rose from 31% to 68%, dropping `Correct/71` from **62.0% (44/71) to 45.1% (32/71, +2/-14, `p=0.0042`)**, even as **answered precision edged up (74.6% to 76.2%)**. It suits a strict setup that hands off to a human when unsure, but it's too timid to be the default until I lower the abstention ratio.
3. **The 8 GB `gemma4:12b` base matched the 18 GB `gemma4:26b`**: 67.6% (48/71) against 66.2% (47/71). Its high `cut` rate (30/88) and 7 missed contextless follow-ups still need work. I want to try a gentler fine-tune on it next.

## 4. The fourth trap: silent `systemd-run` env override

During the first isolated FT-rerank pass, I passed `-p Environment=WXBOT_RERANK_URL=http://127.0.0.1:11439/v1/rerank` to `systemd-run`. Checking the replay server's `/health` endpoint afterward showed **`calls: 0`**. In `systemd`, a later `-p EnvironmentFile=/opt/wechat-bot/.env` overwrites an earlier `-p Environment=` assignment for the same key, so all three runs had hit the live `11436` reranker instead.

I reran all three with an override env file as the **last** `-p EnvironmentFile=` argument, plus hard assertions (`calls >= 80/160/240` and `misses == 0`).

## 5. What comes next

No single change improved every metric this round. Next I plan to:

1. **Reset the score cutoffs for `ft-lora-r16`** on real questions the bot hasn't been tested on. A reader pointed out that the reranker was trained on the synthetic ones, so its scores there won't look like its scores on real students. I'll label 150 more from the export for tuning and keep the 127 for testing.
2. **Dial hard abstentions down to 10 to 15%** (or run DPO on top of `qwen3.5-9b-wxbot`, and test the same gentle mix on `gemma4:12b`) to keep `cut=5%` and strong non-group abstention without sacrificing recall.
3. **Audit pre-RAG rule false positives**, since 7 of the 9 remaining non-group false answers under `qwen3.5-9b-wxbot` happened inside `qa`/`hub` routing before RAG ever ran.
