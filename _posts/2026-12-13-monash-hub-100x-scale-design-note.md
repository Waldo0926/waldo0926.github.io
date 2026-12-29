---
layout: post
date: 2026-12-13 23:15:00 +0800
project: Monash Hub
description: "Working from the current code, Nuxt SSR CPU and PostgreSQL connections would run out first at a hundredfold peak. I would add PgBouncer and a read replica before splitting services. This is a design exercise, not a load test."
ref: monash-hub-100x-scale-design-note
lang: en
source_repo: monash-hub
source_checked: 2026-12-13
title: "If Monash Hub Traffic Grew 100-Fold: A Design Note"
tags: [Architecture, PostgreSQL, Caching, Crawling, Scaling]
image: /assets/og/monash-hub-100x-scale-design-note.png
---

> **Boundary note**: This post is an architecture and capacity design note derived from [Monash Hub](https://github.com/Waldo0926/monash-hub)'s current single-node codebase (`backend/app/models/handbook.py`, `backend/app/search/service.py`, `crawler/throttling/limiter.py`). It is not a report from a live 100x production load test.

Monash Hub currently runs as a single-node Docker Compose stack: Nuxt SSR, FastAPI, PostgreSQL 17 (2 GB memory limit), and a sequential crawler. That setup easily serves day-to-day student traffic. The interesting system design question is what breaks first if enrolment-week traffic and campus coverage grow 100x, and what changes give the highest headroom without prematurely splitting everything into microservices.

The 5,000 to 10,000 requests per second below are a planning assumption. A load test would be needed to establish the actual capacity of the current machine.

## 1. Current baseline vs. 100x bottlenecks

Starting from actual runtime components rather than drawing Kubernetes boxes on a blank whiteboard makes the bottlenecks specific:

| Layer | Current production baseline | 100x enrolment-week target | First bottleneck hit |
| :--- | :--- | :--- | :--- |
| Compute & DB | Single host: Nuxt SSR + FastAPI + PostgreSQL 17 (`2g` limit) | 5,000 to 10,000 peak QPS (search, `/units/compare`, landing feeds) | Nuxt SSR CPU, PostgreSQL 2 GB RAM, and connection count exhaustion |
| Search path | Exact B-tree unit lookup + weighted `tsvector` GIN + `pg_trgm` (`title`, `search_zh`) | Heavy Chinese/typo queries plus long-tail zero-result misses | `GIN fastupdate` pending-list flushes and repeated DB hits on cache misses |
| Crawling | Sequential `Throttle` (`min_interval` 3.0s, jitter 1.5s, 600s backoff) | All campuses, multiple years, ~100k official pages | Crawling at 100x concurrency gets blocked by `monash.edu` (HTTP 403) |
| Writes | Community posts, atomic counters, search metrics, auth rate limits | Concurrent posting, votes, and search logging bursts | Row lock contention and WAL pressure slowing co-located search reads |

## 2. Read/write separation, PgBouncer, and write consistency

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/monash-hub-100x-scale-design-note/scale-100x-arch-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/monash-hub-100x-scale-design-note/scale-100x-arch-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Architecture comparison between Monash Hub single-node Compose baseline and the 100x target topology with PgBouncer, read replicas, singleflight cache, and host-throttled crawler">
    </picture>
  </div>
  <figcaption>Baseline single-node stack vs. 100x design topology: PgBouncer transaction pooling, read replicas, cache stampede control, and fixed per-host crawler politeness.</figcaption>
</figure>

Before adding replicas, putting **PgBouncer in Transaction Pooling mode** in front of PostgreSQL prevents horizontally scaled FastAPI workers (say 20 containers) from opening hundreds of idle backend processes that exhaust memory.

Once read replicas are introduced, routing splits by freshness requirements:

- **Read replicas handle 90%+ of traffic**: unit lookups, Handbook comparisons (`/units/compare`), degree guides, and translated FAQs tolerating seconds or minutes of replication lag.
- **Primary handles writes and a short Read-Your-Own-Writes window**: authentication, token consumption, community posts, and immediate post-write reloads. After a user creates or edits a post, setting a 3 to 5 second `ryow_until` marker in the session cookie (or comparing replica replay progress against `pg_current_wal_lsn()`) routes that user's own reads back to the primary briefly so new comments do not appear missing.
- **Hot counter batching**: Monash Hub already avoids read-modify-write races with atomic SQL increments. Under 100x concurrent voting on a single popular post, buffering `INCR` deltas in Redis and flushing `vote_count = vote_count + delta` every 5 seconds removes hot-row lock contention on the primary.

## 3. Distributed crawling with fixed upstream politeness

The most common mistake in a 100x scaling discussion is assuming 100x user traffic means 100x crawler concurrency. Upstream university websites (`monash.edu`) do not gain capacity when Monash Hub gains users, so politeness ceilings stay fixed.

To keep data fresh across more pages within fixed per-host rate limits:

1. **Decouple scheduling from the API**: move crawl jobs into a queue partitioned by `host` and ordered by `next_fetch_at` and priority (starting with PostgreSQL `SELECT ... FOR UPDATE SKIP LOCKED`, moving to Redis Streams if queue churn grows).
2. **Enforce global per-host token buckets**: replace process-local `Throttle` locks with a Redis Lua leaky bucket or single-worker host sharding so no more than one polite stream (3.0s base interval plus jitter) hits any upstream domain at once.
3. **Spend crawl budget on pages that actually change**: prioritize HTTP conditional requests (`ETag` / `Last-Modified` returning 304) and keep existing `content_hash` comparisons so unchanged HTML updates only `last_crawled`. Focus high-frequency refreshes on popular search queries and pre-semester units, while cold historical years are re-checked weekly.
4. **Fail closed on upstream redesigns**: keep the last valid snapshot whenever a page fails, and add a batch circuit breaker that aborts publishing if more than 5% of pages in a crawl batch fail parsing.

## 4. Search index trade-offs, stampede control, and degradation

In `backend/app/models/handbook.py` and `backend/app/search/service.py`, search already follows a three-step path: exact B-tree unit code shortcut (`FIT2102`), weighted English `tsvector` GIN (`A` for code/title, `B` for areas of study, `D` for overview), and `pg_trgm` GIN indexes for substring and Chinese `search_zh` queries without installing third-party C tokenizers.

At 100x scale, two PostgreSQL details matter most:

- **Short terms and trigram selectivity**: 1 to 2 character terms (`AI`, `CS`) or single Chinese characters cannot generate 3-grams and scan huge candidate sets unless filtered by exact lookup, synonym tables (`synonyms.py`), and minimum length guards.
- **`GIN fastupdate` latency spikes**: deferred pending-list flushes during bulk handbook imports cause sudden P99 read spikes. Either set `fastupdate = off` on read-heavy handbook tables or explicitly run `SELECT gin_clean_pending_list(...)` right after each batch import.
- **When to add Meilisearch or OpenSearch**: only when Chinese/community entities pass hundreds of thousands of documents or multi-facet CPU pushes replica load past 70% and search P95 above 150 ms. Even then, keep PostgreSQL as the source of truth and read fallback.

In front of PostgreSQL, three caching layers absorb enrolment peaks:

1. **Query normalization + negative caching**: normalize whitespace, case, and Traditional/Simplified variants before building cache keys, and cache normalized zero-result queries for 30 to 60 seconds so bots or repeated typos cannot bypass the cache to hammer `pg_trgm`.
2. **Stampede protection (`singleflight` + SWR)**: combine TTL jitter (for example `300s + random(0, 60s)`), in-process or Redis `singleflight` coalescing so only one cache miss hits the database per key, and Stale-While-Revalidate background refreshes.
3. **Two-tier graceful degradation**: reuse Monash Hub's existing static read-only snapshot pattern (`CN_READONLY_MODE`). Under severe load, Tier 1 disables community writes and long-tail fuzzy search while keeping exact B-tree/`tsvector` lookups and hot caches online; Tier 2 routes read-only unit pages, WAM calculators, and key dates directly to CDN-cached static JSON snapshots.
