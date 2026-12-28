---
layout: post
date: 2026-12-28 06:50:00 +0800
project: Web & Showcase
description: "Following the earlier role audit, redesigning an internal FastAPI + Vue management system in five frontend-only stages while reworking overtime (multi-segment days, clock-in sync, whole-hour rounding) and leave workflows (working days only, named approval steps) across web and mobile."
ref: internal-erp-redesign-and-ot-leave-workflow
lang: en
source_checked: 2026-12-28
title: "Redesigning an Internal Management System in Five Stages, and Fixing Overtime and Leave Approvals"
tags: [Vue, FastAPI, SQLite, Workflow, UI]
image: /assets/og/internal-erp-redesign-and-ot-leave-workflow.png
---

> **Anonymization note**: Company names, product names, staff names, server addresses, internal paths, document numbers, amounts, and private repository details have been removed. Code snippets and diagrams are rewritten as generic examples covering the engineering approach only.

After [the 17-account role audit and state-machine fixes]({% post_url 2026-12-22-erp-role-audit-and-approval-governance %}), permissions on the internal FastAPI, Vue, and SQLite management system were in better shape, yet day-to-day screens and HR forms still carried years of ad-hoc patches. Twenty views styled themselves differently, narrow windows clipped tables, overtime only allowed one time block at a time, leave counted weekends, and approval pages showed raw logs without naming who had to sign next.

Between 24 and 26 December I redesigned the frontend across five staged updates and aligned overtime, leave, and approval steps across both the web app and its companion mobile app.

## 1. Five frontend stages across 20 views with zero backend changes

Touch permissions or money math during a visual redesign and subtle regressions slip through. Across all five UI stages I enforced one rule: `backend/` stayed completely untouched, and existing query routing (`?view=`, `&id=`, `embed=1`), UI library, charts, and i18n keys did not change.

The five stages split cleanly by area:

1. Style tokens and shell: broke one large stylesheet into tokens, UI-kit overrides, layout, and components; grouped the sidebar into six role-ordered collapsible sections saved in `localStorage`; lowered the mobile collapse breakpoint to `<= 768px` so `915px` half-screen desktop windows keep the full text sidebar; preserved `embed=1` (hiding header, sidebar, and tabbar) for the mobile app's WebView.
2. Shared primitives, Todo split view, and Dashboard: built `PageHeader` (tucking long policy text into a `?` popover beside the title), `StatCard`, `FilterBar`, `DataTable`, `StatusTag`, and `EmptyState`; moved desktop Todo into a list-and-detail split view that auto-advances after an action; removed four redundant KPI boxes above the mobile Todo list so pending items show immediately.
3. Operations views: unified filter bars with mobile filter drawers and fixed overlapping sticky columns at `1440px`.
4. Shared `ApprovalListShell`: brought reimbursements, leave, and overtime under one list shell without altering any form, calendar, bulk action, or export.
5. Remaining ten views and dead CSS removal: consolidated settings into three tabs and removed unused legacy selectors, trimming `index.css` from `67.09 kB` down to `64.06 kB`.

Each stage ran Playwright checks against an isolated temporary SQLite database across five generic roles (admin, final approver, sales, finance, HR manager) at `1440`, `1024`, `915`, `390px`, and `embed=1` to confirm menu parity and zero horizontal overflow.

Even so, a full sweep right after merging all five stages turned up several real bugs that took a dedicated fix pass: approvers with pending reimbursements saw "No to-dos", the global search modal lost its CSS and rendered as plain text, one top toolbar link disappeared during the refactor, wide tables still clipped at `915px`, and copying document numbers picked up invisible characters.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/internal-erp-redesign-and-ot-leave-workflow/ui-stages-and-approval-steps-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/internal-erp-redesign-and-ot-leave-workflow/ui-stages-and-approval-steps-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Left: five frontend-only redesign stages verified across five roles and four viewport widths. Right: unified four-step approval timeline and Monday-to-Friday leave calculation.">
    </picture>
  </div>
  <figcaption>Left: five frontend-only redesign stages with zero backend diff. Right: unified approval steps and working-day leave counts.</figcaption>
</figure>

## 2. Overtime: multi-segment days, clock-in sync, and whole-hour billing

Staff often work an hour before shift start and two more hours after shift end on the same day. Previously they had to file separate claims, type times before knowing when they would finish, and leave finance to cross-check attendance logs by hand.

I reworked overtime in four increments, growing the backend suite from 172 to 200 passing tests:

First, day-grouped multi-segment forms. Date, multiplier, first-level reviewer, and location are entered once per day card, with a button to add more time segments on the same day or copy the whole card to the next day (recalculating the rate from the holiday calendar). Underneath, each segment still saves as an `ot_entries` row, requiring zero schema changes and keeping printouts and exports compatible. Time inputs parse paper-form shorthand (`6.00pm`, `8am`, `1800`, `18` -> `18:00`) on both client and server, while rejecting overlapping segments across midnight and blocking double claims against any non-cancelled request.

Second, syncing from clock-in records and attaching proof. Staff can now clock in and out normally, then click "Sync from clock-in" over a date range to populate pre-shift, post-shift, and rest-day segments automatically. Approvers see per segment whether it matches attendance (`verified`, `exceeded`, or `no clock-in`), alongside clock-in/out photos and up to 10 uploaded image (15 MB) or video (50 MB) attachments served with HTTP `Range` support and restricted strictly to people allowed to view that request.

Wiring sync uncovered two silent attendance bugs: the default office start time had been saved as `09:15` instead of `09:00`, and weekend or public-holiday clock-ins were receiving late and early flags. It also caught a `MultipleResultsFound` crash when two segments on the same day shared one location photo, plus 403 errors when first-level reviewers opened same-day clock-in photos.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/internal-erp-redesign-and-ot-leave-workflow/ot-clockin-and-rounding-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/internal-erp-redesign-and-ot-leave-workflow/ot-clockin-and-rounding-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Overtime workflow diagram: reading clock-in/out timestamps, splitting pre-shift/post-shift/rest-day segments, rounding per segment at the 30-minute boundary, and displaying actual minutes alongside paid hours and verification status.">
    </picture>
  </div>
  <figcaption>Overtime flow from clock-in sync and per-segment rounding to side-by-side actual and paid hours for approvers.</figcaption>
</figure>

Third, whole-hour billing per segment and simplifying the reason box. Finance pays overtime in whole hours per segment: anything over 30 minutes past the hour rounds up by one hour, while 30 minutes or less is dropped. Clocked timestamps stay untouched:

| Segment | Actual length | Paid hours | Notes |
| --- | --- | --- | --- |
| 18:00 to 20:30 | 2h 30m | 2 | Exactly 30m is dropped |
| 18:00 to 20:31 | 2h 31m | 3 | Over 30m rounds up |
| 08:20 to 09:00 | 40m | 1 | Tagged "before work" so early arrivals can remove it |
| 08:30 to 09:00 | 30m | 0 | Blocked with a prompt to remove the 0-hour segment |

The helper is five lines of Python, and both web and mobile approval screens display actual minutes next to paid hours:

```python
def paid_hours(actual_minutes: int) -> int:
    hours, rem = divmod(max(actual_minutes, 0), 60)
    return hours + (1 if rem > 30 else 0)
```

One quick lesson from real feedback: I first added a required "what did you do" input under every segment while keeping the daily reason box below it. Colleagues immediately found two boxes confusing, so the next day I dropped the per-segment box and merged both into one daily description (minimum five characters), while keeping earlier per-segment notes readable on existing records.

## 3. Named approval steps, working-day leave counts, and mobile parity

Approval detail views previously showed only a flat history log, leaving everyone guessing who had to act next.

I unified overtime, reimbursement, and leave details onto one step timeline (horizontal on desktop, vertical on phones) showing every step's person, signed or waiting state, and timestamp, with first-step reviewers or project owners listed explicitly. Intern overtime and leave had also been routing to the work-log supervisor instead of the department manager; I aligned the routing and ran a one-time startup migration that moved unchecked legacy intern requests to the right reviewer with a history note, leaving checked or completed requests untouched.

Leave day calculation had a classic bug too: subtracting dates counted Saturdays and Sundays, turning a Friday-to-Monday request into four days instead of two. Both the backend and companion mobile app now count Monday through Friday only (two full weeks drop from 14 days to 10, weekend-only ranges are blocked, and default annual-leave dates shift to Monday), without retroactively changing already-submitted requests.

Because the companion mobile app already ships self-hosted signed OTA updates guarded by a `native.json` fingerprint check, the step timeline, actual-versus-paid overtime labels, clock-in badges, and working-day leave math all went out as JS-only updates with no APK reinstall. Real-device dark-mode testing also led to brightening muddy pastel cards and removing an unwanted red `0` badge on Android tabs.

## 4. What is still left to improve

- Responsive web verification ran in headless Chromium rather than physical iPhones and Android devices, and the latest mobile animations and working-day leave form passed web previews and 43 unit tests without a real-phone pass yet.
- Public holidays that fall on Monday through Friday still count as leave days for now until holiday-table subtraction is added.
- Uploaded overtime photos or videos from abandoned draft forms stay in storage until a periodic cleanup job is added.
- Finance bulk approve and mark-paid actions are live, while returning claims or editing amounts intentionally stays one-by-one.
