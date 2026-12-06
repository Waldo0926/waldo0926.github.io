---
layout: post
date: 2026-12-06 09:30:00 +0800
project: Data & ML
description: "用 63 行 Python csv.reader 边界配合 Unix 管道和 base R 流式分析 147 万条压缩推文，记录 CSV 逗号截断、日期假边界和 pipefail 边界问题"
ref: million-row-tweets-streaming-pipeline
lang: zh-Hans
source_repo: million-row-tweet-analysis-bash-r
source_checked: 2026-12-06
title: "用 Bash、Python csv.reader 和 base R 流式处理 147 万条压缩推文"
tags: [Bash, Python, R, Data Engineering, CSV]
image: /assets/og/million-row-tweets-streaming-pipeline-zh.png
---

把 FIT1043 的推文分析作业重构成 [million-row-tweet-analysis-bash-r](https://github.com/Waldo0926/million-row-tweet-analysis-bash-r) 时，我想处理一份 1,471,793 条记录（626,684 个独立用户）的 Sentiment140 格式 `.csv.gz` 文件，既不整包解压占磁盘，也不把整张表塞进 pandas 内存。

Unix 管道很适合流式处理，但直接套用简单命令在真实 CSV 上很容易悄悄算出错误结果。

## 为什么 `awk -F','` 会把推文截断

课堂里最快的写法是 `awk -F',' '{print $6}'`。Sentiment140 是无表头的 6 列 CSV（情感标签、ID、时间戳、查询标志、用户名、正文），但推文正文里经常自带逗号，比如 `"coffee is bad, work is worse"`。按裸逗号切列，第一个逗号后面的文本会直接丢失。

为了保住 Unix 管道的流式结构，我在解析边界插了一个 63 行的 `scripts/stream_csv.py`。它直接用 `gzip.open(..., "rt", encoding="latin-1", newline="", errors="replace")` 读取压缩包，通过标准库 `csv.reader` 逐行解析，把正文里的换行符替换成空格，再只输出需要的列：

```bash
python3 scripts/stream_csv.py data.csv.gz --field text --sentiment 0 \
  | grep -iwF -- "coffee" \
  | wc -l
```

这样内存占用基本恒定，后面的统计继续交给 `grep`、`tr`、`LC_ALL=C sort`、`uniq -c` 和 `wc -l`。在 147 万条参考数据上，全词匹配结果为：`coffee` 在负面推文出现 `2,311` 次、正面 `3,662` 次；`work` 在负面出现 `40,102` 次、正面 `17,288` 次。

## 为什么看 `tail` 会误判结束日期

直接看文件首尾两行和全量扫描的结果对不上：

| 检查项 | 时间戳 |
| --- | --- |
| 首条记录（`head`） | `Mon Apr 06 22:19:49 PDT 2009` |
| 末条记录（`tail`） | `Tue Jun 16 08:40:50 PDT 2009` |
| 全局最早时间 | `2009-04-06 22:19:49` |
| 全局最晚时间 | `2009-06-25 10:28:31` |

这份归档并没有按时间全局排序。只看首尾会漏掉 6 月底整整 9 天的数据。`scripts/date_range.py` 会流式扫完所有行，先去掉平台相关的 `PDT` 时区缩写再用 `datetime.strptime` 解析，算出真实的起止时间。

## base R 解析时间戳的两个坑

统计国家提及趋势时，`scripts/extract_mentions.py` 抽取正文包含全词 `Australia` 且排除 `@...australia...` 账号名的记录，在参考数据里找到 `1,286` 条，峰值出现在 `2009-06-06`（`97` 条）。之后 `r/daily_activity.R` 只用 base R 按天聚合出图，不装第三方包。

跨机器跑 R 解析 `Mon Apr 06 22:19:49 PDT 2009` 时有两个常见问题：

- 不同系统对 `PDT` 这类时区缩写的支持不一致，脚本先用 `sub(' [A-Z]{3,4} ', ' ', ts_clean)` 去掉 3 到 4 位大写缩写，再统一按 UTC 解析。
- 非英文系统的 `LC_TIME` 认不出英文星期和月份（`Mon`、`Apr`）。脚本先记录原 locale，临时切到 `"C"` 并用 `on.exit()` 恢复，同时为个位日期留了 `%d` 到 `%e` 的回退格式。

## 复查脚本时发现的三个边界问题

重新逐行检查开了 `set -euo pipefail` 的脚本时，看到还有三个值得后续修掉的边界坑：

- **`grep` 零匹配返回退出码 1**：`scripts/keyword_sentiment.sh` 里的 `stream_csv.py | grep -iwF -- "$KEYWORD" | wc -l` 在关键词一次都没出现时，`grep` 会以状态码 `1` 退出，导致 `set -euo pipefail` 直接中止脚本而不是输出 `0`。改成 `{ grep -iwF -- "$KEYWORD" || true; }` 就能安全处理冷门词。
- **`sort | head` 触发 `SIGPIPE`**：`scripts/top_words.sh` 末尾是 `sort -nr | head -n "$TOP_N"`。小测试集里输出能一次塞进管道缓冲区，但大流量下 `head` 提前关闭管道会给 `sort` 发 `SIGPIPE`（退出码 `141`），在 `pipefail` 下整条命令会被判失败。
- **整条过滤用户名偏粗**：`scripts/extract_mentions.py` 只要在正文中搜到 `@...australia...` 就会跳过整条推文。如果某条推文同时 `@australia123` 又在正文提到了 `Australia`，会被一并丢掉。先剥离 `@[A-Za-z0-9_]+` 再做全词匹配会更准确。

所有脚本、参考结果以及包含带逗号推文和 `@australia123` 的 `unittest` 用例都在 [million-row-tweet-analysis-bash-r](https://github.com/Waldo0926/million-row-tweet-analysis-bash-r)。
