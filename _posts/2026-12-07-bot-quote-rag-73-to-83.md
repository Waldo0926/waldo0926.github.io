---
layout: post
date: 2026-12-07 07:30:00 +0800
project: Q&A bot
description: "How four rounds of retrieval, routing and quote-filter fixes pushed the verbatim quote-only Q&A bot from 73.08% to 82.98% on 1,208 questions, checked with a 4-model judge calibration and the free production model."
ref: bot-quote-rag-73-to-83
lang: en
source_repo: wechat-bot
source_checked: 2026-12-07
title: "Pushing quote-only RAG from 73% to 83% on 1,208 questions"
tags: [Python, RAG, Testing, SQLite, WeChat]
image: /assets/og/bot-quote-rag-73-to-83.png
---

After [the first six eval fixes]({% post_url 2026-12-06-bot-eval-six-fixes %}) and [adding speculative retrieval with a remote GPU reranker]({% post_url 2026-12-06-bot-speculative-retrieval-reranker %}), the WeChat Q&A bot sat at 73.08% answerable accuracy (790/1,081) on the 1,208-question benchmark (`WXBOT_RAG_PICK=ids`, `BAAI/bge-m3`, answered and judged locally by `gemma4:26b`).

The bot is deliberately restricted to verbatim quote-only RAG: the model only picks sentence numbers from retrieved passages, and Python copies and verifies each sentence word for word before sending anything. No rewriting, no free-form synthesis and no paid APIs in production. Checking the SQLite chunk table showed that 1,080 of the 1,081 answerable questions (99.91%) already had their expected URL indexed, so most of the remaining 27% gap had to be in retrieval, routing and quote filtering rather than missing data.

Across `isolated-local-ai-gateway` PR #2 and `wechat-bot` PR #128, four measured rounds lifted answerable accuracy from 73.08% to 82.98% under `gemma4:26b` (+137 / -30, McNemar `chi2 = 67.28`), and from 69.20% to 79.56% under an independent `deepseek-flash` judge (+138 / -26, `chi2 = 75.13`).

## 1. Stopping reranker OOMs before touching the bot

Before running wider retrieval pools, I had to stop `/v1/rerank` on the shared 20 GB RTX 4000 Ada workstation from throwing HTTP 500s. Whenever `gemma4:26b` was resident (~18.1 to 18.9 GiB VRAM), loading `BAAI/bge-reranker-v2-m3` in PyTorch fp16 hit `torch.OutOfMemoryError`.

In `isolated-local-ai-gateway` PR #2 (`services/rag_gpu_server.py`), I added a zero-CUDA-allocation VRAM check through `nvidia-smi` (requiring at least 2,800 MiB free before touching CUDA) paired with a resident single-session ONNX INT8 CPU fallback (544 MB RAM, 10 worker threads, 2 intra-op threads). Measured end to end from the VPS over the loopback tunnel on 10 real `kb.sqlite` Chinese passages (median 250 tokens per pair):

- **GPU fp16 (`cuda`, 1,602 MiB VRAM)**: P50 61.9 ms, P95 63.0 ms.
- **CPU ONNX INT8 fallback (`cpu`, 0 MiB VRAM)**: P50 685.2 ms, P95 725.9 ms, still inside the bot's 1.5 s `WXBOT_RERANK_TIMEOUT`.

Running all 1,081 answerable questions through the three retrieval options on the VPS confirmed the gain before turning two-tier reranking on in production (`WXBOT_RERANK_URL` first, local `Xenova/bge-reranker-base` ONNX second):

- No reranker: 76.50% Hit@5 (827/1,081), 0 ms.
- Local `bge-reranker-base` on VPS CPU: 79.09% (855/1,081), P50 651 ms / P95 682 ms (+51 / -23 over none, `chi2 = 9.85`).
- Remote `bge-reranker-v2-m3`: 80.67% (872/1,081), P50 68 ms / P95 98 ms (+21 / -4 over `base`, `chi2 = 10.24`, 100% success).

## 2. Four rounds from 73.08% to 82.98% (`wechat-bot` PR #128)

Every round ran on the same 1,208 questions (1,081 answerable: 43 hand-written `q*` plus 1,038 generated `g*`, and 127 unanswerable), with `gemma4:26b` as both answering model and fixed local judge. Checking prompt lengths also confirmed `gemma4:26b` never hit its 4,096-token context ceiling (max 3,146 tokens in `r2`, max 3,892 tokens once `WXBOT_RAG_LIMIT` moved from 5 to 6).

| Run | Hit@5 (1,081) | Link in reply | Answerable (`gemma4`) | Answerable (`deepseek`) | Unanswerable refused (127) | McNemar vs `r2` (`gemma4`) | P50 / P95 |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- | ---: |
| `r2` (`main` baseline) | 79.19% (856) | 58% (631) | 73.08% (790) | 69.20% (748) | 67.7% (86) | Baseline | 1.3 s / 2.3 s |
| `r3` (filter and route fixes) | 79.19% (856) | 62% (668) | 77.61% (839) | N/A | 70.1% (89) | +62 / -13 (+49), `chi2 = 30.72` | 1.4 s / 2.4 s |
| `r4` (`v2-m3` pool 30, limit 6) | 83.26% (900) | 66% (717) | 80.85% (874) | N/A | 63.8% (81) | +121 / -37 (+84), `chi2 = 43.60` | 1.6 s / 2.7 s |
| `r5` (topic check, floor 0.05) | 82.52% (892) | 67% (725) | 81.78% (884) | 78.45% (848) | 70.1% (89) | +132 / -38 (+94), `chi2 = 50.88` | 1.6 s / 2.7 s |
| `r6` (PR #128 final) | 83.72% (905) | 68% (736) | 82.98% (897) | 79.56% (860) | 66.1% (84) | +137 / -30 (+107), `chi2 = 67.28` | 1.7 s / 2.8 s |

Reading the `quotes left out` logs and wrong answers after each run turned up five concrete bugs that cost far more accuracy than model choice did.

### The year regex that deleted `FIT2004`, `2000 KB` and `RM2000`

`wxbot/rag.py` drops sentences whose years are all in the past so old exam timetables are not sent as current dates. The original regex was `(?<!\d)(20\d\d)(?!\d)`. Because `(?<!\d)` matches after letters and currency symbols, it silently deleted any quote containing Monash unit codes (`FIT2004`), degree codes (`A2006`), upload limits (`2000 KB`) or scholarship stipends (`RM2000`) as `past year`. Ongoing policy clauses (`2018年1月1日或之后`, `从2025年3月1日起`), cohort rules (`2023年入学起`), statutes (`《2003年高等教育支持法》`) and questions explicitly asking about a past year were dropped too.

Tightening `_YEAR` with proper lookbehind/lookahead exclusions, exempting statutes, full effective dates and cohort rules, and passing `question` into `_why_not` kept genuinely stale dates blocked while restoring valid answers.

### URL `?` cuts, `其他` prefixes and the 500-character list ceiling

Three smaller bugs in `wxbot/rag.py` threw away exact answers that the model had already picked:

- `_END = "。！？!?"` split sentences at `?` inside URLs (`.../electives?exam=none`), chopping the link in half and then dropping it as `a question`. Adding `_is_url_qmark` fixed both `sentence()` and `_spans()`.
- `_LEANS_BACK` matched bare `其` to block dangling sentences like `其流程如下`, which also matched `其他考核加起来 45 分以上`. Changing it to `其(?!他|余|中)` stopped the false drops without weakening the guard.
- `MAX_BLOCK = 500` dropped 50 list blocks in `r5`, including the 650-character MPU course list in a taught Q&A (`g0029`). Raising `MAX_BLOCK` to 900 (keeping `MAX_ITEMS = 10` and letting `render()` enforce WeChat's `REPLY_BYTES = 2000` limit) and raising `MAX_SENTENCE` to 320 recovered those lists. Two-column standalone `Label | Value` table rows, wrapped table headers and semicolon-terminated list items were also added.

### The 203x `not curated` over-drop

To stop an old FAQ page from contradicting a verified taught Q&A, `quotes()` dropped every non-curated guide quote whenever any taught Q&A or Hub FAQ quote appeared in the same reply. Once `bge-reranker-v2-m3` started retrieving exact official pages, `not curated` fired 203 times in `r4`: a loosely related Q&A at rank 5 (`rerank = 0.08`) was deleting the exact official guide at rank 1 (`rerank = 0.98`).

In `r5`, I first tried requiring `max(curated) >= max(other) - 0.15`, which barely moved the needle (203 down to 202) because `v2-m3` sigmoid scores cluster tightly between 0.85 and 0.99. In `r6`, switching to `max(curated) > max(other) + 0.05` (while still isolating Australian guides next to a Malaysia Q&A unless the student asks about Australia) dropped `not curated` cuts from 202 to 131 and restored step-by-step official payment, WES and Allocate answers.

### Topic-gap Q&A routing and card fallbacks

Strong Q&A matches (`score >= 0.6`) and Hub cards were still short-circuiting RAG on specific questions. Adding `_qa_misses_topic` in `wxbot/brain.py` checks whether a question names a specific English acronym (`CGPA`, `OSHC`, `Allocate`) or Chinese topic noun absent from the matched Q&A and demotes that match to `check` so RAG tries first and falls back to the Q&A if RAG has nothing. That cut `route=qa` errors from 19 in `r4` to 5 in `r5` and `r6`.

Similarly, splitting `BEYOND_CARD` into `BEYOND_OVERVIEW` and `BEYOND_KEY_DATES`, including `handbook_offering` and `official_search` (for unit-code queries where Hub returns links rather than a Handbook card), and checking `Result.cited_hits` full text/URL for `other unit` cut `route=hub` errors from 26 in `r2` to 6 in `r6`.

### Diversified remote pool (`80 -> 50`) and calibrating the sigmoid floor

In `r2`, `RERANK_POOL = 10` capped the reranker to RRF top-10 (recall ceiling 82.4%), even though RRF top-30 already held 90.8% of target pages. Raising `WXBOT_RAG_CANDIDATES` to 80 and `WXBOT_RERANK_REMOTE_POOL` to 50 with a two-pass URL diversity cap (`POOL_PER_URL = 2` first, then backfill) lifted Hit@5 to 83.72% (905/1,081) while keeping local VPS CPU fallback capped at `WXBOT_RERANK_POOL = 10`.

Calibrating the remote sigmoid floor also taught a sampling lesson. On a 217-question stratified check plus all 127 unanswerable questions, `RERANK_MIN = 0.05` rejected 43.3% (55/127) of unanswerables with 0/217 answerable loss. On the full 1,081 set in `r5`, however, `0.05` caused 10 answerable `no chunks` misses: 8 scored between 0.0265 and 0.0486, and 7 of those 10 actually held the right URL in top 5. Relaxing to `WXBOT_RERANK_MIN = 0.02` and `WXBOT_RERANK_CHUNK_MIN = 0.002` in `r6` cleared all 10 false `no chunks` misses.

## 3. Calibrating four judges and running dual-judge McNemar

Because `gemma4:26b` was both answering and judging locally, I ran a blind 60-question calibration (`30` `gemma4=0` and `30` `gemma4=1` from `r5`) across four judges using the exact `JUDGE_SYSTEM` prompt:

| Judge model | Request settings | Success | Positive rate | P50 latency | Agreement vs `gemma4` | Agreement vs `deepseek` |
| :--- | :--- | :---: | :---: | ---: | :---: | :---: |
| `step-5` | `max_tokens=1024` | 59/60 (1x HTTP 503) | 44.1% (26/59) | 2,665 ms | 94.9% (56/59) | 88.1% (52/59) |
| `gemma4:26b` | local Ollama | 60/60 | 50.0% (30/60) | local GPU | 100.0% | 93.3% (56/60) |
| `deepseek-flash` | `thinking: disabled`, `max_tokens=16` | 60/60 | 56.7% (34/60) | 272 ms | 93.3% (56/60) | 100.0% |
| `glm-5.3-flash` | `reasoning_effort: low`, `max_tokens=512` | 60/60 | 60.0% (36/60) | 824 ms | 86.7% (52/60) | 90.0% (54/60) |

One practical pitfall showed up right away: reasoning models spent small `max_tokens` budgets inside `reasoning_content` and returned an empty `content` string until thinking was disabled (`deepseek-flash`) or `max_tokens` was raised (`step-5` and `glm-5.3-flash`, which rejects `thinking: disabled` with HTTP 400).

Re-judging all 1,081 answerable replies independently with `deepseek-flash` (0 errors, ~19 s per run at 16x concurrency) confirmed the exact trend: `r2` 69.20% (748/1,081) -> `r5` 78.45% (848/1,081, `chi2 = 57.65`) -> `r6` 79.56% (860/1,081, +138 / -26, net +112, `chi2 = 75.13`).

## 4. Checking the free production model (`qwen/qwen3.8-27b`)

Before recommending `WXBOT_RAG_PICK=ids` for live WeChat traffic, I ran an 80-question stratified sample (20 hand-written `q*`, 50 generated `g*`, 10 unanswerable) on the production free Groq model (`qwen/qwen3.8-27b`) and compared all four setups under the same `deepseek-flash` judge:

| Setup (`questions-strat80`, `deepseek-flash` judge) | Answerable (70) | Hand-written `q*` (20) | Generated `g*` (50) | Unanswerable refused (10) | Over 4 s | P50 / P95 |
| :--- | :---: | :---: | :---: | :---: | :---: | ---: |
| `r2` baseline (`gemma4:26b`, `ids`) | 72.9% (51/70) | 85.0% (17/20) | 68.0% (34/50) | 80% (8/10) | 0% | 1.24 s / 2.20 s |
| `r6` (`gemma4:26b`, `ids`) | 78.6% (55/70) | 85.0% (17/20) | 76.0% (38/50) | 80% (8/10) | 0% | 1.60 s / 2.65 s |
| `r6` (`deepseek-flash`, `ids`) | 77.1% (54/70) | 80.0% (16/20) | 76.0% (38/50) | 80% (8/10) | 0% | 0.76 s / 1.80 s |
| `r6` (Groq `qwen/qwen3.8-27b` prod free, `ids`) | 74.3% (52/70) | 85.0% (17/20) | 70.0% (35/50) | 80% (8/10) | 0% (0/80) | 0.75 s / 1.85 s |

On the live free Groq tier with the remote GPU reranker, `r6` kept 0% over-4s replies, 0% uncited drops and 0% timeouts at 0.75 s P50 / 1.85 s P95. With `wechat-bot` PR #128 merged, the next production toggle is switching `.env` from `WXBOT_RAG_PICK=quote` to `WXBOT_RAG_PICK=ids`.
