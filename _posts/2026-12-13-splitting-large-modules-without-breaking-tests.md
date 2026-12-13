---
layout: post
date: 2026-12-13 22:55:00 +0800
project: Study Kit
description: "How we split four 1,100 to 1,974 line Python modules across monash-study-kit and SecureView into transport, parser, action, and mixin files without breaking monkeypatches, MCP schemas, or tests."
ref: splitting-large-modules-without-breaking-tests
lang: en
source_repo: monash-study-kit
source_checked: 2026-12-13
title: "Splitting 1,900-line modules without breaking monkeypatches or CI"
tags: [Python, Refactoring, Testing, Architecture]
image: /assets/og/splitting-large-modules-without-breaking-tests.png
---

When shipping features quickly, files accumulate every concern in one place: HTTP requests, JSON validation, high-level commands, static schemas, and retry policies. During a recent portfolio review, four Python files stood out as overdue for splitting: `ontrack.py` (1,974 lines), `cli.py` (1,463 lines), and `mcp_server.py` (1,196 lines) in [monash-study-kit](https://github.com/Waldo0926/monash-study-kit), plus `auth_service.py` (1,344 lines) in [SecureView](https://github.com/Waldo0926/SecureView).

The constraint was simple: make module boundaries clear by responsibility while keeping every existing public import, monkeypatch hook, MCP tool schema, and test intact.

## 1. Separating transport, parsing, actions, and mixins

Instead of changing callers or rewriting test suites, each large file kept its role as the public facade while cohesive internal slices moved out:

| Repository | Original file | Split modules and line counts | Role preserved on facade |
| :--- | :--- | :--- | :--- |
| `monash-study-kit` ([PR #83](https://github.com/Waldo0926/monash-study-kit/pull/83)) | `ontrack.py` (1,974 lines) | `ontrack_parser.py` (554), `ontrack_http.py` (368), `ontrack_actions.py` (370) | `ontrack.py` (796): `OnTrackClient`, auth/session renewal, re-exports |
| `monash-study-kit` ([PR #83](https://github.com/Waldo0926/monash-study-kit/pull/83)) | `cli.py` (1,463 lines) | `cli_manage.py` (165), `cli_moodle.py` (218) | `cli.py` (1,139): parser wiring, top-level entrypoints, re-exports |
| `monash-study-kit` ([PR #83](https://github.com/Waldo0926/monash-study-kit/pull/83)) | `mcp_server.py` (1,196 lines) | `mcp_catalog.py` (179) | `mcp_server.py` (1,035): handlers and JSON-RPC loop |
| `SecureView` ([PR #258](https://github.com/jsonrar/fyp-secure-file-platform/pull/258)) | `auth_service.py` (1,344 lines) | `auth_throttle.py` (317), `auth_sessions.py` (188) | `auth_service.py` (870): `AuthService` combining both mixins |

In parallel, we trimmed `README.md` and `README.zh-CN.md` in `monash-study-kit` from over 60 KB each down to 102-line landing pages that point full command manuals to `docs.secureview.tech/study-kit/`.

## 2. The monkeypatch trap with `from module import X`

Running the full suite after extracting `cli_moodle.py` surfaced one failure out of 852 tests: `test_cli_submission_detail_and_materials_policy`. The test patched `cli.MoodleClient`, expecting `monash moodle submission` to pick up the fake client.

Because `cli_moodle.py` had written `from .moodlelib import MoodleClient` at module import time, patching `cli.MoodleClient` no longer affected `cli_moodle.cmd_m_submission()`. Replacing those early bindings with explicit runtime lookups through the facade module (`from . import cli` and `cli.MoodleClient()`) fixed the test immediately, and the same pattern in `ontrack_actions.py` kept `CACHE_FILE`, `SHEETS_DIR`, and `load_settings` monkeypatches working.

Rule of thumb for refactoring tested Python packages: tests often patch the namespace they import from, not where a helper is defined. Look up patchable dependencies through the public facade at call time unless you intentionally migrate every test.

## 3. Preserving MCP schemas byte for byte

`mcp_server.py` holds nearly 200 lines of static instructions, `TOOLS` metadata, legacy aliases, and `PARAM_HELP` descriptions. Moving those dictionaries into `mcp_catalog.py` created a dependency order problem because `TOOLS` maps tool names directly to handler functions like `t_todo`, which are defined inside `mcp_server.py`.

Rather than forcing a circular import or moving every tool handler at once, `mcp_catalog.py` stores `TOOL_DEFS` with handler function names as strings, and `mcp_server.py` binds the callables on load:

```python
TOOLS = {name: (globals()[fn_name], *rest) for name, (fn_name, *rest) in TOOL_DEFS.items()}
```

Both `tool_list()` schemas and token-budget tests remained completely unchanged.

## 4. Guardrails that paid for themselves

Automation caught three real regressions right before merge:

- **PyPI README check**: after trimming `README.md`, `scripts/check_dist.py` rejected the wheel because its metadata guard still requires an `## Installation` heading for the PyPI landing page. Renaming the section satisfied the check while keeping the concise layout.
- **Formatting and hygiene**: `ruff format --check .` in SecureView CI flagged two missing blank lines in the newly split mixin files, and running `ruff` + `pytest` after formatting passed all 718 local backend unit/API tests (7 GNU `find` tests skipped on macOS; `tests/integration` covered by CI `mysql-gate`) plus CI's backend, tamper-drill, MySQL, and live end-to-end checks.
- **Separate concerns across PRs**: when SecureView's `CI/frontend` failed due to a newly reported `vue-i18n` advisory on `main` (`GHSA-786j-gfwp-vhm5`), keeping that dependency refresh in its own frontend PR avoided mixing unrelated lockfile churn into a pure backend refactor PR.
