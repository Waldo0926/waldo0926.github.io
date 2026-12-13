---
layout: post
date: 2026-12-13 11:00:00 +0800
project: Q&A bot
description: "通过 wechat-bot PR #132、#133 与 #134，在不打乱引文编号的前提下补齐 20 版本问答回滚、按结构切块与预算内同步重试，以及预留 10% 安全余量的 Prompt 字符预算。"
ref: bot-qa-revisions-structure-budget
lang: zh-Hans
source_repo: wechat-bot
source_checked: 2026-12-13
title: "给微信问答机器人加上防护栏：版本回滚、结构切块与 Prompt 预算"
tags: [Python, RAG, SQLite, Testing, WeChat]
image: /assets/og/bot-qa-revisions-structure-budget-zh.png
---

在 [上一轮 RAG 优化]({% post_url 2026-12-07-bot-quote-rag-73-to-83-zh %}) 中，微信问答机器人在 1,208 道评测题上的可回答准确率从 73.08% 升到了 82.98%，同时保持“只摘资料原句”的硬约束。准确率过 80% 之后，最近三轮迭代（`wechat-bot` PR #132、#133 和 #134）把重心放在运维安全、结构保真和本地模型预算控制上。

## 1. 问答版本留存、只转作者主题与导入保护（`#132`）

以前在微信里 `改` 答案或跑批量导入时，SQLite 里的 `qa` 行会被原地覆盖，而且原本存在内存里的 `撤销` 状态只要重启部署就会丢失：

- **`qa_revision` 历史表与不污染检索**：每次修改答案、问法、链接，或者删、合并、`import-qa --replace` 覆盖之前，原样记录先写入独立表 `qa_revision`（每组最多保留最新 20 个版本）。检索匹配完全不读这张表，确保旧政策不会再被答出去；运维时可通过 `历史 <编号>` 和 `回滚 <编号> [序号]` 查旧版或恢复已删除条目。同时 `撤销` 状态改存 `kv` 表，覆盖 `教`、`改`、`删` 并跨重启生效。
- **`import-qa --replace` 防误覆盖与 `qa-diff`**：记录上次与导入文件对齐的时间 `qa.synced_at`，在微信线上新教或改过的条目默认不再被旧 JSON 文件覆盖（会列出来提示，确需覆盖需显式传 `--force`）。新增 `qa-diff qa/*.json` 只比对不写库，并能列出只在线上教过的条目。
- **高风险主题边界与 `复查` 提醒**：GWP、MPU3999、Level 1 / Level 3 选课上限由 `brain.FORWARD_TOPICS` 直接拦截转给作者，不再让兜底的 RAG 或网页搜索去摘泛泛的官网条文；`复查 <编号> <日期/跨度>` 会按到期日进每晚 22:00 汇总，未处理则每周复提一次。
- **修复公众号重试空回复竞态**：`MPServer._once` 在“后台任务刚算完但原回调还没写回”的窗口遇到微信重试请求时，改为由当前回调自己存好结果，并在 `tests/test_mp.py` 补上必现回归测试。

## 2. 按标题与表格结构切块、预算内同步重试与双语同义词（`#133`）

检索就算找到了正确网页，以前按固定字符切块常常把“满足以下条件：”和下面的列表拆散，或者把表格表头留在上一块，导致 `wxbot/rag.py` 的语境护栏判定成截断片段并丢弃。`wxbot/chunks.py` 新增 `split_guide()` 对 Monash Hub 指南块做结构化切分：

- 每个切片保留当前所属的章节标题。
- 以冒号结尾的短引导句紧跟所属列表一起入块，避免 `_list_block()` 误伤。
- 拆分长表格时每块自动重复表头（`_table_block()`），普通切片重叠也改按整行（`<= 140` 字）延续，不再从句子中间劈开。

当模型摘句全被核验丢弃且设置 `WXBOT_RAG_SYNC_RETRY=1` 时，只要 4 秒总回复窗口还剩至少 `WXBOT_RAG_SYNC_RETRY_MIN_S`（1.5 秒），会在本次请求内同步追问一次，不等后台异步重试。词法检索同时引入 `retrieve.DEFAULT_SYNONYMS`（涵盖 补考/supplementary、休学/intermission、成绩单/transcript 等对照），并明确排除 `OSHC` 这类仅适用于澳洲校区的词，防止马来西亚校区医保问题误拉澳洲学生保险条文。

## 3. 10% 安全余量的 Prompt 字符预算与对齐的 `[n]` 引用编号（`#134`）

对应 `#114`（压低本地模型 Prompt 长度与首字延迟），如果只靠截断长字符串，不但容易切坏原句匹配，还会打乱正文核验用的 `[n]` 序号。通过新增可选配置 `WXBOT_RAG_PROMPT_BUDGET`（默认 `0` 不开启）与 `rag.pack_hits()`，裁剪流程保持完全对齐：

```python
kept, omitted = pack_hits(question, hits, budget_chars)
```

1. **空白归一化去重**：在拼接 Prompt 之前，去掉换行和多余空格后与前面完全重复的候选片段先被剔除（记为 `duplicate`）。
2. **预扣开销与 10% 安全余量**：当预算大于 0 时，先按 `int(budget_chars * 0.9)` 预留 10% 安全余量，并预先扣除 `len(system())` 与问题前缀的固定字符长度。
3. **原子整段驱逐与首条保底**：超出剩余预算的尾部片段整段跳过（记为 `budget_exceeded`），绝不从片段中间硬截，且即使首条本身很长也至少保留第 1 段。
4. **全链路共享同一份 `kept`**：`messages()`、`quotes()`、`_render_cited()` 和 `retry_messages()` 使用同一批过滤后的 `kept` 列表，且正数预算会进入 `rag_cache` 缓存键。这样 `[1]`、`[2]` 编号在 Prompt、逐字核验和最终参考链接里始终指向同一段原文，被跳过的片段编号与原因则会写入 `rag.Result.omitted` 和日志 `detail` 的 `omitted=...` 字段。

截至 PR #134（含随后的 `.env.example` 与 `docs/OPERATIONS*.md` 运维说明补齐），`wechat-bot` 在本地全部 `pytest` 实测通过（`1015 passed`），`ruff` `--select E9,F` 零报错。
