---
layout: post
date: 2026-12-22 23:55:00 +0800
project: Web & Showcase
description: "Notes from running a 17-account offline audit on an isolated SQLite clone of an internal FastAPI + Vue ERP: fixing a 4-stage approval state machine with role-aware same-person merges, enforcing Finance separation of duties, blocking self-approvals and IAM privilege drift, and shipping cross-module filters."
ref: erp-role-audit-and-approval-governance
lang: en
preview: erp-role-audit-and-approval-governance
title: "Auditing 17 ERP Roles on an Offline SQLite Clone: SoD, State Machines, and Self-Approval Guards"
tags: [FastAPI, Vue, SQLite, RBAC, Audit, Testing]
image: /assets/og/erp-role-audit-and-approval-governance.png
---

> **Anonymization note**: Organization names, staff names, account IDs, document numbers, amounts, and business lines in this post are generalized or omitted. Roles are written using generic labels (`Executive`, `Dept Director`, `Ops Manager`, `Finance`, `Team Lead`, `Front Desk`, `Intern`, `Staff`).

Internal ERP apps built on FastAPI, Vue, and SQLite tend to grow one request at a time. First comes quoting, then sales orders, then expenses, overtime, leave, work logs, and field check-ins. Each feature passes its own unit test, yet permission gaps hide in the corners where two roles overlap on the same person.

Two incidents pushed me to stop patching one endpoint at a time and audit every active account together. First, an executive approved a reimbursement claim and accidentally clicked straight through the Finance step right after, because the UI still rendered payout buttons for the executive role. Second, a convenience rule meant to avoid double-clicking when `Request By` and `Check By` pointed to the same person pushed a manager's overtime request directly to Finance, skipping executive sign-off.

## 1. Replaying all 17 accounts on an isolated SQLite clone

Testing permissions against a live database is risky, and testing only against an empty fixture misses real reporting trees (`supervisor_id`, temporary-password flags, legacy rows, mixed departments). I took an online SQLite backup (`sqlite3 .backup` followed by `PRAGMA integrity_check`), copied only the snapshot to `/tmp`, and drove the FastAPI app through `TestClient` as every one of the 17 active accounts.

The baseline audit script checked 20 read endpoints per account (340 smoke checks), payroll confidentiality (`403` for everyone outside `Admin`, `Executive`, and `Finance`), first-login password locks, full approval transitions for every management and staff group, anti-self-approval checks, and printable views.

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

None of those 13 failures touched production data. Once I finished fixing them and reran the same script against the clone, the summary dropped to `0 issues found`, and I deleted the temporary copy.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/erp-role-audit-and-approval-governance/clone-audit-and-sod-matrix-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/erp-role-audit-and-approval-governance/clone-audit-and-sod-matrix-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Left: 4-step offline SQLite clone audit flow covering snapshot, 17-account by 20-endpoint checks, 13 baseline failures, and cleanup into pytest. Right: generic role separation-of-duties matrix across Executive, Admin, Dept Director, Ops Manager, Finance, Team Lead, Front Desk, and Intern.">
    </picture>
  </div>
  <figcaption>Left: the offline snapshot audit loop used to find 13 gaps without writing to production. Right: the target separation-of-duties rules across generic roles.</figcaption>
</figure>

## 2. Fixing the 4-stage approval state machine and same-person merge

The original overtime flow had three active steps: `Request By -> Check By -> Finance -> Paid`. That worked for junior staff only when a separate executive did not need to sign off. In practice, leadership requests (Director, Ops Manager, PR/Admin, Finance) and staff overtime both needed executive final approval before Finance could pay out.

I inserted an explicit `pending_executive` stage into the model and added the four executive audit columns via an idempotent startup `ALTER_SPECS` check so SQLite migrates cleanly on deploy without rebuilding tables. The full flow is now `Request By -> Check By -> Executive -> Finance -> Paid`.

The tricky case is when `Request By` and `Check By` point to the same person. Forcing them to click approve twice feels clumsy, yet skipping executive review is unsafe. Splitting the merge by role solved both:

- If `Request By == Check By` is a non-executive (such as a `Dept Director` or `Team Lead`), one signature marks both `Request By` and `Check By` done, then stops at `pending_executive`.
- If `Request By == Check By` is the `Executive`, one signature records both `Check By` and final executive approval straight into `pending_finance`, then immediately revokes every Finance and payout action flag for that caller.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/erp-role-audit-and-approval-governance/approval-state-machine-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/erp-role-audit-and-approval-governance/approval-state-machine-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Comparison between the old shortcut flow that bypassed executive approval and exposed payout buttons versus the fixed 4-stage state machine with role-aware same-person merge and backend 403/400 guards.">
    </picture>
  </div>
  <figcaption>Left: why same-person shortcuts and overlapping action flags broke governance. Right: the 4-stage state machine where non-executive merges still pause at pending_executive.</figcaption>
</figure>

Hiding buttons in Vue only reduces misclicks. Every backend transition checks both state and role: calling `approve-finance` before executive approval returns `400`, and an executive calling `approve-finance`, `mark-paid`, or Finance leave-archiving returns `403`. In the same pass I aligned supervisor routing so `Front Desk` overtime checks route to `Ops Manager`, and interns with an assigned `supervisor_id` route both leave and overtime first-level review to their lead before reaching `pending_executive`.

The printable overtime form gained a fourth signature box (`Executive Approval`), and both overtime and payroll Excel exports gained a matching approval column.

## 3. Closing the quieter self-approval and IAM holes

Once the audit script started probing beyond approvals, three other gaps stood out because they shared the same root assumption: trusting a broad manager flag for actions involving the manager themselves or higher roles.

1. **Commission self-approval**: A `Dept Director` could batch-create a historical commission record with `auto_approve=true` for their own account and also call the review endpoint on it. I forced `review_status="pending"` whenever a non-executive tries to auto-approve their own row (or a leadership row) and returned `403` on self-review or reviewing leadership quotation commissions. Approving regular below-guidance discounts as a director also now sends a read-only FYI notification to the executive.
2. **Self-confirming order settlement**: The same director role could confirm payment settlement on their own sales order, which directly affects stock locking and payable commission. That now returns `403` when the actor is also the salesperson on the order.
3. **IAM upward modification**: A manager with user-list privileges could edit an `Executive` or `Admin` account through the user patch endpoint. Non-executive, non-admin callers are now blocked from creating or editing those higher-tier accounts (`403`).

While touching every router, I also bundled the operational gaps users run into every week: server-side filters across overtime, reimbursements, leave, sales orders, work logs, attendance, commissions, inventory, products, quotations, and audit logs; a privacy-trimmed Team Leave Calendar endpoint that omits `reason` and `attachment_url`; one-click `mark-all-read` on work logs; missing-submission banners for team leads; monthly attendance counts in the payroll workbench; and Excel exports for leave, attendance, and sales orders.

I folded the new governance assertions into `pytest` alongside the existing role simulation suite (`85 passed, 0 failed`), and rebuilt the frontend with `npm run build` (`0 errors`).

## What is still left to do

A few practical items are still sitting on the backlog:

- Adding 24-hour and 48-hour SLA reminders for approvals stuck in a queue, plus a daily digest for Finance and executives.
- Setting monthly or department budget ceilings for expenses and overtime claims.
- Rotating the remaining 3 accounts that still have `must_change_password=1` before wider rollout.
- Adding a PWA manifest so field staff can launch watermark check-in straight from a phone home screen.
