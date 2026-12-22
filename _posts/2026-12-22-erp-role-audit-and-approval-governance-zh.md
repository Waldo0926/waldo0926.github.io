---
layout: post
date: 2026-12-22 23:55:00 +0800
project: Web & Showcase
description: "记录在隔离 SQLite 副本上对自研 FastAPI + Vue ERP 全部 17 个账号做全角色审计的过程：重构四级审批状态机与按角色分叉的同人合并逻辑、收紧财务职责分离、拦截提成/订单自审与高权限账号修改，并补齐跨模块筛选与导出。"
ref: erp-role-audit-and-approval-governance
lang: zh-Hans
title: "用 SQLite 隔离副本审计 17 个 ERP 账号：职责分离、状态机与反自审"
tags: [FastAPI, Vue, SQLite, RBAC, Audit, Testing]
image: /assets/og/erp-role-audit-and-approval-governance-zh.png
---

> **脱敏说明**：本文已隐去所有真实公司名、员工姓名、账号名、单据编号、具体金额及业务线，仅保留通用工程模型与抽象角色（`终审人`、`部门总监`、`运营经理`、`财务`、`直属主管`、`前台`、`实习生`、`普通员工`）。

用 FastAPI、Vue 和 SQLite 搭出来的内部 ERP，功能往往是一个需求接一个需求叠上去的。最开始做报价单和销售单，后来加了报销、加班、请假、工作日志和外勤打卡。每个模块单独看都能跑通测试，真正容易出问题的反而是“同一个人身兼两个环节”或者“管理层自己发起单据”这些边角场景。

最近有两件具体的事让我决定停下来做一次全账号审计。第一件是终审人刚批准完一笔报销，页面上紧接着还挂着财务审核和打款按钮，手快多点了一次，直接把单据推过了财务环节。第二件是一段原本用来省事的快捷逻辑：当加班单里的 `Request By` 和 `Check By` 是同一位非终审主管时，签一次名就直接把单据推给了财务，把终审人漏在了外面。

## 1. 在 SQLite 隔离副本上重放全部 17 个账号

直接在生产库测权限太危险，只用空测试库又复现不出真实的汇报链、待改密状态和历史脏数据。这次我先用 `sqlite3 .backup` 做了在线快照并通过 `PRAGMA integrity_check`，把副本拉到本机 `/tmp`，再用 FastAPI `TestClient` 依次以全部 17 个启用账号的身份跑一遍。

基线脚本覆盖每账号 20 个核心只读接口（共 340 次冒烟读取）、薪资保密隔离（仅 `Admin`、`终审人` 和 `财务` 可见，其余一律 `403`）、首次登录改密锁、管理层与普通员工的完整状态流转、反自审越权测试以及打印视图。

```text
=== MODE=baseline | USERS=17 | MUST_CHANGE_PW=3 ===
[FAIL] ot_mgmt (5 accounts): status=pending_check (expected pending_executive)
[FAIL] ot_same_person_director: status=pending_finance (expected pending_executive)
[FAIL] ot_frontdesk_checker: wrong first-level reviewer
[FAIL] leave_intern_supervisor (2 accounts): director_id=None (expected assigned lead)
[FAIL] comm_director_no_self_auto_approve: review_status=approved (expected pending)
[FAIL] comm_director_no_self_review: status=200 (expected 403)
[FAIL] so_director_no_self_settle: status=200 (expected 403)
[FAIL] iam_director_cannot_edit_executive: status=200 (expected 403)
=== SUMMARY (baseline): 13 issues found ===
```

13 个问题全部在隔离副本上复现出来，生产库一行没动。修完重跑同一份脚本降到 `0 issues found` 以后，再把 `/tmp` 里的临时副本删掉。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/erp-role-audit-and-approval-governance/clone-audit-and-sod-matrix-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/erp-role-audit-and-approval-governance/clone-audit-and-sod-matrix-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="左图展示从 SQLite 在线快照、17 账号乘 20 接口基线压测、检出 13 处问题到修复复测与清理销毁的四步审计流程；右图展示终审人、管理员、部门总监、运营经理、财务、直属主管、前台和实习生的通用职责分离矩阵。">
    </picture>
  </div>
  <figcaption>左：不污染生产库的隔离快照审计流程；右：按通用角色整理后的职责分离 (SoD) 权限矩阵。</figcaption>
</figure>

## 2. 重构四级审批状态机与按角色分叉的同人合并

旧的加班流程只有 `Request By -> Check By -> 财务 -> 打款`。普通员工由主管复核后推给财务看起来顺畅，但实际上管理层（部门总监、运营经理、行政、财务）自己的加班，以及普通员工的最终核准，都必须经过终审人拍板才能进入财务核算。

我在模型里显式加上了 `pending_executive` 状态和 4 个终审留痕字段，并通过启动时的幂等 `ALTER_SPECS` 逻辑安全补列，上线时无需重建 SQLite 表。完整流转变成 `Request By -> Check By -> 终审人 -> 财务 -> 打款`。

同人签名快捷逻辑也拆成了两条分支：

- 如果 `Request By == Check By` 是非终审人（比如 `部门总监` 或 `直属主管`），签字一次会自动补齐 `Check By`，避免重复点两下，但强制停在 `pending_executive` 等终审人批准。
- 如果 `Request By == Check By` 是 `终审人` 本人，签字一次会同时记录 `Check By` 与终审时间并直推 `pending_finance`，随后立刻收回该角色在这张单上的全部财务审批和打款权限。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/erp-role-audit-and-approval-governance/approval-state-machine-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/erp-role-audit-and-approval-governance/approval-state-machine-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="对比图：左侧旧流程因同人快捷跳转绕过终审且终审人兼持财务权限导致误点；右侧新流程改为四级状态机，并按非终审人与终审人分叉处理同人合并。">
    </picture>
  </div>
  <figcaption>左：快捷跳转与权限重叠造成的三个漏洞；右：修复后的四级状态机与按身份分叉规则。</figcaption>
</figure>

前端隐藏按钮只是减少误点，状态守卫还是得落在后端：未完成终审前，财务调 `approve-finance` 会收到 `400`；终审人调财务核销、打款或请假归档接口一律返回 `403`。同时我也顺手对齐了两个非标准岗位的汇报链：`前台` 的加班初审改为 `运营经理`，已配置带教主管（`supervisor_id`）的 `实习生` 在请假和加班两处都会先经直属主管初审，再呈报终审人。

加班打印单补上了第 4 个签字框，加班与薪资 Excel 导出也同步增加了终审人列。

## 3. 顺手堵住的自审、自结与账号越权漏洞

脚本往外多探了一步后，又抓出三个同源的问题：以前代码太信任宽泛的“主管/总监”标记，没有判断操作对象是不是本人或更高权限角色。

1. **提成自审与自动通过**：`部门总监` 批量录入历史提成时带上 `auto_approve=true`，可以直接把自己或管理层的记录标成已通过，也能调审核接口批准自己的提成。修复后，非终审人提交本人或管理层记录一律强制落为 `pending`，自审或审核管理层提成返回 `403`。总监批准普通低于指导价报价时，还会给终审人发一条知会通知。
2. **销售单自确认结算**：同一位总监原本可以对自己名下的销售单确认收款放行，而这会直接联动扣库存和计算可结算提成。现在本人确认自己订单的结算会返回 `403`。
3. **高权限账号改写**：持有人员列表权限的主管原本可以调账号编辑接口改动 `终审人` 或 `Admin` 账号。现在非终审、非管理员无法创建或编辑这两类高权限账号（`403`）。

借着把各模块路由都翻了一遍，我也把日常高频缺少的筛选和导出补齐了：覆盖加班、报销、请假、销售单、工作日志、考勤、提成工作台、库存、产品、报价和审计日志（接通后端字段筛选）；新增脱敏的团队休假日历（隐藏请假原因与附件路径）；工作日志加上一键全部已读；主管视角补充未提交和未打卡提醒；薪资表联动展示月度出勤、外勤与异常计数；并补上请假、考勤和销售单的 Excel 导出。

最后把关键治理断言合进 `pytest` 回归套件（`85 passed, 0 failed`），前端 `npm run build` 也零错误通过。

## 还没做完的事

剩下几项低优先级改进先记在待办里：

- 待审超过 24h / 48h 的 SLA 超时提醒，以及发给财务和终审人的每日待办汇总。
- 按部门或月份配置报销与加班预算上限及超额提醒。
- 提醒线上仍有 3 个处于 `must_change_password=1` 状态的账号尽快完成首次改密。
- 补上移动端 PWA 清单，方便外勤同事从手机桌面直接打开水印打卡。
