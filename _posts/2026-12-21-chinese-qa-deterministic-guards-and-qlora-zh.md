---
layout: post
date: 2026-12-21 13:00:00 +0800
project: AI & Data
description: "把一个本地中文学习与资料问答原型的两条核心规则从提示词搬进零依赖 Node 22 核查代码：记录 11 个本地模型在 20 GB 单卡上的统一评测、三组 4-bit QLoRA 消融（Qwen3.5-9B 一二轮与同数据 Gemma 4 12B），以及显存、模板和词典上踩到的真实坑。"
ref: chinese-qa-deterministic-guards-and-qlora
lang: zh-Hans
title: "中文学习问答的确定性核查、11 模型横评与 20 GB 单卡三轮 QLoRA 实录"
tags: [LLM, Eval, QLoRA, RAG, Ollama]
image: /assets/og/chinese-qa-deterministic-guards-and-qlora-zh.png
---

> **脱敏与评测说明**：本文中的主机地址、项目及角色名称、课程细节与示例引文均已做泛化脱敏处理，不保存任何用户输入。文内使用的 30 道拼音题和 30 道资料问答问题是我先拟的留出初稿，正在等行业领域专家审校；后端核查日志（`data/checks.jsonl`）只记录汇总计数、通过标记和模型名。

我在做一个本地部署的中文学习与资料问答原型，后端是零依赖的 Node 22 服务，直接转发到同一台 20 GB RTX 4000 Ada 工作站上的本地 Ollama。

最开始有两条关键规则只写在系统提示词里：发音辅导模式会把 `pinyin-pro` 算好的标准拼音放进提示词，但模型吐回来的拼音没人复核；资料问答模式被要求只能根据本地 markdown 知识库回答，但引号里的句子也没人核对。在给 [Monash 问答机器人做完真实学生提问重评]({% post_url 2026-12-21-real-student-eval-and-narrow-finetuning-zh %}) 后，继续只靠提示词约束明显不够稳，于是趁着周末到周一，我把确定性核查、11 模型横评和三组 QLoRA 微调完整跑了一遍。

## 1. 把两条提示词规则改成零依赖程序核查

我新增了 `lib/checks.js`，直接复用前端已经加载的 `pinyin-pro` 和 `CUSTOM_DICT`，多音字和文言读音只维护一份真相来源。

资料问答方面，检索时用 IDF 加权的中文双字组给每个命中段落编号 `S1`、`S2`……没加 IDF 权重前，高频词会淹没某道政策题里的稀有关键词，召回停在 24/25；加上 IDF 后达到 25/25。模型引用原句必须写成 `「第一部分 写作，30 分」[S1]`，生成后 `checkKbQuotes()` 只规整空白、反引号和全半角标点，在对应小节里找不到原句就替换成 `（未在知识库中找到）` 并提示以官方原件为准。

发音辅导方面，统一写成 `字(pīnyīn)` 或 `词语(cí yǔ)`。`pron` 模式先做短缓冲（每 3 秒发一次 SSE 心跳避免断流），用 `checkPinyin().verifiedText` 把错标就地修成标准拼音再发给用户，同时把原始错字数如实写进 `data/checks.jsonl`。其他模式的拼音提问保持实时流式输出，流结束后再追加“拼音更正”。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/chinese-qa-deterministic-guards-and-qlora/guard-pipeline-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/chinese-qa-deterministic-guards-and-qlora/guard-pipeline-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="左：只靠提示词时的四类真实翻车（qwen3.8 照抄「原文」36/42 次、qwen3.6 省略号 7/7 次、发音部位讲错、pinyin-pro 词典漏项）。右：改造后的双路确定性核查管线，用户端拼音错字率归零且只记汇总计数。">
    </picture>
  </div>
  <figcaption>左：初版只靠提示词时暴露的四类问题；右：改造后补上的双路确定性核查管线。</figcaption>
</figure>

核查代码一跑起来，立刻抓出了四个很具体的问题：

1. **抽象占位符会被模型直接照抄。** 初版提示词写的是 `「原文」[S1]`，首轮实测里 `qwen3.8:27b-q4_K_M` 的引用通过率只有 31.1%（19/61），42 次失败里有 36 次原样输出了「原文」二字。换成具体示例 `「第一部分 写作，30 分」[S1]` 并明令禁止 `……` 跳字后，占位符照抄从 36 降到 0，`qwen3.8` 引用通过率升到 97.4%（38/39）。
2. **省略号会直接破坏子串核对。** `qwen3.6:27b-q4_K_M` 的 7 次引用失败全部是因为它在引号中间加了 `……`。
3. **拼音字符全对，发音要领照样会胡说。** `qwen3.8:27b` 的原始拼音是 0/199 零错，但在某道多音字题里把 `行(háng/xíng)` 的声母 `h` 和 `x` 说成了翘舌音；我微调的第一版 9B 模型也在另一道题里给 `结(jiē)` 配了 `z c s` 的舌位。后来补上 `checkPhoneticClaims()`，排除了 `前鼻音` 的舌尖描述和反问句否定，在前 7 个模型的 210 条回复上保持零误报并精准抓出 6 处真错。
4. **开源词典自己也有漏项。** 复核错例时发现不少是模型答对、工具标错：`蕃衍`、`鲜少`、`窗户`、`结实`，动补 `得`（`写得`、`跑得`、`说得`、`笑得`），常用轻声词（`收拾`、`踏实`、`马虎`、`客气`、`商量`、`意思`、`关系`、`地方`、`时候`、`明白`、`麻烦`），以及 `军帖` 和 `可汗大点兵`。前后共往 `CUSTOM_DICT` 和前端 `window.CUSTOM_PINYIN` 同步补入 25 组词条，前端 `VALID_SYLL` 补上韵母 `ue`，并跳过 `k === 1` 的单字释义（如 `目的（wèi）`），避免解释错音时被误判。

加上内联修复后，后面评测的 11 个模型在用户端看到的拼音错字率全部是 0.0%。表里依然展示原始错字数，因为我希望模型自己少犯错，也少输出错误的舌位解释。

## 2. 20 GB 单卡横评 11 个本地模型

全部模型都在同一套 30 拼音 + 30 资料问答留出题库（25 道知识库内、5 道库外）上用 `num_ctx=12288` 跑完，跑完即卸载释放显存，再用终版核查器统一离线重算。之前我在 [20 GB 单卡横评 9 个本地大模型]({% post_url 2026-12-19-20gb-gpu-nine-local-llms-benchmark-zh %}) 里测过通用任务，换成严苛的中文声调和逐字引用后，排名变了不少。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/chinese-qa-deterministic-guards-and-qlora/eleven-model-benchmark-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/chinese-qa-deterministic-guards-and-qlora/eleven-model-benchmark-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="20 GB 单卡 RTX 4000 Ada 实测 11 个本地模型统一口径评分表：展示原始拼音错率、语音要领错、知识库内引用、库外拒答、引用通过率、干净问答与平均耗时。">
    </picture>
  </div>
  <figcaption>全部 11 个模型用终版核查器统一重算（表内为内联修复前的原始输出）。干净问答指知识库内至少引用 1 处且零错，或库外诚实拒答且零错。</figcaption>
</figure>

几个最直观的发现：

- **免微调综合最强是 `gemma4:26b`**：知识库内 25/25 全引用，库外 5/5 拒答，引用通过率 95.5%（85/89），原始拼音错率 0.7%（2/277），语音要领 0 错，资料问答平均只要 5.0 秒（比 `qwen3.8:27b` 快约 3.7 倍）。唯一短板是占 18 GB，几乎吃满 20 GB 显卡。
- **基座 `gemma4:12b`（8.0 GB）是全场唯一做到 30/30 标注、原始拼音 0.0%（0/198）且语音要领 0 错的模型。** 图表里它的耗时偏慢（14.4 秒 / 17.7 秒），是因为评测时后台另一个服务共享了约 1.7 GiB 显存；空闲切片里单题大约 5.0 秒到 6.6 秒。
- **中尺寸不能盲选，`qwen3:14b`（8.4 GB）明显翻车**：原始拼音错率 8.8%（10/114），引用通过率 60.9%（14/23），全拦率 16.7%（5/30），直接淘汰。
- **社区“去拒答/无审查版”（abliterated）不适合教育问答场景**：我看过 `qwen3.6` 和 `qwen3.8` 的 abliterated 权重，它们消融的是安全拒绝方向，并不能教模型在资料缺失时老实说不知道，和实际需求正好相反。

## 3. 三组 4-bit QLoRA 消融与四个 20 GB 踩坑

26B 和 27B 模型常驻会挤掉这台工作站上其他服务的显存，所以我写了 `scripts/build-sft-dataset.mjs` 生成严格隔离于留出题库的核查器过滤训练集（问答题目双字组 Jaccard ≥ 0.45 一律剔除，拼音目标词零重叠），只保留严格通过 `lib/checks.js` 的教师回答。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/chinese-qa-deterministic-guards-and-qlora/qlora-ablation-and-vram-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/chinese-qa-deterministic-guards-and-qlora/qlora-ablation-and-vram-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="左：三组 QLoRA 微调与对应基座的干净问答通过数及最佳 eval_loss 卡片。右：20 GB 单卡训练 5.4k 中文上下文时解决的四个工程问题。">
    </picture>
  </div>
  <figcaption>左：三组 4-bit QLoRA 消融与基座对比；右：让 5.4k 中文上下文稳稳跑进 20 GB 显存的四个修复。</figcaption>
</figure>

三组实验结果放在一起看非常清楚：

1. **一轮 `qwen3.5-9b-grounded`（274 训练 / 30 验证，`gemma4:26b` 造数，85 分钟，最佳 `eval_loss=0.6673`，5.3 GiB `Q4_K_M`）**：相比基座 `qwen3.5:9b`，知识库内引用从 5/25 升到 24/25（+19/-0，精确 McNemar `p = 3.81e-6`），干净问答从 10/30 升到 27/30（+17/-0，`p = 1.53e-5`），引用通过率 97.6%（80/82），5 道库外拒答全附核对通过的相邻原句。但原始拼音错率仍在 4.0%（9/224），说明小样本 SFT 更擅长改写引用和拒答习惯，不太容易把错音压到零。
2. **二轮 `qwen3.5-9b-grounded-v2`（325 训练 / 36 验证，复用 240 条问答 + `qwen3.8:27b` 双过滤 121/150 条新拼音，93 分钟，最佳 `eval_loss=0.4630`）**：修复 `目的（wèi）` 误报后原始拼音错率降到 2.5%（4/162），知识库内引用拉满 25/25；引用通过率略降至 93.1%（81/87），干净问答为 24/30（与一轮无显著差异 `p = 0.453`，仍显著胜过 `qwen3.8:27b` 的 16/30，`p = 0.0078`）。拼音样本翻倍确实有效，但还是到不了原生零错。
3. **同数据受控对比 `gemma4-12b-grounded`（完全复用一轮 274/30，核验 64 条拼音 0 字错、0 要领错，185 分钟，最佳 `eval_loss=0.5683`，6.9 GiB `Q4_K_M`）**：守住了原生 **0.0%（0/198）原始拼音错率**，知识库内引用 22/25（胜过 `qwen3.8:27b`，`p = 0.0129`），引用数从基座的 59 条增至 100 条且通过率升至 **96.0%（96/100）**，库外 5 题从“2 题干巴巴说没有”变成 **5/5 全部附带核对通过的相邻原句（10/10）**。干净问答为 24/30（对基座 23/30，`p = 1`；对一轮 9B 27/30，`p = 0.453`），耗时 3.9 秒 / 10.8 秒。不过它在其中一道题里还是把声母 `f` 说成了翘舌音，所以程序核查层依然不能撤。

单卡 20 GB 跑完这三轮，踩了四个很值得记下来的坑：

- **248k 词表全序列 logits 爆显存**：Qwen3.5 词表有 248,320 个 token，4,094 token 上下文的 float32 `lm_head` logits 直接 OOM。写了个 `CompletionOnlyTrainer`，用 `logits_to_keep` 只对 assistant 回答位置算 logits 和 loss，显存省了约 20 倍，274/274 零跳过跑通 `max_len=5120`。
- **`prepare_model_for_kbit_training()` 把 262k 嵌入层转成 FP32**：`google/gemma-4-12B-it` 在最长 5,371 token 样本上爆显存，排查发现它悄悄把绑定的嵌入层上转成了 FP32（多吃约 1.9 GiB）。保留 `bfloat16` 并用 `use_reentrant=False` 非重入梯度检查点后，峰值显存只有 **12.91 GiB**。
- **Gemma 4 `enable_thinking=False` 模板前缀错位**：设了 `enable_thinking=False` 后，`add_generation_prompt=True` 会多输出 `<|channel>thought\n<channel|>`，但完整对话里没有这段，导致 `full_text.startswith(prefix_text)` 为 `False`。改成定位 `messages[-1]["content"]` 再拼 `<turn|>\n`（token 106）才对齐。
- **`ollama create -q` 在 Linux CUDA 上走不通**：会报缺 MLX 动态库。最后改用 `llama.cpp` 的 `convert_hf_to_gguf.py` 转 BF16 GGUF，再编译 CPU 版 `llama-quantize` 量化成 `Q4_K_M`，不到两分钟就搞定了。

## 4. 线上选型与可选的按模式路由

这台工作站的系统 Ollama 配置了 `OLLAMA_MAX_LOADED_MODELS=1`。如果给发音模式配 `qwen3.8:27b`、给资料问答配 `qwen3.5-9b-grounded`，用户每次切换模式就会触发驱逐 17 GB 再冷加载 5.7 GB，白白多等 8 到 15 秒。

所以目前把默认模型切成了 **`gemma4-12b-grounded`**（`6.9 GiB Q4_K_M`）：留出约 11 GB 显存余量，守住原生 0.0% 拼音错率、96.0% 引用通过率和 10/10 相邻背景引用，资料问答耗时也比 `qwen3.8:27b` 快接近一倍。同时我也把 `qwen3.5-9b-grounded` 一并导入了系统 Ollama 备用，并在 `server.js` 里加了 `resolveModel(agent)` 支持按模式环境变量覆盖（单卡默认留空防抖，以后换大显存卡或双卡可以直接开启）。`data/checks.jsonl` 也补上了 `model` 字段。

接下来等行业领域专家审完 30+30 留出题库，再考虑在锁定基准上跑一轮针对真实错例的 DPO，并在完整文档导入后把双字组检索升级为向量检索。
