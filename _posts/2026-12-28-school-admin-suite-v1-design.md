---
layout: post
date: 2026-12-28 07:20:00 +0800
project: Web & Showcase
description: "The prototype gives each school its own SQLite database, sends absence notices by free Web Push and grades scanned sheets with local RapidOCR. While checking the evacuation list I found it counted absent pupils as safe, and fixed that before any school tried it."
ref: school-admin-suite-v1-design
lang: en
source_checked: 2026-12-28
title: "Roll Call, Notifications and Grading in a School Prototype"
tags: [FastAPI, Vue, SQLite, Web Push, OCR, Architecture]
image: /assets/og/school-admin-suite-v1-design.png
---

> **Anonymization note**: This note covers the engineering design of a school administration prototype built during my internship. Company names, hardware product names, server addresses, ports, private repository details, and real school details have been removed. The system is an unlaunched prototype running only on fictional demo data.

Between 26 and 27 December I built the first working prototype of a K-12 school administration and teaching system with FastAPI, SQLAlchemy, SQLite, and Vue 3. It supports three interface languages, nine staff and family roles (principal, office, finance, nurse, library, counselor, teacher, parent, student), and a dedicated classroom display mode.

When I checked the evacuation list, the prototype counted absent pupils as safe. That made me look again at how roll call, leave requests and the evacuation list fit together.

## A database for each school

Most multi-school backends put every tenant in one shared database with a `school_id` column on every table. For version one I chose the opposite: each school owns its own `school.db` inside a validated per-school directory, initialized on every connection with four pragmas:

```python
for pragma in (
    "foreign_keys=ON",
    "journal_mode=WAL",
    "busy_timeout=5000",
    "synchronous=NORMAL",
):
    cur.execute(f"PRAGMA {pragma}")
```

The upside is straightforward. A forgotten `WHERE school_id = ?` can never leak one school's pupil records to another, backing up or moving a single school is just copying one folder, and SQLite in WAL mode handles single-school concurrency without operating a separate database cluster.

The trade-off is equally clear: schema migrations must loop across every school database (`manage.py upgrade`), and the server currently runs as a single `uvicorn` worker because push delivery and roll-call reminders live in-process. The fictional demo school resets itself every morning after 04:00 and runs completely separate from any real school deployment.

## Sending absence alerts by Web Push

When a teacher submits morning roll call, parents of absent pupils need to hear about it quickly. SMS costs money per message and requires carrier setup, while a native mobile app forces every parent through an app store. Version one uses standard browser Web Push (VAPID): encrypted end to end, free, and delivered even when the browser tab is closed (requiring HTTPS, plus adding to Home Screen on iOS 16.4 or newer).

Three details mattered beyond the basic library call:

1. Strict endpoint allowlisting against SSRF. Push subscription URLs come from the user's browser. Calling `POST` blindly on an untrusted URL turns the server into an internal network scanner. The sender checks `https`, port 443 only, no embedded credentials, `max_redirects = 0`, and allows only known push hosts (Google FCM, Apple Push, Mozilla Push, and Windows Push).
2. Persistent VAPID key and backoff. The server generates one `push-key.pem` on first start (mode `0600`, written atomically). Losing that file forces every phone to re-enable notifications, so `manage.py backup` includes it. Failed pushes retry at `30s`, `120s`, and `600s`, while `404` or `410` deletes stale subscriptions immediately.
3. Gateway HTTP 200 does not mean the phone received it. Push providers only acknowledge accepting the payload. On the office dashboard, an absence notice only flips to "reached phone" after the parent's service worker receives the push and sends back an explicit delivery receipt.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/school-admin-suite-v1-design/school-v1-architecture-and-push-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/school-admin-suite-v1-design/school-v1-architecture-and-push-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Left: per-school SQLite isolation, nine roles, and 8-digit classroom display pairing. Right: SSRF-filtered Web Push with explicit service-worker delivery confirmation.">
    </picture>
  </div>
  <figcaption>Left: per-school SQLite files and 8-digit classroom pairing. Right: SSRF-checked Web Push with phone-side receipt confirmation.</figcaption>
</figure>

## One coordinate system for print and scan

Teachers can build a short worksheet, print it on A4 paper, and scan or photograph completed sheets back in. To keep scan alignment predictable, both layout generation and image reading live in one file (`services/sheets.py`) sharing exact millimeter coordinates (`210 x 297 mm`, straightened at `8 px/mm`):

- Four 6 mm black corner squares and a QR code frame each page. During reading, local adaptive thresholding (`ADAPTIVE_THRESH_MEAN_C`) keeps corner detection working even when a shadow covers half a phone photo.
- Text recognition runs locally through bundled RapidOCR models so student homework images never leave the school server.
- Auto-grading stays conservative on purpose. Only multiple-choice bubbles and numeric answers that match the key with confidence `>= 0.9` receive automatic marks. Chinese, English, and Malay words only produce suggestions for the teacher to verify, because OCR regularly accepts a character missing a stroke. Long answers only display extracted text for manual grading, and parents see nothing until the teacher publishes results.

So far I tested printing, computer-simulated answers, and scan read-back on 24 Chinese sheets and 24 numeric sheets.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/school-admin-suite-v1-design/worksheet-ocr-and-safety-fixes-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/school-admin-suite-v1-design/worksheet-ocr-and-safety-fixes-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Left: A4 millimeter-grid printing, corner-mark rectification, local RapidOCR, and three conservative grading tiers. Right: the emergency headcount fix and classroom display privacy fix.">
    </picture>
  </div>
  <figcaption>Left: shared millimeter coordinates and conservative three-tier grading. Right: two safety and privacy bugs fixed in review.</figcaption>
</figure>

## Linking leave requests to roll call

The second pass linked the daily loop end to end:

- Leave feeds straight into roll call. A parent submits a full-day, late, or early leave request (optionally with a photo of a medical letter), the class teacher approves it, and morning roll call pre-fills that pupil so families never receive a false absence alarm. Before submitting roll call, the screen lists exactly whose parents will be notified, and editing a mistake notifies them of the correction too.
- Pairing a classroom display. Office staff generate a short 8-digit pairing code that binds a classroom browser to display mode (roll call, whiteboard, random picker, timer, pickup calls, emergency notices) without leaving an admin account signed in on a shared screen.
- Permission-scoped global search. `Ctrl+K` on desktop or a button on phones searches pupils (including pinyin), staff, library books, and pages, returning only records the signed-in role is already allowed to see.

## Three problems found in the prototype

Even before any live trial, testing and reviewing every role caught three serious defects:

1. Emergency headcount started from the whole class roster, counting already-absent pupils as accounted for. It now starts strictly from pupils actually present in school and tracks missing names explicitly.
2. The classroom display rendered a pupil's health reminder line on the shared screen visible to the whole room. Medical notes belong to teachers and the school nurse, never on a public board, so that line was removed from display views.
3. Behind a reverse tunnel on the demo deployment, failed login throttling counted all visitors together so one person mistyping a password could lock everyone out. Throttling now tracks per visitor, and demo accounts block password changes, resets, and account deactivation.

## Phones, scanners and handwriting

102 backend tests (including a full route matrix across all nine roles and an upgrade test for migration `0002`), frontend builds, and a Chromium service-worker delivery confirmation test all pass. Several pieces remain ahead:

- Web Push has not been tested on physical iPhones or Android phones yet, and classroom boards and document scanners have not been tried on real hardware.
- Sheet scanning has only run on computer-generated handwriting, not real primary-school handwriting.
- Online payment, SMS gateways, lecture recording, and campus gate cards are feature switches or placeholders only.
- Nothing is deployed with real school data.
