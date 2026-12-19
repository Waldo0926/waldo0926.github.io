---
layout: post
date: 2026-12-16 04:00:00 +0800
project: Q&A bot
description: "How five repositories were wired into a verifiable engineering loop: Hypothesis property and state-machine checks, 104 Python/TypeScript WAM parity vectors, fault injection that caught a real wxbot/llm.py crash, lightweight AST mutation checks, and reproducible PyPI builds."
ref: verifiable-engineering-loop-for-llm-and-student-tools
lang: en
preview: verifiable-engineering-loop-for-llm-and-student-tools
title: "Building a Verifiable Engineering Loop Across LLM Guards and Student Tools"
tags: [Testing, Property-Based Testing, Mutation Testing, RAG, Reproducible Builds]
image: /assets/og/verifiable-engineering-loop-for-llm-and-student-tools.png
---

Passing a hand-written suite of happy-path unit tests mostly proves that examples you already thought about work as expected. It rarely exposes malformed HTTP JSON payloads, subtle frontend/backend arithmetic drift, or edge cases where an agent confirmation token gets replayed. Across five repositories (`quotegate`, `wechat-bot`, `monash-hub`, `monash-study-kit`, and `monash-content-pipeline`), I put together a five-layer verification loop matched to each system's failure cost. Running that loop caught a real unhandled JSON crash in `wxbot/llm.py` and quantified exact blind spots across six core modules.

## 1. Matching verification tools to actual failure risk

Blindly copying every testing checklist item into every codebase creates maintenance weight without helping reliability. Instead, each layer targets a concrete failure mode across the five repositories:

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/verifiable-engineering-loop-for-llm-and-student-tools/five-layer-verification-loop-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/verifiable-engineering-loop-for-llm-and-student-tools/five-layer-verification-loop-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Five-layer verification architecture across five repositories: Hypothesis property and state-machine tests, 104 shared Python and TypeScript WAM parity vectors, HTTP and JSON-RPC fault injection, zero-dependency AST mutation checks, and reproducible SOURCE_DATE_EPOCH builds plus mirror consistency audits.">
    </picture>
  </div>
  <figcaption>Five deterministic verification layers mapped to five repositories with zero new runtime dependencies.</figcaption>
</figure>

All five pull requests passed CI and are merged cleanly into their default branches:

| Repository & PR | Key Verification Additions | Measured Results | Bugs Fixed or Extra Assurance |
| --- | --- | --- | --- |
| `quotegate` (#5) | Hypothesis PBT + 8 RAG attack families + AST mutation + repro build | 23 pytest passed; 9/9 attacks blocked, 3/3 benign kept, P95 0.019 ms | 79.1% mutation kill rate (87/110), PyPI build attestations |
| `wechat-bot` (#151) | Blind human eval CLI + cross-family `judge-audit` + 8 ablations + faults | 1,051 pytest passed; `crosscheck` mutation 62.5% (20/32) | Fixed uncaught `wxbot/llm.py` crash on non-JSON or list payloads |
| `monash-hub` (#352) | 104 Python/TS WAM vectors + DAG plan PBT + crawler/LLM faults | 212 local Python + 130 Vitest passed; Postgres CI green | `marks` mutation 88.9% (8/9), zero new frontend npm deps |
| `monash-study-kit` (#85) | `RuleBasedStateMachine` + prompt-injection red-team + repro build | 861 pytest passed (15 platform skips); 3-build SHA-256 identical | `untrusted` 100.0% (1/1), `service_actions` 83.3% (5/6) |
| `monash-content-pipeline` (#5) | HMAC webhook notifier + SQLite/HTTP mirror drift checker + faults | 26/26 unittest passed with Pillow (0 skipped) | Gotenberg faults leave no partial PDF; `TODO.md` completed |

## 2. Why an executable state machine beats offline TLA+ here

For `monash-study-kit`, the highest-risk boundary is not text formatting. It is ensuring user confirmation for sensitive student actions (`service_actions.py`) cannot be bypassed by replaying tokens, mutating argument digests, or acting after TTL expiration.

Writing a standalone `.tla` specification in a docs folder looks formal on paper, yet it quickly diverges from Python code as features evolve. Instead, [test_action_state_machine.py](https://github.com/Waldo0926/monash-study-kit/blob/main/tests/test_action_state_machine.py) uses Hypothesis `RuleBasedStateMachine` directly against the live `service_actions.py` implementation. Every PR run fires randomized transition sequences verifying:

- At-most-once execution for any issued confirmation token;
- Fail-closed rejection when user confirmation is missing, ownership mismatches, or parameter digests change;
- Terminal-state absorption once consumed, expired past TTL, or cancelled.

Because the specification drives the real code directly, any refactor that violates an invariant fails CI immediately. In the same suite, `tests/test_security_properties.py` also fuzzes `untrusted.py`, `syncer.safe_name()`, and `context_pack.py` against mixed-case closing-tag breakouts, attribute escapes, RTL overrides, and `materials_only` isolation limits.

## 3. Cross-language WAM parity and real fault catches

In `monash-hub`, course marks and WAM calculations exist in two languages: Python on the backend (`app/knowledge/marks.py`) and TypeScript on the frontend (`utils/marks.ts`). Left independent, subtle rounding or zero-credit edge cases drift silently. I generated 104 shared parity cases into `marks_parity_vectors.json` spanning weighted fails, retakes, and boundary scores, so both `pytest` and `vitest` assert exact parity on every commit without adding any frontend runtime dependency.

Fault injection paid off immediately on `wechat-bot`. Sending HTTP 200 responses containing broken JSON (`ValueError`) or JSON arrays (`[...]` instead of an object) into `_post_chat()` in `wxbot/llm.py` triggered an unhandled crash. Wrapping both JSON decoding failures and non-dict payload checks into `LLMError` lets `retrieve.py` and `brain.py` degrade predictably rather than dropping requests.

## 4. AST mutation scores as honest diagnostics

After confirming tests pass on intact code, `scripts/mutation_check.py` injects single-node AST mutations (`Compare`, `BoolOp`, and `UnaryOp` flips) and checks how often existing tests fail as expected:

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/verifiable-engineering-loop-for-llm-and-student-tools/mutation-and-coverage-chart-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/verifiable-engineering-loop-for-llm-and-student-tools/mutation-and-coverage-chart-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="AST mutation kill rates across six core modules and survivor diagnosis: untrusted.py 100.0% (1/1), marks.py 88.9% (8/9), service_actions.py 83.3% (5/6), quotegate core.py 79.1% (87/110), crosscheck.py 62.5% (20/32), and monash-hub plan.py without PostgreSQL 38.5% (20/52).">
    </picture>
  </div>
  <figcaption>Left: single-point AST mutation kill rates across six core modules. Right: why two modules scored lower and what fault injection exposed.</figcaption>
</figure>

Breaking the mutation runs into concrete numbers shows where future test effort belongs:

| Target Module | Killed / Total | Kill Rate | Survivor Diagnosis |
| --- | ---: | ---: | --- |
| `monash-study-kit · untrusted.py` | 1 / 1 | 100.0% | No blind spots in tested tag escaping path |
| `monash-hub · marks.py` | 8 / 9 | 88.9% | Single boundary equality equivalent remaining |
| `monash-study-kit · service_actions.py` | 5 / 6 | 83.3% | Exact `now == expires_at` equality boundary at line 68 |
| `quotegate · core.py` | 87 / 110 | 79.1% | Remaining survivors sit mostly on whitespace normalization guards |
| `wechat-bot · crosscheck.py` | 20 / 32 | 62.5% | Decimal formatting tolerance & composite boolean order need more edge inputs |
| `monash-hub · plan.py` (no DB) | 20 / 52 | 38.5% | Over half of branches require PostgreSQL queries skipped in offline unit runs |

Treating low kill rates honestly is more useful than chasing a 95% headline metric. Seeing 62.5% on `crosscheck.py` points directly to decimal-precision combinations worth adding next, while 38.5% on offline `plan.py` simply reflects SQL-coupled paths exercised inside Postgres CI.

## 5. Reproducible packaging and next research steps

For PyPI distribution (`quotegate` and `monash-study-kit`), CI and release workflows pin `SOURCE_DATE_EPOCH` from the commit timestamp, run `scripts/check_dist.py --verify-reproducible` to confirm identical SHA-256 digests across independent `wheel` and `sdist` builds, enable PyPI Trusted Publishing attestations, and publish `SHA256SUMS.txt` on GitHub releases.

With this deterministic engineering baseline in place, the next step shifts back to `wechat-bot` evaluation rigor for research work: running paired single-factor ablations (`eval-ablate` with exact McNemar p-values), blind human grading (`blind-export` and `blind-import`), and cross-family `eval-judge` bias calibration (`judge-audit`). Those empirical numbers will form Part 2.
