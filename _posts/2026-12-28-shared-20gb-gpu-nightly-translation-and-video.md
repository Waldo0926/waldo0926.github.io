---
layout: post
date: 2026-12-28 07:00:00 +0800
project: Infra & GPU Ops
description: "Sharing one 20 GB GPU between nightly gemma4:26b translation for Monash Hub (17 to 19 GB VRAM) and daytime Blender rendering or AI video upscaling: pace.py waiting instead of failing, restoring 8,814 rows from backup, and a rootless flock wrapper with crash recovery."
ref: shared-20gb-gpu-nightly-translation-and-video
lang: en
source_checked: 2026-12-28
title: "Sharing One 20 GB GPU Between Nightly Local Translation and Daytime Video Renders"
tags: [GPU, Ollama, Linux, Systemd, Python, Bash]
image: /assets/og/shared-20gb-gpu-nightly-translation-and-video.png
---

> **Anonymization note**: This note involves a shared 20 GB GPU workstation used during my internship. Company names, server aliases, internal domains, real file paths, and private repository details have been removed, and scripts or service names are rewritten as generic examples.

A single 20 GB GPU workstation has to serve two incompatible jobs. During the day it runs Blender renders and AI video upscaling, where the upscaler checks free VRAM once at startup and needs at least 16 GB free, alongside a lighter Ollama service that loads 5 to 9 GB models on demand for daytime text queries. At night I wanted the same card to translate Monash Hub Handbook units and official pages locally with `gemma4:26b`, which holds 17 to 19 GB of VRAM once loaded.

Without coordination, either the video job refuses to start because VRAM is full, or stopping the batch model server causes the translation pipeline to hit connection refused and mark an entire hour of sentences as untranslatable.

On 27 December I added matching yield-and-resume logic on both sides (`monash-hub` #393 on the translation side and a rootless GPU wrapper on the workstation).

## 1. Translation side: treat downtime as waiting, stop at 07:00

Monash Hub's translator was originally written for hosted APIs, where repeated connection errors mean the provider is down and the pass should abort. On a shared workstation, a missing model server usually means a video render is running.

In `monash-hub` #393 I added `crawler/translate/pace.py` (enabled with `TRANSLATE_LOCAL_GPU=1`) and `deployment/nightly-translate.sh` driven by a systemd timer starting at `00:30`:

- Before translating a target, `pace.wait()` checks Ollama's `/api/ps` (which responds without loading any model) and caches a healthy result for 20 seconds.
- When the model server is gone, the translator does not fail the string. It logs once, sleeps five minutes, and retries until the server returns, losing no sentences.
- The nightly script reads `TRANSLATE_NIGHT_ENDS` (default `07:00`) and passes the remaining budget as `--max-minutes`. When time expires, `OutOfTime` ends the pass cleanly between targets so the next night picks up where it left off.
- One night without the GPU can just be a long render. The wrapper counts consecutive unavailable nights in `nights-without-model` and only emails an alert on the third straight night (`nights == 3`).

Two real Ollama and model quirks came up right away:

First, Ollama 0.40 misreported GPU memory in `/api/ps`. I initially planned to inspect the VRAM fraction returned by `/api/ps`, yet for `gemma4:26b` Ollama reported `0.95 of 1.28 GB` while the card was holding 18 GB. `_ready()` now checks only that `/api/ps` returns valid JSON and ignores the memory ratio.

Second, Gemma 4 enables chain-of-thought reasoning by default through Ollama's OpenAI-compatible endpoint. Matching `gemma-?4` now sends `reasoning_effort="none"`, with a `<think>...</think>` stripper kept as fallback.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/shared-20gb-gpu-nightly-translation-and-video/gpu-vram-time-sharing-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/shared-20gb-gpu-nightly-translation-and-video/gpu-vram-time-sharing-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Timeline of 20 GB VRAM sharing: nightly 00:30 to 07:00 translation, video preemption stopping the batch model and unloading idle models while translation waits in 5-minute intervals, and automatic restoration after exit or crash.">
    </picture>
  </div>
  <figcaption>Sharing 20 GB VRAM: video jobs clear 16+ GB before starting, translation waits silently, and the card returns when video work ends.</figcaption>
</figure>

## 2. Preventing offline-model overwrites and restoring from backup

Before turning on nightly retranslation, I had to clean up an incident from 17 December: running the CLI without `--engine` defaulted to the offline small model and stamped its engine name across every unit row, even though most sentences inside were still from the chat model.

PR #393 added three safeguards:

- The offline model can no longer overwrite rows translated by a chat model.
- `--upgrade` records the specific string IDs (`data["others"]`) produced by another engine and retranslates only those strings instead of redoing good chat-model sentences.
- `crawler.translate.restore` reloads machine translations from a JSONL database backup without touching human-edited rows, marking any strings absent from the backup in `others` for the next `--upgrade` run.

Rehearsing the restore on a database copy put back `8,814` rows with human rows untouched. A real-GPU dry run on 27 December translated `562` strings from 12 units and 3 official pages in about `160` seconds without writing to production.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/shared-20gb-gpu-nightly-translation-and-video/translation-guard-and-restore-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/shared-20gb-gpu-nightly-translation-and-video/translation-guard-and-restore-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Left: how pace.py separates temporary GPU preemption from a three-night outage. Right: protecting chat-model rows, tracking others string IDs for --upgrade, and restoring 8,814 rows from backup.">
    </picture>
  </div>
  <figcaption>Left: waiting through renders while alerting after three dead nights. Right: preventing engine downgrade and restoring backups.</figcaption>
</figure>

## 3. Video side: borrowing the card with `gpu-video` and returning it after crashes

On the workstation I wrote a rootless Bash wrapper (called `gpu-video` here) paired with a one-minute user systemd timer:

```bash
gpu-video run blender -b scene.blend -a
gpu-video status
```

All state transitions run under a single `flock` file lock:

1. Job tracking with start times: each run writes `ps -o lstart= -p $$` into a state directory. Checking active jobs compares both PID and start time so a recycled PID is never mistaken for a still-running render.
2. Marker file before stopping: `stop_service()` touches `stopped-by-gpu-video` **before** calling `systemctl --user stop ollama-batch`. If the wrapper dies mid-stop, the next timer check still knows it was stopped automatically. Conversely, if someone stops the service by hand, the marker does not exist and the timer leaves it stopped.
3. Unloading idle daytime models: the lighter daytime Ollama stays up, while `gpu-video` lists loaded models via `/api/ps`, sends `keep_alive: 0` for each, and polls up to 10 seconds until VRAM clears so the upscaler sees 16+ GB free at startup.
4. Process-group signal forwarding: turning on job control (`set -m`) puts the wrapped command in its own process group and forwards `TERM`, `INT`, and `HUP` to `-$child`, preventing Ctrl+C from leaving orphan render processes behind.
5. One-minute fallback timer: `gpu-video check` detects background Blender or upscaler commands launched without `gpu-video run`, and restarts `ollama-batch` once all video work finishes, even after a crash or `kill -9`.

One Bash pitfall worth keeping in mind: under `set -o pipefail`, running `ps -eo args= | grep -vE ... | grep -q ...` can fail intermittently because `grep -q` exits on the first match, closing the pipe and sending `SIGPIPE` to `ps`. Redirecting a plain `grep -E ... >/dev/null` avoids the false negative.

## 4. Known gaps and what is not yet live-tested

- The daytime Ollama service stays running, so a user query arriving mid-render can still load a 5 to 9 GB model onto the card.
- Always-on containers like ComfyUI cannot be detected by process name alone; scripts submitting jobs to them must wrap the submission with `gpu-video run`.
- On the evening of 27 December, the overseas server enabled the model gateway and nightly `00:30` to `07:00` translation timer (the mainland build carries the same code with the timer left off), and the GPU workstation enabled the one-minute `gpu-video` timer wired into the upscaler with one live stop-and-restart check verified. A full end-to-end mid-run preemption during a live nightly translation pass still needs to be observed over the next few nights.
