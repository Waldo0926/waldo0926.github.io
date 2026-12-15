---
layout: post
date: 2026-12-06 15:00:00 +0800
project: Q&A bot
description: "Upgrading the WeChat Q&A bot to bge-m3 and a remote GPU reranker inside a 4-second reply budget: speculative retrieval before rules, a 1.5s timeout with circuit breaker, and a silent vector mismatch bug."
ref: bot-speculative-retrieval-reranker
lang: en
source_repo: wechat-bot
source_checked: 2026-12-06
title: "Speculative retrieval and a remote GPU reranker inside a 4-second budget"
tags: [Python, RAG, SQLite, WeChat]
image: /assets/og/bot-speculative-retrieval-reranker.png
---

When the 1,208-question eval started returning real numbers, the biggest bottleneck was not the language model. The RAG prompt only receives 5 passages, and with `bge-small`, the right page was missing from those 5 passages on 29% of the 1,081 answerable questions (71% recall@5).

Fixing retrieval meant larger models, which immediately collided with WeChat's 5-second passive reply limit (the bot targets 4 seconds internally). These changes went in across `wechat-bot` PRs #118, #120, #122 and #124, paired with `services/rag_gpu_server.py` in `isolated-local-ai-gateway`.

## Starting retrieval before the rules run

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/bot-speculative-retrieval-reranker/speculative-timeline-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/bot-speculative-retrieval-reranker/speculative-timeline-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Timeline comparing sequential retrieval exceeding the 4s budget (40% timeouts) against speculative background retrieval with remote GPU reranking and a 60s circuit breaker">
    </picture>
  </div>
  <figcaption>Overlapping <code>bge-m3</code> retrieval with the rule checks inside WeChat's 5-second limit, plus the 1.5 s timeout and 60 s circuit breaker on the remote GPU reranker.</figcaption>
</figure>

In PR #118, switching the embedding model to `BAAI/bge-m3` (`WXBOT_EMBED_MODEL=BAAI/bge-m3`) pushed recall@5 on all 1,081 answerable questions from 71% to 77% at 0.13 s per query. Adding an optional cross-encoder reranker (`wxbot/rerank.py`, `WXBOT_RERANK_MODEL`) over the top 10 passages reached 79%, at about 0.7 s extra CPU time on the VPS.

Running that reranker in sequence after the rule layers broke the latency budget. On a 300-question sample, 40% of model calls timed out and correct answers fell from 52% to 42%.

The fix was to start passage retrieval in a background thread before checking rules and the Monash Hub API. If a taught Q&A or rule answers the question, the background result is simply ignored; if the request reaches RAG, the retrieval has already overlapped the Hub lookup. On a 90-question check, timeouts dropped back to 8% and accuracy rose to 61% (versus 58% without the reranker).

Two small bugs surfaced immediately after moving retrieval to a worker thread:

- Sharing one SQLite connection between the rules thread and the retriever thread failed during eval with `"bad parameter or other API misuse"`. Giving the retriever its own connection fixed it (#118).
- Fresh CLI commands (`ask` and `coverage`) built the word index over 11,000 passages on their first search, exceeding the new search timeout and printing `"rag search timeout"`. Warming the index before searching fixed the CLI; the long-running bot already warmed it at startup (#120).

## Switching production to `bge-m3`

Re-embedding all 11,000 passages takes about 40 minutes, so I verified the full 1,208-question set three times with `gemma4:26b` on the local GPU before changing production (#120). Changing only retrieval:

- `bge-small`: 57% right
- `bge-m3`: 61% right (+97 / -54 over `bge-small`, McNemar `chi2 = 11.7`)
- `bge-m3` + local reranker: 63% right (+69 / -53 over `bge-m3`, `chi2 = 1.8`, not significant yet, 0.4 s slower)

Production switched to `WXBOT_EMBED_MODEL=BAAI/bge-m3` with a backup (`data/backups/kb-before-bge-m3.sqlite`) kept for rollback.

## The silent embedding-model mismatch

During Round 2 of the 200-question model comparison on 2026-12-06, retrieval on the 180 answerable questions dropped from 128/180 in Round 1 to 120/180. It looked like a code regression.

It was not. Round 2 had been started without loading `.env`, so the process embedded queries with the default `bge-small` while the live SQLite database now held `bge-m3` vectors. Vectors from two models cannot be compared, so `Retriever._load` skipped every vector and fell back to keyword-only search without logging a warning. On those same 180 questions, keyword-only finds 120, `bge-small` finds 128 and `bge-m3` finds 143.

PR #122 added a warning in `Retriever._load` whenever fewer than half of the passages match the active embedding model, printing both model names, and documented loading `.env` before running `ask`, `coverage` or `eval`.

## Offloading the reranker with a timeout and circuit breaker

After switching the RAG prompt to pick quotes by number, the local `bge-reranker-base` crossed statistical significance on the 1,081 answerable questions: 63.1% to 66.0% (+77 / -46, McNemar `chi2 = 7.3`), still at 0.7 s of VPS CPU time.

To run the larger `BAAI/bge-reranker-v2-m3` without spending VPS CPU, I exposed `/v1/rerank` in `services/rag_gpu_server.py` on the workstation (fp16 on CUDA, auto-unloaded after 300 idle seconds) and wired `WXBOT_RERANK_URL` into the bot (#124). Because the shared GPU box can reboot or run out of VRAM (returning HTTP 500 when `gemma4:26b` holds 18.65 of 20 GB), the client treats it as strictly optional:

1. Call `WXBOT_RERANK_URL` first with `WXBOT_RERANK_TIMEOUT` set to 1.5 s.
2. On timeout or HTTP error, fall back to local `WXBOT_RERANK_MODEL` if set, otherwise keep the existing retrieval order.
3. Open a 60-second circuit breaker after any failure so subsequent questions skip the remote host instead of burning 1.5 s each.

The `search` CLI also prints an `rr` score whenever a reranker responds, making it easy to confirm which path ran. Both remote and local rerankers stay off until enabled in `.env`, so a GPU outage cannot slow down live student replies.
