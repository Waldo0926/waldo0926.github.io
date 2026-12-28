---
layout: post
date: 2026-12-28 07:40:00 +0800
project: Web & Showcase
description: "Running trilingual CPU int8 Whisper meeting translation alongside GPU Ollama on one 20 GB Linux host, enforcing member-checked WebSocket chat media and per-account CRM privacy (including import duplicate probes), and automating 40 pages of pure Chinese and English handbook screenshots."
ref: local-whisper-team-chat-and-bilingual-handbook
lang: en
source_checked: 2026-12-28
title: "Local Whisper Meeting Translation, Team Chat Privacy, and Pure-English Handbook Screenshots"
tags: [FastAPI, Expo, Whisper, Ollama, WebSocket, Playwright]
image: /assets/og/local-whisper-team-chat-and-bilingual-handbook.png
---

> **Anonymization note**: Company names, product names, staff names, server addresses, internal ports, real file paths, and private repository details have been removed. Roles and sample data are rewritten generically.

During my internship I maintain an internal FastAPI and Vue 3 management system alongside an Expo React Native mobile app. After a team training session, four requests arrived together: a meeting assistant that detects and translates Chinese, English, and Malay live while letting staff type their own to-dos and generate AI minutes; an internal team chat so work images and documents stop sitting in personal messaging apps; per-account customer directory privacy so colleagues do not worry about others browsing their leads; and splitting a mixed bilingual training guide into separate Chinese and English editions with matching screenshots.

None of these could add paid cloud API bills, and the Linux host has only one 20 GB GPU already busy running local Ollama (`qwen3.5:9b`) and occasional video renders.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/local-whisper-team-chat-and-bilingual-handbook/local-ai-meeting-pipeline-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/local-whisper-team-chat-and-bilingual-handbook/local-ai-meeting-pipeline-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Local meeting assistant pipeline: browser 5-second WebM and mobile 6-second expo-audio chunks go to loopback CPU int8 Whisper (0 VRAM), then GPU Ollama for trilingual translation and merged minutes, with three deployment bugs listed below.">
    </picture>
  </div>
  <figcaption>Audio transcription stays on CPU int8 while GPU VRAM remains free for Ollama translation and minutes.</figcaption>
</figure>

## 1. Putting Whisper on CPU int8 so Ollama keeps the GPU

I first tried placing `faster-whisper-medium` on the GPU next to Ollama and hit three problems in ten minutes:

1. PyAV 19.1.0 broke `faster-whisper==1.2.1` audio decoding. A 1-second test WAV immediately raised `open() got an unexpected keyword argument 'metadata_errors'`. Instead of pinning an older PyAV wheel, I bypassed PyAV and decoded uploads to 16 kHz mono float32 numpy arrays through an `ffmpeg` subprocess pipe.
2. Reusing a static `ffmpeg` binary from another service directory hit `Permission denied` because it lacked execute bits. Installing `imageio-ffmpeg` inside the speech service's own virtualenv removed any dependence on host PATH setup.
3. The virtualenv lacked CUDA 12's `libcublas.so.12`, and even with cublas installed, keeping a second model resident would fight Ollama and video jobs for 20 GB of VRAM. Switching to `WHISPER_DEVICE=cpu` and `WHISPER_COMPUTE_TYPE=int8`, paired with Silero VAD and a 5-minute idle unload thread, brought VRAM usage to zero, stayed responsive for 5 to 6 second live chunks, and freed RAM between meetings.

The speech service binds strictly to loopback. On the web client, `MediaRecorder` posts 5-second WebM chunks to `POST /api/v1/meetings/{id}/chunk` while keeping a full recording in memory to upload on stop. On the mobile app, installing official `expo-audio` (bumping `native.json` from runtime 1 to runtime 2 and adding `RECORD_AUDIO`) adds both rolling 6-second live translation and uninterrupted full recordings, while letting staff type timestamped notes alongside. Clicking "Generate AI Minutes" sends both the transcript and manual notes to local Ollama so personal action items stay in the summary.

## 2. Keeping chat media and customer contacts genuinely private

Once internal chat and CRM records go live, missing one indirect endpoint breaks isolation.

The backend already kept a `PRIVATE_UPLOADS` list so direct requests to `/uploads/<folder>/` always return 404. Adding `chat` (alongside `feedback` and `meetings`) forces every image, video, and PDF through `GET /api/v1/chat/files/{stored_name}`, which verifies that the caller is a system admin, the uploader, or a member of a `ChatRoom` containing a non-recalled message referencing that file. Real-time delivery runs on an in-process FastAPI WebSocket map authenticated by JWT plus `token_version`, backed by a 15-second poll fallback on mobile for Wi-Fi to cellular handovers.

For the customer directory, sales staff hesitate to log contacts when peers can browse or export them. I added `owner_user_id` to `Customer`, backfilled existing records from creation audit logs first and earliest quotations or activities second, and checked full-directory access through one helper (`can_view_all_customers`): only the executive approver, department manager, finance, warehouse (for dispatch), and system admin see all customers, while regular accounts see only their own.

One easy side channel to miss is bulk import duplicate detection. If you only filter `GET /api/v1/customers`, colleague B can paste an organization name or phone number into the import parser and learn from a "duplicate of existing record" warning that colleague A already owns that contact. Scoping `_annotate_duplicates` and `/import/commit` to the caller's visible customer query, alongside overview, detail, edit, activities, funnel analytics, and global search, closed that leak.

An existing AST test (`test_alter_specs_have_no_duplicate_tables`) also caught a subtle migration mistake in CI. I had appended a second `"customers"` key to the bottom of `ALTER_SPECS` in `main.py`, which silently overwrites the first entry in Python. Merging `owner_user_id` into the original `"customers"` block brought all 216 backend tests green.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/local-whisper-team-chat-and-bilingual-handbook/privacy-chat-and-handbook-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/local-whisper-team-chat-and-bilingual-handbook/privacy-chat-and-handbook-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Top: access isolation matrix across chat attachments, CRM lists, global search, and import duplicate checks. Bottom: three-stage screenshot pipeline from throwaway SQLite and Playwright JSON interception to 40 pure-language handbook pages.">
    </picture>
  </div>
  <figcaption>Top: enforcing chat and CRM boundaries across lists, search, and import probes. Bottom: capturing 40 bilingual handbook pages with zero live data.</figcaption>
</figure>

## 3. Splitting a mixed bilingual deck into pure Chinese and English editions

The first training site stacked Chinese and English text together on every page while keeping Chinese-only screenshots. Once colleagues started using it as a daily reference, English-speaking staff struggled to match English steps to Chinese buttons.

Splitting the static site (`index.html`, `app.js`, `styles.css`, `slides.js`) into a header switcher with `?lang=zh` and `?lang=en` deep links persisted in `localStorage` took under an hour. Capturing 40 pages of clean English screenshots took three specific tricks:

First, zero live data. I packed the latest build into a throwaway temporary directory on the server with a fresh SQLite file on a local temporary port, seeded fictional organizations, transcripts, chats, and records, captured 19 English pages and 6 updated Chinese pages over an SSH tunnel with Playwright, and deleted the temporary directory immediately.

Second, fixing Chinese seed names inside English screenshots. Switching a separate school prototype preview to English translated every button and heading, yet seeded class names and fictional student names in the database stayed in Chinese. Editing DOM text after render raced with Vue reactivity and missed longer phrases. Intercepting API responses in Playwright via `page.route('**/api/**', ...)` and mapping those fictional strings before Vue mounted produced clean English screenshots every time.

Third, capturing mobile screenshots without booting an emulator. Exporting the Expo app once with `npx expo export --platform web`, serving it behind a 30-line Node proxy backed by `e2e/fixtures.json`, and clicking bottom tabs at phone viewport width captured the full English mobile set in 15 seconds.

## 4. What is still left to test

- Adding `expo-audio` bumped the mobile app from runtime 1 to runtime 2 and requires a new APK build. Typecheck, lint, and 48 unit tests pass, while long recordings and 6-second live translation have not yet been tried on a physical phone.
- CPU int8 Whisper responded cleanly on a 1-second test clip, though queuing latency when several meetings stream chunks simultaneously has not been load-tested yet.
- Handbook screenshots still run on demand via script, so new modules require keeping the demo seed script up to date.
