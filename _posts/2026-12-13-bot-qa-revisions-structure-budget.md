---
layout: post
date: 2026-12-13 11:00:00 +0800
project: Q&A bot
description: "How wechat-bot PRs #132, #133 and #134 add 20-version Q&A rollback, structure-aware guide chunking with in-budget retry, and a 10% safety-margin prompt budget without breaking quote indices."
ref: bot-qa-revisions-structure-budget
lang: en
source_repo: wechat-bot
source_checked: 2026-12-13
title: "Guarding a quote-only Q&A bot: version history, structure chunking and prompt budgets"
tags: [Python, RAG, SQLite, Testing, WeChat]
image: /assets/og/bot-qa-revisions-structure-budget.png
---

In [the previous RAG update]({% post_url 2026-12-07-bot-quote-rag-73-to-83 %}), `wechat-bot` lifted answerable accuracy on the 1,208-question benchmark from 73.08% to 82.98% while keeping every model answer strictly verbatim. Once accuracy crossed 80%, the next set of problems in `wechat-bot` (PRs #132, #133 and #134) was operational safety and prompt discipline: preventing accidental overwrites of live answers, stopping cut chunks from dropping valid quotes, and bounding prompt length cleanly when tuning local models.

## 1. Version history, owner-only boundaries and `import-qa` guards (`#132`)

Editing or re-importing taught Q&As used to overwrite rows in SQLite in place, and an in-memory `撤销` disappeared whenever the service restarted for a deploy:

- **`qa_revision` history without polluting retrieval**: every edit, phrasing update, merge, deletion or `import-qa --replace` now copies the previous state into a separate `qa_revision` table (keeping the newest 20 snapshots per pair). Live matching never reads `qa_revision`, so replaced policies cannot leak back into student replies, while `历史 <id>` and `回滚 <id> [rev]` inspect or restore earlier versions (including deleted pairs under their original IDs). Undo state for `教`, `改` and `删` now lives in the `kv` table so it survives restarts.
- **`import-qa --replace` guard and `qa-diff`**: edits made directly in WeChat after a file import (`qa.synced_at`) are kept by default during `--replace` and listed instead of being overwritten by an older local JSON file unless `--force` is passed. A new `qa-diff qa/*.json` command inspects differences and lists pairs taught only on the live bot.
- **Owner-only topics and `复查` expiry dates**: questions about GWP, MPU3999 and Level 1 / Level 3 unit limits (`brain.FORWARD_TOPICS`) now go straight to the owner unless a taught Q&A already covers them, stopping fallback RAG or web search from quoting generic policy text. `复查 <id> <date|span>` marks time-sensitive answers for weekly reminders in the 22:00 digest.
- **Fixing the WeChat retry empty-reply race**: `MPServer._once` now stores the finished answer itself when a retried HTTP callback arrives after completion but before the original callback stored it, backed by a deterministic regression test in `tests/test_mp.py`.

## 2. Structure-aware guide chunks, in-budget retry and Malaysia-safe synonyms (`#133`)

Even when retrieval found the right guide page, `wxbot/rag.py` still dropped valid quotes when fixed character windows cut through headings, list intros or multi-row tables. `wxbot/chunks.py` adds `split_guide()` for Monash Hub guide blocks:

- Section headings stay tracked at the top of each chunk.
- Short colon-ending intro lines (`:` or `：`) stay attached to their bullet lists so `_list_block()` does not reject items as dangling context.
- Split tables repeat their header row in every chunk (`_table_block()`), and chunk overlap copies whole short lines (`<= 140` characters) instead of slicing mid-sentence.

When a model reply still loses every quote in verification, `WXBOT_RAG_SYNC_RETRY=1` can now ask the model once more inside the same 4-second WeChat reply window whenever at least `WXBOT_RAG_SYNC_RETRY_MIN_S` (`1.5 s`) remains. Lexical retrieval also adds `retrieve.DEFAULT_SYNONYMS` (for pairs such as `补考`/`supplementary`, `休学`/`intermission`, `成绩单`/`transcript`), while explicitly keeping Australia-only terms such as `OSHC` out so Malaysia medical insurance questions do not pull in Australian student cover rules.

## 3. Prompt character budget with a 10% safety margin and aligned `[n]` indices (`#134`)

For issue #114 (keeping local model prompts inside the 4-second budget), cutting a chunk in half breaks sentence matching and confuses `[n]` source numbering. Setting `WXBOT_RAG_PROMPT_BUDGET` (default `0`, disabled) enables `rag.pack_hits()` in `wxbot/rag.py`:

```python
kept, omitted = pack_hits(question, hits, budget_chars)
```

1. **Whitespace-normalized deduplication**: chunks whose normalized text matches an earlier passage are dropped before prompting (`duplicate`).
2. **10% safety margin and prompt overhead upfront**: when `budget_chars > 0`, `safe_budget = int(budget_chars * 0.9)` reserves 10% headroom and subtracts `len(system())` plus the question wrapper before packing passages.
3. **Atomic trailing eviction with a guaranteed top hit**: trailing chunks that push total characters past `safe_budget` are omitted whole (`budget_exceeded`) without cutting mid-sentence, and the loop always keeps at least the top-ranked passage (`if kept and used + cost > safe_budget`).
4. **One filtered list across the whole RAG lifecycle**: `messages()`, `quotes()`, `_render_cited()` and `retry_messages()` all receive the exact same `kept` list (and non-zero budgets are included in the `rag_cache` key). That guarantees `[1]`, `[2]`, ... in the prompt always match the same index in source verification and final links, while `omitted` chunk IDs and reasons (`omitted=...`) are logged on `rag.Result` and `detail`.

On `wechat-bot` after PR #134 (plus the follow-up `.env.example` and `docs/OPERATIONS*.md` updates), `tests/test_rag.py` and the full test suite pass with `1015 passed` in `pytest` and `ruff` clean under `--select E9,F`.
