---
layout: post
date: 2026-12-13 23:15:00 +0800
project: Monash Hub
description: "基于 Monash Hub 现有单机 Nuxt + FastAPI + PostgreSQL 17 代码基线，推演流量与数据扩大 100 倍时的读写分离与 PgBouncer、分布式礼貌限流爬虫、tsvector/pg_trgm 索引取舍以及缓存击穿降级方案。"
ref: monash-hub-100x-scale-design-note
lang: zh-Hans
source_repo: monash-hub
source_checked: 2026-12-13
title: "Monash Hub 100 倍规模扩展推演：读写分离、礼貌爬虫与检索降级"
tags: [Architecture, PostgreSQL, Caching, Crawling, Scaling]
image: /assets/og/monash-hub-100x-scale-design-note-zh.png
---

> **边界说明**：本文是基于 [Monash Hub](https://github.com/Waldo0926/monash-hub) 当前线上单机架构与真实代码（`backend/app/models/handbook.py`、`backend/app/search/service.py`、`crawler/throttling/limiter.py`）所做的容量与架构推演（Design Note），并非已经过真实 100 倍流量压测的生产报告。

Monash Hub 目前部署在单机 Docker Compose 上（Nuxt SSR + FastAPI + 2 GB 内存限制的 PostgreSQL 17 + 串行抓取脚本），应对日常选课与查课流量绰绰有余。但如果把选课高峰并发与覆盖页面数一起放大 100 倍，哪一环会最先被打穿、又该用什么最小改动换出最大扩展空间，值得提前推演清楚。

## 一、从现有单机基线推导 100 倍瓶颈

先把起点摆实，而不是直接堆砌微服务和消息队列：

| 维度 | 当前单机基线 | 100 倍选课高峰假设 | 最先暴露的瓶颈 |
| :--- | :--- | :--- | :--- |
| 计算与数据库 | 单机 Docker：Nuxt SSR + FastAPI + PostgreSQL 17（`2g` 内存上限） | 约 5,000 至 10,000 QPS 峰值（查课、`/units/compare`、首页榜单） | Nuxt SSR CPU、PostgreSQL 2 GB 内存与数据库连接数上限 |
| 检索链路 | B-tree 精确课号短路 + 权重 `tsvector` GIN + `pg_trgm`（`title`、`search_zh`） | 大量中文模糊查询与长尾零结果查询 | `GIN fastupdate` 待合并列表刷盘毛刺、无结果词反复穿透打满 DB |
| 抓取链路 | 串行 `Throttle`（最小间隔 3.0s、jitter 1.5s、403/429 退避 600s） | 跨校区、多年份扩展至约 10 万级官方页面 | **绝不能按 100 倍并发抓官网**：会被 `monash.edu` 封禁或持续 403 |
| 写入链路 | 社区发帖、原子点赞计数、搜索统计、登录限流 | 高峰期点赞/发帖/搜索埋点并发激增 | 主库行锁竞争与 WAL 写入反过来拖慢同实例只读查询 P95 |

## 二、先上 PgBouncer 与读写分离，而非盲目拆微服务

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/monash-hub-100x-scale-design-note/scale-100x-arch-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/monash-hub-100x-scale-design-note/scale-100x-arch-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Monash Hub 单机基线与 100 倍高峰目标架构对比图：涵盖 PgBouncer 连接池、90% 以上只读副本、缓存防击穿降级与恒速礼貌限流爬虫">
    </picture>
  </div>
  <figcaption>单机基线与 100 倍扩展推演拓扑对比：读写分离与连接池扩容面向用户流量，爬虫对官网依然保持固定礼貌速率。</figcaption>
</figure>

水平扩展到几十个无状态 FastAPI 容器前，第一件事是在应用与 PostgreSQL 之间加 **Transaction Pooling 模式的 PgBouncer**。否则每个 Worker 自持连接池会直接打开上百个空闲后端进程，很快吃光内存并加剧上下文切换。

引入只读副本后，按数据新鲜度要求拆开读写路由：

- **90% 以上读请求走只读副本**：课程详情、搜索、`/units/compare`、攻略指南和译文展示均由批处理更新，完全能容忍秒级或分钟级主从延迟。
- **核心写入与短时“写后即读”走主库**：账号认证、帖子发布以及用户刚写完数据后的刷新。用户发帖或改计划后，可以在会话 Cookie 中记录一个 3 至 5 秒的 `ryow_until` 窗口（或比较从库回放位点与主库 `pg_current_wal_lsn()`），在主从追平前把该用户自己的读请求短暂指回主库。
- **热点计数异步合批**：现有代码已经全面使用数据库原子自增，避免 Read-Modify-Write。如果峰值期某个热门帖子的点赞行锁打满，可改成先在 Redis 按 `post_id` 做 `INCR` 缓冲，每 5 秒合并一次 `SET vote_count = vote_count + delta` 落库。

## 三、用户涨 100 倍，但爬虫对官网的并发绝不能涨 100 倍

规模放大时最容易答偏的一点，是直接把爬虫扩容成 100 个并发 Worker 去扫学校官网。**站内学生并发涨 100 倍，上游 `monash.edu` 的承受能力并没有涨。**

要在固定礼貌配额下把几十倍新增页面保持新鲜，核心靠调度隔离与预算倾斜：

1. **队列解耦**：把定时抓取出清进带 `host` 分片、`priority` 与 `next_fetch_at` 的任务队列（前期可直接复用 PostgreSQL 的 `SELECT ... FOR UPDATE SKIP LOCKED`，队列吞吐再大才迁 Redis Stream），彻底避免爬虫异常拖垮 API。
2. **按 Host 全局令牌桶限速**：将单进程内的 `Throttle` 收归全局协调（例如按域名固定分片由单 Worker 串行执行，或用 Redis Lua 漏桶控制全集群对同一域名保持 3.0s + 随机 jitter 的节奏）。
3. **把配额花在会变化的高价值页面上**：优先发条件请求（`ETag` / `Last-Modified` 返回 304 直接跳过解析），继续利用现有的 `content_hash` 比对，正文哈希不变就只刷新 `last_crawled`；高频搜索和开学前热门页面每天重抓，冷门历史年份课程降为按周抽检。
4. **改版熔断与保留旧快照**：沿用现有的错误隔离，单个页面抓取或解析失败绝不覆盖上一版可用数据；同时加上批次熔断，如果一轮抓取里超过 5% 的页面解析报错，立刻中止发布并冻结线上快照。

## 四、`tsvector` vs `pg_trgm` 取舍、缓存击穿与分级降级

在 `backend/app/models/handbook.py` 与 `backend/app/search/service.py` 中，现有检索已经按三层路由设计：第一层用 B-tree 对 `FIT2102` 这类精确课号毫秒短路；第二层用带 `A/B/D` 权重的原生 `tsvector` GIN 处理英文词干与描述；第三层对中文 `search_zh` 与标题容错走 `pg_trgm` 的 `gin_trgm_ops`，不依赖高权限第三方分词插件。

数据量和并发放大后，需要重点盯住三个工程细节：

- **短词三元组膨胀**：1 至 2 个字母的缩写（如 `AI`、`CS`）或单个汉字无法构成完整 trigram，容易扫出海量候选集，必须先经过精确匹配表、同义词映射（`synonyms.py`）和最小长度截断拦截。
- **`GIN fastupdate` 造成的长尾抖动**：大批量重导课程时，默认 `fastupdate = on` 会把增量写入暂存到 Pending List，一旦攒满触发一次集中刷盘就会打高查询 P99。对读多写少的课程表可以把 `fastupdate` 设为 `off`，或在批导完成后显式执行 `SELECT gin_clean_pending_list(...)`。
- **何时值得上独立搜索引擎**：只有当中文内容与社区讨论扩到数十万条、复杂分面筛选让只读副本 CPU 长期超过 70% 且 P95 突破 150 ms 时，才引入 Meilisearch 或 OpenSearch 作为异步只读索引，并始终保留 PostgreSQL 作为唯一事实源与降级兜底。

最后，面对选课高峰的缓存击穿（Stampede）与极端雪崩保护，可以复用 Monash Hub 自身验证过的静态只读经验：

1. **查询归一化 + 空结果短缓存**：把大小写、空格与繁简格式归一化后再拼缓存键，并对高频零结果查询写入 30 至 60 秒的空值占位缓存，防止恶意长尾词穿透到 `pg_trgm`。
2. **`singleflight` + SWR + 随机 TTL**：基础 TTL 叠加上随机抖动打散同时过期风险；热点榜单过期时用 `singleflight` 合并回源（同一时刻只放 1 个请求查库，其余等待复用结果），或者配合 Stale-While-Revalidate 先返回微陈旧缓存再异步更新。
3. **两级自动降级**：数据库出现过载兆头时，第一级降级先关掉社区写入、统计埋点与长尾模糊搜索，只保留精确课号和热门榜单缓存；极端情况下直接像 `CN_READONLY_MODE` 一样把前端静态资源、课程基础页、WAM 计算器和关键日期切到 CDN 预生成静态快照，确保核心工具不断服。
