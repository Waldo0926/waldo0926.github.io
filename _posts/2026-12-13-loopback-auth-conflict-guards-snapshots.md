---
layout: post
date: 2026-12-13 18:00:00 +0800
project: Study Kit
description: "Local services that listen only on 127.0.0.1 now require auth, the bot checks for conflicts before changing an answer, and proposals are snapshotted before they are written. The changes span five repositories, including Study Kit, the local AI gateway and the Q&A bot."
ref: loopback-auth-conflict-guards-snapshots
lang: en
source_repo: monash-study-kit
source_checked: 2026-12-13
title: "Loopback Auth, Conflict Checks and Snapshots Across Five Repositories"
tags: [Python, Security, SQLite, Testing, Homelab]
image: /assets/og/loopback-auth-conflict-guards-snapshots.png
---

Earlier today, two posts walked through [Study Kit 1.22's context pack and XML boundaries]({% post_url 2026-12-13-study-kit-context-pack-boundaries-eval %}) and [the `wechat-bot` version history and prompt budget changes]({% post_url 2026-12-13-bot-qa-revisions-structure-budget %}). A follow-up pass applied four related safety and reproducibility patterns across five public repositories: [Study Kit](https://github.com/Waldo0926/monash-study-kit), [Isolated Local AI Gateway](https://github.com/Waldo0926/isolated-local-ai-gateway), [MUMGuide Q&A Bot](https://github.com/Waldo0926/wechat-bot), [Monash Content Pipeline](https://github.com/Waldo0926/monash-content-pipeline) and [Monash Hub](https://github.com/Waldo0926/monash-hub).

## 1. Loopback auth and `0600` service discovery

Local services bound to `127.0.0.1` often skip authentication because they are not exposed on a LAN interface, yet any local process or cross-origin browser tab still shares the loopback address if only host checks stand in the way.

### Study Kit `v1.23.0`: one-time bootstrap token to `HttpOnly` cookie

In `monash-study-kit` ([PR #80](https://github.com/Waldo0926/monash-study-kit/pull/80)), `src/monash_study_kit/library.py` adds a two-step session flow to `monash library` while preserving its `127.0.0.1` bind and `Host` / `Origin` validation:

1. `make_server()` generates a single-use bootstrap token (`auth_url`) valid for 5 minutes and prints `/auth?token=...` as the launch URL.
2. `_handle_auth()` validates the token, invalidates it immediately after first use, and sets an `HttpOnly; SameSite=Strict` cookie (`monash_library_session`). `HEAD /auth` returns `405` without consuming the token so link previewers or preflight probes do not break first login.
3. Unauthenticated requests to `/`, `/download` and `/export` now return `401` unless `_has_valid_session()` matches the active session cookie (`require_auth=False` remains available for isolated unit fixtures such as `tests/test_ed_export.py`).

After the final edit, `uvx ruff@0.6.9 check src tests` passed, `uv build` plus `check_dist.py` passed (`83` files in the wheel and `201` in the sdist), `uv run pytest -q` passed (`840 passed, 15 skipped`), and 10/10 CI checks passed. The companion guide is synced in `monash-tools-docs` ([PR #36](https://github.com/Waldo0926/monash-tools-docs/pull/36)) on [docs.sxwen.com](https://docs.sxwen.com/study-kit/privacy/).

### Isolated Local AI Gateway: opt-in Bearer auth and PID-checked `0600` discovery

In `isolated-local-ai-gateway` ([PR #4](https://github.com/Waldo0926/isolated-local-ai-gateway/pull/4)), `services/rag_gpu_server.py` adds optional local Bearer authentication (`RAG_AUTH_TOKEN`, `RAG_AUTO_TOKEN=1`) and atomic service discovery metadata (`RAG_DISCOVERY_FILE`). All three settings default to off so existing unauthenticated callers keep working without changes.

- `resolve_auth_token()` and `is_bearer_authorized()` enforce Bearer verification on `/embed`, `/rerank`, `/index` and `/search`. `/health` stays unauthenticated and reports only an `auth_enabled` boolean, never the token itself.
- `write_discovery_file()` writes JSON metadata (`pid`, `host`, `port`, optional token) through a temporary file with `0o600` permissions and atomic rename. `read_discovery_file()` checks `os.kill(pid, 0)` before trusting a stale record, and `remove_discovery_file()` cleans up only when the recorded `pid` matches the exiting process.

Verification ran `18` `unittest` cases in `tests/test_rag_gpu_server.py` (`OK`), `py_compile`, and CI `test`.

## 2. Deterministic pre-write conflict guards and crosscheck proposals

In `wechat-bot` ([PR #136](https://github.com/Waldo0926/wechat-bot/pull/136)), adding new Q&A pairs through `教` or reconciling official web changes in `crosscheck.py` gets deterministic write guards before SQLite rows change:

- **Pre-write duplicate and near-duplicate guard (`wxbot/kb.py`, `wxbot/brain.py`)**: before `教` writes a pair, `KB.check_qa_conflict()` normalizes the answer and checks a SHA-256 hash against active entries. An exact normalized answer (`duplicate_answer`) is blocked with a reminder to attach an alias via `也问` instead of creating a duplicate card. High phrase match (`>= config.QA_STRONG`) or `>= 0.75` token overlap (`possible_missing_supersede`) prints a warning pointing the maintainer to `改` or `删`.
- **Single-sentence `update_qa` proposals from `crosscheck` (`wxbot/crosscheck.py`)**: `queue_proposals()` turns single-sentence amount, day or year mismatches against official Monash pages into `update_qa` rows in the proposal queue. `Brain.auto_digest()` surfaces each queued ID once at 22:00 using `crosscheck_prop_shown.<id>`, and writes apply only after owner confirmation (`建议` / `采纳 P编号`), preserving existing `qa_revision` history for `撤销` and `回滚`.

After the final edit in `wechat-bot`, `uvx ruff@0.6.9 check --select E9,F wxbot tests` passed, `.venv/bin/python -m pytest -q` passed (`1018 passed`), and CI passed (`test (3.12)`, `test (3.13)` and `audit`).

## 3. Guarded Markdown proposal queue and pre-apply snapshots

In `monash-content-pipeline` ([PR #3](https://github.com/Waldo0926/monash-content-pipeline/pull/3)), automated brief generation previously wrote draft updates without a stateful review queue or rollback copy. The new `pipeline/proposals.py` module (`ProposalStore`, `safe_article_path()`, `ProposalError`) and `--proposals-dir` flag on `pipeline/run_pipeline.py` enforce checks before touching Markdown files:

1. `safe_article_path()` rejects paths escaping the configured article root.
2. Enqueueing checks source URL grounding with `validate_grounded_brief()` and rejects duplicate normalized content hashes or duplicate `pending` proposals for the same target file.
3. Approving a proposal copies the existing target directory into `snapshots/<id>/files` with `metadata.json` first, writes the updated `.md` file atomically, and exposes `rollback_snapshot()` to restore the directory state if an edit needs to be reverted.

The local `unittest` run ran `14` tests (`13 ok, 1 skipped` because `Pillow` is not installed locally), and GitHub Actions `test` passed.

## 4. Dual JSON and Markdown translation reports

In `monash-hub` ([PR #337](https://github.com/Waldo0926/monash-hub/pull/337), supporting issue `#317`), `crawler/translate/compare.py` kept a clear side-by-side Markdown comparison table for humans while lacking a machine-readable artifact for threshold comparisons across runs. Adding pure helpers (`summarize_model()`, `build_report()`, `render_markdown()`), `--json-out` and `--baseline` outputs per-model `P50` and `P95` latencies, `failed` and `kept` counts, and deltas against a saved baseline JSON without altering the Markdown output format.

Synthetic unit tests in `backend/tests/test_translate_compare.py` (`2 passed`) and `ruff` checks passed locally, and all 4 CI checks on `monash-hub` passed before merge.
