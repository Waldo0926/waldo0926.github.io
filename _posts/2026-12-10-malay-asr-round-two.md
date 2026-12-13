---
layout: post
date: 2026-12-10 17:30:00 +0800
project: Server Ops
description: "A follow-up to the offline Malay ASR post: wind and impact noise turning into keywords, short words lost in a 5 s window, server.py overwritten by another script, two new filters for steady noise and building-wide broadcasts, and alarm audio files that were wrong or contained keywords."
ref: malay-asr-round-two
lang: en
title: "Offline Malay Keyword Alarms, Round Two: Wind Noise, Missed Short Words and an Overwritten server.py"
tags: [Python, ASR, Signal Processing, MySQL, Linux]
image: /assets/og/malay-asr-round-two.png
---

> **Anonymization note**: Host addresses, service ports, table names, and endpoint paths in this write-up are anonymized; no vendor, site, or proprietary source code is disclosed.

The [previous post](/2026/12/09/cpu-offline-malay-asr-tuning/) described the state at noon on 9 Dec: `mesolitica/conformer-medium` running on CPU with a dual-threshold silence gate and N-best keyword boosting. Over the next day the service went through three more rounds of changes, so the parameter table in that post is out of date. This post covers what happened after.

The server keeps an ops log, `OPS_CHANGELOG.md`, with the time, backup path and check result of every change. The times and numbers below come from it.

## 1. Afternoon false alarms: wind and impacts became keywords

Between 14:46 and 14:55 on 9 Dec nobody was talking in the room, but the system raised `tolong` and `bodoh` a few times, plus a PM10 spike alarm at 14:49.

I pulled the recordings of those alarms (#134 to #139) and ran a spectrum check and an N-best replay. Four problems showed up:

- In #136 and #138 the RMS in the 300 to 3400 Hz speech band was only 0.0097 to 0.0110, while 20 to 250 Hz made up 49% to 54% of the energy. That is wind on the microphone and things hitting the floor. The old gate mostly looked at peak, so one impact was enough to pass `0.025 / 0.09`.
- The keyword boost floor in `select_best_hypothesis()` was `0.0015`. In a noise segment the blank probability is high, and a 0.15% candidate could still be promoted to a keyword.
- The streaming path pushed a single-window hit straight to the Java backend, and there was no cooldown after an alarm, so the speaker's own output could be picked up again.
- The `funasr_recognition` table had an everyday word, `lauk` (side dish), switched on. The PM10 growth rule had `trigger_times_threshold=1`, so one noisy sample was enough.

I added five checks to `server.py`:

- High-pass raised from 100 Hz to 150 Hz.
- Multi-frame VAD on the 300 to 3400 Hz band: at least 10 consecutive 20 ms frames above 2.6 times a per-device adaptive noise floor.
- A low-band ratio check: if `sp / (low + sp)` is below 0.42, where `low` is 20 to 250 Hz, the segment is dropped.
- Probability floors of `MIN_TRANSCRIPT_PROB=0.08`, `MIN_KEYWORD_PROB=0.12` and `MAX_EMPTY_FOR_KW=0.25`. A streaming hit needs 0.28 in one window, or a hit in two windows in a row.
- 6 seconds of echo cooldown after a keyword alarm.

The forced 0.0015 boost is gone and keyword matching now uses a whole-word regex.

On the database side, `lauk` was set to `flag=0`, the keyword rule cooldown went from 10 s to 20 s, and the PM10 rule now needs two readings over the limit in a row. Replaying #134 to #139 through `server.transcribe_pcm` gave zero false alarms.

## 2. Evening misses: a 5 s window diluted a 1 s word

With the tighter gates, a colleague tested under two monitors between 17:30 and 17:49 and some words were not reported. The rules were fine, since `pukul` at 17:32 and 17:38 and `anjing` at 17:40 all fired. The misses came from four things stacking up:

1. In CPU mode the streaming window `ONLINE_SEGMENT_SEC` defaulted to 5.0 s. Shout a 1 second word and the other 4 seconds are room noise, so the probability dropped to 0.12 to 0.15, right under the new floor.
2. At 17:36:39 and 17:36:41 two windows both hit `bodoh` (0.145 and 0.124), which should have passed the two-window check. The 0.5 s window between them returned `buluh`, and the old logic cleared `pending_online_kw` as soon as it saw a non-keyword.
3. The test word `babi` was `flag=0` in the database, so #215 could never match.
4. The devices hang 3 to 4 metres up on the ceiling. The afternoon values `HPF=150Hz` and `VAD_ABS_FRAME_RMS=0.038` were too strict for normal speech further away.

The 19:02 calibrated version changed these:

| Parameter | 14:46 anti-false-alarm | 19:02 calibrated |
| --- | --- | --- |
| `ONLINE_SEGMENT_SEC` | 5.0 s | 2.5 s |
| High-pass | 150 Hz | 100 Hz |
| `VAD_ABS_FRAME_RMS` | 0.038 | 0.028 |
| `VAD_SNR_MULT` | 2.6 | 2.2 |
| `VAD_MIN_ACTIVE_FRAMES` | 10 | 8 |
| `MIN_KEYWORD_PROB` | 0.12 | 0.07 |
| `ONLINE_INSTANT_KW_PROB` | 0.28 | 0.16 |
| `MAX_EMPTY_FOR_KW` | 0.25 | 0.35 |
| `ONLINE_CONFIRM_WINDOW` | none | 3.5 s |

`ONLINE_CONFIRM_WINDOW` keeps a candidate keyword for 3.5 seconds even if another word appears in between. `babi` was switched back on.

Checking was again an offline replay. The 14:46 false alarm samples stayed at zero, and #215 (`babi`), #220 (`anjing`), #224 (`anjing` and `pukul`) and a `tolong` clip were all detected.

The gates went tight and then loose in one day because in the afternoon I only had false alarm samples, and the missed-word samples only came in the evening. Tuning against one side alone is an easy way to overshoot.

## 3. 48 false alarms the next morning: server.py was rolled back

On the morning of 10 Dec there were 28 false alarms between 05:51 and 06:28 and 20 more between 07:46 and 08:36. The first window lines up with the Subuh (dawn prayer) broadcast, when speakers across the building are playing.

The running `server.py` was no longer the 19:02 version:

```text
2026-12-09 23:10~23:13  server.py replaced by the 15:01 version (27302 bytes, before the anti-false-alarm work)
                        19:02 calibrated version renamed to server.py.~1~ (35455 bytes)
2026-12-10 08:30/08:45  another write: keyword-confirm-v2 built on the 15:01 version (29583 bytes)
```

A `.~1~` suffix is what GNU `cp` or `mv` leave behind with `--backup=numbered`, so another person's script had replaced the file as root. A colleague in China maintains this service on the same box, and both sides were editing the live file without knowing about each other.

I first backed up the 08:45 version in full, since I did not know what had been added to it, then restored the 19:02 version from `server.py.~1~` and built on top of that. The versions were told apart by byte size and modification time. Afterwards the colleague and I agreed who looks after `server.py`, so the two sides no longer overwrite each other.

## 4. Two new filters: steady water noise and building-wide broadcasts

Two kinds of the morning's 48 false alarms would have got past the 19:02 version as well.

The first was shower water and exhaust fans. The sound is loud enough and sits inside the speech band, but it is very steady.

I added a smoothness check to `has_speech_activity` (Layer A+):

```python
# frame RMS percentiles and coefficient of variation
if p20 >= 0.025 and p90 / p20 < 1.45 and cv < 0.22:
    return False  # steady broadband noise, not sent to ASR
```

Speech makes frame energy jump around a lot, so `p90 / p20` ends up well above 1.45. Water and fans are close to a flat line.

The second was broadcasts. The dawn prayer and PA announcements reach devices in several rooms at once. `_is_cross_room_pa_broadcast` (Layer D) counts how many physical room groups report within a 10 second window. Rooms are grouped by location into toilets, the ironing room, the bag room and the rest room. If 3 or more different groups hit within 10 seconds and every confidence is under 0.30, it is treated as a broadcast and dropped on both the streaming and offline paths. Someone actually shouting in one room usually hits only one group, with a higher confidence, so the rule does not swallow it.

The last one was in the backend. The Java side matches keywords by substring, so an ASR output of `sosial` raises an alarm because it contains `sial`.

There is no backend source to change, so I added `_scrub_partial_kw_substrings` on the ASR side. When `select_best_hypothesis` has no whole-word keyword, ordinary words that contain a keyword substring are removed from the text before it goes to the backend.

## 5. The alarm audio needs to go through ASR too

Besides keyword alarms, the system has crowding and smoke alarms, and when one fires a device on site plays a Malay voice clip. Three problems with those clips came up.

**Every alarm was silent.** All 6 rules in `alarm_rule` had `default_alarm_audio_id` set to 16, a file called `Tiada Bunyi Penggera.wav` (no alarm sound). I dumped the current table with `mysqldump`, set the 6 audio IDs back from the previous day's 11:52 backup, and restarted the backend so it reloaded the rule cache.

**The crowding alarm played a different warning.** The Nginx access log showed devices downloading `Pemanggilan berkumpul.wav` (id=15) without errors. But when I transcribed the file with Conformer it said `Amaran unsur buli lisan telah dikesan...`, a different warning (564024 bytes) uploaded by mistake early on. The file name was right and the content was wrong, which no log would show.

I made a new one with the offline Amira (`ms_MY`) voice:

```text
Amaran. Perhimpunan tidak normal telah dikesan di kawasan ini.
Sila bersurai dengan segera. Tindakan anda sedang direkodkan.
```

It was exported in the same format as the original, 24000 Hz mono 16-bit PCM WAV, 8.74 seconds, `rms=0.2195`, `peak=0.9400`.

Before it went live I checked two things: the Conformer transcript matched the text, and `server.transcribe_pcm` found zero keyword hits in it. The second check is there so an alarm clip picked up by a nearby device does not set off a keyword alarm.

**The keyword alarm clip contains a keyword, which turned out to be fine.** Using the same method on `Pengenalan kata kunci peringatan.wav` (id=18) found the active keyword `buli`, hit 5 times in replay with a top score of 0.681. My first worry was that it could trigger itself. The site checked, and when a device plays this clip itself it is not picked up as a keyword again, so the file stays as it is.

## Where things are now

| Item | 9 Dec noon (previous post) | 10 Dec morning |
| --- | --- | --- |
| Streaming window | 5.0 s, 0.5 s step | 2.5 s, 3.5 s confirm window |
| High-pass | 100 Hz | 100 Hz (150 Hz tried in between) |
| Gating | peak and RMS thresholds | speech-band VAD, low-band ratio, steady noise, cross-room broadcast |
| Keyword boost floor | 0.0015 | 0.07, whole-word matching |
| Replay samples | none | false alarm and missed-word recordings together |
| Alarm audio | not checked | id=15 and id=18 transcribed, crowding clip replaced, 6 rules audible again |
