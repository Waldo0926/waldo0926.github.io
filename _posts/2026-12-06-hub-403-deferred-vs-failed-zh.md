---
layout: post
date: 2026-12-06 13:00:00 +0800
project: Monash Hub
description: "一次 403 在抓到第 85 个页面后把剩下 1,380 个未请求页面标成失败，导致全站马来西亚学费显示未核实。记录推迟与失败状态分离、优先队列、主机冷却和每轮 300 页轮换预算的改法"
ref: hub-403-deferred-vs-failed
lang: zh-Hans
source_repo: monash-hub
source_checked: 2026-12-06
title: "一次 403 清空学费核实标记后，把推迟抓取和抓取失败拆开"
tags: [Python, Crawling, PostgreSQL, Operations]
image: /assets/og/hub-403-deferred-vs-failed-zh.png
---

2026-12-05 打开 Monash Hub 的 `/fees` 页面时，58 条马来西亚学费记录全都变成了 `未核实`，前一周明明还是正常的。

查日志追溯到了 2026-12-02 那轮采集：1,466 个到期页面刚抓到第 85 个（毕业 FAQ），`www.monash.edu.my` 就返回了 HTTP 403，连真实浏览器打开也被拒。`/ugfees` 和 `/pgfees` 排在后面根本没发过请求，但爬虫把主机暂停后剩下的 1,380 个页面全记成了 `refresh_failed`，整张学费表的已发布标记就一起掉了。

## 暂停主机只修了一半（#298）

前一周的 #298 其实已经放慢了抓取频率：`monash-hub-refresh-official.timer` 和 `monash-hub-harvest.timer` 都改成了每周三跑一次，默认抓取间隔拉到 10 秒，动态和管理类页面周期设为 7 天，采集投递阈值 240 小时，中继脚本即使失败也会强制冷却 6 天。遇到最终 403 或耗尽重试的 429 时，爬虫会在本轮停止继续向该主机发请求。

这样确实停住了后续请求，但状态模型漏了一环：主机暂停后跳过的页面，和真正请求报错的页面写了同一种失败状态。

## 把 `deferred` 和 `failed` 分开记（#307、#310）

线上数据先做恢复：备份 `official_pages` 表之后，把那 1,380 行回退到各自上一次成功读取的状态（学费页上次正常读取是 2026-11-23，自 11-04 以来没变），并把对应的抓取历史改成 `deferred`。接口随即恢复输出全部 58 条已发布学费。

代码层面分两步补齐。先是 #307 把状态拆开：

- 因主机暂停而跳过的页面在抓取历史里记为 `deferred`，保留上一次成功抓到的内容和核实日期。
- 未完成的任务仍会触发告警，但告警把“尝试后失败”和“推迟抓取”分开报，值班时一眼能分清是页面坏了还是被延后了。
- 续跑采集时会自动重试标记为 `deferred` 的页面。

接着 #310 在 `crawler/official/seeds.py` 里加上 `read_order`，强制所有采集和刷新任务先抓学费页和关键日期页（`FIRST_SLUGS`），再抓动态层，最后抓其余页面。由于采集机没装数据库依赖，优先列表直接写在代码里，用单元测试核对它和 `tuition.SOURCES`、`key_dates` 保持一致。学费自上次成功读取起 30 天内都算有效，排到队首后，哪怕后面某个页面再撞上 403，核心表格也已经刷新完了。

## 给马来西亚站点加每轮 300 页的轮换预算（#312、#313）

即便拆了状态、排了优先级，一轮向 `www.monash.edu.my` 连续要 1,466 个页面本身就容易触发 403。

#312 在 `crawler/official/due.py` 里加入了 `HOST_LIMITS`，`official-due` 生成队列时把 `www.monash.edu.my` 限制在每轮最多 300 页，按顺序填入：

1. `FIRST_SLUGS`（学费页和关键日期页）。
2. 动态层和中等变化层（该主机上约 220 页，每周都能全部刷一遍）。
3. 稳定层政策和说明页（1,323 页），从未抓过的优先，其次按上次成功读取时间从早到晚排。

这样稳定页大约每 4 个月轮完一圈，不再每两周扫一遍，而页面功能依赖的数据每周都会更新。`www.monash.edu` 一直能顺利跑完，不设上限。需要临时放开时可以用 `deployment/crawl.sh official-due HOST --limit N`（`--limit 0` 表示不限），中继端只负责按服务端返回的清单抓，不需要改代码。

最后 #313 从 `crawler/official/seeds_coverage.py` 里清掉了 34 个已经 404 或重定向的旧页面（旧游学页、柬埔寨资格页、Caulfield 项目费用、双学位注册、追授学位和四个旧毕业子页），省下每轮 300 页的名额；同时补了 `malaysia-maybank-account` FAQ，免得问 Maybank 开户材料时再误匹配到特殊考虑（Special Consideration）的回答。
