---
layout: post
date: 2026-12-13 21:40:00 +0800
project: Web & Showcase
description: "Notes from auditing 44 GitHub repositories and local workspaces: synthetic public demos vs private client data, choosing between MIT, All Rights Reserved and NOTICE.md, lightweight static CI checks, and compiler portability."
ref: 44-repo-audit-licenses-and-boundaries
lang: en
source_repo: waldo0926.github.io
source_checked: 2026-12-13
title: "Auditing 44 repositories: license boundaries, public demos and static CI"
tags: [Architecture, Privacy, CI, C++, Refactoring]
image: /assets/og/44-repo-audit-licenses-and-boundaries.png
---

When projects accumulate over several semesters of coursework, consulting tools and side infrastructure, checking whether individual repos work in isolation is no longer enough. Half-forgotten coursework repos miss license files, public demos lag behind private builds, and local checkouts collect duplicate folders and stale worktrees.

This post documents what I checked and standardized across all 44 GitHub repositories and my local workspace in one pass.

## Separating public showcases from private operations

A few tools solve sensitive or client-adjacent workflows, so the first pass checked public/private boundaries before syncing any code:

- **Synthetic demo vs private tracker**: [`monash-abroad-tracker-demo`](https://github.com/Waldo0926/monash-abroad-tracker-demo) ([PR #5](https://github.com/Waldo0926/monash-abroad-tracker-demo/pull/5)) received December UI improvements from the private `monash-abroad-tracker` repo, such as two-line change cards, expandable long conditions, inline change details under stat tiles, mobile previous-to-next comparisons, and hash persistence across `signin.html`. Before committing, I verified that all 162 demo entries remain purely synthetic with zero leaked institution records.
- **Internal operational clarity**: private repo `Lama-Company-System` had no root `README.md`, even though backend tests (`48 passed`) and the frontend Vite build already lived in CI. Adding a concise root guide ([PR #10](https://github.com/Waldo0926/Lama-Company-System/pull/10)) gave future contributors one entry point without exposing internal files publicly.
- **Retiring superseded mirrors**: after confirming `jsonrar/fyp-secure-file-platform` and `Waldo0926/SecureView` were aligned publicly, the legacy private `secureview-team-mirror` (which had red CI and historical secret cleanup context) was queued for deletion rather than patched indefinitely.

## Not every repo gets an MIT license

A common mistake in batch repository cleanups is running a script that drops `MIT` into every folder without a `LICENSE` file. Reading each repository's existing docs and `NOTICE.md` showed why three distinct stances were needed:

| Repository | Stance kept | Why |
| :--- | :--- | :--- |
| Coursework refactors (`n-queens`, `c-cpp`, `wifi-survey`, `ed-web`, `abroad-demo`) | `MIT` | Intended as open-source portfolio examples; added missing `LICENSE` and README links |
| [`monash-attendance-reminder`](https://github.com/Waldo0926/monash-attendance-reminder) | `All Rights Reserved` | Source is visible for verification (`178` extension tests pass), while the README restricts redistribution/forks to keep manual attendance confirmation intact |
| `edge-fleet-ops-automation` & `homelab-network-automation` | `NOTICE.md` (no open-source license) | Existing `NOTICE.md` files explicitly state no open-source license is granted; kept unmodified and verified `9` and `5` pytest checks pass |

Treating licensing per repository avoided overwriting deliberate restrictions on the attendance extension and private-infra templates.

## Cheap static CI for repos without a runtime engine

Coursework and reference repos do not always justify spinning up heavy database servers in GitHub Actions, yet broken links, stray formatting or dialect mistakes still creep in.

In [`database-systems-sql-labs`](https://github.com/Waldo0926/database-systems-sql-labs) ([PR #2](https://github.com/Waldo0926/database-systems-sql-labs/pull/2)), the repo targets T-SQL (`sql/` and `tests/verification.sql`) orchestrated via `:r` includes in `run_all.sql`. Rather than provisioning a full SQL Server container in CI, a 51-line Python script (`scripts/check_sql.py`) wired into `.github/workflows/check.yml` enforces two invariants on every push and PR:

1. Every `.sql` file under `sql/` and `tests/` exists and is referenced by `run_all.sql` (zero orphaned scripts).
2. Comment-stripped SQL contains no disallowed MySQL syntax such as `SHOW CREATE DATABASE` or `FOR EACH ROW`.

Similarly, on `n-queens-algorithm-visualizer` ([PR #2](https://github.com/Waldo0926/n-queens-algorithm-visualizer/pull/2)) and `wifi-site-survey-analysis` ([PR #1](https://github.com/Waldo0926/wifi-site-survey-analysis/pull/1)), small checks caught broken README clone URL placeholders (`<your-repository-url>`), missing Chinese language switchers, and inconsistent dash punctuation.

## Catching compiler assumptions (`GCC` vs Apple `Clang`)

Compiling `c-cpp-programming-foundations` locally on macOS revealed code that passed Linux GCC CI (`cmake` matrix) only because of GNU extensions:

- `ccf-csp/2021/202104-2.cpp` and `202109-2.cpp` included non-standard `<bits/stdc++.h>`, which fails out of the box with Apple Clang.
- `ccf-csp/2019/201912-2.cpp` initialized a variable-length array (`int bin[n + 1][2] = {0};`), a GCC extension rejected under Clang C++17, while four older CCF CSP solutions triggered `-Wvla-cxx-extension`.

Replacing `<bits/stdc++.h>` with explicit standard headers (`<algorithm>`, `<cstdio>`, `<cstring>`) and switching variable-length arrays to `std::vector` / `std::array` in [PR #3](https://github.com/Waldo0926/c-cpp-programming-foundations/pull/3) kept the exact algorithmic logic intact while making every C11 and C++17 target compile cleanly under both Apple `clang++ -Wall -Wextra` and GitHub Actions Linux GCC CI.

## Cleaning duplicate local clones and worktrees

After syncing all remote PRs, auditing local folders surfaced typical disk clutter from months of feature branches: a double-nested `monash-study-kit/monash-study-kit` folder, an outdated `monash-abroad-tracker` duplicate inside a legacy directory, three already-merged October worktrees of `monash-hub`, an extra oct-dated extension copy alongside the active `store/` assets, and stale published snapshots. Checking `git status` and verifying that every local commit already existed on `origin/main` before pruning consolidated everything cleanly under one workspace root without losing untracked release assets.
