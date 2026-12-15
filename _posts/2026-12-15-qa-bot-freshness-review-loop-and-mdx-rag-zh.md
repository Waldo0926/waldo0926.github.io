---
layout: post
date: 2026-12-15 00:45:00 +0800
project: Q&A bot
description: "复盘校园问答机器人防过期改造：修复明细表误报覆盖、消除译文重跑噪声并接入单入口人工审核，发布 quotegate 0.2.0 回流生产，以及用同一套 Starlight MDX 文档直接驱动微信 RAG。"
ref: qa-bot-freshness-review-loop-and-mdx-rag
lang: zh-Hans
title: "问答机器人如何保鲜不误杀：审核闭环、PyPI 包回流与 MDX 直连 RAG"
tags: [RAG, WeChat Bot, SQLite, PyPI, Starlight]
image: /assets/og/qa-bot-freshness-review-loop-and-mdx-rag-zh.png
---

校园问答库里的手工答案很容易悄悄过期。生活费参考价涨了、学生签证页面换了新链接，或者课程代码调整了，光靠印象去翻很容易漏。最直观的思路是让程序每天自动比对官网，有出入就顺手改掉，或者在群里推更新提醒。

但实际跑起来之后，这周连续踩了两个典型的工程坑：一个是明细表里的单项费用把总费用判成「已过期」，甚至拿一段带竖线的残缺表格行直接去替换完整回答；另一个是中文译文润色被当成官网政策大改，一次刷出 6 页重点和 56 篇一般更新，提示还在加粗星号处截断。这篇文章记录怎么把校验、改稿、审核闭环和公共工具文档检索一次性理顺。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/qa-bot-freshness-review-loop-and-mdx-rag/freshness-loop-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/qa-bot-freshness-review-loop-and-mdx-rag/freshness-loop-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="问答库保鲜审核闭环与文档单源入库流程图：主线 A 为英文原文 SHA-256 去噪、同页数值合并、gemma4:26b 起草进 P 编号队列人工审核；主线 B 为 monash-tools-docs 27 篇公开中文 MDX 经 clean_mdx 同步成 160 个片段，最后共同经 quotegate 0.2.0 原句核验输出">
    </picture>
  </div>
  <figcaption>官网英文变更审核队列、Starlight MDX 单源文档同步与 <code>quotegate 0.2.0</code> 原句核验的整体数据流。</figcaption>
</figure>

## 1. 为什么明细表会把官网核对和自动改写带偏

机器人内置的 `wxbot/crosscheck.py` 会把手工问答里的金额、时长、百分比和年份，拿去和同一官网链接抓下来的片段对照。大多数纯文字政策都能正常工作，但遇到《新生学生签证费用》这类页面就翻车了。

手工问答里写的是官网列出的总体估算费用（约 RM 2,515），而检索命中出的同一页面片段里恰巧有一行费用明细表 `Student pass fee | RM60`。核对函数原先只看命中那一段里的数字集合，见不到同页其他片段里的总额，立刻报出「与官网 RM60 冲突」；更危险的是 `queue_proposals()` 随后直接把这行带竖线 `|` 的残缺表格当成建议新答案塞进了待确认队列。

解决这个问题只靠调提示词没用，需要在代码里加两条硬约束：

1. **同页多片段合并后再判过期**：处理非年份类数值事实（金额、比例、时长）时，`check_qa()` 会把同一 `url` 下所有已检索片段提取到的数值集合先合并再比对，只要整页里依然找得到这个总额，就不算过期。
2. **禁止把表格残行变成替换提案**：`queue_proposals()` 发现候选新段落里带有 Markdown 表格分隔符 `|` 时，不再生成自动替换的 `update_qa` 提案，但依然保留 22:00 汇总里的人工提醒；同时优先保留原有 `url`（`row["url"] or f.url`），并从当晚的过期列表里剔除已转为优化建议的条目，避免同一件事在一条消息里重复报两次。

## 2. 把无意义译文噪声收敛成一条单入口人工闭环

另一路定时跑在 GPU 工作站上的官网变更监控 `content_diff_watch.py` 也暴露了四个串联在一起的问题：

- **哈希对象选错导致大面积误报**：脚本原本比对的是导出后的中文 Markdown 快照。只要站点重跑过一次翻译或者统改了「文科与社会科学」这类译名，即使英文原文一字未动，第二天照样刷出几十页更新。把比对源切换回上游英文原文哈希后，无实质改动立刻静音。
- **窗口和输出上限太小造成腰斩**：先前每页只截取前 500 字送给本地模型，且 `max_tokens` 卡死在 `500`，页面后半段的学费表改动看不见，5 页还没总结完就断在 Markdown 星号里。扩宽正文窗口、把输出上限抬高到足额区间并清洗 Markdown 语法后，微信纯文本阅读干净很多。
- **只报错不联动问答库**：就算知道哪几页真变了，以前还得人工登录数据库反查哪些手工问答引用了这几条链接。

改动思路是不让后台脚本擅自写库，而是全部汇总进微信同一个人工审核入口。检测到英文正文真的变动时，脚本按链接检索同步下来的 `kb.sqlite` 中所有 `source='owner'` 问答；如果没命中任何手工问答，提醒里明确标出「官网与 Hub 检索已自动更新，未波及手工问答」；一旦命中，则由本地 `gemma4:26b` 严格对照英文 diff 在保留原格式和链接的前提下起草修订版，再调用新建的 CLI 入口 `python -m wxbot propose-update --json-stdin --mark-shown` 写入待审队列，受字节上限与重复守卫保护，同时防止 22:00 汇总重复推送。

早上收到微信提醒时，每条变更都会附带分配好的提案编号（例如 `P1`）。回复 `建议 P1` 能直接展开未截断的完整修订稿，确认无误后回复 `采纳 P1` 即刻生效。此外，平时直接在微信里教或改过问答后容易跟仓库里的 `qa/*.json` 越漂越远，于是在 `wxbot/brain.py` 新增 `Brain.qa_drift_summary()` 并接入周一 09:00 `本周小结`，每周自动提醒线上有哪些改动还没导回 GitHub。

## 3. 发布 `quotegate 0.2.0` 并回流生产消除双份维护

更早之前，我把问答机器人里「大模型只许逐字摘原句，程序再做整句扩展和上下文拦截」的核心逻辑拆成了零依赖开源包 [quotegate](https://github.com/Waldo0926/quotegate)。不过这段时间 `wechat-bot` 陆续修了一批边界问题（比如放行 `其他`/`其余`/`其中`、允许中文分号正常收尾、忽略网址查询串里的 `?`、把 `FIT2004` 这类课号和 `RM2000` 金额排除出过时年份检查），虽然代码同步进了 `quotegate` 主分支并把版本号升到了 `0.2.0`，但始终没打 tag 推上 PyPI，`wechat-bot` 自己也还在用内部拷贝。

这次先打上 `v0.2.0` 标签走 GitHub Actions Trusted Publishing 发布到 PyPI（中途遇到一次 Sigstore Rekor 透明日志 502 瞬时失败，重跑后发布成功），随后在 `wechat-bot` 的 `requirements.txt` 正式引入 `quotegate>=0.2.0`，把 `wxbot/rag.py` 里的引用行解析（`_parse()`）和整句定位（`sentence()`）直接委托给 `quotegate.parse()` 与 `quotegate.sentence()`。表格表头配对、冒号列表与停用系统拦截等业务规则继续留在 `_why_not()` 里，全库 1,026 项单测全部一次通过。

## 4. 一套 Starlight MDX 文档直接喂给微信 RAG

最后一个痛点是免费开源工具的使用和排错答疑。平时自己维护着 `monash-study-kit`、签到助手 Chrome 扩展、`ed-web` 和 Monash Hub，在文档站 `monash-tools-docs` 上也已经写了二十多篇图文并茂的中英双语文档（包含一键安装脚本、ChatGPT 与 Codex 接法和 `monash doctor` 排错指南），但在微信里问机器人这些工具怎么装、报错怎么办时，知识库里此前一条相关内容都没有。

为了不再维护第二套文档，我在 `wxbot/chunks.py` 新增了第 5 类分块来源 `tools_docs`，让 `wechat-bot-mamo.service` 每 6 小时从同机同步的中文 `.md`/`.mdx` 目录拉取一次并增量建库，同时内置了一层 `clean_mdx()` 清洗器来适配微信纯文本摘录：

- 解析 frontmatter 里的 `title` 与 `description`，保留工具的一句话核心概括；
- 把 `<TabItem label="macOS">` 转成 `macOS：` 分段标题，保留 `<LinkCard>` 外链网址，脱掉其余 JSX 组件与代码块围栏而不破坏单行安装命令；
- 把 Markdown 表格还原成 ` | ` 行格式（把单元格内的 `<br />` 转为中文分号），让 `rag.py` 既有的表头配对逻辑直接复用；
- 显式跳过 `private-tools.md` 以及下划线开头或路径含 `private` 的目录，保证私有工具信息绝对不会混进公开机器人索引。

实测这套解析逻辑把 27 篇公开中文文档切成了 160 个可直接逐字引用的干净片段；再配合 `qa/tools-topics.json` 里 7 条零 LLM 消耗的高频工具卡片，以及在高频 Moodle 和出勤签到问答末尾顺手加上一行工具指引，以后只需要维护好文档站本身，微信机器人会在下一个同步周期内自动学会所有新用法与排错步骤。
