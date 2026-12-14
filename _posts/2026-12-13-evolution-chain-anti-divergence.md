---
layout: post
date: 2026-12-13 21:35:00 +0800
project: Monash Tools
description: "How corner-case fixes from downstream apps flow back to upstream libraries along single-direction evolution chains in ed-web, ed-digest, wechat-bot and quotegate without silent fork drift."
ref: evolution-chain-anti-divergence
lang: en
source_repo: ed-web
source_checked: 2026-12-13
title: "Preventing fork drift along single-direction evolution chains"
tags: [Python, JavaScript, Testing, Architecture, Refactoring]
image: /assets/og/evolution-chain-anti-divergence.png
---

Across several of my projects, newer tools grew by extracting code out of an older prototype or splitting a shared rule engine out of an application repo. Over a few months, that leaves a dependency chain on paper, while bugs get fixed where they first hurt in production. Without an explicit sync pass, the upstream library and its earlier sibling quietly diverge.

During an end-of-year audit across my repositories, two clear backport loops stood out: the Ed downloader family (`ed-web` to `ed-digest` and [Study Kit](https://github.com/Waldo0926/monash-study-kit)) and the grounded Q&A validator (`quotegate` extracted from `wechat-bot`).

## Two chains, two directions of drift

Both chains started small and accumulated fixes under different pressures:

| Chain | Upstream / Core | Downstream / Runtime | Where drift appeared |
| :--- | :--- | :--- | :--- |
| Ed exporter | [`ed-web`](https://github.com/Waldo0926/ed-web) (`app.js`) | `ed-digest` and `monash-study-mcp` | Lesson module order and body attachments |
| Quote checker | [`quotegate`](https://github.com/Waldo0926/quotegate) | [`wechat-bot`](https://github.com/Waldo0926/wechat-bot) (`reply_check.py`) | Chinese negation, URL question marks, year filters |

In the first chain, `ed-web` is a zero-backend browser tool. Its parsing and zip packaging ideas later moved into Python inside `ed-digest` and `monash-study-kit`. When real unit forums hit edge cases, the Python pipeline received fixes first (`ed-digest` PR #36), leaving `ed-web` behind.

In the second chain, `wechat-bot` ran live Q&A first, so grounding edge cases were discovered and patched inside the bot's reply checker, even though those same regex rules had already been extracted into `quotegate` for reuse.

## Backporting `ed-digest#36` into `ed-web`

Inspecting `ed-web` ([PR #8](https://github.com/Waldo0926/ed-web/pull/8)) showed three real differences in how lessons were exported to ZIP archives:

1. **Module ordering by first lesson position**: sorting modules only by their own metadata id or index could diverge from the order shown in Ed's sidebar when teachers added or rearranged weeks later. Tracking each module's earliest lesson timestamp or sequence key aligns folder ordering with the course schedule.
2. **Numbered week folders (`01 Week ...`)**: prefixing zip directories deterministically keeps downloaded folders ordered inside Finder and Explorer without renaming files by hand.
3. **`edusercontent.com` lesson-body `<file>` attachments**: teachers often embed PDFs or slides directly inside rich lesson document XML (`<file url="..." filename="...">`) rather than creating dedicated downloadable slide blocks. Fetching and bundling those embedded `<file>` nodes in `app.js` prevents missing readings when exporting a whole week.

Because `ed-web` runs client-side in JavaScript while `ed-digest` runs in Python, sharing a single code package across both was not practical. Instead, syncing behavior relies on matching unit tests: `ed-web` PR #8 expanded `tests/sync.test.mjs` and `tests/zip.test.mjs` to 15 Node test cases covering module ordering, numbered folders and XML `<file>` attachment extraction, keeping the JS and Python outputs aligned.

## Closing the loop between `wechat-bot` and `quotegate`

In `quotegate`, production bug fixes from `wechat-bot` were missing in the standalone package. Porting them in [quotegate PR #2](https://github.com/Waldo0926/quotegate/pull/2) (`v0.2.0`) required bringing back five specific rules tested on real student messages:

- **Chinese pronoun disambiguation (`其(?!他|余|中)`)**: treating `其` followed by `他`, `余` or `中` as an ordinary pronoun (`其他`, `其余`, `其中`) avoids falsely triggering negation or hedging heuristics.
- **Semicolon sentence boundaries and `_is_url_qmark`**: splitting Chinese clauses at semicolons (`；`) when verifying sentence-level quotes, and ignoring `?` characters inside query strings (`_is_url_qmark`) so a link containing `?id=123` never splits a URL in half during grounding checks.
- **Entity and year filters**: separating course codes, currency amounts, file sizes and regulation identifiers from arbitrary numbers, and distinguishing statutory years (`_ACT_YEAR`) and active range years (`_ONGOING_YEAR`) so valid citations of past rules are not rejected as outdated.

Running cross-platform CI on the backport immediately caught a small Python lint discrepancy as well: `ruff` rule `FURB167` flagged `re.I`, which was updated to `re.IGNORECASE`, bringing all 7 CI matrix checks green alongside 17 pytest contract tests in `quotegate` (`wechat-bot` remains green at 1018 pytest cases in [PR #137](https://github.com/Waldo0926/wechat-bot/pull/137)).

## Immutable pins vs floating branches downstream

Downstream services in the Ed chain (`ed-digest` and `monash-study-mcp`) consume `monash-study-kit` rather than vendoring its source. Whenever a core change lands on GitHub before a PyPI release is tagged, temporarily pinning `[tool.uv.sources]` in `pyproject.toml` to a verified 40-character Git commit SHA avoids depending on a moving `main` branch.

Even then, that pin is only an interim step. Once the matching core release passes Trusted Publishing CI and lands on PyPI, switching downstream `pyproject.toml` dependencies back to the exact `==<version>` PyPI release removes Git fetch overhead and aligns version diagnostics (`monash-study-mcp://version`) with what users install via `uv tool`.

Single-direction chains do not stay synced by accident. Keeping behavioral fixtures in both repos, documenting parity explicitly in changelogs, and treating commit pins as temporary bridges keeps upstream prototypes and downstream services predictable over time.
