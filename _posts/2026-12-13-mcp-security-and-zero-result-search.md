---
layout: post
date: 2026-12-13 21:30:00 +0800
project: Study Kit
description: "In Study Kit 1.23.1, two threads submit the same confirmation ticket at once and a SQLite write transaction lets only one of them act. Monash Hub now counts searches with no results by day, without users or IP addresses, and keeps those terms off the popular list."
ref: mcp-security-and-zero-result-search
lang: en
source_repo: monash-study-kit
source_checked: 2026-12-13
title: "Testing Repeat Confirmations and Counting Empty Searches"
tags: [Python, Security, MCP, SQLite, PostgreSQL, Privacy, Testing]
image: /assets/og/mcp-security-and-zero-result-search.png
---

Following [the earlier five-repo hardening pass]({% post_url 2026-12-13-loopback-auth-conflict-guards-snapshots %}), clearing the open issue backlog surfaced two concrete lessons in [Study Kit](https://github.com/Waldo0926/monash-study-kit) (`v1.23.1`, [PR #81](https://github.com/Waldo0926/monash-study-kit/pull/81)) and [Monash Hub](https://github.com/Waldo0926/monash-hub) ([PR #338](https://github.com/Waldo0926/monash-hub/pull/338)).

## 1. Turning a remote MCP security checklist into negative tests (`monash-study-kit` `v1.23.1`)

Static security checklists go stale quickly once OAuth scopes, reverse-proxy routes or two-step confirmation flows keep changing. When closing issues `#69` and `#70`, each item on the `v1.5` security review checklist became a negative test in `tests/test_security_v15.py` and `tests/test_ontrack.py` instead of staying prose in a doc.

### What the anti-replay and isolation suite verifies

- **Single-execution confirmation tickets (`service_actions.execute`)**: confirmation tickets bind to `client_id`, action kind and exact payload hash. Expired, tampered, cross-client or `unknown`-outcome tickets are refused, and a two-thread concurrent execution test exercises SQLite `BEGIN IMMEDIATE` reservation so only one thread claims the ticket and triggers the external action once.
- **Draft drift guard (`send_draft`)**: before sending a Gmail draft, execution hashes the live draft (`raw_sha256`) and rejects the request if the content changed after preview.
- **OAuth / PKCE and proxy exposure**: negative cases check missing or wrong `code_verifier`, authorisation code replay, unregistered redirect URIs, revoking one client without breaking sibling clients, and `404`/`405`/`403` boundaries on reverse-proxy paths outside `/mcp`.

### Three real gaps surfaced by testing the checklist

1. `src/monash_study_kit/remote.py`: `SCOPES` omitted `ontrack.read` and `ontrack.write`, leaving the published OAuth metadata and explicit scope checks out of sync with the pairing page options while legacy `monash` clients kept working.
2. `src/monash_study_kit/doctor.py`: `scrub()` missed JSON-quoted secrets (`access_token`, `refresh_token`, `auth_token`, `id_token`, `client_secret`, `code_verifier`), `Cookie:` headers, and raw Google OAuth token prefixes (`ya29.*`, `1//*`).
3. `src/monash_study_kit/ontrack.py`: `read_task_sheet_markdown` cached downloaded PDFs directly instead of writing through `save_download()`'s PID-scoped atomic temporary file with cleanup on failure.

As noted in `docs/SECURITY-REVIEW-1.5-SCOPE.md`, server-side enforcement is covered by tests, while whether a third-party MCP client renders the preview verbatim before asking the user to confirm remains a client-side UI boundary. Before merge (`0283485`), `uv run pytest -rs -q` ran `852 passed, 15 skipped`, `uvx ruff@0.6.9 check src tests` passed, `check_dist.py 1.23.1` verified 83 wheel files and 202 sdist files, and 10/10 cross-platform GitHub Actions checks passed.

## 2. How Monash Hub counts searches with no results

`monash-hub` already had opt-in categorical feedback for missing content (`#315`), yet production had zero submissions while curated seed expansion in `crawler/official/seeds.py` needed real demand signals. The goal was to measure what students search for and fail to find without turning search into a personal query log.

The search text itself can contain personal information. These filters catch common identifiers but cannot guarantee that every retained phrase is anonymous.

### Admission rules and isolation in `backend/app/search/popular.py`

- **Reuse the daily aggregate table without user metadata**: missed searches write to `search_terms` under a `zero:` prefix (`zero:<normalised>`) keyed only by term and calendar day, with no user ID, IP address, session ID or per-request timestamp.
- **Strict input filtering (`normalise_zero()`)**: queries are lowercased, trimmed, capped at `MAX_ZERO_LENGTH = 40` and `MAX_ZERO_WORDS = 3`, and dropped if they contain emails, URLs, domains, five or more consecutive digits, questions or multi-line chat pastes.
- **Multi-day noise threshold and strict read boundaries**: daily hits share `DAILY_CAP` so one repeated lookup cannot skew totals, `zero_results(min_days=2)` only reports terms observed on at least two distinct days, `/api/v1/search/popular` explicitly excludes `zero:` rows, `CN_READONLY_MODE` skips writes, and `frontend/pages/privacy.vue` documents the aggregate counter.
- **Read-only operator report**: `python -m app.search.misses_report` (`backend/app/search/misses_report.py`) joins multi-day `zero:` terms with categorical missing-content feedback to prioritise new seeds.

The first backend CI run caught one regression out of 1,751 tests: `test_a_search_that_finds_something_is_counted_once_per_search` in `backend/tests/test_popular_searches.py` assumed querying `ZZZ9999` wrote nothing to `SearchTerm`, whereas it now intentionally records `('zero:zzz9999', 'ZZZ9999', 1, today)`. Updating that assertion (`5dc4a7b`) brought backend PostgreSQL tests to 1,751/1,751 alongside Frontend and Browser E2E checks before merge (`b77b4d6`). The same PR also closed the 30-unit cross-faculty 2026 Handbook spot-check (`#314`, 30/30 matched) and `/units/compare` live acceptance (`#316`), leaving `#315` open until a few days of live `zero:` counts accumulate and `#317` waiting on the backfill model choice for the remaining 20 older official translations.
