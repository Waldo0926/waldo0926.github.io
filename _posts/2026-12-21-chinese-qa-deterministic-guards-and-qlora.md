---
layout: post
date: 2026-12-21 13:00:00 +0800
project: AI & Data
description: "Moving a local Chinese-language study and knowledge-base Q&A prototype off prompt-only rules: deterministic pinyin, phonetic, and verbatim quote checks in plain Node 22, an 11-model benchmark on one 20 GB RTX 4000 Ada, three QLoRA runs (Qwen3.5-9B and Gemma 4 12B), and the VRAM and chat-template bugs along the way."
ref: chinese-qa-deterministic-guards-and-qlora
lang: en
preview: chinese-qa-deterministic-guards-and-qlora
title: "Deterministic Pinyin and Quote Guards, 11 Local Models, and 3 QLoRA Runs on 20 GB"
tags: [LLM, Eval, QLoRA, RAG, Ollama]
image: /assets/og/chinese-qa-deterministic-guards-and-qlora.png
---

> **Anonymization & eval note**: Host details, project/persona names, curriculum specifics, and sample quote text are generalized or anonymized in this post, and zero user messages are stored. The 30 pinyin cases and 30 document Q&A questions used here are an initial held-out draft awaiting review by domain experts. The check log (`data/checks.jsonl`) records only aggregate counts, pass/fail flags, and model names.

I have been working on a local Chinese-language study and document Q&A prototype running on a zero-dependency Node 22 server talking to Ollama on a single 20 GB RTX 4000 Ada workstation.

For a while, two core rules lived only inside system prompts. In pronunciation mode, my server injected standard readings from `pinyin-pro` into the prompt, yet nothing checked what the model actually wrote back. In knowledge-base Q&A mode, the prompt told the model to answer strictly from local markdown files, yet nothing checked its quotes either. After building `quotegate` and testing real student traffic on my [Monash Q&A bot]({% post_url 2026-12-21-real-student-eval-and-narrow-finetuning %}), leaving both checks as polite prompt instructions felt unreliable.

This post covers what happened when I moved those rules into deterministic code, ran 11 local models on one 20 GB card, and fine-tuned three 4-bit QLoRA adapters to see whether a smaller model could match or beat a 27B default.

## 1. Replacing prompt-only rules with plain Node 22 checks

The first change added `lib/checks.js`, reusing the same `pinyin-pro` bundle and `CUSTOM_DICT` that the browser already loads so there is one source of truth for polyphones and classical readings.

For knowledge-base Q&A answers, retrieval numbers each matched markdown section (`S1`, `S2`, and so on) using IDF-weighted character bigrams. Before adding IDF weighting, high-frequency words drowned out the rare tokens in one policy question and left recall at 24/25; adding IDF brought in-KB recall to 25/25. The model puts verbatim text in corner brackets followed by its section ID, like `「第一部分 写作，30 分」[S1]`. After generation, `checkKbQuotes()` normalizes only whitespace, inline-code backticks, and full/half width punctuation. Quotes that fail to appear verbatim inside their named section get replaced with `（未在知识库中找到）` plus a reminder to verify against official source documents.

For pronunciation, answers use `字(pīnyīn)` or `词语(cí yǔ)`. In `pron` mode, `server.js` buffers the short reply with a 3-second SSE keepalive and repairs wrong annotations inline through `checkPinyin().verifiedText`, so users never see a wrong tone flash on screen. Raw error counts still go into `data/checks.jsonl` honestly. Non-`pron` pinyin queries keep streaming live and append a `拼音更正` block at the end.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/chinese-qa-deterministic-guards-and-qlora/guard-pipeline-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/chinese-qa-deterministic-guards-and-qlora/guard-pipeline-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Left: four prompt-only failures including literal placeholder echoes (36 of 42 qwen3.8 failures), ellipsis quotes (7 of 7 qwen3.6 failures), articulation mismatches, and pinyin-pro dictionary gaps. Right: dual deterministic guard pipeline for KB quotes and buffered inline pinyin repair.">
    </picture>
  </div>
  <figcaption>Left: failures from the first prompt-only evaluation run. Right: the zero-dependency dual guard pipeline added to replace prompt-only rules.</figcaption>
</figure>

Four bugs turned up right away once the checker started inspecting real model output:

1. **Models copy abstract placeholders literally.** Early on, the prompt showed the format as `「原文」[S1]`. On the first run, `qwen3.8:27b-q4_K_M` scored 31.1% quote pass rate (19/61), and 36 of its 42 failures literally echoed the word `「原文」`. Switching to a concrete example (`「第一部分 写作，30 分」[S1]`) and banning `……` ellipses inside quotes dropped placeholder copies from 36 to 0 and lifted `qwen3.8` to 97.4% (38/39).
2. **Ellipses break exact substring matching.** Every one of `qwen3.6:27b-q4_K_M`'s 7 failed quotes inserted `……` to skip words in the middle of a sentence.
3. **Right pinyin does not stop wrong articulation advice.** Even when `qwen3.8:27b` wrote every pinyin syllable correctly (0/199 raw errors), it explained `行(háng/xíng)` in one polyphone question by calling `h` and `x` retroflex initials. In another case, my first fine-tuned 9B model gave `结(jiē)` the tongue position for `z c s`. I added `checkPhoneticClaims()` to catch mismatches between claimed tongue positions, initials, or tone numbers and the actual pinyin (with explicit guards for front nasals and rhetorical questions so it stayed at zero false positives across all 210 replies from the first 7 models).
4. **Open-source dictionaries miss readings too.** Inspecting flagged errors showed several cases where the model was right and `pinyin-pro` was wrong: `蕃衍`, `鲜少`, `窗户`, `结实`, verb-complement `得` (`写得`, `跑得`, `说得`, `笑得`), common neutral tones (`收拾`, `踏实`, `马虎`, `客气`, `商量`, `意思`, `关系`, `地方`, `时候`, `明白`, `麻烦`), `军帖`, and `可汗大点兵`. I synced 25 new entries into `CUSTOM_DICT` and `window.CUSTOM_PINYIN`, added `ue` to the frontend `VALID_SYLL` regex, and skipped `k === 1` explanatory glosses like `目的（wèi）` so the checker stopped blaming models for naming a wrong reading while explaining it.

With inline repair active, user-facing pinyin error rate dropped to 0.0% across all 11 models tested later. The raw numbers still matter because I want the model itself to need fewer repairs and stop leaking bad articulation explanations.

## 2. Benchmarking 11 local models on one 20 GB card

All runs used the same 30 pinyin + 30 KB Q&A draft suite (25 in-KB, 5 out-of-KB) at `num_ctx=12288`, unloaded cleanly between runs, and re-scored offline under the final checker. Earlier I tested [9 local models on the same 20 GB workstation]({% post_url 2026-12-19-20gb-gpu-nine-local-llms-benchmark %}) for general tasks; here the rankings shifted once strict Chinese tones and verbatim quoting took over.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/chinese-qa-deterministic-guards-and-qlora/eleven-model-benchmark-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/chinese-qa-deterministic-guards-and-qlora/eleven-model-benchmark-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Scorecard table of 11 local models on one 20 GB RTX 4000 Ada showing raw pinyin errors, phonetic errors, in-KB citations, out-of-KB abstention, quote pass rate, clean KB score out of 30, and average latency.">
    </picture>
  </div>
  <figcaption>All 11 local models re-scored with the final checker (raw outputs shown before inline <code>pron</code> repair). Clean KB counts in-KB answers with at least one citation and zero failed quotes, plus out-of-KB answers that abstain with zero failed quotes.</figcaption>
</figure>

A few results stood out:

- **Off-the-shelf `gemma4:26b` beat the larger Qwen 27B models on speed and citations**: 25/25 in-KB cited, 5/5 out-of-KB abstained, 95.5% (85/89) quote pass, 0.7% (2/277) raw pinyin error, 0 phonetic errors, and 2.3s / 5.0s latency (roughly 3.7x faster than `qwen3.8:27b` on KB Q&A). Its downside is taking 18 GB of a 20 GB card.
- **Base `gemma4:12b` (8.0 GB) was the only model with 30/30 annotations, 0.0% (0/198) raw pinyin errors, and 0 phonetic errors.** Its slower latency in the chart (14.4s / 17.7s) happened because a background embedding job briefly shared ~1.7 GiB of VRAM; on idle slices it replied in 5.0s to 6.6s.
- **Mid-size `qwen3:14b` (8.4 GB) missed badly**: 8.8% (10/114) raw pinyin errors, 60.9% (14/23) quote pass, and 16.7% (5/30) completely blocked KB answers. I dropped it immediately.
- **Community "abliterated" weights are the wrong tool here.** I checked `qwen3.6` and `qwen3.8` abliterated releases and skipped them. They remove safety refusals rather than teaching a model to admit missing knowledge-base facts, which is the opposite of what an educational Q&A tool needs.

## 3. Three controlled QLoRA runs and four 20 GB traps

Because the 27B and 26B models leave almost no VRAM headroom for other services on the workstation, I built `scripts/build-sft-dataset.mjs` to generate verifier-filtered training data strictly isolated from the held-out suite (rejecting any KB question with character-bigram Jaccard >= 0.45 and any overlapping pinyin target keys). Only replies that passed `lib/checks.js` survived.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/chinese-qa-deterministic-guards-and-qlora/qlora-ablation-and-vram-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/chinese-qa-deterministic-guards-and-qlora/qlora-ablation-and-vram-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Left: clean KB pass count across qwen3.5:9b base (10/30), Round 1 (27/30), Round 2 (24/30), gemma4:12b base (23/30), and gemma4-12b-grounded (24/30), with best validation eval_loss cards. Right: four 20 GB VRAM and tooling fixes.">
    </picture>
  </div>
  <figcaption>Left: controlled ablation across all three 4-bit QLoRA runs and their bases. Right: the four fixes needed to train 5.4k-token Chinese contexts on one 20 GB GPU.</figcaption>
</figure>

The three runs told a clear story:

1. **Round 1, `qwen3.5-9b-grounded` (274 train / 30 val, `gemma4:26b` teacher, 85 min, best `eval_loss=0.6673`, 5.3 GiB `Q4_K_M`)**: Against base `qwen3.5:9b`, in-KB citations jumped from 5/25 to 24/25 (+19/-0, exact McNemar `p = 3.81e-6`), clean KB jumped from 10/30 to 27/30 (+17/-0, `p = 1.53e-5`), quote pass hit 97.6% (80/82), and all 5 out-of-KB abstentions included valid adjacent quotes. Raw pinyin stayed at 4.0% (9/224), proving that a small SFT run fixes formatting and abstention discipline much better than memorized tones.
2. **Round 2, `qwen3.5-9b-grounded-v2` (325 train / 36 val, reused 240 KB rows + 121/150 `qwen3.8:27b` pinyin drills filtered by both `checkPinyin` and `checkPhoneticClaims`, 93 min, best `eval_loss=0.4630`)**: Raw pinyin dropped to 2.5% (4/162, after fixing the `目的（wèi）` false positive) and in-KB citations hit 25/25. Quote pass dipped slightly to 93.1% (81/87) and clean KB landed at 24/30 (not significantly different from Round 1, `p = 0.453`; still ahead of `qwen3.8:27b`, `p = 0.0078`). Doubling pinyin data moved the needle, yet could not get 9B down to 0% raw error.
3. **Controlled same-dataset run, `gemma4-12b-grounded` (exact same 274/30 Round 1 split, audited 0 char and 0 phonetic errors across all 64 pinyin rows, 185 min, best `eval_loss=0.5683`, 6.9 GiB `Q4_K_M`)**: Kept native **0.0% (0/198) raw pinyin error**, hit 22/25 in-KB cited (vs `qwen3.8:27b`, `p = 0.0129`), raised quote count from 59 to 100 at **96.0% (96/100)** pass rate, and turned the base model's 2 bare abstentions into **5/5 abstentions with 10/10 verified adjacent quotes**. Clean KB finished at 24/30 (vs base `23/30`, `p = 1`; vs Round 1 `27/30`, `p = 0.453`), running at 3.9s / 10.8s. Even `gemma4-12b-grounded` still triggered one `checkPhoneticClaims()` warning (calling initial `f` retroflex), which is why the deterministic guard stays on permanently.

Getting these runs through 20 GB VRAM hit four concrete bugs worth keeping in my notes:

- **248k-vocab full logits OOM.** Qwen3.5 has a 248,320-token vocabulary. Computing float32 `lm_head` logits over a 4,094-token prompt blew past VRAM before training even started. Writing a small `CompletionOnlyTrainer` that passes `logits_to_keep` for assistant completion tokens only cut logits memory roughly 20x and let all 274/274 rows train at `max_len=5120`.
- **`prepare_model_for_kbit_training()` fp32 embedding upcast.** On `google/gemma-4-12B-it`, the helper silently upcast the tied 262,144-token embedding matrix to fp32 (nearly +2 GiB), causing CUDA OOM on the 5,371-token longest row. Leaving embeddings in `bfloat16` with `use_reentrant=False` gradient checkpointing dropped peak VRAM to **12.91 GiB**.
- **Gemma 4 `enable_thinking=False` template mismatch.** Passing `enable_thinking=False` emitted `<|channel>thought\n<channel|>` on the generation prompt (`add_generation_prompt=True`) while omitting it from `full_text`, so `full_text.startswith(prefix_text)` returned `False`. Matching `messages[-1]["content"]` directly and appending `<turn|>\n` (token 106) aligned completion labels cleanly.
- **`ollama create -q` only runs on MLX.** On Linux CUDA, `ollama create -q q4_K_M` failed with missing MLX support. Converting merged bf16 weights with `llama.cpp`'s `convert_hf_to_gguf.py` and quantizing with a CPU-only `llama-quantize` build produced clean `Q4_K_M` GGUFs in under two minutes.

## 4. Choosing one default model and leaving routing optional

With `OLLAMA_MAX_LOADED_MODELS=1` on a shared 20 GB card, running `qwen3.8:27b` for pronunciation and `qwen3.5-9b-grounded` for document Q&A back-to-back forces Ollama to evict 17 GB and reload 5.7 GB every time a user switches modes, adding 8 to 15 seconds per switch.

So I switched the default to **`gemma4-12b-grounded`** (`6.9 GiB Q4_K_M`). It fits comfortably beside other GPU jobs with roughly 11 GB free, keeps native 0.0% raw pinyin errors, hits 96.0% quote pass rate with 10/10 valid adjacent abstention quotes, and responds almost twice as fast as `qwen3.8:27b` on KB Q&A. I also imported `qwen3.5-9b-grounded` alongside it and added `resolveModel(agent)` in `server.js` for optional per-mode environment overrides. Those stay commented out on a single 20 GB card, ready if the setup ever moves to a larger GPU or multi-card host. `data/checks.jsonl` now logs the `model` field as well.

Next up: getting domain experts to review the 30+30 held-out draft, running a short DPO pass on real error pairs once the benchmark is locked, and replacing character-bigram search with embeddings when the full document set arrives.
