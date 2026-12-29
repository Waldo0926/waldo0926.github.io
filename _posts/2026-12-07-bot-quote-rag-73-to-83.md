---
layout: post
date: 2026-12-07 07:30:00 +0800
project: Q&A bot
description: "I tested the WeChat bot’s RAG answers on 1,208 questions. Of these, 1,081 were answerable. Over four rounds, the two judges’ accuracy scores rose from 73.08% to 82.98% and from 69.20% to 79.56%."
ref: bot-quote-rag-73-to-83
lang: en
source_repo: wechat-bot
source_checked: 2026-12-07
title: "Four Rounds of Q&A Tests on 1,081 Answerable Questions"
tags: [Python, RAG, Testing, SQLite, WeChat]
image: /assets/og/bot-quote-rag-73-to-83.png
---

After [six evaluation fixes]({% post_url 2026-12-06-bot-eval-six-fixes %}) and [remote reranking]({% post_url 2026-12-06-bot-speculative-retrieval-reranker %}), I split the 1,208 questions into 1,081 answerable ones and 127 that called for abstention. Accuracy here uses only the first group. With `WXBOT_RAG_PICK=ids` and `BAAI/bge-m3`, the local `gemma4:26b` answered and scored the questions. It got 790 right.

For answers drawn from retrieved documents, the bot uses verbatim quotes: the model picks sentence numbers from retrieved passages, and Python copies and checks each sentence word for word before sending anything. No rewriting, no free-form synthesis and no paid APIs in production. Checking the SQLite chunk table showed that 1,080 of the 1,081 answerable questions (99.91%) already had their expected URL indexed, yet the bot still missed 291 questions. I started by checking retrieval, routing and quote filtering.

Across `isolated-local-ai-gateway` PR #2 and `wechat-bot` PR #128, four measured rounds lifted answerable accuracy from 73.08% to 82.98% under `gemma4:26b` (+137 / -30, McNemar `chi2 = 67.28`), and from 69.20% to 79.56% under an independent `deepseek-flash` judge (+138 / -26, `chi2 = 75.13`).

## 1. Stopping reranker OOMs before touching the bot

Before running wider retrieval pools, I had to stop `/v1/rerank` on the shared 20 GB RTX 4000 Ada workstation from throwing HTTP 500s. Whenever `gemma4:26b` was resident (~18.1 to 18.9 GiB VRAM), loading `BAAI/bge-reranker-v2-m3` in PyTorch fp16 hit `torch.OutOfMemoryError`.

In `isolated-local-ai-gateway` PR #2 (`services/rag_gpu_server.py`), I added a VRAM check through `nvidia-smi` (requiring at least 2,800 MiB free before touching CUDA, without initializing a CUDA context) paired with a resident single-session ONNX INT8 CPU fallback (544 MB RAM, 10 worker threads, 2 intra-op threads). Measured end to end from the VPS over the loopback tunnel on 10 Chinese passages from `kb.sqlite` (median 250 tokens per pair):

- **GPU fp16 (`cuda`, 1,602 MiB VRAM)**: P50 61.9 ms, P95 63.0 ms.
- **CPU ONNX INT8 fallback (`cpu`, 0 MiB VRAM)**: P50 685.2 ms, P95 725.9 ms, still inside the bot's 1.5 s `WXBOT_RERANK_TIMEOUT`.

Running all 1,081 answerable questions through the three retrieval options on the VPS confirmed the gain before turning two-tier reranking on in production (`WXBOT_RERANK_URL` first, local `Xenova/bge-reranker-base` ONNX second):

- No reranker: 76.50% Hit@5 (827/1,081), 0 ms.
- Local `bge-reranker-base` on VPS CPU: 79.09% (855/1,081), P50 651 ms / P95 682 ms (+51 / -23 over none, `chi2 = 9.85`).
- Remote `bge-reranker-v2-m3`: 80.67% (872/1,081), P50 68 ms / P95 98 ms (+21 / -4 over `base`, `chi2 = 10.24`, 100% success).

## 2. Four rounds from 73.08% to 82.98% (`wechat-bot` PR #128)

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/bot-quote-rag-73-to-83/eval-rounds-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/bot-quote-rag-73-to-83/eval-rounds-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Line chart of quote-only RAG accuracy across rounds r2 to r6 on 1,081 answerable questions: gemma4:26b judge rises from 73.08% to 82.98%, deepseek-flash rises from 69.20% to 79.56%, and Hit@5 rises from 79.19% to 83.72%">
    </picture>
  </div>
  <figcaption>Measured rounds r2 through r6 on the 1,081 answerable questions under both judges (<code>gemma4:26b</code> and <code>deepseek-flash</code>). Rounds r3 and r4 were only judged locally.</figcaption>
</figure>

Every round ran on the same 1,208 questions (1,081 answerable: 43 hand-written `q*` plus 1,038 generated `g*`, and 127 unanswerable), with `gemma4:26b` as both answering model and fixed local judge. Checking prompt lengths also confirmed `gemma4:26b` never hit its 4,096-token context ceiling (max 3,146 tokens in `r2`, max 3,892 tokens once `WXBOT_RAG_LIMIT` moved from 5 to 6).

| Run | Hit@5 | Link | Answerable (`gemma4`) | Answerable (`deepseek`) | Refused (127) | McNemar vs `r2` | P50 / P95 |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- | ---: |
| `r2` (`main`) | 79.19% (856) | 58% (631) | 73.08% (790) | 69.20% (748) | 67.7% (86) | Baseline | 1.3s / 2.3s |
| `r3` (filters + routing) | 79.19% (856) | 62% (668) | 77.61% (839) | N/A | 70.1% (89) | +62 / -13 (+49), `chi2 = 30.72` | 1.4s / 2.4s |
| `r4` (`v2-m3` pool 30) | 83.26% (900) | 66% (717) | 80.85% (874) | N/A | 63.8% (81) | +121 / -37 (+84), `chi2 = 43.60` | 1.6s / 2.7s |
| `r5` (topic, floor 0.05) | 82.52% (892) | 67% (725) | 81.78% (884) | 78.45% (848) | 70.1% (89) | +132 / -38 (+94), `chi2 = 50.88` | 1.6s / 2.7s |
| `r6` (PR #128) | 83.72% (905) | 68% (736) | 82.98% (897) | 79.56% (860) | 66.1% (84) | +137 / -30 (+107), `chi2 = 67.28` | 1.7s / 2.8s |

Reading the `quotes left out` logs and wrong answers after each run turned up five bugs in the pipeline.

### The year regex that deleted `FIT2004`, `2000 KB` and `RM2000`

`wxbot/rag.py` drops sentences whose years are all in the past so old exam timetables are not sent as current dates. The original regex was `(?<!\d)(20\d\d)(?!\d)`. Because `(?<!\d)` matches after letters and currency symbols, it silently deleted any quote containing Monash unit codes (`FIT2004`), degree codes (`A2006`), upload limits (`2000 KB`) or scholarship stipends (`RM2000`) as `past year`. Ongoing policy clauses (`2018年1月1日或之后`, `从2025年3月1日起`), cohort rules (`2023年入学起`), statutes (`《2003年高等教育支持法》`) and questions explicitly asking about a past year were dropped too.

Tightening `_YEAR` with proper lookbehind/lookahead exclusions, exempting statutes, full effective dates and cohort rules, and passing `question` into `_why_not` kept old dates blocked while restoring valid answers.

### URL `?` cuts, `其他` prefixes and the 500-character list ceiling

Three smaller bugs in `wxbot/rag.py` threw away exact answers that the model had already picked:

- `_END = "。！？!?"` split sentences at `?` inside URLs (`.../electives?exam=none`), chopping the link in half and then dropping it as `a question`. Adding `_is_url_qmark` fixed both `sentence()` and `_spans()`.
- `_LEANS_BACK` matched bare `其` to block dangling sentences like `其流程如下`, which also matched `其他考核加起来 45 分以上`. Changing it to `其(?!他|余|中)` stopped the false drops without weakening the guard.
- `MAX_BLOCK = 500` dropped 50 list blocks in `r5`, including the 650-character MPU course list in a taught Q&A (`g0029`). Raising `MAX_BLOCK` to 900 (keeping `MAX_ITEMS = 10` and letting `render()` enforce WeChat's `REPLY_BYTES = 2000` limit) and raising `MAX_SENTENCE` to 320 recovered those lists. Two-column standalone `Label | Value` table rows, wrapped table headers and semicolon-terminated list items were also added.

### The 203x `not curated` over-drop

To stop an old FAQ page from contradicting a verified taught Q&A, `quotes()` dropped every non-curated guide quote whenever any taught Q&A or Hub FAQ quote appeared in the same reply. Once `bge-reranker-v2-m3` started retrieving exact official pages, `not curated` fired 203 times in `r4`: a loosely related Q&A at rank 5 (`rerank = 0.08`) was deleting the exact official guide at rank 1 (`rerank = 0.98`).

In `r5`, I first tried requiring `max(curated) >= max(other) - 0.15`, which barely changed the count (203 down to 202) because `v2-m3` sigmoid scores cluster tightly between 0.85 and 0.99. In `r6`, switching to `max(curated) > max(other) + 0.05` (while still isolating Australian guides next to a Malaysia Q&A unless the student asks about Australia) dropped `not curated` cuts from 202 to 131 and restored step-by-step official payment, WES and Allocate answers.

### Topic-gap Q&A routing and card fallbacks

Strong Q&A matches (`score >= 0.6`) and Hub cards were still short-circuiting RAG on specific questions. Adding `_qa_misses_topic` in `wxbot/brain.py` checks whether a question names a specific English acronym (`CGPA`, `OSHC`, `Allocate`) or Chinese topic noun absent from the matched Q&A and demotes that match to `check` so RAG tries first and falls back to the Q&A if RAG has nothing. That cut `route=qa` errors from 19 in `r4` to 5 in `r5` and `r6`.

Similarly, splitting `BEYOND_CARD` into `BEYOND_OVERVIEW` and `BEYOND_KEY_DATES`, including `handbook_offering` and `official_search` (for unit-code queries where Hub returns a list of links instead of a Handbook card), and checking `Result.cited_hits` full text/URL for `other unit` cut `route=hub` errors from 26 in `r2` to 6 in `r6`.

### Diversified remote pool (`80 -> 50`) and calibrating the sigmoid floor

In `r2`, `RERANK_POOL = 10` capped the reranker to RRF top-10 (recall ceiling 82.4%), even though RRF top-30 already held 90.8% of target pages. Raising `WXBOT_RAG_CANDIDATES` to 80 and `WXBOT_RERANK_REMOTE_POOL` to 50 with a two-pass URL diversity cap (`POOL_PER_URL = 2` first, then backfill) lifted Hit@5 to 83.72% (905/1,081) while keeping local VPS CPU fallback capped at `WXBOT_RERANK_POOL = 10`.

Calibrating the remote sigmoid floor showed the limit of small samples. On a 217-question stratified check plus all 127 unanswerable questions, `RERANK_MIN = 0.05` rejected 43.3% (55/127) of unanswerables with 0/217 answerable loss. On the full 1,081 set in `r5`, however, `0.05` caused 10 answerable `no chunks` misses: 8 scored between 0.0265 and 0.0486, and 7 of those 10 had the right URL in top 5. Relaxing to `WXBOT_RERANK_MIN = 0.02` and `WXBOT_RERANK_CHUNK_MIN = 0.002` in `r6` cleared all 10 false `no chunks` misses.

## 3. Calibrating four judges and running dual-judge McNemar

Because `gemma4:26b` was both answering and judging locally, I ran a blind 60-question calibration (`30` `gemma4=0` and `30` `gemma4=1` from `r5`) across four judges using the exact `JUDGE_SYSTEM` prompt:

| Judge model | Request settings | Success | Positive rate | P50 latency | Agreement vs `gemma4` | Agreement vs `deepseek` |
| :--- | :--- | :---: | :---: | ---: | :---: | :---: |
| `step-5` | `max_tokens=1024` | 59/60 (1x HTTP 503) | 44.1% (26/59) | 2,665 ms | 94.9% (56/59) | 88.1% (52/59) |
| `gemma4:26b` | local Ollama | 60/60 | 50.0% (30/60) | local GPU | 100.0% | 93.3% (56/60) |
| `deepseek-flash` | `thinking: disabled`, `max_tokens=16` | 60/60 | 56.7% (34/60) | 272 ms | 93.3% (56/60) | 100.0% |
| `glm-5.3-flash` | `reasoning_effort: low`, `max_tokens=512` | 60/60 | 60.0% (36/60) | 824 ms | 86.7% (52/60) | 90.0% (54/60) |

One issue showed up right away: reasoning models spent small `max_tokens` budgets inside `reasoning_content` and returned an empty `content` string until thinking was disabled (`deepseek-flash`) or `max_tokens` was raised (`step-5` and `glm-5.3-flash`, which rejects `thinking: disabled` with HTTP 400).

Re-judging all 1,081 answerable replies independently with `deepseek-flash` (0 errors, ~19 s per run at 16x concurrency) confirmed the exact trend: `r2` 69.20% (748/1,081) -> `r5` 78.45% (848/1,081, `chi2 = 57.65`) -> `r6` 79.56% (860/1,081, +138 / -26, net +112, `chi2 = 75.13`).

## 4. Checking the free production models (`qwen/qwen3.8-27b` vs `openai/gpt-oss-120b`)

Before switching live WeChat traffic to `WXBOT_RAG_PICK=ids`, I ran an 80-question stratified sample (20 hand-written `q*`, 50 generated `g*`, 10 unanswerable) across both free Groq models (`qwen/qwen3.8-27b` and `openai/gpt-oss-120b`) and compared all five setups under the same `deepseek-flash` judge:

| Setup (`questions-strat80`, `deepseek-flash` judge) | Answerable (70) | Hand-written `q*` (20) | Generated `g*` (50) | Refused (10) | Over 4s | P50 / P95 |
| :--- | :---: | :---: | :---: | :---: | :---: | ---: |
| `r2` baseline (`gemma4:26b`, `ids`) | 72.9% (51/70) | 85.0% (17/20) | 68.0% (34/50) | 80% (8/10) | 0% | 1.24s / 2.20s |
| `r6` (`gemma4:26b`, `ids`) | 78.6% (55/70) | 85.0% (17/20) | 76.0% (38/50) | 80% (8/10) | 0% | 1.60s / 2.65s |
| `r6` (`deepseek-flash`, `ids`) | 77.1% (54/70) | 80.0% (16/20) | 76.0% (38/50) | 80% (8/10) | 0% (0/80) | 0.76s / 1.80s |
| `r6` (Groq `qwen/qwen3.8-27b`, `ids`) | 74.3% (52/70) | 85.0% (17/20) | 70.0% (35/50) | 80% (8/10) | 0% (0/80) | 0.75s / 1.85s |
| `r6` (Groq `openai/gpt-oss-120b`, `ids`) | 74.3% (52/70) | 85.0% (17/20) | 70.0% (35/50) | 70% (7/10) | 0% (0/80) | 1.10s / 2.20s |

Between the two free Groq models, `qwen/qwen3.8-27b` (`reasoning_effort: none`) tied `openai/gpt-oss-120b` (`reasoning_effort: low`) at 74.3% while giving higher unanswerable refusal (80% vs 70%), fewer quote cuts (16% vs 20%) and 32% faster latency (0.75 s vs 1.10 s P50). After merging `wechat-bot` PR #128, production kept `qwen/qwen3.8-27b` and switched `.env` to `WXBOT_RAG_PICK=ids` (verified live on the VPS at 0.4 s RAG latency and `/health` `ok: true`).

## 5. Testing a fifth round (`r7`) and auditing the 1,038 generated questions

I ran one more 1,208-question round (`r7`) bundling structure-aware guide chunking (repeating table headers and list intros across chunks, re-embedding 690 changed `bge-m3` passages), `PASSAGE_CHARS = 800`, multi-aspect `SYSTEM_IDS` wording, in-budget sync retry, wider `not curated` margins and default bilingual retrieval synonyms. It did not pass the McNemar check on either judge:

- `gemma4:26b`: 83.07% (898/1,081), +24 / -23 vs `r6` (net +1, `chi2 = 0.00`).
- `deepseek-flash`: 79.00% (854/1,081), +21 / -27 vs `r6` (net -6, `chi2 = 0.52`).
- Longer chunks doubled timeouts from 4 to 8, and the extra prompt wording made the model pick more distracting sentences. I did not merge `r7`.

Looking through the remaining 184 wrong answers showed that many of them came from the generated questions themselves. Using `deepseek-flash` (`thinking: disabled`, 36.2 s, 0 errors), I checked all 1,038 generated answerable `g*` questions with only `(question, source_page_title, expected_points)` and no bot replies or scores:

- `860` questions were self-contained (`ok`; together with the 43 hand-written `q*` questions, `903` clean answerable questions).
- `169` were `missing_subject`: generated questions that omitted the specific degree, program, event or interview subject (for example `"被封后怎么解除？"`, `"缴费期限是多久？"` for a Taiwan entry permit, or `"ATAR 要多少才能申请？"` without naming the degree).
- `9` were `outdated_event`: one-off 2020 to 2024 lectures, coffee chats or summits that the `past year` rule is supposed to reject.

Splitting the already-completed `r2` and `r6` runs by these labels gives the numbers for each group:

| Subset (blind audit) | Count | `r6` Hit@5 | `gemma4:26b` (`r2` -> `r6`) | `deepseek-flash` (`r2` -> `r6`) | Paired McNemar (`r2` -> `r6`) |
| :--- | :---: | :---: | :---: | :---: | :--- |
| All answerable (raw) | 1,081 | 83.72% | 73.08% -> 82.98% (897) | 69.20% -> 79.56% (860) | `gemma4` `chi2 = 67.28`; `deepseek` `chi2 = 75.13` |
| Clean self-contained only | 903 | 87.60% | 77.85% -> 87.49% (790) | 73.98% -> 84.50% (763) | `gemma4` +113 / -26 (`chi2 = 53.21`); `deepseek` +116 / -21 (`chi2 = 64.50`) |
| Flagged (`missing_subject` / `outdated_event`) | 178 | 64.04% | 48.88% -> 60.11% (107) | 44.94% -> 54.49% (97) | Pulled the overall average down by ~4.5 points |

The cleaned 1,199-question v2 dataset (with all 169 `missing_subject` questions rewritten to include their explicit subject while preserving `original_question`, and the 9 expired one-off events dropped) is now saved alongside the audit report for future evaluations.
