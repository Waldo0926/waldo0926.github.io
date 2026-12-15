---
layout: post
date: 2026-12-09 12:00:00 +0800
project: AI & Data
description: "Replacing a mismatched Chinese ASR container on a 12-core CPU host with offline mesolitica/conformer-medium: model A/B testing, dual-threshold silence gating, 5 s sliding windows, N-best boosting, and zero-driver keyword sync."
ref: cpu-offline-malay-asr-tuning
lang: en
title: "Running Offline Malay Streaming ASR on CPU: Filtering, Sliding Windows, and False Positives"
tags: [Python, ASR, PyTorch, WebSocket, Linux]
image: /assets/og/cpu-offline-malay-asr-tuning.png
---

> **Anonymization note**: Host addresses, service ports, table names, and endpoint paths in this write-up are anonymized; no vendor, site, or proprietary source code is disclosed.

An on-site audio pipeline kept missing Malay keywords because the containerised ASR service shipped with a Chinese `paraformer-large` model. It transcribed room speech fine, just turned Malay phrases into phonetic Chinese characters.

On a 12-core Ubuntu box with no discrete GPU, I replaced that container with a standalone Python WebSocket server running `mesolitica/conformer-medium` on CPU, keeping the same streaming JSON and 16 kHz PCM handshake so the Java backend needed zero code changes.

## 1. Model A/B testing and true offline startup

Before settling on weights, I ran an A/B check on live audio between `mesolitica/conformer-medium` and `mesolitica/conformer-medium-mixed`. The pure Malay `conformer-medium` model gave cleaner hypotheses on target phrases in this environment, so I kept it and removed the mixed directory from disk.

The original container tried to reach ModelScope at boot, which stalls on an isolated LAN. After freezing `model.pt`, `malay-stt.model`, and `malay-stats.json` into a local directory, I pinned both HuggingFace offline flags in the launch script:

```bash
export HF_HUB_OFFLINE=1
export TRANSFORMERS_OFFLINE=1
exec python3 server.py
```

The systemd unit binds to the Docker bridge IP (`172.20.0.1:10097`). Because systemd can start this unit a second or two before Docker creates the bridge on a cold boot, the script polls `ip -4 addr show` for up to 15 seconds until the bind IP exists. I also changed the CRLF check at the top of the script so it only runs `sed -i` when `\r` bytes are actually present.

## 2. Thread budget, frame alignment retries, and legacy config flags

Six audio channels stream 16 kHz mono int16 PCM continuously. Letting PyTorch grab all 12 cores per worker causes thread contention and latency spikes, so I capped PyTorch at 4 intra-op threads with a 6-worker `ThreadPoolExecutor` and added a 30 second `MAX_SEGMENT_BYTES` ring buffer cap per stream.

For `malaya-speech`'s Conformer (`hop=160`, `time_reduction=4`), input length must be a multiple of 640 samples (40 ms). Even with pre-alignment, boundary frames can occasionally trigger a `key_padded_mask` or shape assertion inside the model, so `transcribe_pcm` catches those exceptions and trims by `HOP_LENGTH` (160 samples) up to four times instead of crashing the worker:

```python
FRAME_ALIGN_SAMPLES = 160 * 4
for _ in range(TIME_REDUCTION):
    if len(audio) <= FRAME_ALIGN_SAMPLES:
        break
    audio = audio[:-HOP_LENGTH]
    try:
        return _decode_audio(audio, beam_width, keywords)
    except (AssertionError, RuntimeError):
        continue
```

One integration gotcha on the backend side: even after switching `ASR.engine` to the new server, the old ASR `isUse` flag in the backend config had to stay `true`. Turning it off silently disabled the backend's 7 second segmenting and recording finalisation code path.

## 3. Preprocessing and dual-threshold silence gating

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/cpu-offline-malay-asr-tuning/asr-pipeline-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/cpu-offline-malay-asr-tuning/asr-pipeline-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Five-stage offline CPU streaming Malay ASR pipeline: 6x 16 kHz PCM streams, 100 Hz HPF and dual-threshold silence gate, 5.0s sliding window, offline Conformer decoding, and segment merge with 30s raw-TCP keyword sync">
    </picture>
  </div>
  <figcaption>End-to-end CPU audio signal pipeline for 6 concurrent 16 kHz PCM channels using <code>mesolitica/conformer-medium</code>.</figcaption>
</figure>

Before inference, raw PCM bytes go through DC offset removal (mean subtraction) and a 4th-order 100 Hz zero-phase Butterworth high-pass filter (`scipy.signal.sosfiltfilt`) to strip AC hum and low-frequency fan rumble.

Next comes a dual-threshold silence gate (`peak < 0.025`, or `rms < 0.026 and peak < 0.09`). Using both RMS and peak matters in real rooms: steady fan noise has low RMS and low peak, while a sudden short shout can still have a low whole-window RMS but a high peak. Checking the newest tail slice first lets quiet rooms skip the full 5 second neural network pass completely:

```python
def preprocess_audio(pcm_bytes: bytes):
    audio = np.frombuffer(pcm_bytes, dtype=np.int16).astype(np.float32) / 32768.0
    if audio.size == 0:
        return audio, 0.0, 0.0
    audio = audio - float(np.mean(audio))
    audio = sosfiltfilt(_HPF_SOS, audio).astype(np.float32)
    rms = float(np.sqrt(np.mean(audio * audio)))
    peak = float(np.max(np.abs(audio)))
    return audio, rms, peak
```

## 4. Sliding window, N-best boosting, and stream merging

Fixed 0.8 s chunks sliced words in half on CPU. Switching to a 5.0 s rolling context stepped every 0.5 s (starting inference once 0.8 s is buffered, with 0.8 s carry overlap across segments) gave the Conformer enough context while keeping latency responsive.

Online passes decode with `beam_width=5` and final offline passes use `beam_width=8`. Inside `select_best_hypothesis`, two thresholds keep noisy rooms from hallucinating text while rescuing low-ranked keyword hits:

```python
empty_prob = max((p for t, p in parsed if not t), default=0.0)
best_text, best_prob = max(nonempty, key=lambda x: x[1])
if empty_prob >= 0.55 and best_prob < 0.15:
    return ""

min_prob = max(best_prob * 0.25, 0.0015)
viable_kw = [(t, p) for t, p in nonempty if p >= min_prob and any(kw in t for kw in keywords)]
if viable_kw:
    return max(viable_kw, key=lambda x: x[1])[0]
```

Consecutive identical 0.5 s steps are suppressed before sending JSON, and at segment end `merge_segment_texts` merges unique words from the online stream with the higher-beam offline pass so boundary words are not lost.

## 5. Zero-driver keyword refresh, false positives, and tuning summary

Instead of installing a third-party MySQL Python driver or restarting the ASR service on every dictionary edit, a background thread speaks the minimal MySQL handshake over a raw TCP socket every 30 seconds to pull active keywords from `127.0.0.1:3348`.

To cut false alarms in occupied rooms, I stripped short everyday conversational words from the active list, kept a 10 second backend deduplication cooldown per channel, and trimmed 3.682 s of dead silence from the alert playback WAV (11.744 s down to 8.062 s).

| Setting or metric | Value in production | Why |
| --- | --- | --- |
| Model and device | `mesolitica/conformer-medium` (CPU) | Beat `-mixed` in A/B test; runs offline |
| Threading and workers | `torch_threads=4`, `workers=6` | Avoids contention across 6 streams on 12 cores |
| Rolling window | `5.0 s` window, `0.5 s` step, `0.8 s` start & carry | Full-word context without 5 s startup lag |
| High-pass and silence gate | `100 Hz` 4th-order HPF; `peak 0.025 / rms 0.026 / gate 0.09` | Cuts fan rumble while keeping short shouts |
| Decoding and memory | Online beam `5`, offline `8`, `30 s` cap (~1 GB RAM) | All 6 streams online with zero GPU required |

Follow-up: the window, thresholds and the table above changed again over the next day. See [Offline Malay Keyword Alarms, Round Two](/2026/12/10/malay-asr-round-two/).
