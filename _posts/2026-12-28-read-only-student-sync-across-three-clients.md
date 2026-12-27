---
layout: post
date: 2026-12-28 06:40:00 +0800
project: Monash Hub
description: "Syncing Allocate+, Moodle, WES, attendance, and OnTrack read-only across a Chrome extension, Study Kit's CLI and MCP panel, and an Android app without storing passwords, plus fixing the New Year dual Allocate+ split and false SSO expiry."
ref: read-only-student-sync-across-three-clients
lang: en
source_checked: 2026-12-28
title: "Syncing Timetables and Marks Across Three Clients Without Passwords, and the New Year Allocate+ Split"
tags: [Chrome Extension, MCP, Python, React Native, Privacy]
image: /assets/og/read-only-student-sync-across-three-clients.png
---

At Monash University, personal study data sits across separate portals: Allocate+ for weekly classes, Moodle for assignments and quizzes, WES for official results, WAM, and GPA, a Malaysia campus portal for attendance, and OnTrack for several IT units. Checking everything means juggling four or five tabs, and WES only reports Australian-scale GPA, leaving students to compute CGPA by hand.

Over 26 and 27 December I added read-only personal sync ("My study") to three clients: `/school` on Monash Hub backed by a Chrome extension (#379, #380, #382, #387, #388), `monash-study-kit` 1.24.0 to 1.26.0 (#89, #91, #92, documented in `monash-tools-docs` #50 and #51), and the Android app. Each runtime works differently, yet all three hit the same practical edge cases.

## 1. Hard boundaries before writing any reader

Touching university portals calls for clear limits, written into both code and privacy pages across all three clients:

- Zero password handling. Students sign in on the university's own pages, nothing is injected into login screens, and read-only scripts run only after the page leaves the login screen.
- Data stays on the student's own device: browser `localStorage` for `/school`, owner-only `data/campus/` for Study Kit, and local app storage with Android cloud backup disabled and personal data stripped from export files. Nothing goes to my server. The mainland site build excludes `/school` altogether because its privacy notice promises zero personal data storage.
- Strictly read-only, no form submission. WES readers only open `/wes/exam/results/` and never touch `/wes/enrolment_form/` (which can modify enrolment). Attendance shows the university's own percentages and missing codes without looking up or filling codes. OnTrack never opens comments because reading them flips their read state. Study Kit's remote MCP server refuses `get_class_timetable`, `get_academic_record`, and `get_my_monash`.
- Allocate+ payloads include unallocated options that the university has not released yet and may change. All three clients drop them and keep only allocated classes.
- Attendance and OnTrack are optional. In extension `1.3.0`, host permissions for `attendance.monash.edu.my` and `ontrack.infotech.monash.edu` are requested only if the student clicks to connect them, and neither counts toward missing systems.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/read-only-student-sync-across-three-clients/three-clients-privacy-boundary-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/read-only-student-sync-across-three-clients/three-clients-privacy-boundary-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Diagram comparing Chrome extension, Study Kit CLI and MCP panel, and Android WebView clients alongside the shared read-only privacy rules.">
    </picture>
  </div>
  <figcaption>Three runtimes, one set of boundaries: no script injection on login pages, local-only storage, and no write routes.</figcaption>
</figure>

On Study Kit (#91, #92), one shared HTML renderer (`ui/panel.html`) kept the UI from duplicating. In 1.24.0, timetable and WES commands returned plain text only. Now `get_my_monash` sends every section to `ui/panel.html`, while the five existing tools each render their own slice alongside their previous text output. For AI apps that cannot display MCP Apps panels, `monash my` writes a single owner-only HTML file and opens it in the browser, and `forget` deletes it.

Because WES omits CGPA, all three clients compute CGPA locally from per-unit grades using Monash Hub's grade table, prefixing it with `≈` whenever the per-unit GPA does not match WES's official GPA. Website (#387) and app also share `examTarget.ts` and `ownExams.ts`: calculating the final exam mark sends only the unit code to fetch assessment weights while marks stay local, and hand-entered exams (time, room, seat) deduplicate against Moodle quizzes of the same unit within three hours.

## 2. The New Year Allocate+ split and Melbourne timezone bug

Shortly after shipping, an October 2026 intake student signed in to Allocate+ and saw zero classes for the week of 28 December to 3 January.

Allocate+ runs a separate website per year. All 2026 teaching periods (including October intake, November intake, and Summer semester A) still live on the older `/even/student` site, while 2027 runs on the newer `/odd-student/`. Reading only 2027 dropped every cross-year class.

Supporting both exposed two quirks in the older 2026 site:

- Instead of the newer endpoints, `/even/student` stores allocated classes inside a page variable, requiring a separate small reader script.
- The older site stamps Malaysia campus classes with Melbourne time instead of Malaysian time.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/read-only-student-sync-across-three-clients/allocate-cross-year-and-sso-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/read-only-student-sync-across-three-clients/allocate-cross-year-and-sso-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Left: merging 2026 /even/student and 2027 /odd-student/ between October and March with a Malaysia timezone fix. Right: Android app SSO quiet-read bounce-back, 30-second expiry threshold, and chained background queue.">
    </picture>
  </div>
  <figcaption>Left: reading and merging both Allocate+ years from October to March. Right: avoiding false SSO expiry in the Android app.</figcaption>
</figure>

Across the extension (`monash-hub` #382), Study Kit (#91), and the app, any sync between October and March now opens both sites sequentially, deduplicates overlapping classes, stores each year separately (preserving the last copy and naming the missing year if one fails), and forces Malaysian time for Malaysia classes on the old site. After March 2027, the legacy reader scripts can be deleted.

While touching Moodle readers, I also fixed false failure alerts on units whose lecturers hide marks. Hidden marks no longer count as unread; genuine fetch failures retry twice and name both the unit code and which part failed.

## 3. Stopping false sign-out prompts in the Android app

Testing version `1.2.3` on a phone showed that the app asked students to sign in again much more often than expected. Two things caused it:

1. Background reads for attendance and OnTrack marked a session expired the moment the WebView redirected to university single sign-on, even though a valid SSO session bounces straight back without asking for a password.
2. Moodle, Allocate+, and WES never refreshed on their own, so sitting idle for a few days let their cookies lapse.

Versions `1.2.3` and `1.2.4` changed three things. On launch, signed-in systems refresh in the background on per-system cooldowns (three hours for attendance, OnTrack, and Moodle, half a day for Allocate+, one day for WES) and only count as expired after staying on a login screen for more than 30 seconds. The existing background task visits signed-in portals roughly every 30 minutes to keep SSO alive. Finally, once any single system reads cleanly, stale or previously expired systems are queued in the background automatically (for WES, clicking the passwordless `Current students` gate button first), and manual reads time out after 90 seconds with a clear message instead of spinning forever.

## 4. What still waits for semester data and real devices

Because university break was underway during late December, several paths still rely on synthetic fixtures:

- The 2026 `/even/student` parser was checked against the real site with an account holding a 2026 unit but no allocated classes; allocated dates and rooms on 2026 are covered only by made-up test data so far.
- Attendance active-class rows and OnTrack task lists were tested on mock pages since no live classes or OnTrack tasks were active during the break.
- Study Kit's panel passed 915 tests in Chromium (`1200`, `720`, and `390px`) and a small MCP Apps test host, and `monash my` read all three systems with a real account, but the panel has not yet been opened inside a real AI desktop client.
- Browser optional-permission prompts in extension `1.3.0` cannot be clicked inside automated tests, and the extension is not listed on the Chrome Web Store yet.
- Background keep-alive and chained reads in app `1.2.4` have not yet been tested long-term on OPPO or similar phones, and session lifetime still depends on the university's SSO timeout.
