---
layout: post
date: 2026-12-06 08:00:00 +0800
project: Attendance Helper
description: "Monash Attendance Helper 上线前遇到的两个真实 bug：Lato 字体大写 Z 被 Tesseract 误读成 z 或 7，以及 ASP.NET 整页表单导致“已处理 2/2”却没签上"
ref: attendance-ocr-lato-and-postback
lang: zh-Hans
source_repo: monash-attendance-reminder
source_checked: 2026-12-06
title: "Lato 字体的大写 Z 与 ASP.NET 整页表单：签到助手修掉的两个真实 bug"
tags: [JavaScript, Chrome Extension, OCR, Tesseract, Debugging]
image: /assets/og/attendance-ocr-lato-and-postback-zh.png
---

在[准备上架 Chrome 应用商店]({% post_url 2026-10-26-chrome-store-zh %})那篇里，我主要写了权限精简和远程代码清理。其实就在提交商店前的几天，用真实课程第 9 到 11 周的数据跑 [Monash Attendance Helper](https://github.com/Waldo0926/monash-attendance-reminder) 时，接连暴露了两个单元测试没覆盖到的真实 bug（PR #4 / v1.3.50 和 PR #5 / v1.3.51）。

## Bug 1：Lato 字体的大写 `Z`，以及混进来的队名

同一周里连续出现了三个怪现象：

- FIT2109 第 11 周 Workshop 02（`GU2ZP`）在 Ed 截图中清清楚楚，插件却报“未找到”。
- FIT2102 第 10 周 Workshop 01（`W4ZVD`）被高置信度识别成了 `W47VD`。
- FIT3162 Studio 01 匹配到了 `MCS21`，那是邮件里提到 `"Thursday 15 October"` 附近的项目队名。

Ed 上贴的签到码表格用的是 Lato 字体，Tesseract 经常把 Lato 的大写 `Z` 认成小写 `z`。整图识别把 `GU2ZP` 读成了 `GU2zP`，而匹配器只收全大写 5 位码，这一行就直接丢了；专门裁出来的代码列又开了全大写+数字白名单（`tessedit_char_whitelist`），Tesseract 输出不了小写 `z`，只好硬凑成 `7`，把 `W4ZVD` 变成了 `W47VD`。

与其赌哪一次识别对，PR #4 在 `extension/ocr.js` 和 `extension/shared.js` 里改成了多轮对比、发现分歧就降级人工核对：

1. `upperCaseCodeTokens()` 在 OCR 之后把像签到码的 5 字符词（含数字或至少两个大写字母）折成大写，把 `GU2zP` 救回 `GU2ZP`，同时不动 `Codes`、`Thurs` 这类普通单词。
2. 代码列除了白名单版本外，再加跑不带白名单的识别（`wide-code-zone-plain`、`code-zone-plain`）以及 3 组不同缩放尺寸的 `codeVoteBlobs`。
3. `conflictingReadings()` 用编辑距离为 1（`oneEditApart`）加并查集把相近读法归到同一组。只要同一组出现多种拼法，`flagOcrDoubts()` 就把条目从 `high` 降成 `review`，并把候选拼法（`W47VD / W4ZVD`）一并列出来，绝不自动勾选提交。
4. `pairRowsWithCodeColumn()` 不再把和当前行差 1 个字符的裁剪结果硬拼上去；`matchCodesToAttendance()` 在候选行既没写课程类型也没写时间时标记 `notARow`，把 `MCS21` 挡在外面。

在 Chromium 里拿第 9 到 11 周全部 11 张真实的 FIT2109 / FIT2102 截图（共 47 个签到码）实测：

| 指标（47 个真实签到码） | v1.3.50 之前 | v1.3.50 之后 |
| --- | ---: | ---: |
| 高置信度且正确 | 38 | 34 |
| 高置信度但错误 | 3 | 0 |
| 标为请核对 | 0 | 8（5 个直接显示正确码，2 个在候选里） |
| 漏掉未找到 | 3 | 2 |

最关键的底线是“高置信度错误归零”：提醒同学点开原图瞄一眼没问题，默默交一个错码不行。

## Bug 2：ASP.NET 整页表单导致“已处理 2/2”却没签上

发完 v1.3.50 后又遇到一次假成功：提交 FIT3162 Studio 01（`BY5YY`）和 FIT2109 Workshop 02 后，确认页显示“已处理 2/2”，回到 Attendance 一看 Studio 01 还是问号。再点提交时两边都被跳过了，因为插件已经把那次点击记成了“已提交”。

问题出在 `extension/content.js`。Monash Attendance 是 ASP.NET 页面，整张网页包在一个 `<form>` 里。原来的 `form.querySelectorAll("button,input[type=submit],input[type=button],a")` 会把页眉和页脚的导航链接全扫进去，谁的文字里沾到 `enter` 就点谁。另外原来先同步 `button.click()` 再 `sendResponse`，整页 postback 刷新时可能直接把 content script 卸载掉，回复根本发不回来。

PR #5（v1.3.51）把“找按钮”和“算成功”两件事都重写了：

- `findSubmitButton()` 优先找可见的真实按钮（`button`、`input[type=submit]`、`input[type=button]`、`input[type=image]`）；`<a>` 标签只认 `href` 以 `javascript:` 或 `#` 开头的回传或页内链接，并明确排除 `logout`、`cancel`、`back`、`home`。
- `FILL_ATTENDANCE_CODE` 改成先带 `describeNode(button)` 回复消息，再在 50 ms `setTimeout` 后触发点击。
- `extension/reconciliation-v3.js` 新增 `checkAttendanceSession()`，每次提交后强制开一个全新后台标签页（`reuse: false`，防止复用旧的 `Units.aspx#<key>` 标签页读到提交前的旧 DOM），只有目标行真的变成 `completed` 才记为已签：

```js
const url = `https://attendance.monash.edu.my/student/Units.aspx#${key}`;
const page = await withTimeout(
  runOnPage(url, extractAttendanceRows, [key], 3, { reuse: false }),
  55000,
  "核对页面超时"
);
```

没验证通过的记录不会锁死，随时可以重试，确认页也改成逐课列出结果和失败原因。两个修复都补了回归测试（`node --test` 从 `172` 个涨到 `177` 个），完整改动在 [PR #4](https://github.com/Waldo0926/monash-attendance-reminder/pull/4) 和 [PR #5](https://github.com/Waldo0926/monash-attendance-reminder/pull/5)。
