---
layout: post
date: 2026-12-14 21:30:00 +0800
project: Monash Hub
description: "Decoupling read-only security isolation from enterprise showcase flags on one codebase, adding create_app() read-only tests, automating schema-checked whitelist sync and git archive deploys, and aligning secondary pages to a 1220px grid."
ref: hub-dual-flag-isolation-and-sync
lang: en
source_repo: monash-hub
source_checked: 2026-12-14
title: "Decoupling security flags, whitelist sync, and full-width UI on Monash Hub's mainland node"
tags: [FastAPI, Nuxt, PostgreSQL, Architecture, Deployment]
image: /assets/og/hub-dual-flag-isolation-and-sync.png
---

In an earlier note on running [one codebase for the overseas site and mainland read-only mirror]({% post_url 2026-11-27-hub-readonly-mirror %}), I introduced `CN_READONLY_MODE` to turn off accounts, community forums, unit ratings, AI Q&A and user uploads while keeping read-only study lookups online.

Once the mainland deployment moved from a personal showcase toward an enterprise portal (adding company registration details, business scope disclosures and consulting service overviews while keeping the ICP filing under review), coupling "show consulting pages" to `CN_READONLY_MODE=false` would have quietly re-opened interactive endpoints, user tracking and file uploads. The cleaner fix was to separate security boundaries from business display controls and back both with automated tests.

Real host addresses, SSH ports, server aliases and credentials are omitted from this note.

## 1. Two independent flags instead of weakening read-only isolation

In practice, "can this node accept user accounts, uploads or payments?" and "should this node display consulting services and operator details?" are orthogonal questions:

- **`CN_READONLY_MODE` / `NUXT_PUBLIC_CN_READONLY_MODE` (`true` on mainland):** owns the hard security perimeter. Interactive routers stay unmounted on FastAPI, disallowed API prefixes answer `403`, interactive Nuxt routes return `404`, and screenshot OCR uploads, community panels, Google OAuth, online ordering and client application tracking remain strictly disabled.
- **`NUXT_PUBLIC_SHOW_CONSULTING_SERVICES` and `NUXT_PUBLIC_SITE_OPERATOR`:** control only whether consulting packages, service processes and mainland operating-entity disclosures appear on `/`, `/about`, `/exchange`, `/mamo`, `CommandPalette`, navigation chrome, `sitemap.xml.ts` and `robots.txt.ts`.

Centralising route, sitemap and robots policy into a pure helper module (`frontend/utils/siteModePolicy.ts`) let every guard share the exact same flag matrix, and made it straightforward to cover all combinations (`cnReadonly` x `showConsulting`) in fast Vitest unit tests (`frontend/tests/cn-readonly.test.ts`).

## 2. Refactoring FastAPI into `create_app()` and unifying consulting snapshots

Previously, `backend/app/main.py` read `get_settings()` at import time to decide which routers and `CN_READONLY_MODE` middleware to wire up. That made unit testing read-only behaviour fragile unless tests spawned a separate process with different environment variables.

Refactoring `main.py` into a `create_app()` factory (while preserving a module-level `app = create_app()` for Uvicorn) solved that cleanly: pytest fixtures can override `CN_READONLY_MODE=true`, clear the settings cache, construct an isolated FastAPI app, override `get_db`, and verify in one suite (`backend/tests/test_cn_readonly.py`) that:

1. All 14 interactive and upload endpoints (auth, community, reviews, ask, assistant, profile, avatar upload, notifications, zero-result search tracking, generic upload) return `403`.
2. All 11 public read-only endpoints return `200`, and `/api/v1/search` omits the `community` group.

I also added a read-only `/api/v1/public/consulting` endpoint (`backend/app/knowledge/public_content.py` and `backend/app/api/v1/public_content.py`) alongside `/api/v1/public/mamo`, `/parents` and `/tools`. The WeChat mini program continues rendering instantly from built-in TypeScript snapshots and refreshes silently from the same backend endpoint when online, keeping service tiers, fees, five-step process copy and compliance boundaries consistent between web and mini program without needing a new mini program binary review for every copy update.

## 3. Schema-checked whitelist sync and outbound-free CI deployment

Public data on the mainland database comes exclusively from `deployment/sync-cn-public-data.sh`, which enforces a strict whitelist of 18 public tables (Handbook units, versions, offerings, assessments, requisites, learning outcomes, activities, courses, areas of study, curriculum containers/items, official sources/pages/versions, FAQs, translations and crawl job metadata). Before shipping data across the network:

1. The script checks `alembic_version` on both servers and exits immediately if migrations differ, guaranteeing schema lockstep before any dump runs.
2. It runs a read-only `pg_dump --data-only` scoped strictly to the 18 whitelisted tables and runs a local `grep` audit verifying zero `COPY public.users`, `community_posts`, `unit_reviews` or credential rows appear in the stream.
3. On the destination host, it verifies the SHA256 digest and applies `TRUNCATE ... CASCADE` plus restore inside a single transaction, leaving all 7 user, auth, notification, community and review tables at `0` rows.

Two deployment constraints shaped the rollout pipeline as well:

- **Jump-host support and `git archive` deploys:** When direct SSH from GitHub Actions or local networks to a mainland server is constrained, adding an optional `DST_PROXY_JUMP` variable to `sync-cn-public-data.sh` keeps transfers reliable, and packaging the tested commit from GitHub Actions via `git archive` pushed over SSH (`deployment/deploy-cn.sh`) lets the mainland server rebuild cleanly without needing outbound access to GitHub.
- **Loopback-only preview before ICP approval:** Public ports `80` and `443` remain closed on the mainland server (`ss -tlnp` confirms only local loopback bindings and SSH). Previews, end-to-end verification and WeChat DevTools API debugging run exclusively through an SSH tunnel to `127.0.0.1:18080`.

## 4. Catching narrow-column drift with full-page preview screenshots

Running an automated Playwright capture script across 15 desktop routes (`1440x900`) over the SSH loopback tunnel surfaced something easy to miss when looking at one route at a time: while the home page, unit directory, planner and marks calculator filled the full `1220px` site container (`var(--container)`), secondary pages such as `/exchange` (`820px`), `/about` (`860px`), `/dates` (`820px`), `/fees/planner` (`940px`), `/graduation-checklist` (`860px`) and `/privacy` (`760px`) sat in narrow central columns with awkward whitespace on wide monitors.

Aligning all secondary pages to `var(--container)` let them use proper desktop structure instead of stacked boxes:

- `/exchange` gained a split hero masthead with jump links and official resources, four-column problem and pricing grids, a five-step horizontal process row and a two-column compliance matrix.
- `/about` avoided an orphan empty slot when rendering 5 business-scope cards by using a six-track grid where the first three items span 2 tracks (`3` across) and the final two span 3 tracks (`2` across), falling back smoothly to `2` columns and `1` column on smaller viewports.
- `/dates` moved to two-column monthly calendar cards, while `/fees/planner`, `/graduation-checklist` and `/privacy` adopted asymmetric side-by-side workbenches.
- Lazy-loaded QR images needed a scroll pass before full-page screenshot capture, and a follow-up mobile script tested `390x844` scroll widths across all modified routes alongside `scripts/check-design.mjs` (zero raw hex colours, zero `transition: all`) and Playwright E2E CI.

What started as a simple feature toggle now serves both sites reliably from a single tested commit while keeping every security isolation rule enforceable in CI.
