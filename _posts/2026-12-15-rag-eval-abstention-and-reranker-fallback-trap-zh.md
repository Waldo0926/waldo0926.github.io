---
layout: post
date: 2026-12-15 21:45:00 +0800
project: Q&A bot
description: "复盘校园问答机器人 1177 题评测与拒答优化：通过切片消融排除误判，用确定性守卫将拒答率从 62% 提升至 87% 且正确率反增 +10 题，排查 HF_HUB_OFFLINE=1 缺失导致重排静默退回 CPU INT8 丢失 56 题命中的根因，并解释为何保留真实 62% 单链命中率不去人为刷分。"
ref: rag-eval-abstention-and-reranker-fallback-trap
lang: zh-Hans
title: "问答机器人拒答率从 62% 升至 87%：一次切片消融与重排隐性降级排错"
tags: [RAG, Eval, WeChat Bot, Reranker, Guardrails]
image: /assets/og/rag-eval-abstention-and-reranker-fallback-trap-zh.png
---

知识库全量刷新后评测分数突然掉了几个点，最容易做出的反应就是去调切块粒度或改提示词。这周在维护校园问答机器人（`wechat-bot`）时，1208 题旧题库的检索命中@5 从 908 掉到了 885。幸好先跑了一轮控制变量的消融实验，才保住了原本表现更好的切片逻辑，顺带修掉了一个隐蔽的摘句误杀，把「不该答的没答」从 62% 拉到 87%，还揪出一个让重排服务静默退回 CPU 并白白丢掉 56 题命中的显存竞态 bug。

## 1. 动手改切片前，先做同一份语料的消融对照

为了区分「切块代码变了」还是「知识库原文变了」，我在同一份 12 月 15 日线上知识库（12,841 条片段）上，用完全一致的 `BAAI/bge-m3` 向量与 `bge-reranker-v2-m3` 重排模型，对 1081 道有答案题做了三组纯检索对比：

- **现行 `split_guide`（S0，12,841 块）**：`885/1081`（81.9%），其中官网指南 `hub_guide` 为 `577/751`；
- **旧版 `split_text`（S1，12,092 块）**：`882/1081`（81.6%），`hub_guide` 为 `573/751`；
- **合并大块 `v2_split_guide`（S2，10,229 块）**：`875/1081`（80.9%），`hub_guide` 为 `568/751`。

结论很清楚：现行按标题聚合的小块策略 `split_guide` 反而比旧版切块更稳，强行合大则会再掉 10 题。相比 12 月 7 日旧库（`908/1081`）的差距，几乎全来自 12 月 13 日 Monash Hub 全部 2,893 篇官网指南重跑了一轮中文翻译（中文总字符从 479 万压缩到 451 万，用词口径变化），而老题库还在按 12 月 6 日的旧译文对齐，加上手写问答也从 115 条精简到了 105 条。

不过排查顺带抓出了 `wxbot/rag.py` 的一个真实 bug：`_list_block()` 原本只要遇到「片段末尾带冒号列表且正文超过 400 字（`CHUNK_CHARS - 100`）」就会当成被截断的残句删掉，但 `split_guide` 允许把不超过 700 字的完整列表留在同一块里，全库有 481 个完整列表块处于误杀区。在 PR #146 中为 `Retriever` 补充同文档下一片段 `Hit.next_text` 并改用 `_list_continues()` 判断列表是否真的跨块延续后，日志里的 `list item:` 拦截次数直接下降了 43%（从 `r8-main-20261215` 的 46 次降到 `r9-20261215` 的 26 次）。

接着在本地 20 GB 显存的 RTX 4000 Ada 工作站上，基于 12 月 15 日最新知识库重新生成 1177 题评测集 `questions-big-20261215.jsonl`（53 道手写题加 1124 道生成题，共 1047 道可答、130 道无答案），由 `gemma4:26b` 作答和裁判打分，得到新基线 `r9-20261215`：检索命中@5 **80%（836/1047）**、回答正确 **83%（864/1047）**，但「不该答的没答」只有 **62%（81/130）**，意味着将近四成不该回答的问题被机器人硬答了出来。

## 2. 用确定性守卫把拒答率从 62% 提至 87%

把 `r9` 里答错的 49 道拒答题逐条拆开后，主要集中在四类边界场景：代签课或代发邮件、纯问其他马来西亚高校（例如诺丁汉或泰莱，未提转学去莫纳什）、查个人实时状态（「帮我查学号 / 宿舍申请批了吗 / 上次考试分数」），以及教师风评八卦（「下学期 ACC1001 谁教，好说话吗」）。这类问题靠调高重排阈值去压很容易误杀正常问题，更适合在进入兜底检索前做确定性守卫。

在 PR #147（`feat/abstain-guards-and-rag-routing`）里我做了三处收敛，并在全部 1047 道有答案题上确认零误杀：

1. **前置超范围拦截（`triage.py`、`brain.py`）**：扩充 `_CHEAT` 拦截代签打卡（保留 `_CHEAT_POLICY` 放行「找人代写算不算学术不端」等政策咨询）；在 `Brain.answer()` 兜底前新增 `out_of_scope()` 识别 `other_uni`、`proxy`、`personal` 与 `staff_gossip`，同时放行跨校转学问题。
2. **放宽 Hub 卡片跳过规则（`BEYOND_OVERVIEW`、`BEYOND_KEY_DATES`）**：补充退换课、成绩、实习时长、谁教、说明会等细化触发词，避免具体问题被概览卡片提前截胡，直接放行给 RAG（净收益 9 题转正、仅 1 题回退）。
3. **补充系统提示词禁区（`wxbot/rag.py`）**：在 `SYSTEM` 与 `SYSTEM_IDS` 中写明个人实时进度、纯外校信息、代做请求与未公布未来变动一律输出「这个我不确定」。

## 3. 重排隐性降级排错：少一行离线变量丢掉 56 题命中

第一次跑 `r10-abstain-opt` 时，我曾试探性把 `WXBOT_RERANK_MIN` 从 `0.02` 调到 `0.05`。结果拒答率立刻冲到 88%（115/130），但检索命中@5 却莫名从 80% 跌到 74%（772/1047），裁判正确率也从 83% 掉到 79%（824/1047）。

拆开回归样本发现两个原因同时发生：第一，阈值提到 `0.05` 误杀了 11 道低分但正确的有答案题（例如「家长能直接看到孩子的成绩吗」在量化重排下得分为 `0.020`），果断回调到 `0.02`；第二，更大的掉分源藏在本地工作站通过反向隧道共享给线上 VPS 的重排服务里。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/rag-eval-abstention-and-reranker-fallback-trap/reranker-vram-trap-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/rag-eval-abstention-and-reranker-fallback-trap/reranker-vram-trap-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="GPU 显存竞争与静默回退排错链路图：未设置 HF_HUB_OFFLINE=1 时，CrossEncoder 冷启动遭遇 HuggingFace 5 次 429 重试（约 25 秒），Ollama 抢先占用 18.22 GiB 显存导致重排加载 OOM 并退回 256 token 的 CPU onnx-int8 引擎，净丢 56 题检索命中；加上 HF_HUB_OFFLINE=1 后 1 秒离线加载 512 token CUDA FP16，恢复 80% 检索与 87% 拒答率">
    </picture>
  </div>
  <figcaption>缺少 <code>HF_HUB_OFFLINE=1</code> 如何把一次正常的冷启动变成显存竞态与 CPU INT8 隐性降级，以及加回离线标记后的恢复链路。</figcaption>
</figure>

由于重排服务的 systemd 配置没有设置 `HF_HUB_OFFLINE=1`，`CrossEncoder` 冷启动后台加载 CUDA FP16 时先联网查询 HuggingFace 仓库元数据，连续撞上 5 次 HTTP 429 限流重试（耗时约 25 秒）。就在这 25 秒空档里，Ollama 先一步把 `gemma4:26b` 装进显存（占走 18.22 GiB，GPU 只剩 309 MiB，远低于设定的 2800 MiB 安全阈值），重排服务随即 CUDA OOM 并静默退回只能看 256 token 的 CPU `onnx-int8` 模式，后续一次预热尝试甚至直接卡死在互斥锁 `_lock` 内。

用丢失的 86 题跑对照组探针立刻看清差距：即使把阈值回调到 `0.02` 且不超时，CPU `onnx-int8` 也只能找回 9 题（净损失 56 题检索命中）；换成 512 token 的 CUDA FP16，当场找回 70/86 题。

为避免重跑打断正在通过 `:11436` 反向隧道支撑线上 VPS 的服务，我先在隔离的本机回环端口临时拉起离线 CUDA FP16 实例（`HF_HUB_OFFLINE=1`，先于大模型预热锁住显存），重新跑完 1177 题 `r10-abstain-opt`：

- **不该答的没答（130 题）**：**87%（113/130，95% 区间 80% 至 92%）**，相比 `r9`（62%，区间 54% 至 70%）净提升 **+25 个百分点（+32 题）**，95% 置信区间完全不重叠；
- **回答正确（1047 题）**：**83%（874/1047，95% 区间 81% 至 86%）**，净增 **+10 题**（23 题变对、13 题回退，`out_of_scope` 误杀为 0）；
- **检索命中@5**：恢复到 **80%（835/1047）**，全程 0 次重排失败或超时；
- **响应延迟**：P50 1.6s / P95 3.0s，超过 4 秒预算的只有 4/1177 题。

PR #147 合入并自动部署到线上 VPS 后，我也已为共享重排服务的 systemd unit 补上 `Environment=HF_HUB_OFFLINE=1` 并完成重启验证，现在无论是本地工作站还是线上反向隧道均已恢复 1 秒离线加载 CUDA FP16（`torch-fp16`）。

## 4. 为什么「回答带正确链接」停在 62%，却不建议去刷高它

指标表里有一列很容易让人犹豫：`r10-abstain-opt` 的 `link_in_reply`（回答带正确链接）是 **62%（654/1047）**，比 80% 的检索命中@5 和 83% 的回答正确率低了一截。于是我把 393 道 `link_in_reply=False` 的题全部拆了一遍。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/rag-eval-abstention-and-reranker-fallback-trap/eval-comparison-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/rag-eval-abstention-and-reranker-fallback-trap/eval-comparison-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="1177 题三轮对比与 393 题未匹配参考链接拆解图：左图对比 r9 基线、降级版 r10 CPU INT8 与最终 CUDA FP16 版的拒答率（62% 升至 87%）、裁判正确率（83%，874/1047）及检索命中@5（80%）；右图拆解 393 道未命中单链回复，显示其中至少 244 题已被判正确且实际附带更贴合马来西亚校区的官网链接">
    </picture>
  </div>
  <figcaption>左：1177 题三轮评测核心指标对照；右：393 道未计入“带对链接”的回答中，至少 244 题语义已答对，只是附了等价或更精准的马莫官网链接。</figcaption>
</figure>

统计结果显示，在这 393 题里至少有 **244 题已经拿到了裁判满分**（包括 178 题常规 `rag` 命中、46 题删减边缘句后仍答对、15 题人工问答与 5 题 Hub 卡片）。它们没被记进 62%，纯粹是因为评测脚本只拿答案里的 URL 去和出题时记录的那 1 条源页面做严格字符串比对，而机器人在实际作答时往往优先选中了更贴合马来西亚校区的官网专页或直达表单：

- **`g0002`（国际生续签出勤率要求）**：题库是从公众号文章生成的，机器人引用了马莫官网 `student-pass2` 专页与 Monash Hub 中文全文；
- **`q32` 与 `g0254`（开成绩单与休学时间）**：题库记录的是澳洲总站 URL，机器人直接给了马莫 SORS 在线表单链接和马莫休学专页；
- **`q43`（学费交晚成绩会不会被扣住）**：题库指向宽泛的成绩说明页，机器人精准附上了马莫欠费冻结（`encumbrance`）专页。

专门为了数字好看去手工把等价 URL 填进测试题，既不会改善任何一位同学在微信里收到的答案，反而让评测失去客观参照价值。把单链严格命中 62% 和语义正确率 83% 的统计差异坦诚写清楚，比直接刷高图表分数更有意义。
