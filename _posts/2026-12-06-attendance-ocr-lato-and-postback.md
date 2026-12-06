---
layout: post
date: 2026-12-06 08:00:00 +0800
project: Attendance Helper
description: "Two real bugs from Monash Attendance Helper: Tesseract misreading Lato's capital Z as z or 7, and ASP.NET full-page forms reporting 2/2 submitted without signing in."
ref: attendance-ocr-lato-and-postback
lang: en
source_repo: monash-attendance-reminder
source_checked: 2026-12-06
title: "Lato's capital Z and ASP.NET postbacks: two real bugs from Attendance Helper"
tags: [JavaScript, Chrome Extension, OCR, Tesseract, Debugging]
image: /assets/og/attendance-ocr-lato-and-postback.png
---

In [my Chrome Web Store prep note]({% post_url 2026-10-26-chrome-store %}), I mentioned cleaning up permissions and remote URLs for [Monash Attendance Helper](https://github.com/Waldo0926/monash-attendance-reminder). Right before that release, real usage on Weeks 9 to 11 courses surfaced two much nastier bugs (PR #4 / v1.3.50 and PR #5 / v1.3.51) that unit tests on synthetic strings had missed.

## Bug 1: Lato's capital `Z`, and a team name posing as a code

Three things went wrong in the same week:

- FIT2109 Week 11 Workshop 02 (`GU2ZP`) came up as "not found" even though the Ed screenshot clearly contained it.
- FIT2102 Week 10 Workshop 01 (`W4ZVD`) was reported as `W47VD` with **high confidence**.
- FIT3162 Studio 01 matched `MCS21`, which was our project team name in an email that also mentioned `"Thursday 15 October"`.

The code tables posted on Ed use the Lato font, and Tesseract often reads Lato's capital `Z` as a lowercase `z`. On the full-table pass, `GU2ZP` came back as `GU2zP`, and the matcher only kept uppercase five-character codes, so the row disappeared. On the cropped code-column pass, `tessedit_char_whitelist` only allowed uppercase letters and digits, so Tesseract could not output `z` and forced the same glyph into `7`, turning `W4ZVD` into `W47VD`.

Instead of guessing which single pass was right, PR #4 changed `extension/ocr.js` and `extension/shared.js` to compare passes and downgrade disagreement:

1. `upperCaseCodeTokens()` folds plausible five-character tokens (containing a digit or at least two uppercase letters) to uppercase after OCR, recovering `GU2zP` as `GU2ZP` while leaving normal words like `Codes` or `Thurs` alone.
2. The code column is now read both with and without the whitelist (`wide-code-zone-plain`, `code-zone-plain`) plus three extra resized `codeVoteBlobs`.
3. `conflictingReadings()` groups any readings that are one edit apart (`oneEditApart`, using Hamming distance or single insertion/deletion) via union-find. When a group contains more than one spelling, `flagOcrDoubts()` drops the item from `high` to `review` and lists all candidate spellings (`W47VD / W4ZVD`) so it is never pre-ticked for submission.
4. `pairRowsWithCodeColumn()` stops stitching a crop reading onto a row that already has a reading one edit away, and `matchCodesToAttendance()` sets `notARow` whenever a candidate line names neither a class type nor a time, rejecting `MCS21`.

Tested in Chromium against all 11 real FIT2109 and FIT2102 screenshots from Weeks 9 to 11 (47 codes total):

| Metric (47 real codes) | Before v1.3.50 | After v1.3.50 |
| --- | ---: | ---: |
| Correct with high confidence | 38 | 34 |
| Wrong with high confidence | 3 | 0 |
| Flagged for manual review | 0 | 8 (5 showing the right code, 2 listing it in alternatives) |
| Missing | 3 | 2 |

Zero wrong high-confidence codes was the main bar: asking a student to glance at a screenshot is fine, silently submitting the wrong code is not.

## Bug 2: ASP.NET postbacks saying "2/2 handled" while leaving a class unmarked

After v1.3.50, submitting FIT3162 Studio 01 (`BY5YY`) and FIT2109 Workshop 02 showed `"已处理 2/2"`, yet Monash Attendance still displayed a question mark for Studio 01. Clicking submit again skipped both classes because the extension had recorded the click as already submitted.

The culprit in `extension/content.js` was how ASP.NET structures pages: the whole page is wrapped in one `<form>`. Running `form.querySelectorAll("button,input[type=submit],input[type=button],a")` picked up navigation links in the header and footer, and matched the first element whose text contained words like `enter`. On top of that, clicking synchronously before `sendResponse` risked a full postback unloading the content script before the reply arrived.

PR #5 (v1.3.51) fixed both the click and the definition of success:

- `findSubmitButton()` checks visible real buttons (`button`, `input[type=submit]`, `input[type=button]`, `input[type=image]`) first, only allows `<a>` links whose `href` starts with `javascript:` or `#`, and explicitly filters out `logout`, `cancel`, `back`, and `home`.
- `FILL_ATTENDANCE_CODE` answers first with `describeNode(button)` and triggers `button.click()` inside a 50 ms `setTimeout`.
- In `extension/reconciliation-v3.js`, `checkAttendanceSession()` opens `Units.aspx#<key>` in a fresh background tab (`reuse: false`, so an already-open tab with the same hash cannot serve stale pre-submit DOM) and only marks a class as submitted when its row actually shows `completed`.

```js
const url = `https://attendance.monash.edu.my/student/Units.aspx#${key}`;
const page = await withTimeout(
  runOnPage(url, extractAttendanceRows, [key], 3, { reuse: false }),
  55000,
  "核对页面超时"
);
```

Failed or unverified rows now stay retryable, and the confirm page prints per-class outcomes with the clicked element logged. Both PRs landed with regression suites (`172` then `177` passing tests under `node --test`) and are in [PR #4](https://github.com/Waldo0926/monash-attendance-reminder/pull/4) and [PR #5](https://github.com/Waldo0926/monash-attendance-reminder/pull/5).
