---
layout: post
date: 2026-12-13 21:40:00 +0800
project: Web & Showcase
description: "一次覆盖 44 个 GitHub 仓库与本地工作区的全量体检复盘：公开 Demo 与私有数据的脱敏隔离、MIT / All Rights Reserved / NOTICE 许可边界、轻量静态检查 CI 与跨编译器兼容。"
ref: 44-repo-audit-licenses-and-boundaries
lang: zh-Hans
source_repo: waldo0926.github.io
source_checked: 2026-12-13
title: "44 个仓库全量体检：许可协议边界、脱敏同步与静态检查 CI"
tags: [Architecture, Privacy, CI, C++, Refactoring]
image: /assets/og/44-repo-audit-licenses-and-boundaries-zh.png
---

项目攒过几个学期之后，课程重构仓、工具包、线上服务和基础设施模板会散落成几十个仓库，单个项目都能跑通，整体却很容易出现几种积累问题：老仓库缺 `LICENSE` 或说明占位符没改、公开演示仓落后于私有主仓、本地目录留下嵌套文件夹和过期 worktree。

这次把名下 44 个 GitHub 仓库和本地目录集中梳理了一遍，顺手把公开私有边界、协议分工、轻量静态检查 CI 和跨编译器兼容性一起补齐了。

## 公开演示与私有业务先划清边界

在同步任何代码之前，先按仓库属性核对脱敏与可见性边界：

- **纯合成 Demo 与私有主仓分离**：[`monash-abroad-tracker-demo`](https://github.com/Waldo0926/monash-abroad-tracker-demo) 在 [PR #5](https://github.com/Waldo0926/monash-abroad-tracker-demo/pull/5) 中从私有仓同步了 12 月的前端交互改进（双行变化卡片、长条件点击展开、统计格下方变化明细、手机端前后对比，以及跨 `signin.html` 保留 `/#changes` 锚点）。提交前逐项核验了 162 条演示数据，确保 100% 保持合成院校，零真实数据泄露。
- **内部仓补齐入口说明**：私有仓 `Lama-Company-System` 原本已有后端 48 项 pytest 和前端 Vite 构建 CI，但根目录缺少说明文件，通过 [PR #10](https://github.com/Waldo0926/Lama-Company-System/pull/10) 补上内部根目录 `README.md`，不向公开仓混合任何公司业务细节。
- **下线多余的旧镜像仓**：确认毕业设计仓库已在 `jsonrar/fyp-secure-file-platform` 与 `Waldo0926/SecureView` 公开对齐后，标记删除历史红灯的私有镜像 `secureview-team-mirror`。

## 不是所有仓库都要直接加 MIT

批量整理仓库时最容易踩的坑，是给所有没带 `LICENSE` 的仓库一律塞一份 `MIT`。逐个翻看既有 README 与 `NOTICE.md` 后，这次严格区分了三种授权边界：

| 仓库类型 | 采用声明 | 原因 |
| :--- | :--- | :--- |
| 课程重构与公开小工具（`n-queens`、`c-cpp`、`wifi-survey`、`ed-web`、`abroad-demo`） | `MIT` | 定位就是可复现的公开作品集与社区工具，补齐 `LICENSE` 文件和 README 章节 |
| [`monash-attendance-reminder`](https://github.com/Waldo0926/monash-attendance-reminder) | `All Rights Reserved` | 源码公开方便审查安全性（扩展 178 项测试通过），但明确保留版权，防止他人删去人工确认步骤后重新分发 |
| `edge-fleet-ops-automation` 与 `homelab-network-automation` | `NOTICE.md`（未授予开源许可） | 原有 `NOTICE.md` 已明确禁止未授权衍生，保留原声明不变，只复核 9 项和 5 项 pytest 均通过 |

按仓分类处理之后，不会因为追求“规范格式”而把原本刻意设置的版权和合规护栏冲掉。

## 给没有运行时引擎的课程仓配轻量静态检查 CI

像 SQL 实验这样的仓库，如果只是为了校验脚本规范就在 GitHub Actions 里拉一个完整的 SQL Server 容器未免太重，但完全没有检查又很容易留下脚本漏引或方言混用。

在 [`database-systems-sql-labs`](https://github.com/Waldo0926/database-systems-sql-labs)（[PR #2](https://github.com/Waldo0926/database-systems-sql-labs/pull/2)）中，仓库使用 T-SQL 并通过 `run_all.sql` 中的 `:r` 语句串联 `sql/` 和 `tests/`。我们用 51 行 Python 脚本 `scripts/check_sql.py` 配合 `.github/workflows/check.yml` 守住两条最容易出错的不变量：

1. `sql/*.sql` 与 `tests/*.sql` 中的每个脚本都存在于磁盘且被 `run_all.sql` 引用，不允许出现孤立脚本。
2. 剔除注释后的 SQL 正文里不出现 `SHOW CREATE DATABASE`、`FOR EACH ROW` 等非 T-SQL 写法。

同一轮体检还修复了 `n-queens-algorithm-visualizer`（[PR #2](https://github.com/Waldo0926/n-queens-algorithm-visualizer/pull/2)）里的占位符克隆地址 `<your-repository-url>`，补齐 `wifi-site-survey-analysis`（[PR #1](https://github.com/Waldo0926/wifi-site-survey-analysis/pull/1)）中文文档顶部的语言切换器，并清理了文档里的破折号和连接号混用。

## 解决 Linux GCC 与 Apple Clang 的可移植差异

`c-cpp-programming-foundations` 在 GitHub Actions 的 Linux GCC CI 上一直是绿灯，但在 macOS 本地用 Apple `clang++ -std=c++17` 全量编译时暴露出了历史 GNU 扩展依赖：

- `ccf-csp/2021/202104-2.cpp` 与 `202109-2.cpp` 引入了非标准头文件 `<bits/stdc++.h>`，在 Apple Clang 下直接报错。
- `ccf-csp/2019/201912-2.cpp` 使用了 `int bin[n + 1][2] = {0};` 变长数组初始化扩展，在 Clang C++17 下无法编译；另有 4 道旧题触发了 `-Wvla-cxx-extension` 警告。

在 [PR #3](https://github.com/Waldo0926/c-cpp-programming-foundations/pull/3) 中，我们按标准头文件 `<algorithm>`、`<cstdio>`、`<cstring>` 替换了 `<bits/stdc++.h>`，并将变长数组统一替换为 `std::vector` 与 `std::array`，在完全保留原算法逻辑的前提下，同时通过了本地 Apple Clang `-Wall -Wextra` 编译与 Linux CMake CI。

## 本地重复目录与过期 worktree 清理

代码全部通过 PR 归档后，最后一步是收口本地磁盘上的历史副产物：双层嵌套的 `monash-study-kit`、旧目录里的 `monash-abroad-tracker` 副本、10 月遗留的三个 `monash-hub` 已合并 worktree、散落在其他文件夹的旧仓库拷贝以及早期发布快照。逐一确认工作区干净且无未推送提交后再清理，就能在不误删 `store/` 发布压缩包等本地素材的前提下，把所有活跃项目重新归拢到同一个根目录。
