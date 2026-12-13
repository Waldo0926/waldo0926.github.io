---
layout: post
date: 2026-12-13 18:00:00 +0800
project: Study Kit
description: "五个公开仓库的同批加固记录：一次性引导 Cookie 与 0600 服务发现文件、Q&A 写前冲突守卫、Markdown 提案快照回滚，以及双格式翻译对比报告。"
ref: loopback-auth-conflict-guards-snapshots
lang: zh-Hans
source_repo: monash-study-kit
source_checked: 2026-12-13
title: "五个仓库的同批加固：本地回环鉴权、写前冲突守卫与落盘前快照"
tags: [Python, Security, SQLite, Testing, Homelab]
image: /assets/og/loopback-auth-conflict-guards-snapshots-zh.png
---

今天早些时候的两篇文章分别记录了 [Study Kit 1.22 的分层上下文包与 XML 边界]({% post_url 2026-12-13-study-kit-context-pack-boundaries-eval-zh %}) 和 [wechat-bot 的 20 版历史回滚与 Prompt 预算控制]({% post_url 2026-12-13-bot-qa-revisions-structure-budget-zh %})。随后一轮清理把四类工程防护机制同步落地到了五个公开仓库中：[Study Kit](https://github.com/Waldo0926/monash-study-kit)、[Isolated Local AI Gateway](https://github.com/Waldo0926/isolated-local-ai-gateway)、[MUMGuide Q&A Bot](https://github.com/Waldo0926/wechat-bot)、[Monash Content Pipeline](https://github.com/Waldo0926/monash-content-pipeline) 与 [Monash Hub](https://github.com/Waldo0926/monash-hub)。

## 1. 本地回环鉴权与 `0600` 服务发现文件

仅监听 `127.0.0.1` 的本地 HTTP 服务虽然不暴露给局域网或公网，但本机上的其他进程与浏览器标签页仍可尝试访问同一回环端口。这一批改动分别补齐了浏览器交互服务与本地后台推理服务的最小鉴权。

### Study Kit `v1.23.0`：5 分钟一次性引导链接与 `HttpOnly` Cookie

在 `monash-study-kit`（[PR #80](https://github.com/Waldo0926/monash-study-kit/pull/80)）中，`src/monash_study_kit/library.py` 为 `monash library` 增加了两阶段会话校验，同时保留原有的 `127.0.0.1` 监听和 `Host` / `Origin` 校验：

1. `make_server()` 启动时生成 5 分钟内一次有效的引导链接（`auth_url`，路径为 `/auth?token=...`）。
2. `_handle_auth()` 校验 Token 通过后立即作废该 Token，并下发 `HttpOnly; SameSite=Strict` 会话 Cookie（`monash_library_session`）。`HEAD /auth` 直接返回 `405` 且不消耗 Token，避免链接预览或预检请求提前作废凭证。
3. 未携带有效 Cookie 直接请求 `/`、`/download` 或 `/export` 会返回 `401`（隔离单元测试夹具可通过 `require_auth=False` 跳过会话引导）。

最终提交后，`uvx ruff@0.6.9 check src tests` 通过，`uv build` 与 `check_dist.py` 通过（wheel 83 个文件，sdist 201 个文件），`uv run pytest -q` 实测 `840 passed, 15 skipped`，GitHub Actions 10/10 项检查全部通过。配套英文与中文说明已通过 `monash-tools-docs`（[PR #36](https://github.com/Waldo0926/monash-tools-docs/pull/36)）同步至 [docs.secureview.tech](https://docs.secureview.tech/zh-cn/study-kit/privacy/)。

### Isolated Local AI Gateway：可选 Bearer 鉴权与带 PID 校验的 `0600` 发现文件

在 `isolated-local-ai-gateway`（[PR #4](https://github.com/Waldo0926/isolated-local-ai-gateway/pull/4)）中，`services/rag_gpu_server.py` 增加了可选环境变量 `RAG_AUTH_TOKEN`、`RAG_AUTO_TOKEN=1` 与 `RAG_DISCOVERY_FILE`，默认全部关闭以兼容现有无鉴权调用方：

- `resolve_auth_token()` 与 `is_bearer_authorized()` 为 `/embed`、`/rerank`、`/index` 和 `/search` 增加 Bearer 校验；`/health` 不拦截且仅返回 `auth_enabled` 布尔值，不回传任何 Token。
- `write_discovery_file()` 通过临时文件原子写入 `0o600` 权限的 JSON 元数据（`pid`、`host`、`port` 与可选 Token）；`read_discovery_file()` 会用 `os.kill(pid, 0)` 检查进程是否仍存活，`remove_discovery_file()` 仅在记录 `pid` 与当前退出进程一致时清理文件。

本地 `tests/test_rag_gpu_server.py` 全部 `18` 项 `unittest` 与 `py_compile` 通过，CI 通过。

## 2. Q&A 写前确定性冲突守卫与官网核对提案

在 `wechat-bot`（[PR #136](https://github.com/Waldo0926/wechat-bot/pull/136)）中，为管理员日常维护与自动核对补上了写前拦截与提案排队机制，全部使用确定性规则实现：

- **写前重复与近义拦截（`wxbot/kb.py`、`wxbot/brain.py`）**：通过 `教` 写入前，先调用 `KB.check_qa_conflict()` 对答案文本做归一化 SHA-256 查重。若命中完全一致的现存答案（`duplicate_answer`），直接拦截写入并提示改用 `也问` 补充同义问法；若问法相似度达到 `config.QA_STRONG` 或词项重叠达到 `0.75`（`possible_missing_supersede`），则输出提醒引导管理员使用 `改` 或 `删` 替代覆盖。
- **官网核对单句提案化（`wxbot/crosscheck.py`）**：新增的 `queue_proposals()` 接入 `Brain.auto_digest()`，把官网页面与现存 Q&A 之间的单句金额、天数或年份差异生成为 `update_qa` 提案。每日 22:00 汇总通过 `crosscheck_prop_shown.<id>` 对每条提案只提醒一次，需管理员回复 `建议` / `采纳 P编号` 后才写入生效，并保留 `qa_revision` 历史以供 `撤销` 和 `回滚`。

最终提交后，`uvx ruff@0.6.9 check --select E9,F wxbot tests` 通过，`.venv/bin/python -m pytest -q` 全量 `1018 passed`，CI 3 项检查全部通过。

## 3. 带守卫的 Markdown 提案队列与落盘前快照

在 `monash-content-pipeline`（[PR #3](https://github.com/Waldo0926/monash-content-pipeline/pull/3)）中，原有流程生成审核简报后缺少状态化提案队列与落盘备份。新增 `pipeline/proposals.py`（`ProposalStore`、`safe_article_path()`、`ProposalError`）并在 `pipeline/run_pipeline.py` 增加 `--proposals-dir` 参数：

1. `safe_article_path()` 阻止越界读写文章根目录之外的路径。
2. 入队前校验 `validate_grounded_brief()` 确保包含原始官方出处链接，同时拦截归一化内容哈希重复或同文件已存在 `pending` 提案。
3. 审核 `approve` 生效前，先将目标文章目录完整快照复制到 `snapshots/<id>/files` 并记录 `metadata.json`，再原子替换写入 `.md` 文件，后续可随时调用 `rollback_snapshot()` 恢复原状。

本地 `python3 -m unittest discover -s tests -v` 运行 14 项测试（13 项通过，1 项 Pillow 封面合成测试因本机未安装 `Pillow` 跳过），CI 全量测试通过。

## 4. 机器可读 JSON 与人工对照 Markdown 双格式翻译报告

在 `monash-hub`（[PR #337](https://github.com/Waldo0926/monash-hub/pull/337)，支撑 Issue `#317`）中，`crawler/translate/compare.py` 原本仅生成面向人工对比的 Markdown 表格，缺少便于跨次实验比对的统计 JSON。本次抽出纯函数 `summarize_model()`、`build_report()` 与 `render_markdown()`，并新增 `--json-out` 与 `--baseline` 参数，在保持原有对照表格式不变的同时输出各模型 `P50` / `P95` 延迟、`failed` 与 `kept` 计数及相对基线的差值。

合成单元测试 [test_translate_compare.py](https://github.com/Waldo0926/monash-hub/blob/main/backend/tests/test_translate_compare.py)（`2 passed`）、`ruff` 与全部 4 项 CI 检查均已通过并合入主分支。
