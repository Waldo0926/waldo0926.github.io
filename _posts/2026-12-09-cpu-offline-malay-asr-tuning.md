---
layout: post
date: 2026-12-09 12:00:00 +0800
project: Server Ops
description: "Replacing a mismatched Chinese ASR container with an offline Malay conformer model on a 12-core CPU host: thread limits, 100 Hz high-pass filtering, 5 s sliding windows, and cutting false alarms."
ref: cpu-offline-malay-asr-tuning
lang: en
title: "Running Offline Malay Streaming ASR on CPU: Filtering, Sliding Windows, and False Positives"
tags: [Python, ASR, PyTorch, WebSocket, Linux]
image: /assets/og/cpu-offline-malay-asr-tuning.png
---

An on-site audio pipeline kept missing Malay keywords because the containerised ASR service shipped with a Chinese `paraformer-large` model. It transcribed background speech fine, just in the wrong language.

On a 12-core host with no discrete GPU, I swapped it for a standalone Python WebSocket server running `mesolitica/conformer-medium` on CPU, keeping the same streaming JSON and 16 kHz PCM handshake so the upstream Java backend needed no code changes.

## Making offline startup actually offline

The original container checked ModelScope on startup, which breaks on an isolated LAN. After downloading the model snapshot (`model.pt`, `malay-stt.model`, and `malay-stats.json`) onto local disk, I pinned both HuggingFace offline flags inside the launch script before starting Python:

```bash
export HF_HUB_OFFLINE=1
export TRANSFORMERS_OFFLINE=1
exec python3 server.py
```

The systemd unit runs as a normal user on the host and binds to the Docker bridge IP (`172.20.0.1:10097`). Because systemd can start the ASR service before Docker finishes bringing up the bridge interface on a cold boot, the start script polls `ip -4 addr show` for up to 15 seconds until the bind IP is present.

I also removed an unconditional `sed -i` CRLF rewrite from the top of the script so it only edits itself if `\r` bytes are actually detected.

## CPU thread budget and frame alignment

Six audio channels stream 16 kHz mono int16 PCM continuously. Letting PyTorch grab all 12 cores per worker causes heavy thread contention and latency spikes under load.

Capping PyTorch at 4 intra-op threads with a 6-worker `ThreadPoolExecutor` kept CPU usage steady while serving all six streams.

For `malaya-speech`'s Conformer (`hop=160`, `time_reduction=4`), input length has to be a multiple of 640 samples (40 ms). Aligning every window and step size cleanly avoids silent shape mismatches:

```python
FRAME_ALIGN_SAMPLES = 160 * 4
ONLINE_CHUNK_SAMPLES = max(
    FRAME_ALIGN_SAMPLES,
    int(SAMPLE_RATE * ONLINE_SEGMENT_SEC) // FRAME_ALIGN_SAMPLES * FRAME_ALIGN_SAMPLES,
)
```

I also added a 30 second `MAX_SEGMENT_BYTES` ring buffer cap per stream so long background noise never grows memory unboundedly.

## From fixed chunks to a 5 s sliding window

Fixed 0.8 s chunks cut words in half and ruined accuracy on CPU. Switching to a 5.0 s rolling context stepped every 0.5 s (starting inference once at least 0.8 s of audio has buffered) gave the Conformer enough context to decode full phrases without waiting 5 seconds for the first result.

Three small signal steps made a bigger difference than tuning beam width:

- **100 Hz Butterworth high-pass filter**: running `scipy.signal.sosfiltfilt` strips AC hum, fan rumble, and low-frequency room echo before inference.
- **Tail silence skip**: if the newest 0.5 s frame is below the energy gate, skip running the neural net on repeated buffer states.
- **Line deduplication**: consecutive 0.5 s steps often repeat the same trailing phrase, so identical consecutive hypotheses are suppressed before emitting WebSocket JSON.

## Cutting false positives in real rooms

Enabling N-best candidate boosting helped catch target phrases in noisy rooms, but short everyday Malay words (common two-syllable exclamations or single verbs) still fired false alarms during normal conversation.

Two adjustments brought false triggers down without breaking responsiveness:

1. Removing ambiguous 1-syllable and high-frequency conversational words from the active keyword list, while keeping multi-word or domain-specific phrases and setting a 10 second deduplication cooldown per channel.
2. Trimming 3.682 s of dead silence out of the alert playback WAV file (shrinking it from 11.744 s to 8.062 s), so when a room plays a warning prompt it does not tie up the audio channel with blank silence.

All six channels now reconnect automatically after boot and run inside roughly 1 GB of host RAM with no GPU required.
