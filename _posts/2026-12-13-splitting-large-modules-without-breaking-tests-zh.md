---
layout: post
date: 2026-12-13 22:55:00 +0800
project: Study Kit
description: "记录在 monash-study-kit 与 SecureView 中将 1,100 至 1,974 行大文件按传输、解析、动作与 Mixin 拆分的实践，以及如何保住测试 monkeypatch、MCP Schema 与打包 CI 契约。"
ref: splitting-large-modules-without-breaking-tests
lang: zh-Hans
source_repo: monash-study-kit
source_checked: 2026-12-13
title: "拆解近两千行大文件而不破坏 Monkeypatch 与测试契约"
tags: [Python, Refactoring, Testing, Architecture]
image: /assets/og/splitting-large-modules-without-breaking-tests-zh.png
---

功能迭代一快，几个核心 Python 文件很容易把 HTTP 传输、响应校验、业务动作、静态元数据与限流逻辑全部堆在一起。这轮项目梳理里，最明显需要瘦身的是 [monash-study-kit](https://github.com/Waldo0926/monash-study-kit) 的 `ontrack.py`（1,974 行）、`cli.py`（1,463 行）、`mcp_server.py`（1,196 行），以及 [SecureView](https://github.com/Waldo0926/SecureView) 后端的 `auth_service.py`（1,344 行）。

重构前提很明确：把职责边界拆清楚，但对外导入路径、测试里的 monkeypatch 目标、MCP 工具 Schema 以及原有行为一个都不能变。

## 一、按职责切分，同时保留原模块作为门面

这次没有推翻调用方重来，而是让原文件继续承担统一门面（facade）与兼容导出角色，把独立职责迁到子模块：

| 仓库 | 原文件 | 拆分出的新模块与行数 | 门面文件保留职责 |
| :--- | :--- | :--- | :--- |
| `monash-study-kit`（[PR #83](https://github.com/Waldo0926/monash-study-kit/pull/83)） | `ontrack.py`（1,974 行） | `ontrack_parser.py`（554）、`ontrack_http.py`（368）、`ontrack_actions.py`（370） | `ontrack.py`（796 行）：保留 `OnTrackClient`、认证续期与全量再导出 |
| `monash-study-kit`（[PR #83](https://github.com/Waldo0926/monash-study-kit/pull/83)） | `cli.py`（1,463 行） | `cli_manage.py`（165）、`cli_moodle.py`（218） | `cli.py`（1,139 行）：参数解析、主入口与导出兼容 |
| `monash-study-kit`（[PR #83](https://github.com/Waldo0926/monash-study-kit/pull/83)） | `mcp_server.py`（1,196 行） | `mcp_catalog.py`（179） | `mcp_server.py`（1,035 行）：工具实现与 JSON-RPC 主循环 |
| `SecureView`（[PR #258](https://github.com/jsonrar/fyp-secure-file-platform/pull/258)） | `auth_service.py`（1,344 行） | `auth_throttle.py`（317）、`auth_sessions.py`（188） | `auth_service.py`（870 行）：通过 Mixin 继承组合，保持 `AuthService` 不变 |

与此同时，`monash-study-kit` 的中英文 README 也从 60 KB 以上精简为各 102 行的入口页，详细命令参考全部收敛到 `docs.secureview.tech/zh-cn/study-kit/`。

## 二、最容易踩的坑：`from module import X` 会绕开 Monkeypatch

刚拆出 `cli_moodle.py` 时，全套 852 条 pytest 里有 851 条通过，唯独 `test_cli_submission_detail_and_materials_policy` 失败。原因是测试写的是 `monkeypatch.setattr(cli, 'MoodleClient', ...)`，而拆出去后的 `cli_moodle.py` 在模块顶层提前绑定了 `from .moodlelib import MoodleClient`，导致替换 `cli.MoodleClient` 根本没生效。

把子模块里的相关引用改回运行时经由门面读取（`from . import cli`，调用 `cli.MoodleClient()`、`cli.db_connect()`、`cli.F` 等），`ontrack_actions.py` 同样在运行时通过 `ontrack` 门面读取 `CACHE_FILE`、`SHEETS_DIR` 与 `load_settings` 后，852 条测试全部通过（macOS 下 15 条环境条件用例按预期跳过）。

拆模块时的经验很直接：单测往往对着“公开门面模块”打补丁，而不是对着你新抽出来的内部子模块；只要存在测试 monkeypatch，子模块就不应把依赖对象静态绑定死。

## 三、用函数名字符串零循环拆分 MCP 静态目录

`mcp_server.py` 里有近两百行静态系统提示、工具声明表 `TOOLS`、旧工具名映射与参数说明 `PARAM_HELP`。难点在于 `TOOLS` 里直接引用了 `t_todo`、`t_read_file` 这类定义在 `mcp_server.py` 中的处理函数，直接搬走会立刻循环导入。

解决办法是在 `mcp_catalog.py` 只保存静态文本以及以字符串命名的 `TOOL_DEFS`，回到 `mcp_server.py` 再用一行字典推导绑定真实函数：

```python
TOOLS = {name: (globals()[fn_name], *rest) for name, (fn_name, *rest) in TOOL_DEFS.items()}
```

这样既拆干净了静态目录，又保证 `tool_list()` 吐出的 JSON Schema 与 Token 预算测试完全一致。

## 四、打包脚本与 CI 守门发现的细节

几层自动检查也在最后关头拦下了容易疏忽的问题：

- **PyPI 打包检查**：精简完英文 `README.md` 后，`scripts/check_dist.py` 直接报错退出，因为它要求发行包元数据里必须包含 `## Installation` 小节标题；调整小节标题后重新通过校验。
- **格式与安全门禁隔离**：SecureView CI 的 `ruff format --check .` 抓出了新文件 docstring 后缺空行的小问题；另外当时仓库主分支刚出现一条上游 `vue-i18n` 安全告警，导致非后端的 `CI/frontend` 检查失败，我们选择保持后端重构 PR 边界干净，另外单独提交小 PR 处理前端锁文件，避免不同关注点混在一起。
