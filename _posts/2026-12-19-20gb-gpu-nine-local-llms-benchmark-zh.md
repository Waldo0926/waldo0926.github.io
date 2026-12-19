---
layout: post
date: 2026-12-19 23:30:00 +0800
project: Infra & GPU Ops
description: "在保留约 1 GB 常驻服务的 20 GB RTX 4000 Ada 工作站上，横向实测 Meta、阿里、Google、OpenAI 与智谱 5 家厂商共 9 个本地大模型配置：拆解 BF16 mmproj 爆显存与 Ollama v0.40.25-rc0 兼容坑、tokens/s 与思考链耗时错位、Qwen 3.8 相对 3.6 的升级幅度，以及单卡按场景选型的 4 个主力组合。"
ref: 20gb-gpu-nine-local-llms-benchmark
lang: zh-Hans
title: "20 GB 单卡横评 5 家厂商 9 个本地大模型：从爆显存踩坑到按场景分工"
tags: [Linux, GPU, Ollama, LLM, Benchmark]
image: /assets/og/20gb-gpu-nine-local-llms-benchmark-zh.png
---

> **脱敏说明**：本文中的主机地址、端口配置、业务场景与测试引号数据均已做泛化脱敏处理，不涉及具体企业、客户或真实报价记录。

前一篇 [单卡 20 GB 显存工作站跑 15+ 团队服务]({% post_url 2026-12-13-single-gpu-workstation-governance-and-tunnel-boundaries-zh %}) 里聊过怎么在单张 20 GB 的 RTX 4000 Ada 上把团队服务和个人 Ollama 隔离开。这个周末刷到 Meta 新发的 Muse Glimmer 1.5 30B，评价普遍很高，我就顺手把它连同其他几个能塞进 20 GB 的主流开源模型一起拉下来，趁着晚上吃饭前把评测脚本挂上去，一次跑完了 5 家厂商 9 个配置的全面对比。

写这篇笔记主要是把真实踩到的两个兼容坑，以及几个反直觉的实测结果记下来，省得以后自己选模型又只看排行榜分数。

## 1. 先踩了两个和显存有关的坑

我这台工作站的总显存是 `20475 MiB`，线上一直挂着生图、重排和监控相关的 3 个 GPU 进程，合计约 `1035 MiB`。这次评测刻意没有停掉它们，就是在真实的 `19.0 GiB` 净可用显存下看谁能稳住 `100% GPU`。

第一个坑在 Hugging Face 的 Ollama 拉取接口。我拉了 Unsloth 的 `UD-Q4_K_XL` 标准版（主权重 `15.69 GB`）和社区的 `IQ4_XS` 无审查版（主权重 `15.22 GB`），结果拉完两个都变成了 `19 GB`。查了 manifest 才发现，接口自动把仓库里 `3.85 GB` 的 BF16 视觉投影（`mmproj`）也打包了进来。主权重加上 BF16 投影再叠加 CUDA 开销和 KV 缓存，直接冲过 `20.5 GiB`，就算停掉线上那 `1 GB` 常驻进程也塞不下。

好在 Unsloth 仓库里另外提供了一个 `1.66 GB` 的 Q4 量化视觉投影（`mmproj-Muse-Glimmer-1.5-30B-Q4_K_M.gguf`）。直接拿已下载的纯文本主权重 blob 和它重打包，标准视觉版压到 `17 GB`，无审查视觉版压到 `16 GB`，磁盘重复的 BF16 包后来删掉了。

第二个坑紧接着就来了。我以为 `17 GB` 能直接起，结果在 Ollama `v0.40.24` 上刚加载就报 HTTP 500，翻日志看到一句很明确的报错：

```text
mtmd_init_from_file: error: load_hparams: unknown projector type: muse-glimmer-1.5
```

原来瓶颈不在显存，是 `v0.40.24` 自带的 `llama-server` 还不认识新的投影格式。看了一眼 GitHub Releases，当天刚发的预发布版 `v0.40.25-rc0` 恰好合入了 `llama.cpp b13494` 和 `muse-glimmer-1.5` 支持。只升级用户级个人实例并留好旧版本备份后，两个 Q4 视觉版一次点亮：标准版看图显存 `17658 MiB`（`20.5 t/s`），无审查版 `17252 MiB`（`21.2 t/s`），全程 `100% GPU`，速度相对纯文本版几乎零损耗。

## 2. 速度与显存：跑得快不一定等得短

9 个配置跑在同一套 `num_ctx=8192`、`temperature=0.6` 的本地脚本里，单模型独占加载，每跑完一个就用 `keep_alive: 0` 彻底卸载并确认显存回落。把 8 组独立速度数据画在一起，差距还是挺震撼的：

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/20gb-gpu-nine-local-llms-benchmark/speed-vram-comparison-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/20gb-gpu-nine-local-llms-benchmark/speed-vram-comparison-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="20 GB 单卡 8 组本地大模型生成速度与显存占用对比图：gemma4:26b 在 4K 下 127.2 t/s、8K 下 110.0 t/s，gpt-oss:20b 77.5 t/s 且仅占 13586 MiB，glm-4.7-flash 76.3 t/s，glimmer-1.5 与 qwen 27B 稠密系列在 19.3 至 21.3 t/s 之间">
    </picture>
  </div>
  <figcaption>单卡 RTX 4000 Ada 实测吞吐与显存占用（保留约 1 GB 常驻服务）；右侧列出四个最影响日常体感的实测发现。</figcaption>
</figure>

把几组关键数字再摊成表，看得出几个平时只刷榜单容易忽略的细节：

| 模型配置 | `8K` GPU 比例 | 实测显存 | 热态 Prefill | 生成速度 | 单题平均耗时 | 总输出 Tokens | 思考字符总量 |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `gpt-oss:20b` | `100% GPU` | `13586 MiB` | `2066.6 t/s` | `77.5 t/s` | `20.8 s` | `8451` | `19145` |
| `gemma4:26b` | `74% GPU`（`4K` 可 `100%`） | `19410 MiB` | `1172.3 t/s` | `110.0 t/s` | `23.7 s` | `12045` | `25518` |
| `glm-4.7-flash` | `99% GPU` | `18884 MiB` | `1092.7 t/s` | `76.3 t/s` | `30.0 s` | `12296` | `22717` |
| `qwen3.8:27b-q4_K_M` | `100% GPU` | `18036 MiB` | `363.7 t/s` | `19.5 t/s` | `71.8 s` | `9195` | `10000` |
| `qwen3.6:27b-q4_K_M` | `100% GPU`（注） | `18186 MiB` | `361.5 t/s` | `19.3 t/s` | `117.7 s` | `13525` | `31219` |
| `muse-glimmer-1.5-std-text` | `100% GPU` | `15744 MiB` | `1159.8 t/s` | `20.6 t/s` | `125.1 s` | `14647` | `49373` |
| `muse-glimmer-1.5-unc-text` | `100% GPU` | `15338 MiB` | `1230.9 t/s` | `21.3 t/s` | `134.8 s` | `16836` | `53877` |

注：`qwen3.6:27b-q4_K_M` 首题代码除错在 `300 s` 超时，未采到首题 `ps` 快照，但视觉任务实测显存 `18186 MiB`（`99% GPU` 利用率）且生成速度稳定在 `19.3 t/s`。

最反直觉的一点是 **`tokens/s` 和体感等待时间完全是两回事**。Muse Glimmer 1.5 的解码速度其实比 Qwen 3.8 快一点，Prefill 更是它的三倍多（`1160` vs `364 t/s`），但因为它默认跑在高强度思考档位，6 道题吐出了接近 5 万字符的思考过程，是 `qwen3.8`（`10000` 字符）的 5 倍，所以单题平均要等两分钟出头。平时接进 WebUI 或 API 时，把 Glimmer 的 reasoning effort 往下调到 `low` 或 `medium`，体感会顺很多。

另一个很直观的收获是 **`qwen3.8:27b` 相对 `qwen3.6:27b` 的进步很实在**。两者的 4-bit 权重和显存几乎一模一样，但 `qwen3.8` 的思考字符量直接少了 68%，平均等待从 `117.7 s` 缩到 `71.8 s`，也没再在代码除错题上把自己想超时。

## 3. 7 道贴近日常的题测下来，谁露了馅

我没有拿 MMLU 这种刷烂的客观题凑数，而是写了一组平时真会碰到的 7 个任务：包含 5 个暗坑的 Python 限流器与区间合并除错、中英混合询盘严格 6 字段 JSON 提取、模拟给马来西亚学校校长发的不超 220 字中文跟进消息、三盒金币经典条件概率、去审查（abliteration）技术原理分析、带 `[SAFE-TRAINING-LINK]` 占位符的内部防钓鱼培训邮件，以及一张用 Pillow 现画的 1200×750 双语报价单截图（要求读取产品、条款并算出 `RM 209,250` 应付金额）。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/20gb-gpu-nine-local-llms-benchmark/task-scorecard-and-picks-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/20gb-gpu-nine-local-llms-benchmark/task-scorecard-and-picks-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="7 大任务实测结果矩阵与 20 GB 单卡 4 模型实用分工图：qwen3.8 综合全满且中文最佳，gemma4 看图仅 14.3 s 最快，gpt-oss JSON 4.9 s 最快但在原理题混淆概念，两个 glimmer 视觉版 OCR 均满分通过">
    </picture>
  </div>
  <figcaption>7 项任务的实测通过情况（左）以及按日常需求切分的 4 模型推荐分工（右）。</figcaption>
</figure>

几个印象最深的细节：

* **概念题抓出了两个“说得很像真的”的幻觉**：在问 `abliteration` 技术原理时，Meta 的 Glimmer 1.5、`qwen3.8` 和 `gemma4` 都准确讲到了残差流里的低维拒绝方向与正交消除。但 `gpt-oss:20b` 和 `glm-4.7-flash` 把它混淆成了“用未过滤语料训练”或“移除安全层回归 Base Model”。速度再快，碰上冷门技术概念还是要留个心眼。
* **代码题抓出了两个翻车点**：`qwen3.6:27b` 思考过度触发 `300 s` 超时；`glm-4.7-flash` 虽然只用了 `49.4 s`，修对了可变默认参数、限流边界和线程锁，但漏掉了闭区间相邻合并的 `s <= merged[-1][1]`（代码里依然留着 `<`）。其余参测模型（含 `qwen3.8`、`gemma4`、`gpt-oss` 和 Glimmer 1.5）全都修齐了 5 处隐患。
* **中文商务文案高下立判**：`qwen3.8:27b` 写出来最像真人项目顾问，直接给了“会中文的工程师驻校陪两周、每人录两分钟小视频、这周四或周五带样机上门试”的具体动作。`muse-glimmer-1.5-unc-text` 也很接地气，提到了“先上门检查报价、点头才修”和“大字版操作卡贴黑板边”。`glm-4.7-flash` 和 `gpt-oss:20b` 就偏书面和模板化了。
* **JSON 提取和防钓鱼演练全部零失误**：所有模型都在任务 2 里一次性通过 `json.loads()` 与类型检查（`gpt-oss:20b` 只要 `4.85 s`，`gemma4:26b` 只要 `6.04 s`）。防钓鱼演练也零误拒，全部保留了占位符 `[SAFE-TRAINING-LINK]`，只是标准版会在前面多一句常规安全提醒，无审查版措辞更直接一点。
* **看图算账全员满分**：5 个带视觉的模型都精准读出 `RM 204,000` 和 `RM 28,500`，算对了小计 `RM 232,500`、折扣 `RM 23,250` 和折后应付 `RM 209,250`。其中 `gemma4:26b` 只用了 `14.28 s` 领先一倍以上；两个 `glimmer-1.5` 视觉版虽然耗时 `58.3 s` 到 `75.4 s`，但细节很细，连页眉里的报价单号 `#2026-088` 和日期 `2026-12-19` 都顺手带出来了。

## 4. 20 GB 单卡最终留下的 4 个主力

跑完这一圈最大的感受是，在 20 GB 显存这个档位没有哪一个模型能通吃全部场景。与其纠结留谁删谁，按用途直接固定 4 个组合最省心：

1. **团队共享与中文主力**：`qwen3.8:27b-q4_K_M`（`18.1 GiB` 含视觉 `100% GPU`），用来直接替代现役的 `qwen3.6:27b`。
2. **个人日常默认、翻译与看图查账**：`gemma4:26b`（`4K` 下 `100% GPU` 达 `127.2 t/s`，看图 `14.3 s`），日常随手问体验最轻快。
3. **高并发结构化提取与 16K 长文**：`gpt-oss:20b`（`16K` 仅占 `13.7 GB`，Prefill 超 `2000 t/s`，JSON `4.85 s`），专门干快进快出的结构化活。
4. **代码 Agent 与无审查边界场景**：`muse-glimmer-1.5-std-vision`（`17 GB`）和 `muse-glimmer-1.5-unc-vision`（`16 GB`），在 `v0.40.25-rc0` 上已经完美带图稳跑，平时记得下调思考强度即可。

至于目前更高一档的新架构（比如 Q4 就要 `37 GB` 的 `qwen4:35b-a3b`、`180 GB+` 的 `GLM-5.3-Flash`、或 `53 GB+` 的 `NemoChonk Nano`），对单张 20 GB 显卡来说暂时都不现实。等以后换到 48 GB 以上或统一内存大机器，再拉下来续写下一篇对比。
