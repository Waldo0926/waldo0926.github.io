---
layout: post
date: 2026-12-06 15:00:00 +0800
project: Q&A bot
description: "在微信 4 秒同步预算内给问答机器人加上 bge-m3 和远程 GPU 重排：规则前提前检索、1.5 秒超时加 60 秒熔断，以及一次静默的向量模型不匹配"
ref: bot-speculative-retrieval-reranker
lang: zh-Hans
source_repo: wechat-bot
source_checked: 2026-12-06
title: "在 4 秒预算内塞进提前检索和远程 GPU 重排"
tags: [Python, RAG, SQLite, WeChat]
image: /assets/og/bot-speculative-retrieval-reranker-zh.png
---

1,208 道评测题跑出完整结果后，最大的短板不在生成模型。RAG 提示词每次只放 5 段资料，用 `bge-small` 时，1,081 道有答案的题里有 29% 根本没把正确页面捞进前 5 段（recall@5 只有 71%）。

换更大的检索和重排模型，立刻会撞上微信公众号 5 秒超时（机器人内部把预算压在 4 秒）。这组改动落在 `wechat-bot` 的 #118、#120、#122 和 #124，配合 `isolated-local-ai-gateway` 里的 `services/rag_gpu_server.py`。

## 把检索提前到规则之前

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/bot-speculative-retrieval-reranker/speculative-timeline-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/bot-speculative-retrieval-reranker/speculative-timeline-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="微信 4 秒预算内串行检索超时与规则前并发提前检索加远程 GPU 重排（1.5s 超时与 60s 熔断）时序对比图">
    </picture>
  </div>
  <figcaption>把 <code>bge-m3</code> 检索提前到规则层并发执行，配合远程 GPU 重排的 1.5 秒超时与 60 秒熔断保护。</figcaption>
</figure>

#118 先把向量模型换成了 `BAAI/bge-m3`（`WXBOT_EMBED_MODEL=BAAI/bge-m3`），1,081 道有答案的题前 5 段命中率从 71% 提到 77%，单次查询 0.13 秒。再加上可选的交叉编码器重排（`wxbot/rerank.py`，`WXBOT_RERANK_MODEL`）重排前 10 段，命中率到了 79%，但在 VPS CPU 上要多花约 0.7 秒。

如果按原来的顺序等规则层跑完再检索，这 0.7 秒会直接挤占 4 秒预算。在 300 题抽样里，模型调用有 40% 超时，答对率反而从 52% 掉到 42%。

改法是收到问题后，先在后台线程启动检索，同时主线程照常跑已教问答和 Monash Hub 接口查询。规则层直接命中就把后台结果扔掉；真走到 RAG 时，检索时间已经和 Hub 查询重叠掉了。在 90 题验证里，超时率回到 8%，答对率升到 61%（不重排是 58%）。

把检索挪到后台线程后，马上暴露了两个问题：

- 规则线程和检索线程共用同一个 SQLite 连接，评测时直接报 `"bad parameter or other API misuse"`，最后给检索器单独开了连接（#118）。
- 命令行工具 `ask` 和 `coverage` 是新进程，第一次搜索要现场建 11,000 段资料的词索引，超过了 #118 新加的检索超时，每次 `ask --rag` 都打印 `"rag search timeout"`。改成命令启动时先预热索引就解决了；线上常驻进程本来就在启动时预热，没有受影响（#120）。

## 线上切到 `bge-m3`

重新给 11,000 段资料算一遍向量大约要 40 分钟，切换前我用本地 GPU 上的 `gemma4:26b` 把 1,208 道题完整跑了三遍，只换检索配置（#120）：

- `bge-small`：57% 答对
- `bge-m3`：61% 答对（相对 `bge-small` 为 +97 / -54，McNemar `chi2 = 11.7`）
- `bge-m3` 加本地重排：63% 答对（相对 `bge-m3` 为 +69 / -53，`chi2 = 1.8`，当时还不显著，慢 0.4 秒）

于是线上在 `.env` 里启用了 `WXBOT_EMBED_MODEL=BAAI/bge-m3`，并把切换前的 `data/backups/kb-before-bge-m3.sqlite` 留作回滚备份。

## 一次静默的向量模型不匹配

2026-12-06 跑 200 题模型对比第二轮（R2）时，180 道可答题里检索命中从第一轮的 128 掉到了 120，看起来像是新代码把检索改坏了。

排查后发现不是代码问题：跑 R2 的命令没加载 `.env`，进程用默认的 `bge-small` 去编码问题，而线上索引里存的已经是 `bge-m3` 的向量。两种模型的向量不能比，`Retriever._load` 跳过全部向量，静默退回了纯词语检索，日志里什么也没写。同一组 180 题，纯词语检索能找到 120 题，`bge-small` 是 128 题，`bge-m3` 是 143 题。

#122 在 `Retriever._load` 里加了警告：只要超过一半段落的向量模型和当前配置不一致，就在日志里同时打出两个模型名，运维手册也补上了跑 `ask`、`coverage`、`eval` 前必须加载 `.env` 的提醒。

## 远程 GPU 重排：1.5 秒超时加 60 秒熔断

后来提示词改成按编号挑句子后，本地 `bge-reranker-base` 在 1,081 道有答案的题上把答对率从 63.1% 提到了 66.0%（+77 / -46，McNemar `chi2 = 7.3`），已经统计显著，但仍占 0.7 秒 VPS CPU。

为了让工作站上的显卡分担重排，我在 `services/rag_gpu_server.py` 暴露了 `/v1/rerank`（fp16 跑 `BAAI/bge-reranker-v2-m3`，空闲 300 秒自动卸载），并在机器人里加了 `WXBOT_RERANK_URL`（#124）。工作站可能重启，也可能显存不足（比如 `gemma4:26b` 占掉 20 GB 里的 18.65 GB 时接口会返回 500），所以客户端把远程重排当成纯可选项：

1. 优先请求 `WXBOT_RERANK_URL`，超时 `WXBOT_RERANK_TIMEOUT` 设成 1.5 秒。
2. 超时或报错时，如果配了本地 `WXBOT_RERANK_MODEL` 就退回本地重排，否则保持检索原顺序。
3. 任意一次失败后触发 60 秒熔断，期间直接跳过远程主机，避免每个问题都白等 1.5 秒。

`search` 命令在重排生效时会多打一个 `rr` 分数，方便核对走的是哪条路。默认配置下远程和本地重排都关闭，工作站掉线也不会拖慢线上回复。
