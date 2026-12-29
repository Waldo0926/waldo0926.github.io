---
layout: post
date: 2026-12-13 21:30:00 +0800
project: Study Kit
description: "Study Kit 1.23.1 用两个线程同时提交同一张确认票据，SQLite 写事务保证外部操作只执行一次。Monash Hub 开始按天统计搜不到结果的词，不记用户和 IP，这些词也不会进首页热搜。"
ref: mcp-security-and-zero-result-search
lang: zh-Hans
source_repo: monash-study-kit
source_checked: 2026-12-13
title: "Study Kit 的重复确认测试与 Monash Hub 的搜索统计"
tags: [Python, Security, MCP, SQLite, PostgreSQL, Privacy, Testing]
image: /assets/og/mcp-security-and-zero-result-search-zh.png
---

继 [前面五个仓库的同批加固]({% post_url 2026-12-13-loopback-auth-conflict-guards-snapshots-zh %}) 之后，这一轮继续清理公开 Issue，过程中在 [Study Kit](https://github.com/Waldo0926/monash-study-kit)（`v1.23.1`，[PR #81](https://github.com/Waldo0926/monash-study-kit/pull/81)）和 [Monash Hub](https://github.com/Waldo0926/monash-hub)（[PR #338](https://github.com/Waldo0926/monash-hub/pull/338)）里沉淀了两段比较具体的工程实践。

## 1. 把远程 MCP 安全清单落成并发防重放负向测试（`monash-study-kit` `v1.23.1`）

当 OAuth scope、反代路径和两步确认流程持续演进时，只写在文档里的安全核验清单很容易过期。关闭 Issue `#69` 与 `#70` 时，我把 `v1.5` 安全核验清单逐条写进了 `tests/test_security_v15.py` 和 `tests/test_ontrack.py` 的自动负向测试。

### 两步确认防重放与隔离测试覆盖项

- **单次执行确认票据（`service_actions.execute`）**：确认票据绑定 `client_id`、动作类型和精确载荷哈希，过期、被篡改、跨客户端或处于 `unknown` 状态的票据一律拒绝重放；同时用双线程并发调用验证 SQLite `BEGIN IMMEDIATE` 写事务，保证同一票据只有一个线程能抢到并触发一次外部动作。
- **草稿防漂移校验（`send_draft`）**：真正发送 Gmail 草稿前会重新计算当前草稿内容的 `raw_sha256`，若用户在预览确认后改过草稿内容，则直接拒绝发送。
- **OAuth / PKCE 与反代暴露面**：负向用例覆盖缺失或错误的 `code_verifier`、授权码重放、未注册回调地址、吊销单个客户端而不影响其他客户端，以及反代下非 `/mcp` 与未认证路径返回 `404` / `405` / `403`。

### 写测试时实际抓出的 3 个遗漏

1. `src/monash_study_kit/remote.py`：`SCOPES` 列表漏掉了 `ontrack.read` 与 `ontrack.write`，导致 OAuth 元数据声明和显式 scope 校验与配对页面选项不一致（兼容原有 `monash` 客户端）。
2. `src/monash_study_kit/doctor.py`：`scrub()` 原本未遮蔽 JSON 引号形式的凭据字段（`access_token`、`refresh_token`、`auth_token`、`id_token`、`client_secret`、`code_verifier`）、`Cookie:` 请求头以及 Google OAuth 原始令牌前缀（`ya29.*`、`1//*`）。
3. `src/monash_study_kit/ontrack.py`：`read_task_sheet_markdown` 缓存任务书 PDF 时未走 `save_download()` 的 PID 级原子临时文件与失败清理逻辑。

同时在 `docs/SECURITY-REVIEW-1.5-SCOPE.md` 中明确写出剩余边界：服务端鉴权、预览绑定和单次消费都已有测试保护，但第三方 MCP 客户端是否在弹窗确认前如实展示预览原文，仍取决于客户端自身界面。合入前（`0283485`），`uv run pytest -rs -q` 实测 `852 passed, 15 skipped`，`uvx ruff@0.6.9 check src tests` 与 `check_dist.py 1.23.1`（wheel 83 个文件，sdist 202 个文件）及 10/10 跨平台 GitHub Actions CI 全部通过。

## 2. Monash Hub 怎么统计没有结果的搜索词？

`monash-hub` 此前已经上线过分类式的“缺漏反馈”（`#315`），但线上真实提交数为 `0`，而 `crawler/official/seeds.py` 的官网内容扩充又需要依据学生真实搜不到的词。我需要知道大家搜不到什么，同时绝不能把搜索框变成记录个人查询的日志表。

搜索词本身也可能包含个人信息。下面的规则会过滤一些常见标识，但不能保证每个留下来的词都没有隐私风险。

### `backend/app/search/popular.py` 的准入与隔离设计

- **按天统计词频**：零结果词条以 `zero:<normalised>` 前缀写入既有的 `search_terms` 按天计数表，只保留词条与日期，不记录用户 ID、IP、会话或精确时间戳。
- **严格入口过滤（`normalise_zero()`）**：统一转小写并清理空白，限制 `MAX_ZERO_LENGTH = 40` 且不超过 `MAX_ZERO_WORDS = 3` 个词；凡是命中邮箱、URL、域名、5 位以上连续数字（学号或手机号）、问句或整段聊天粘贴的查询全部直接丢弃。
- **防刷与读写隔离**：单日计数同样受 `DAILY_CAP` 上限约束，统计读取 `zero_results(min_days=2)` 只返回至少在两个不同自然日出现过的词；`/api/v1/search/popular` 明确排除 `zero:` 行，国内只读模式 `CN_READONLY_MODE` 跳过写入，并在 `frontend/pages/privacy.vue` 公开说明该统计规则。
- **只读分析命令**：运维侧通过 `python -m app.search.misses_report`（`backend/app/search/misses_report.py`）合并多日 `zero:` 词频与分类缺失反馈，用来挑选下一步官方 seed。

这套改动在 PR #338 第一轮 CI 跑 1,751 项后端测试时发现 1 处旧用例差异：`backend/tests/test_popular_searches.py` 中的 `test_a_search_that_finds_something_is_counted_once_per_search` 原本断言搜 `ZZZ9999` 不会写入数据库，而新逻辑会按预期记下 `('zero:zzz9999', 'ZZZ9999', 1, today)`。更新断言后（`5dc4a7b`），后端 PostgreSQL 全量 1,751 项测试与前端、浏览器 E2E 全部通过并合入（`b77b4d6`）。同一次 PR 也一并关闭了 2026 Handbook 跨 10 学院 30 门课抽检（`#314`，30/30 一致）和 `/units/compare` 线上验收（`#316`）；`#315` 等线上跑几天真实 `zero:` 数据后再收尾，`#317` 则等确认剩余 20 条旧引擎官网译文的回填模型后执行。
