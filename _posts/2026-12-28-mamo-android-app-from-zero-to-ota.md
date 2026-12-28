---
layout: post
date: 2026-12-28 06:10:00 +0800
project: Monash Hub
description: "Building the MUMGuide Android app from scratch with Expo SDK 58 up to version 1.2.4: self-hosted signed over-the-air updates with a native fingerprint gate, four real Android notification and TLS quirks, and home screen widgets driven by precomputed two-week snapshots."
ref: mamo-android-app-from-zero-to-ota
lang: en
source_checked: 2026-12-28
title: "Building an Android App to Signed OTA Updates: Native Gates, Notification Quirks, and Home Widgets"
tags: [Android, Expo, React Native, OTA, Widgets]
image: /assets/og/mamo-android-app-from-zero-to-ota.png
---

After building the Monash Hub website and WeChat mini program, I still wanted an Android app. Neither a web page nor a mini program can fire reliable class reminders in the background or put the next class on the home screen. On 25 December I started an Expo SDK 58 project targeting Android first under package name `cn.mumguide.app`, and reached version `1.2.4` two days later.

Units, dates, guides, fees, and articles come straight from the existing Monash Hub API. The app tries the overseas server first, falls back to the mainland mirror if needed, remembers whichever responds, and shows cached data when offline. Rather than walking through every screen, this note covers the six engineering problems I ran into: shipping signed updates without breaking old APKs, four Android notification and TLS quirks, and building home screen widgets without Expo's widget library.

## 1. Self-hosted signed OTA updates behind a native fingerprint gate

Asking students to download a fresh APK for every wording tweak or layout fix does not work, and I did not want to pay for hosted update infrastructure for a free student tool. Instead, I serve both the fixed download (`MonashGuide.apk`) and over-the-air JS bundles from static paths under Monash Hub's existing nginx server.

On launch, the app checks for an update in the background, downloads it, and applies it on the next cold start or after sitting in the background for more than five minutes. Every bundle is signed against a public key (`certs/ota.pem`) baked into the APK, so tampered files are refused. Rolling back a bad release is a single GitHub Actions run that repoints the manifest to the previous build.

The tricky part is native changes. Screen code, copy, and calculators can go over the air, while new native modules, permissions, icons, or bundled certificates cannot. Pushing a JS bundle that imports a native module missing from an older APK crashes the app on startup.

To block that, I track native sources in `native.json` and check them with `npm run native` in CI and before publishing. Whenever the native fingerprint shifts, the script fails until I run `npm run native:raise` to bump the runtime version and ship a new APK.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/mamo-android-app-from-zero-to-ota/ota-and-native-gate-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/mamo-android-app-from-zero-to-ota/ota-and-native-gate-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Left: native runtime jumps from 1 to 5 for WebView, exact alarms and widgets, and background tasks. Right: signed OTA delivery and runtime isolation flow.">
    </picture>
  </div>
  <figcaption>Left: why the native runtime jumped from 1 to 5 in two days. Right: signature check and runtime isolation for OTA releases.</figcaption>
</figure>

Between `0.1.1` and `1.2.4`, the native runtime bumped three times:

- Runtime 3 (`1.0.1`): added `react-native-webview` so students can sign in to university portals inside the app.
- Runtime 4 (`1.1.6`): added exact alarm permissions, the `M` status bar icon, a bundled intermediate certificate for the attendance site, and the native home screen widget module.
- Runtime 5 (`1.2.0`): added `expo-background-task` and `expo-task-manager` so replies from the author can raise a local notification even when the app is closed.

Once runtime 5 went out, runtimes 3 and 4 stopped receiving OTA updates, the fixed download URL moved to the `1.2.0` APK, and older builds started showing an upgrade card on the home screen. Across two days I built nine APK packages from `0.1.0` to `1.2.0`, while screen and rule updates from `1.0.4` through `1.2.4` went live over the air.

Along the way, `monash-hub` #376 fixed an easy deployment mistake. The three `/app/` nginx blocks had been edited directly on the server and were missing from the `monash-hub` repository, so redeploying nginx from git would have broken both APK downloads and OTA manifests. I copied them into the repo, verified them inside an nginx 1.24 container, and documented why mode `750` on the application directory turned user avatars into 404s. I applied the directory traverse ACL fix on the server, though no user had uploaded an avatar yet so live avatar reads were not verified.

## 2. Four Android reminder and WebView quirks

The first reminder version hid its toggle at the bottom of the timetable screen, defaulted everything to off, lumped tests and assignments together, and only posted key dates silently to the shade. Students who signed in without pasting a calendar feed also stopped getting alerts once the first batch of 80 alarms ran out.

Moving reminders to their own screen and testing on an Android 15 emulator plus a real OPPO phone exposed four platform issues:

1. Alerts arriving up to an hour late. Without exact alarm permissions, Android batches background alarms to save battery. Version `1.1.6` adds `SCHEDULE_EXACT_ALARM` and `USE_EXACT_ALARM`, and the app reschedules upcoming reminders on every startup because force-stopping clears pending alarms. One catch to watch later: Google Play restricts `USE_EXACT_ALARM` to calendar and alarm apps. The app is distributed directly as an APK right now, so that permission will need revisiting if it ever goes on Play.
2. Notification channels cannot be upgraded in place. I wanted key dates to pop up as heads-up banners instead of sitting silently in the shade, yet Android ignores any later attempt to raise an existing channel's importance. I had to create fresh high-importance channel IDs (classes, assignments, tests, key dates, and later attendance codes), delete the old two, and migrate existing key-date reminders across.
3. Chinese OEM phones hide heads-up banners by default. On a real OPPO phone running `1.1.6`, every permission was granted and every channel had high importance, yet reminders still stayed inside the notification shade without popping up. Xiaomi, OPPO, vivo, and Huawei commonly keep banner notifications off for newly installed apps, and Android provides no API to read that toggle. In `1.0.6` I added a brand-specific setup card on the reminders page that jumps straight into the system notification settings, with a note for OPPO users to check each channel category and dismiss the card once banners appear.
4. Missing intermediate TLS certificate on the attendance site. The Malaysia campus attendance portal omits an intermediate certificate from its chain. Desktop browsers fetch it automatically, while Android's WebView refuses to open the page. Version `1.1.6` bundles that intermediate certificate scoped strictly to the attendance domain, and older APKs hide the attendance entry. If the university later rotates its certificate chain, the bundled file will need an update.

## 3. Precomputed snapshots and RTC alarms instead of `expo-widgets`

I wanted two Android home screen widgets: a small one for the next class time and room (falling back to the nearest deadline or exam during breaks), and a medium one putting classes on the left and upcoming assignments or exams on the right, including manually entered exam rooms and seats. Marks, WAM, and GPA stay off widgets completely because anyone glancing at a phone can read the home screen.

I looked at Expo's official `expo-widgets` first, but on SDK 58 Android it could not schedule future timeline entries on its own. Without opening the app, the widget would stay stuck on a class that had already finished.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/mamo-android-app-from-zero-to-ota/android-widget-and-quirks-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/mamo-android-app-from-zero-to-ota/android-widget-and-quirks-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Left: two-week snapshot precomputation in JavaScript paired with a thin native RTC widget rotator. Right: the four Android platform quirks resolved.">
    </picture>
  </div>
  <figcaption>Left: offline home screen widgets built from precomputed two-week snapshots and native RTC alarms. Right: the four Android quirks fixed along the way.</figcaption>
</figure>

Instead, I split the job cleanly between JS and a small native module:

`src/lib/widget.ts` calculates everything whenever timetables, tasks, or hand-entered exams change. It precomputes two weeks of time-ordered snapshots and saves them locally for the native side. Copy or colour changes ship over the air with no APK rebuild.

`modules/home-widget` is only responsible for swapping in the next snapshot when its timestamp arrives and scheduling the following alarm. It uses `RTC` rather than `RTC_WAKEUP`, so it never wakes a locked screen and makes zero network requests. When running on an older APK where `homeWidget` is `null`, the app hides the widget entry instead of crashing.

On an Android 15 emulator I verified light and dark modes, signed-out state, holiday fallback, data older than a week, timezone shifts, timed swaps, tap deep-links, large fonts, and short screens.

## 4. What still needs real-device checks

By version `1.2.4`, TypeScript checks, 210 unit tests, and Android bundle exports all pass, though several pieces have not yet been verified on real hardware:

- Home screen widgets have only run on an Android 15 emulator, not yet on Xiaomi or OPPO devices.
- The OPPO banner guidance card in `1.0.6` was merged before confirming on a real OPPO phone that toggling the banner switch fixes pop-ups.
- Background reply notifications in `1.2.0` fired after killing the app on an Android 15 emulator, but real-device background limits have not been tested yet.
- The redesigned Ask screen, human handoff, and background session renewal in `1.2.2` to `1.2.4` were checked in web previews and unit tests rather than on a physical Android phone.
- There is no iOS build yet.
