---
layout: post
date: 2026-12-06 11:00:00 +0800
project: SecureView
description: "SecureView 的安全 Agent 为什么用 13 条规则而不用大模型，如何用单元测试限制只读和仅元数据查询、做隔离密文篡改演练，以及用 MySQL 权限防止清理脚本删掉审计日志"
ref: secureview-deterministic-security-agent
lang: zh-Hans
source_repo: jsonrar/fyp-secure-file-platform
source_checked: 2026-12-06
title: "用规则写 SecureView 安全 Agent，加上篡改演练和 MySQL 权限限制"
tags: [Security, Python, MySQL, Docker, Testing]
image: /assets/og/secureview-deterministic-security-agent-zh.png
---

前面写过 [SecureView]({% post_url 2026-10-24-secureview-keys-zh %}) 怎么在浏览器里做端到端加密，让服务器拿不到密钥和明文。毕业设计里有一项 AI Agent 要求，导师明确提出不要随便套一个聊天框，要解决具体的运维问题，写清输入数据、规则、四级严重度（Critical / High / Medium / Low）和建议动作。

## 为什么用 13 条确定性规则，不用大模型

平台本身已经记了很多证据：哈希链审计日志、完整性巡检、登录限流桶和恢复请求。管理员不可能翻几千行日志去发现撞库或密文损坏。但如果把包含用户名、来源 IP 和文件 ID 的审计日志发给外部大模型，既会泄漏敏感元数据，分级结果也不稳定。

所以 `backend/app/services/security_agent_rules.py` 用了 13 条命名规则和固定阈值，按 24 小时或 7 天窗口扫描（每类事件最多取最新 5,000 条，触及上限会在报告里说明）：

- **完整性与审计链**：`INTEGRITY_DAMAGE`（`MODIFIED` 为 Critical，`MISSING` 为 High，`ERROR` 为 Medium）、`AUDIT_CHAIN_BROKEN`（调 `AuditQueryService.verify_chain`，Critical）和 `SCAN_NOT_RUNNING`（有文件但 36 小时没巡检为 Medium）。文件损坏时，建议动作会根据该文件的巡检历史推算哪几批备份一定包含原文件，且只给出 `scripts/restore_file.py --file-id ...` 的预演（dry run）命令。
- **登录攻击与限流**：`LOGIN_GUESSING_SOURCE`（15 分钟 10 次以上失败为 Medium，30 次以上 High）、`LOGIN_GUESSING_ACCOUNT`（跨 2 个及以上来源 15 分钟 10 次以上失败为 Medium）、`SIGN_IN_AFTER_GUESSING`（同账号或同来源前 15 分钟有 5 次以上失败随后登录成功为 High，管理员账号为 Critical）、`SIGN_IN_THROTTLE_ACTIVE`、`SESSION_TOKEN_REUSE`（High）和 `PASSWORD_CHANGE_GUESSING`（15 分钟 5 次以上失败为 Medium）。
- **高频行为与恢复**：`DOWNLOAD_BURST`（10 分钟 20 次 Medium，60 次 High）、`SHARE_BURST`（1 小时 10 次 Low）、`UPLOAD_BURST`（10 分钟 30 次 Medium，100 次 High）和 `RECOVERY_EXECUTED`（已执行为 Medium，待处理超 24 小时为 Low）。

有两处设计来自真实踩坑。第一，`SIGN_IN_AFTER_GUESSING` 会把同一来源连续撞开多个账号的记录合并成一条告警：2026-10-09 压测清理阶段产生了 68 次失败和 32 次登录，之前拆成 32 条重复告警，把 5 条真实突发流量全埋住了。第二，登录限流拒绝的 429 请求故意不写进审计日志，防止攻击者刷爆带锁的哈希链；所以 `SIGN_IN_THROTTLE_ACTIVE` 只从 `auth_login_throttles` 读当前生效的封禁计数，绝不读取哈希后的键。

## 用单元测试限制查询范围

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/secureview-deterministic-security-agent/agent-audit-boundaries-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/secureview-deterministic-security-agent/agent-audit-boundaries-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="SecureView 13 条确定性安全规则、MySQL 审计日志只增不删权限与隔离 _test 密文篡改演练防线图">
    </picture>
  </div>
  <figcaption>确定性巡检、<code>audit_logs</code> 的 MySQL 物理权限边界以及完全隔离的 <code>_test</code> 密文篡改演练。</figcaption>
</figure>

写在文档里的约束很容易在迭代时松动。`tests/unit/test_security_agent_service.py` 直接检查 Agent 的 SQL 是否只选了命名元数据列（不含限流哈希、密钥、口令或密文），只要相关模块或定时脚本出现任何写库或追加审计日志的路径测试就失败，同时校验没有任何 HTTP 路由能调到定时任务内部入口（`verify_chain_for_trusted_job`、`report_for_scheduled_check`）。

每日巡检由 `mcs21-security-agent.timer` 在吉隆坡时间 06:00 触发 `backend/scripts/security_agent_check.py`（紧跟 05:30 的完整性扫描），服务开 `ProtectSystem=strict` 且屏蔽密文存储目录。`tests/unit/test_security_agent_check.py` 断言标准输出只含各级别计数、触发的规则 ID 和截断类型，绝不出现用户名、地址或文件名。当 `critical + high > 0` 时进程以退出码 3 结束，触发 `mcs21-alert@%n.service` 发固定文案邮件，不夹带日志正文，细节留在管理员后台。

## 隔离的密文篡改演练

因为审计日志只能追加且带哈希链，不能为了演示造假事件。`security-lab/run.sh`（Issue #90）在同一台主机上拉起独立的内部 Docker 网络、MySQL 8.4 `_test` 库和密文卷。两个应用容器丢弃全部 Linux capability，根文件系统只读，不挂载任何生产目录或生产环境；两个 Python 入口也会分别拒绝非 `_test` 数据库和生产挂载。

每次运行通过真实 `FileService` 生成一份合成加密文件，跑完五步验证后销毁全部容器、卷和一次性凭据：

1. 基线密文状态 `VALID`、持久状态 `ACTIVE`，允许下载。
2. 翻转一个密文字节后返回 `MODIFIED`、持久状态变 `CORRUPTED`，拒绝下载。
3. 恢复原字节后状态自愈回 `ACTIVE`。
4. 临时移走对象文件返回 `MISSING`，不永久改写文件持久状态。
5. 即使攻击者同时控制磁盘和数据库、把 `files` 表的摘要改成篡改后的值，完整性检查仍会对照哈希链审计日志里上传时记录的原始摘要，照样判 `MODIFIED` 并拦截下载（若连审计日志都失陷，最后还有客户端 AEAD 认证标签校验）。

## 用 MySQL 权限挡住清理脚本误删审计日志

同样思路用在过期数据清理上。`backend/scripts/reconcile.py`（`docs/RECONCILIATION_RUNBOOK.md`，Issue #57）只清理超过 30 天的四张表（`session_refresh_tokens`、`user_sessions`、`auth_login_throttles`、`email_verification_codes`），在一个数据库事务提交后再去删超过 60 分钟宽限期的孤立密文和临时上传文件。

即使脚本写出 Bug，数据库层也已经做了权限限制：`database/mysql/02-schema.sql` 给运行时账号 `fyp_user` 在 `audit_logs` 上只授了 `SELECT, INSERT`，在 `audit_chain_heads` 上只授了 `SELECT, UPDATE (last_log_id, current_hash, updated_at)`，物理上删不动审计证据。`test_reconcile.py` 和 `test_reconcile_mysql.py` 会拦截全部 SQL，只要碰到受保护的表就失败。每天 05:00 执行前，服务还会等 `/run/lock/mcs21-backup.lock`，确认 3 小时内有成功备份才动；一旦待删条目超 `--max-deletions`（1,000）或孤立密文超 `--max-object-deletions`（10），直接退出码 3 报警，一条不删。
