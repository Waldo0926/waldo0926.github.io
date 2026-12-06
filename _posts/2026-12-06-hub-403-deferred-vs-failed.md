---
layout: post
date: 2026-12-06 13:00:00 +0800
project: Monash Hub
description: "How a 403 after 85 of 1,466 pages wiped verification badges on every Malaysia tuition fee row, and the fixes across deferred-vs-failed tracking, priority queues, host cooldowns and 300-page rotating budgets."
ref: hub-403-deferred-vs-failed
lang: en
source_repo: monash-hub
source_checked: 2026-12-06
title: "Separating deferred pages from fetch failures after a 403 cleared our fee badges"
tags: [Python, Crawling, PostgreSQL, Operations]
image: /assets/og/hub-403-deferred-vs-failed.png
---

On 2026-12-05 I opened Monash Hub's `/fees` page and saw every single Malaysia tuition row marked `未核实` (unverified). All 58 rows had been fine the week before.

The cause traced back to the 2026-12-02 harvest. During that run, `www.monash.edu.my` returned HTTP 403 on the graduations FAQ (even through a real browser) after 85 of its 1,466 due pages. Because `/ugfees` and `/pgfees` sat later in the queue, they were never fetched, yet the crawler recorded all 1,380 unrequested pages as `refresh_failed`, stripping the published badge from the entire fee table.

## Pausing a host was only half the fix (#298)

A week earlier, PR #298 had already slowed down official crawls so the site would not get hammered. Both `monash-hub-refresh-official.timer` and `monash-hub-harvest.timer` moved to weekly Wednesday runs, default fetch pacing went up to 10 seconds, dynamic and admin pages moved to a 7-day interval, the harvest delivery threshold became 240 hours, and the relay enforced a 6-day cooldown even after failed runs. On a final 403 or exhausted 429, the crawler stopped requesting more pages from that host for the rest of the run.

That stopped further requests, but it left a state-modeling bug behind: every page skipped after the host pause was saved with the same failure status as a page that actually returned an error.

## Recording `deferred` separately from `failed` (#307, #310)

First I recovered production data directly after dumping `official_pages` as a backup: those 1,380 unrequested rows were restored to their last good read (tuition pages had last read cleanly on 2026-11-23, unchanged since 11-04) and their crawl history rows were updated to `deferred`. The API immediately returned all 58 fee rows as published again.

In code, PR #307 separated the two outcomes cleanly:

- Pages skipped because a host paused are recorded as `deferred` in crawl history while preserving their last successful page state and verification date.
- Crawl alerts still trigger for incomplete runs, reporting attempted failures separately from deferred targets so an operator can tell whether pages broke or were merely postponed.
- Resumed harvests automatically retry deferred pages.

Next, PR #310 added `read_order` in `crawler/official/seeds.py` so any harvest or official run reads fee pages and key date pages (`FIRST_SLUGS`) first, followed by the dynamic tier and then the rest. Because the harvest relay machine has no database packages installed, the priority list is written explicitly in code and verified by a unit test against `tuition.SOURCES` and `key_dates`. Fees stay published for 30 days from their last good read, so even if a later page triggers a 403, the critical tables are already refreshed at the front of the run.

## Capping the Malaysia host at 300 pages per run (#312, #313)

Even with `deferred` status and priority ordering, asking `www.monash.edu.my` for 1,466 pages in one sitting was what triggered the 403 in the first place.

PR #312 added `HOST_LIMITS` in `crawler/official/due.py`, capping `www.monash.edu.my` at 300 pages per run when `official-due` builds the queue:

1. `FIRST_SLUGS` (tuition fees and key dates).
2. Dynamic and medium tiers (about 220 pages on that host, so all of them still refresh every week).
3. Stable policy and explainer pages (1,323 pages), choosing never-read pages first and then the oldest last-good-read first.

Under this cap, the stable pages rotate roughly once every 4 months instead of every 2 weeks, while every feature-backing page still updates weekly. `www.monash.edu` has read its full list without trouble and stays uncapped. Operators can still override the cap with `deployment/crawl.sh official-due HOST --limit N` (or `--limit 0` for everything), and the relay needed no code changes because it simply fetches whatever list the server hands back.

Finally, PR #313 dropped 34 dead official pages from `crawler/official/seeds_coverage.py` that returned 404 or redirects (old study abroad tour pages, Cambodia eligibility, Caulfield program cost, double degree enrolment, posthumous awards and four stale graduation subpages) so the 300-page budget is not spent on dead URLs, and added a dedicated `malaysia-maybank-account` FAQ after seeing Maybank questions fall through to special consideration.
