---
layout: post
date: 2026-12-06 12:00:00 +0800
project: Study Kit
description: "给 Monash Study Kit 加上纯 Python 的 OnTrack/Doubtfire 支持、不引入 YAML 依赖给 Hermes 改配置，以及修复 Windows UTF-8 BOM 导致 7 个 AI 客户端报错的问题"
ref: study-kit-ontrack-config-patching
lang: zh-Hans
source_repo: monash-study-kit
source_checked: 2026-12-06
title: "纯 Python 接入 OnTrack、零依赖改 YAML 和修 Windows BOM 报错"
tags: [Python, CLI, MCP, Security, Windows]
image: /assets/og/study-kit-ontrack-config-patching-zh.png
---

从 `v1.18.0` 到 `v1.19.1`（`monash-study-kit` 的 #64、#66、#67、#68），主要干了三件偏工程细节的事：不引入 Node.js 接入 OnTrack，不引入 YAML 库适配 Hermes Agent，以及修掉 Windows 记事本和 PowerShell 5 写入 BOM 导致 7 个客户端一起报错的问题。

## 纯 Python 接入 OnTrack / Doubtfire（`v1.18.0`、`v1.18.1`）

Monash 不少 FIT 课程用 OnTrack（Doubtfire）发任务单、交作业和看助教评论。参考 `bunizao/ontrack-cli`（MIT 协议）的思路，#64 用纯 Python 标准库加现有的 `pypdf` 实现了 `monash ontrack`，没有增加新的运行时依赖，默认关闭（`ontrack_enabled`），不用 OnTrack 的同学零开销。`v1.18.1`（#66）把 `ontrack_url` 默认设为 `https://ontrack.infotech.monash.edu`，直接跑 `monash ontrack login` 就行，同时也保留 `--url`、`MONASH_KIT_ONTRACK_URL`、`ONTRACK_BASE_URL` 和 `monash config ontrack_url` 覆盖。

登录复用了 Study Kit 原本隔离出来的 `browser-profile`，支持无头静默续期、`POST /api/auth/access-token` 刷新 Cookie 续期和 `--paste` 备用。因为涉及到学生凭据和作业文件，`ontrack.py` 里把几条安全边界写死：

- 带凭据的请求禁止跟随 HTTP 重定向，防止令牌跨源泄漏，报错和日志里对令牌做脱敏。
- 下载校验 ZIP、PDF 和 `Content-Range` 响应头，上限 256 MiB；上传拒绝符号链接并防 TOCTOU 竞态，上限 100 MiB。
- 会改远端状态的命令（`set`、`submit`、`chat-send`，以及会把评论标为已读的单任务 `chats`）必须加 `--confirm` 或 `--yes`，并支持 `--dry-run`。
- MCP 侧默认闭合：只读工具（`ontrack_units`、`ontrack_tasks`、`ontrack_task_sheet`、`ontrack_chats`）需打开 `ontrack_enabled`；预览加确认写操作（`ontrack_prepare_action` 和 `execute_student_action`）单独放在 `ontrack_write_enabled` 开关后，MCP 永远不暴露文件提交，且在 `materials_only` 配置下全部禁用。

启用后，同步下来的待交任务和未读助教评论也会一并出现在 `monash todo`、`monash semester`、`monash status` 和 `monash doctor` 里。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/study-kit-ontrack-config-patching/ask-ontrack-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/study-kit-ontrack-config-patching/ask-ontrack-zh.png' | relative_url }}" width="1520" height="862" loading="lazy" alt="Study Kit 通过 MCP 查询 OnTrack 任务状态与未读助教评语的示例截图，使用虚构课程数据">
    </picture>
  </div>
  <figcaption>通过 Study Kit MCP 查询 OnTrack 任务与未读助教评语的回答示例（虚构课程数据）。</figcaption>
</figure>

## 不引 YAML 库逐行修改 Hermes 配置（`v1.19.0`）

有同学问 Study Kit 能不能接 Gemini 桌面端。接不了，因为 Gemini 桌面端和网页端目前没法启动本地 MCP 工具，但 Gemini CLI 和 Hermes Agent 可以。

#67 加了 `monash connect hermes`，把 `monash` 写进 `~/.hermes/config.yaml`（或 `$HERMES_HOME/config.yaml`）的 `mcp_servers` 下。项目依赖里没有 YAML 解析库，为了插几行配置去加一个第三方库不划算，所以照着之前 Codex TOML 的写法，在 `clients.py` 里逐行改写：

- 写入前先留备份，只动 `monash` 这一段，保留其余服务和注释。
- 碰到行内写法的 `mcp_servers` 或 Tab 缩进时直接不动原文件，改为打印片段让用户手动粘。
- 把 `mcp_servers: {}` 视为为空，`--remove` 删掉最后一个服务后留 `mcp_servers: {}` 而不是 `null`。

测试覆盖了装有 PyYAML 时的往返解析校验、Windows 路径、`--print`、`--remove`、`monash connect` 状态和 `monash uninstall`。

## 修掉 Windows UTF-8 BOM 和配置边界问题（`v1.19.1`）

`v1.19.0` 发完之后，Windows 实测顺手揪出一批配置文件边界问题（#68）：

- 在 Windows 上，如果用记事本或 PowerShell 5 保存过桌面端配置，文件开头会多一个 UTF-8 BOM（`\ufeff`），`monash setup` 到最后一步就会报 JSON 错误，Codex、Cursor、VS Code、Windsurf、Gemini CLI 和 Hermes 共 7 个客户端全受影响。统一改成 `utf-8-sig` 读取后全部恢复。
- 桌面端配置本身 JSON 坏掉时，以前 `monash setup` 和 `monash uninstall` 都会直接抛出原始解析异常；现在安装时保留原文件并打印手动片段，卸载时继续执行并提示要删哪几行。`"mcpServers": null` 也不再让 `monash connect` 崩溃。
- Hermes 逐行匹配之前写宽了，会把 `mcp_servers_disabled:` 误认成 `mcp_servers:` 区块，现改为只认精确的 `mcp_servers:` 键。
- 没配令牌就查 Ed 时会建一个空的 `ed.db`，导致 `monash todo`、`monash semester` 和 `study_todo` 不再提示 Ed 尚未同步。`todo.py` 的 `_ed_conn` 现在要求 `runs` 表里有带 `finished_at` 的记录才算同步过。
- `mcp_server.py` 的 `initialize` 改成对照 `SUPPORTED_PROTOCOLS` 协商版本，不再盲目回显客户端传来的任意协议号。
