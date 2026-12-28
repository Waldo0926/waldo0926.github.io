---
layout: post
date: 2026-12-28 06:20:00 +0800
project: Monash Hub
description: "How I redesigned Monash Hub across four stacked pull requests without dropping features, plus the real issues fixed along the way: a 20px mobile header overflow, swapped faculty and school fields, 200% multi-scope assessments, 2x faster PostgreSQL search, query-free nginx logs, and glibc memory arena capping."
ref: monash-hub-redesign-without-dropping-features
lang: en
source_checked: 2026-12-28
title: "Redesigning Monash Hub Without Dropping Features, and Cutting Search Time in Half"
tags: [Nuxt, Vue, PostgreSQL, Nginx, Performance, UI]
image: /assets/og/monash-hub-redesign-without-dropping-features.png
---

After a few months of adding features to Monash Hub, the layout had grown uneven. Unit search, degrees, course planning, prerequisite trees, WAM calculators, fees, dates, parent guides, community posts, and free tools all shared one codebase targeting both the overseas site and the mainland build. Core lookup tools sat buried inside dropdowns while articles pushed them down the home page, and tables or floating buttons kept colliding on small screens.

Between 25 and 27 December I rebuilt the interface across the whole site and fixed several frontend, SQL, and server issues that surfaced along the way. The changes live in `monash-hub` #361, #364, #366 to #371, #373 to #375, #378, #381, #384, #386, and #392.

## 1. Four stacked pull requests, and how I kept features from disappearing

Rewriting dozens of pages in a single pull request makes it too easy to lose links or break edge cases quietly. I split the redesign into four stacked PRs grouped by section:

1. #366: colours, desktop header, phone tab bar, footer, home page, and logo. The logo sits in its own commit so reverting one commit restores the old mark.
2. #367: unit list, unit detail, year comparison, degrees, areas of study, search, and electives.
3. #368: course map, saved plans, WAM and GPA calculator, unit tree, key dates, tuition fees, cost estimate, and graduation checklist.
4. #370: parents, official guides, MUMGuide articles, exchange, about, community, auth, profile, notifications, moderation, privacy, and the 404 page.

All four PRs kept three strict rules. No route URL, API contract, SEO tag, or browser `localStorage` key (`mh_plans_v1`, `mh_marks`) changed, so saved student plans and marks kept loading. Every PR carried a live-site versus new-layout placement table accounting for every moved control. Every stage had to pass frontend build, typecheck, design check, Chinese copy check, unit tests (135 at the start, 198 by the end of the week), and Playwright suites (37 desktop and 37 mobile tests, later growing to 53 and 51) across 1440, 915, 768, and 390px in light, dark, English, and mainland builds.

Even with those checks, clicking through real data exposed five concrete issues right after merging:

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/monash-hub-redesign-without-dropping-features/redesign-four-parts-and-fixes-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/monash-hub-redesign-without-dropping-features/redesign-four-parts-and-fixes-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Left: the four stacked redesign PRs and regression guards. Right: five bugs caught and fixed afterwards, including the 390px header overflow, swapped faculty field, 200% assessments, Ask button placement, and mobile unit tree scaling.">
    </picture>
  </div>
  <figcaption>Left: the four-part stacked redesign and zero-regression guardrails. Right: five UI and data bugs fixed right after rollout.</figcaption>
</figure>

The first was a horizontal overflow in the signed-in phone header (#369). Right after #366 landed, signing in on a 390px phone pushed the top bar roughly 20px past the viewport edge, letting every page drag sideways, and a 360px screen overflowed even before sign-in. I hid the site name next to the logo when space runs tight (up to 460px signed in and 375px signed out) and checked every width from 320px to 461px.

The second was the Ask button, which took three tries (#366, #381, #386). Moving Ask into the header alone meant readers stopped noticing it. Restoring a floating corner button made it cover "Add to plan", inputs, and right-hand table cells on narrow screens. In #386 I placed a round Ask button in the same row as the phone tab bar (and a smaller round button below 1360px), while keeping the mainland build's tab bar full width since it has no Ask panel.

The third was a Handbook field mix-up that dumped 105 buttons above unit search (#384). In #367 I rendered the `faculty` field as top filter buttons assuming it held the ten faculties. With real data, `faculty` turned out to be the teaching department while the ten faculties live in `school`, and the sidebar headings for the two groups were swapped too. Replacing the wall of buttons with cascading Faculty and Department dropdowns narrowed Engineering to 479 units and 7 departments without changing any URL parameter.

The fourth pair hit mobile readability and assessment math (#368, #373). On a 390px phone, a fixed horizontal prerequisite graph shrank to 33% scale; letting the page choose horizontal or vertical orientation by whichever fits larger lifted the exact same graph to 84%. Meanwhile, unit pages were listing assessments from multiple semesters or campuses together, so 2026 `FIT1008` added up to 200% and called a 100% portfolio the heaviest item for everyone. Sampling 149 units with five or more items found 12 affected units. Returning the raw `offering_scope_raw` field let the page show one scope at a time with buttons to switch, defaulting to the reader's campus. In #374 I also added reverse teach-out notices (`replaces`) so new units like `FIT2115` name `FIT1008` and `FIT2085`.

One small side effect also showed up in #366: inserting zero-width spaces in the browser so Chinese wraps between words left server HTML and copied text untouched, yet broke three Playwright tests that matched text with regular expressions until I routed them through `e2e/tests/words.ts`.

## 2. Cutting PostgreSQL search time roughly in half without a migration

Search was the slowest page on the site. Reading the queries in #378 turned up three repeated costs: matching rows were scanned twice (once for the page slice, once for the count), Chinese titles were looked up repeatedly inside the same query, and every matched row was compared against its full Chinese text even when it could never rank onto the requested page.

Rewriting the query to scan matches once, resolve titles once per row, and run full-text comparison only on rows that can still make the page needed no schema migration. Across 24 queries run through all five search modes, 120 out of 120 outputs matched the old order and counts identically.

Local timings against 16,128 units and 2,906 pages built from real samples show the speedup ratio:

| Query | Units before | Units after | Pages before | Pages after |
| --- | --- | --- | --- | --- |
| 数据结构 | 518 ms | 236 ms | 346 ms | 166 ms |
| 心理学 | 644 ms | 252 ms | 372 ms | 173 ms |
| 学费 | 8 ms | 7 ms | 290 ms | 128 ms |
| algorithms | 93 ms | 53 ms | 118 ms | 60 ms |

After deploying to the overseas server on 26 December, live search timings also dropped: querying "算法" fell from 1.7 s to 1.1 s, and "心理学" fell from 2.3 s to 1.3 s.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/monash-hub-redesign-without-dropping-features/search-and-memory-benchmarks-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/monash-hub-redesign-without-dropping-features/search-and-memory-benchmarks-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Left: local PostgreSQL search timings before and after the query rewrite across four keywords. Right: API container RSS during a 330-request load test with and without MALLOC_ARENA_MAX=2.">
    </picture>
  </div>
  <figcaption>Left: local search timings on 16,128 units and 2,906 pages. Right: API container memory under about 330 concurrent requests.</figcaption>
</figure>

## 3. Stripping search words from nginx logs and capping glibc arenas

Two operational issues got fixed in the same stretch.

First, nginx access logs were recording search terms right next to visitor IP addresses (#361). My first attempt disabled access logs completely, which broke the daily visitor stats script because it parses those logs. I added a `monashhub_no_query` log format matching `combined` except that everything after `?` is stripped from both the request URI and the `Referer` header. Stripping the referer matters because follow-up requests made from the search page carry the query string inside `Referer`.

To be sure stats would not drift, I replayed all 19,628 requests from 23 December through a standalone nginx 1.24 instance writing both formats and ran the stats parser on each. All five daily totals matched, while lines containing `?` fell from 4,345 to 0.

Second, the API container had been OOM-killed seven times between 12 November and 23 December at its 1 GB cap (#364). I raised the container limit to 2 GB and added `MALLOC_ARENA_MAX=2` to the image so glibc stops creating extra per-thread memory arenas. On the VPS, two disposable containers connected to read-only database sessions each handled roughly 330 requests (degree pages, ask, unit lists, and facets) at up to 24 concurrent requests:

- Default image: 230 MB after the first block, 249 MB after 120 degree pages, 289 MB at the end, 314 MB peak.
- With `MALLOC_ARENA_MAX=2`: 217 MB after the first block, 218 MB after 120 degree pages, 217 MB at the end, 237 MB peak, with similar response times.

## 4. What is still left to verify

- The 2 GB cap and `MALLOC_ARENA_MAX=2` went live on 24 December, though the short load test did not reproduce the multi-hour climb to 1 GB, so production memory still needs another check after a few days.
- Query-free nginx logging was reloaded on the overseas server on 24 December; the mainland node still needs the same manual nginx update if not yet applied.
- The updated Ask panel (#392) and narrow-screen fixes (#386) were checked in Chinese and English, while Japanese and Korean pages have not been inspected in a browser yet.
