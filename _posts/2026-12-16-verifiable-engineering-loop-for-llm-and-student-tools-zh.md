---
layout: post
date: 2026-12-16 04:00:00 +0800
project: Q&A bot
description: "如何把 LLM 护栏、校园问答机器人与学生工具接入五层可验证工程闭环：属性测试与可执行状态机、Python/TypeScript 104 组 WAM 差分对照、故障注入真实抓出 wxbot/llm.py 生产崩溃、AST 变异体检与 SOURCE_DATE_EPOCH 可复现发布。"
ref: verifiable-engineering-loop-for-llm-and-student-tools
lang: zh-Hans
title: "把 LLM 护栏与学生工具做成可验证工程闭环"
tags: [Testing, Property-Based Testing, Mutation Testing, RAG, Reproducible Builds]
image: /assets/og/verifiable-engineering-loop-for-llm-and-student-tools-zh.png
---

写完功能和单测并不等于系统不容易出事。示例驱动的单元测试往往只验证作者脑海里想得到的输入：正常格式、双边约定好的接口、恰好正常的外部服务。这周我把 `quotegate`、`wechat-bot`、`monash-hub`、`monash-study-kit` 和 `monash-content-pipeline` 五个仓库串联检查了一遍，按每个项目真正的线上风险配齐五层确定性验证，结果当场抓出了一处 `wxbot/llm.py` 的真实生产容错漏洞，还量化出了两个模块在单测覆盖上的真实盲区。

## 1. 按风险而不是按模板选工具

不同的系统最怕坏的地方不一样，如果给每个仓库硬套同样的测试工具，只会多出一堆维护成本。我把五个仓库按实际失效风险拆开，搭了同一套五层工程验证闭环：

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/verifiable-engineering-loop-for-llm-and-student-tools/five-layer-verification-loop-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/verifiable-engineering-loop-for-llm-and-student-tools/five-layer-verification-loop-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="五仓库五层可验证工程闭环架构图：包含 Hypothesis 属性与状态机测试、Python 与 TypeScript 104 组 WAM 差分对照、HTTP 与 JSON-RPC 故障注入、AST 变异审计，以及 SOURCE_DATE_EPOCH 可复现打包与主从镜像巡检">
    </picture>
  </div>
  <figcaption>五个仓库对应的五层确定性防线，全部作为零运行时新增依赖的开发/CI 门禁落地。</figcaption>
</figure>

五个仓库本次合并的 PR 对照与实测结果如下：

| 仓库与 PR | 核心验证加固内容 | 实测结果 | 额外收益或真实修复 |
| --- | --- | --- | --- |
| `quotegate` (#5) | Hypothesis 属性测试 + 8 类 RAG 对抗基准 + AST 变异 + 可复现打包 | `pytest` 23 通过；对抗 9/9 拦截、合法 3/3 放行，P95 0.019 ms | 变异击杀率 79.1%（87/110），PyPI 包新增 Attestation |
| `wechat-bot` (#151) | 真盲评导入导出 + 跨家族裁判审计 + 8 组消融 + 故障注入 | `pytest` 1051 通过；`crosscheck` 变异击杀率 62.5%（20/32） | 抓出并修复 `wxbot/llm.py` 非 JSON/列表响应崩溃漏洞 |
| `monash-hub` (#352) | Python 与 TS 104 组 WAM 差分 + 课表 DAG 性质 + 爬虫故障注入 | 本地非 DB 212 通过 + 前端 130 Vitest 通过，后端 PG CI 通过 | `marks` 变异击杀率 88.9%（8/9），前端 0 新增 npm 依赖 |
| `monash-study-kit` (#85) | 可执行 `RuleBasedStateMachine` + 红队注入 + 三端可复现构建 | `pytest` 861 通过 15 跳过；三连 `uv build` 哈希一致 | `untrusted` 100%（1/1）、`service_actions` 83.3%（5/6） |
| `monash-content-pipeline` (#5) | HMAC 签名 Webhook 推送 + 主从 Schema/延迟巡检 + 故障注入 | 携带 Pillow 26/26 全过，0 跳过 | Gotenberg 超时不落盘残缺 PDF，清空 `TODO.md` |

## 2. Executable Spec 比脱离代码的 TLA+ 更实用

学生代理工具（`monash-study-kit`）最危险的操作不是多读了一段课件，而是代写确认状态机被绕过：同一次操作被重复提交、篡改参数摘要后仍然复用旧确认令牌，或者过期令牌继续放行。

我原本考虑过单独写一份静态模型校验规约，但在小型 Python CLI 里，一份放在文档目录里的静态 `.tla` 规范很容易和真实源码脱节。于是我在 [test_action_state_machine.py](https://github.com/Waldo0926/monash-study-kit/blob/main/tests/test_action_state_machine.py) 里直接用 Hypothesis 的 `RuleBasedStateMachine` 驱动真实的 `service_actions.py` 代码，用随机动作序列暴力穷举所有转移组合：

- 任意成功执行的操作，在同一令牌下最多只会触发一次；
- 未显式确认、归属主体不匹配或参数摘要变更，一律保持 Fail-Closed 拦截；
- 超过 TTL 有效期或进入终态后，所有后续重放均被状态机吸收。

这套可执行的模型检查直接跑在每一次 PR 的 CI 里，源码一改就实时失效报警，不需要人工维护两份逻辑。同仓库里还补了 `untrusted.py` 与 `context_pack.py` 的提示注入红队语料（包含大小写闭合标签、属性逃逸、双向 RTL 控制符），验证包裹边界不会被用户输入逃逸。

## 3. 104 组跨端差分与真实崩溃捕获

在前后端分离的项目里，另一类高频静默 Bug 是**算法各自实现一遍，边界悄悄分叉**。`monash-hub` 后端用 Python 算 WAM 与及格率，前端用 TypeScript 在浏览器实时交互算同一套公式。我们从历史边界里生成了 104 组确定性输入，固化为共享夹具 `marks_parity_vectors.json`，让后端 `pytest` 与前端 `vitest` 每次提交都对齐这 104 组真值（覆盖重修、不及格计权与零学分特例），而且前端没有引入任何额外的 npm 运行库。

故障注入侧，我在 `wechat-bot` 里模拟外部 LLM 接口返回 HTTP 200 但正文是损坏 JSON 或 JSON 数组（非字典对象）的极端响应。测试当场把 `wxbot/llm.py` 里 `_post_chat()` 跑崩：原本只接住了网络与 HTTP 异常，没接 `ValueError`（`JSONDecodeError` / `UnicodeDecodeError`）以及非 `dict` 类型判断。修补并封装成 `LLMError` 后，`wxbot/retrieve.py` 与 `brain.py` 在下游异常时才能干净地降级，而不是把整个请求线程炸掉。

## 4. AST 变异审计：把盲区数字摊在台面上

测完"代码跑得通"之后，还要反过来问一句：**如果有人故意把代码里的 `<` 改成 `<=`，或者把 `and` 改成 `or`，现有测试到底抓不抓得住？**

为了不引入重型构建依赖，我在核心仓库写了一个轻量级零依赖脚本 `scripts/mutation_check.py`，直接解析 Python AST 并对比较符、布尔运算和一元取反做单点变异，再统计变异被现有测试集击杀的比例：

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/verifiable-engineering-loop-for-llm-and-student-tools/mutation-and-coverage-chart-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/verifiable-engineering-loop-for-llm-and-student-tools/mutation-and-coverage-chart-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="六个核心模块 AST 变异击杀率对照图与留存原因拆解：untrusted.py 100%（1/1）、marks.py 88.9%（8/9）、service_actions.py 83.3%（5/6）、quotegate core.py 79.1%（87/110）、crosscheck.py 62.5%（20/32）、无 PostgreSQL 下 plan.py 38.5%（20/52）">
    </picture>
  </div>
  <figcaption>六个关键模块的单点 AST 变异击杀率（Killed / Total），以及两个低于 75% 模块的真实根因。</figcaption>
</figure>

把具体数据拆成表看会更直观：

| 目标模块 | 已击杀 / 总变异 | 击杀率 | 留存变异特征 |
| --- | ---: | ---: | --- |
| `monash-study-kit · untrusted.py` | 1 / 1 | 100.0% | XML 转义边界无明显盲区 |
| `monash-hub · marks.py` | 8 / 9 | 88.9% | 仅剩 1 处边界比较等价 |
| `monash-study-kit · service_actions.py` | 5 / 6 | 83.3% | 仅剩第 68 行 `now == expires_at` 精确等号边界 |
| `quotegate · core.py` | 87 / 110 | 79.1% | 多数留存位于等价空白清理分支 |
| `wechat-bot · crosscheck.py` | 20 / 32 | 62.5% | 小数格式化与复合条件短路顺序覆盖偏薄 |
| `monash-hub · plan.py`（无 DB 环境） | 20 / 52 | 38.5% | 半数逻辑依赖 PostgreSQL 查询路径，纯内存测试触达不到 |

这种不藏拙的数字反而最有用：它直接告诉我下一次补测试时，不需要去堆无意义的常规用例，应该把精力精准投向 `crosscheck.py` 的数值比较组合，以及为 `plan.py` 多跑几组带约束的规划树用例。

## 5. 发布可复现与后续 AI 盲评计划

在分发侧，`quotegate` 和 `monash-study-kit` 的 CI 与发布工作流都已统一锁定 `SOURCE_DATE_EPOCH=$(git log -1 --format=%ct)`，`scripts/check_dist.py --verify-reproducible` 在同一提交下连打三次包比对 `wheel` 与 `sdist` 的 SHA-256 哈希必须完全一致，并在 PyPI 发布启用数字溯源 Attestation、在 GitHub Release 附上 `SHA256SUMS.txt`。

最后，也是下一步真正能产生 Honours 科研价值的环节：`wechat-bot` 这次同步合入了真盲评与偏倚审计工具链（`blind-export` / `blind-import`、`eval-judge` 跨家族复评与 `judge-audit` 计算 Cohen's/Fleiss' kappa 及 Rogan-Gladen 校正，还有支持 McNemar 精确检验的 `--ablate` 八组可控消融）。跑完这一轮工程闭环之后，下一篇笔记我就会贴出真人盲评、跨模型家族裁判偏差校正和单因子消融的完整实验数据。
