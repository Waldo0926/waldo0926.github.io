---
layout: post
date: 2026-12-06 16:00:00 +0800
project: Infra & GPU Ops
description: "在 20 GB 显存的 RTX 4000 Ada 上测 11 个本地模型，对比延迟、200 题 RAG 评测、官方文档翻译，以及和向量、重排、生图任务共用显存的做法"
ref: rtx4000-11-model-benchmark
lang: zh-Hans
source_repo: isolated-local-ai-gateway
source_checked: 2026-12-06
title: "在共享的 20 GB RTX 4000 Ada 上测 11 个本地模型"
tags: [Ollama, LLM, Benchmark, RAG, Linux]
image: /assets/og/rtx4000-11-model-benchmark-zh.png
---

[上一篇工作站记录]({% post_url 2026-12-05-shared-gpu-isolated-stack-zh %})写完时，后台还在跑 4K 视频，我先放了 `qwen3:14b` 和 `qwen2.5:7b` 在独立的用户级 Ollama（`127.0.0.1:11435`）里。显卡空下来之后，我在同一张 20 GB RTX 4000 Ada（约 19.5 GiB 可用，62 GiB 内存）上测了 11 个模型，开启 `OLLAMA_FLASH_ATTENTION=1`、`OLLAMA_KV_CACHE_TYPE=q8_0` 和 `OLLAMA_KEEP_ALIVE=5m`。旧基线跑在 Ollama `0.40.13`，2026 年的新模型跑在独立用户态 `0.40.21` 上。完整表格在 `docs/benchmarks/rtx-4000-ada-20gb.md`。

## 空闲速度：白天主力与夜间主力

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/rtx4000-11-model-benchmark/vram-throughput-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/rtx4000-11-model-benchmark/vram-throughput-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="共享 20 GB RTX 4000 Ada 上 8 个全显存模型的显存与吞吐散点图，标出白天主力 MiniCPM5-15B-A2.5B（9.2 GB / 141.4 tok/s）与夜间主力 gemma4:26b（16.9 GiB / 69.7 tok/s）">
    </picture>
  </div>
  <figcaption>8 个全显存模型在空闲 RTX 4000 Ada 上的实测显存与吞吐（<code>reasoning_effort="none"</code>），按是否能与 4K Cycles 渲染共存分区。</figcaption>
</figure>

短文本延迟统一用两句话的中文高校政策解释（`max_tokens=120`，`temperature=0.0`，1 次预热加 3 次实测），参数传 `reasoning_effort="none"`：

| 模型 | 实际内存占用 | 显存 / 内存切分 | 热启动中位数 | 吞吐 | 能否和 4K 渲染共存 |
| --- | --- | --- | ---: | ---: | --- |
| `MiniCPM5-15B-A2.5B`（`Q4_K_M`，MoE） | 9.2 GB 显存 | 100% GPU | 0.36 s | 141.4 tok/s | 可以（余约 10 GB） |
| `glm-4.7-flash`（MoE） | 19 GB 显存 | 100% GPU | 0.50 s | 90.2 tok/s | 仅独占 |
| `gemma4:26b`（MoE，多模态） | 约 16.9 GiB 显存 | 100% GPU | 0.90 s | 69.7 tok/s | 仅独占 |
| `qwen3.5:9b`（多模态） | 5.5 GB 显存 | 100% GPU | 1.07 s | 52.3 tok/s | 可以（余约 14 GB） |
| `qwen4:35b-a3b`（官方 MoE+PLE） | 共 32 GB | 56% GPU / 44% 内存 | 1.68 s | 46.5 tok/s | 仅独占 |
| `bonsai-2:27b`（三值量化） | 8.0 GB 显存 | 100% GPU | 1.43 s | 35.6 tok/s | 可以（余约 11 GB） |
| `qwen3:14b`（旧基线） | 9.3 GB 显存 | 100% GPU | 1.57 s | 35.1 tok/s | 可以（余约 10 GB） |
| `qwen3.8:27b`（稠密） | 约 15.8 GiB 显存 | 100% GPU | 1.80 s | 29.4 tok/s | 仅独占 |

另外还测了三个模型：`qwen2.5:7b`（4.6 GB 显存，0.70 s，68.2 tok/s）、`Qwen4-35B-A3B-Uncensored`（共 32 GB，2.24 s，53.5 tok/s）和 `inkling-2-mini`（16 到 19 GB 显存，2.55 s，62.8 tok/s）。其中 `inkling-2-mini` 在 Ollama `0.40.21` 上不可用，传入 `reasoning_effort="none"` 会返回空的 `content`。

跑完之后分工很明确。白天选 `MiniCPM5-15B-A2.5B`，占 9.2 GB 显存、141.4 tok/s，留出约 10 GB 给 4K Cycles 渲染；晚上显卡空闲时换 `gemma4:26b`，占约 16.9 GiB 显存、69.7 tok/s。

## 短提示词看不出 GPU 和内存混合层的 prefill 瓶颈

接着从 1,208 道双语高校问答评测集里抽了 200 题（180 道可答，20 道超纲），开严格原文摘句校验，目标压在 4 秒微信回调窗口内（`WXBOT_LLM_TIMEOUT=8`）。每道 RAG 题的上下文约 1,500 token。

第一轮（71% 检索基线）暴露了混合部署的问题。`qwen4:35b-a3b` 短提示词能跑 46.5 tok/s（无审查版 53.5 tok/s），但它的 MoE+PLE 层有 44% 落在宿主机内存里，长上下文 prefill 吃内存带宽，两个版本的 P50 都拖到了 3.0 到 3.1 s，超时率 22%，正确链接率只有 38%（69/180）和 43%（78/180）。稠密的 `qwen3.8:27b` 超时率更高，达到 34%。完全留在显存里的 `gemma4:26b` 稳在 P50 1.8 s、超时 2%、正确链接 52%（93/180）。

第二轮在同一份代码上（67% 检索基线）对 180 道可答题做了配对 McNemar 检验：

- `gemma4:26b`：正确链接 53%（96/180），超纲拒答 75%（15/20），无引用丢弃 0%，不支持摘句 6%，超时 1%，P50/P95 为 1.4 s / 3.0 s（超过 4 秒为 0%）。
- `MiniCPM5-15B-A2.5B`：正确链接 52%（93/180），超纲拒答 60%（12/20），不支持摘句 12%，超时 2%，P50/P95 为 1.5 s / 3.3 s（超过 4 秒为 2%）。
- `glm-4.7-flash`：正确链接 47%（84/180），超时 9%；`bonsai-2:27b` 正确链接 39%（70/180），超时 32%。

配对检验（`N=180`）里，`gemma4:26b` 对 `glm-4.7-flash` 是 16 胜 4 负（`chi2 = 6.05`，`p = 0.0139`），差异显著。`gemma4:26b` 对 `MiniCPM5-15B-A2.5B` 链接数是 9 胜 6 负（`p = 0.61`），但拒答领先 3 比 0（75% 对 60%），不支持摘句也少了一半（6% 对 12%）。`MiniCPM5-15B-A2.5B` 用一半显存（9.2 GB 对 19 GB）对 `glm-4.7-flash` 拿到了 14 胜 5 负（`chi2 = 3.37`，`p = 0.0665`）。

## 关思考参数和翻译实测

在 Ollama `0.40+` 里，走 `/v1/chat/completions` 接口时只在提示词里拼 `/no_think` 关不掉思考链。拿 `qwen3:14b` 测，加 `/no_think` 的热启动中位数是 3.42 s，和默认思考的 3.43 s 一样，改成传 `"reasoning_effort": "none"` 才降到 1.57 s（吞吐都是 35.1 tok/s）。

我还用 8 段带术语表保护的官方文档测了翻译。自动化的 `facts_kept` 校验拦下了 `qwen2.5:7b`（第 8 段凭空编出 13 个课程代码，7/8）和返回空串的 `inkling-2-mini`（0/8），但漏掉了语义反转：`qwen3.8:27b` 用 12.6 s 过了 8/8 自动检查，人工复核才发现它把第 4 段的 `off campus` 翻成了 `on campus`，第 5 段还漏出英文 `firsthand`。只有 `glm-4.7-flash`（4.5 s）和 `gemma4:26b`（5.0 s）完全没有英文泄漏，`MiniCPM5-15B-A2.5B` 最快（2.7 s）且第 4 段最通顺。

## 多任务共用一张卡的显存回收

这张 20 GB 显卡还要跑 `services/rag_gpu_server.py`（绑在 `127.0.0.1:11436`，提供 `BAAI/bge-m3` 向量和 `BAAI/bge-reranker-v2-m3` 重排），偶尔也会跑 ComfyUI Flux 生图。靠三条规则避免互相挤爆：

1. `rag_gpu_server.py` 用 fp16 懒加载两个模型，后台线程每 30 秒检查一次空闲时间，超过 `RAG_IDLE_UNLOAD_SECONDS`（默认 300 秒）就调 `gc.collect()` 和 `torch.cuda.empty_cache()` 清空显存，也留了 `POST /unload` 方便手动卸载。
2. Ollama 保持 `OLLAMA_KEEP_ALIVE=5m` 和 `OLLAMA_MAX_LOADED_MODELS=1`，空闲后自动回到 0 GB。
3. ComfyUI 脚本在 `finally` 里调 `POST /free`（`{"unload_models": true, "free_memory": true}`），防止 Flux 任务结束后一直占着约 16 GiB。

不过只要后台在跑 4K 视频扩散任务，整张卡还是会被吃满（走隧道测 `qwen2.5:7b` 冷启动 34.2 s，只有 11.4 tok/s）。线上回调链路仍然必须有独立超时和回退，不能只指望这台工作站。
