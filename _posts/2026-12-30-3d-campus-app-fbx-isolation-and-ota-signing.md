---
layout: post
date: 2026-12-30 01:40:00 +0800
project: Web & Showcase
description: "Building an Expo mobile companion for a desktop-only 3D radar campus safety platform: fixing a double-encoded 404 FBX model, a reversed locationType enum, Three.js room isolation, and self-hosted OTA signing bugs."
ref: 3d-campus-app-fbx-isolation-and-ota-signing
lang: en
source_checked: 2026-12-30
title: "Building a Mobile Companion for a 3D Radar Safety Platform: FBX Room Isolation, Reversed Enums, and Signed OTA"
tags: [React Native, Expo, Three.js, WebSocket, OTA]
image: /assets/og/3d-campus-app-fbx-isolation-and-ota-signing.png
---

> **Anonymization note**: Company names, school names, server domains, LAN IPs, and device serial numbers have been removed. Code snippets and renders are anonymized examples.

Our company maintains an anti-bullying safety platform installed in school dormitories. Restrooms, ironing rooms, and bag storage rooms cannot use cameras, so they rely on 60GHz mmWave radars and environmental audio sensors with smoke and voice keyword detection. The existing product only had a desktop web dashboard, which forced night wardens to pinch-zoom a desktop page on their phones just to read an alert or type a captcha.

Following our internal Expo app setup, I built a mobile companion covering alert handling, 30-second post-trigger WAV audio playback, smoke telemetry, voice keyword management, PDF report export, 3D building views, and self-hosted signed OTA updates. Everything ran fine against offline mock data, and then connecting to a live school server broke several screens right away.

## Dropping the WebView wrapper and moving 3D into native screens

For the first version, I wrapped the 3D campus view, trace replay, and rules pages inside a WebView and injected the auth token to skip login. On an Android phone that broke immediately: the legacy web frontend checks its own login state during router initialization and redirected every sub-route back to the captcha login screen.

Instead of fighting the legacy SPA's route guards, I read the REST APIs and WebSockets directly and rebuilt all five modules natively: campus and rooms, live radar, trace replay, alert rules and voice keywords, and the user directory.

For the 3D building model, I kept a minimal local-HTML WebView running Three.js (`FBXLoader` plus `OrbitControls`). It only downloads the static `.fbx` file and talks to React Native over `postMessage`, without touching the web app's login flow.

## The blue box, a reversed enum, and falsy zero

The first time I opened the 3D screen on my phone, it drew a plain blue box. Looking at the server's Nginx access log showed why: the real school model was an 841 KB `.fbx` file with non-ASCII characters in its filename. The backend already returned a percent-encoded `modelUrl` (`%E9...`), and my `resolveModelUrl` helper called `encodeURI()` on it again, turning `%E9` into `%25E9`. Nginx returned 404, and a placeholder fallback box I had left in the viewer hid the failure.

Decoding once with `decodeURI()` before running `encodeURI()` fixed the 404, and removing the placeholder fallback on live servers made load errors show up on screen instead of drawing fake geometry.

Once the real model loaded, all four dormitory rooms appeared on a dark navy canvas. Tapping a specific floor or room still did nothing, though: all four rooms stayed on screen together.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/3d-campus-app-fbx-isolation-and-ota-signing/3d-isolation-enum-fix-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/3d-campus-app-fbx-isolation-and-ota-signing/3d-isolation-enum-fix-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Before and after architecture diagram: previously double URL encoding returned 404, reversed locationType values plus falsy zero returned empty 68-byte camera payloads, and missing scene-graph isolation left all four rooms visible. After aligning with the real enum (0 Floor, 1 Room, 2 Building, 3 District, 4 All), showOnlySelectedModel isolates the target node, resets rotationY, renders 3D devices, and maps world-space targets.">
    </picture>
  </div>
  <figcaption>Comparing Nginx logs against the desktop web chunks showed the causes: double encoding, a reversed enum, and missing FBX subtree isolation.</figcaption>
</figure>

Putting the Android app's Nginx log lines next to Chrome's requests on the same server made the mismatch clear:

```text
Mobile app:  GET /api/location/get/location-shot?locationId=218&locationType=3  -> 200  68 bytes (data: null)
Desktop web: GET /api/location/get/location-shot?locationId=218&locationType=0  -> 200 318 bytes (camera & offset)
Desktop web: GET /api/sys/device/loc?locationType=0&locationId=218              -> 200 430 bytes (3D device coords)
```

The backend's `locationType` enum does not count up from 1 to 4 down the tree. Reading the bundled desktop JS showed the actual mapping:

- `0` = Floor
- `1` = Room
- `2` = Building
- `3` = District
- `4` = All Areas

On top of that, `fetchRadarTrailPoints` had an `if (params.locationType)` check. Because `0` is falsy in JavaScript, even fixing the floor enum dropped `locationType=0` from query strings. Switching every guard to `!== undefined && !== null` fixed four endpoints together: camera shots, 3D device placements, trace replay, and overall campus statistics. The reports tab had previously sent `locationType=1` by default, which is why the campus totals looked wrong; changing the default to `4` and adding Campus, Floor, and Room filters matched the web dashboard.

## Matching the web client's Three.js room isolation and 3D device markers

Moving the camera alone leaves neighboring rooms on screen. In the desktop JS, all rooms sit inside one FBX scene graph:

- On All Areas, `mainModel.rotation.y` uses `-0.8` from the `map_model` table so all four rooms sit angled in frame.
- When selecting a floor or room, the web client calls `showOnlySelectedModel(mainModel, nodeName)`, setting `visible = false` on every node in the tree, then re-enabling only the matched node's subtree and parent chain.
- It then sets `mainModel.rotation.y` to `shot.rotationY` (`0` for every floor and room on our test campus) and moves the camera to `(cameraX, cameraY, cameraZ)` targeting `(centerX, centerY, centerZ)`.

Because the mobile UI translates room labels across Malay, English, and Chinese, I kept the raw FBX name in a separate `modelNodeName` field so localized labels do not break scene-graph lookup.

I also wired `/api/sys/device/loc` to place 3D radar units (with directional FOV cones rotated by `horizontalAngle`) and ceiling sensor discs at their saved `(mapX, mapY, mapZ)` coordinates. Inspecting `trail_point` rows showed that `(posX, posY, posZ)` are already in Three.js world space, so adding `(trailOffsetX, trailOffsetY, trailOffsetZ)` places live and replayed human avatars directly inside the room walls without extra scaling.

Before pushing another release to my phone, I ran headless Playwright directly against the HTML template produced by `Model3DViewer.tsx` with the real 841 KB FBX file, switching across All Areas, Ground Floor, Level 1, and a single room while capturing screenshots. The first Playwright run caught a syntax error right away: a `\\-` inside a character class in my template string threw `Range out of order in character class`. Without that check, the 3D view would have rendered blank on Android.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/3d-campus-app-fbx-isolation-and-ota-signing/3d-fbx-room-isolation-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/3d-campus-app-fbx-isolation-and-ota-signing/3d-fbx-room-isolation-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Four-panel Playwright render of the real 841 KB FBX model: All Areas with four rooms side by side, Ground Floor isolated with 3D sensor disc, radar cone, and live red target avatar, Level 1 showing only its two rooms, and a single isolated room with a live walker near the doorway.">
    </picture>
  </div>
  <figcaption>Playwright renders from the actual WebView template across four views: subtree isolation, rotationY reset, 3D device markers, and world-space targets lined up.</figcaption>
</figure>

## Other API and notification mismatches

Reading through the remaining web chunks turned up a few more gaps that never showed up in demo mode.

`/web-target-pos-addr`, `/web-alarm-msg-addr`, and `/web-sensor-env-data-addr` return a `{ host, port, path }` object instead of a URL string, expect `userId` appended to the path, and require sending `{ deviceSnList }` plus a 30-second `"ping"` heartbeat. Wiring `web-sensor-env-data-addr` into `DataProvider` put live `PM2.5`, `PM10`, `TVOC`, `CO2`, formaldehyde, temperature, and humidity readings onto every sensor card in the Devices tab instead of showing only online or offline.

The Rules screen had shown zero items because rules live across five endpoints (complex rules, atomic rules, radar bindings, sensor bindings, and rule groups) and I had called an outdated path. Trace replay showed no recent radar alerts because the `alarm_msg` table has no `device_type` column, so filtering on `deviceType === 'radar'` dropped every historical radar alert. Inferring device categories from rule titles, descriptions, and radar serial numbers brought the history list back.

Live radar coordinates sit in world space such as `(-15.28, -33.96)`, so the 2D fallback grid's fixed `-3m` to `+3m` bounds pinned real targets against the corner wall. Auto-centering the 2D mapper around incoming coordinates fixed that, and adding a Load More button removed the 60-alert cap on the Alerts tab.

When testing local notifications, alerts went silently into the Android shade with no banner or chime. The initial notification channel omitted `sound: 'default'` and local triggers did not specify `channelId`. Because Android channels cannot change sound settings after creation, creating a new `skks_urgent_alarm_v2` channel with `MAX` importance and explicit sound fixed both banners and audio.

## Certificate and path issues in self-hosted OTA

The app uses self-hosted Expo Updates on a company Linux host so JS and UI updates ship in a few seconds without reinstalling APKs. Two bugs passed build time and only failed when a real phone checked for updates.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/3d-campus-app-fbx-isolation-and-ota-signing/ota-cert-and-manifest-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/3d-campus-app-fbx-isolation-and-ota-signing/ota-cert-and-manifest-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Diagram of two self-hosted Expo OTA pitfalls and guardrails: first, default openssl x509 certs omit Digital Signature Key Usage and Code Signing EKU, causing silent Android rejection; second, passing a path in OTA_BASE_URL duplicates the upload prefix in launchAsset.url. Guardrails include a CI certificate test and verifying HTTP 200 on both the manifest and the extracted .hbc bundle URL.">
    </picture>
  </div>
  <figcaption>Missing X.509v3 extensions fail silently on Android, while a duplicated base path leaves the manifest 200 and the bundle 404.</figcaption>
</figure>

After installing the first signed APK, tapping "Check for Hot Update" did nothing. Comparing `certs/ota.pem` against `expo-updates`'s `CertificateChain.kt` showed that Android requires two X.509v3 extensions:

- `Key Usage: critical, Digital Signature`
- `Extended Key Usage: critical, Code Signing` (OID `1.3.6.1.5.5.7.3.3`)

A plain `openssl req -x509` cert lacks both. Server-side signing succeeded and `curl` returned an `expo-signature` header, yet the phone rejected the chain without surfacing an error. After regenerating the certificate, bumping the runtime once for a fresh APK, and confirming OTA worked on the phone, I added `tests/otaCert.test.ts` so CI parses `certs/ota.pem` and fails if either extension is missing.

While publishing `v1.3.0`, I also duplicated a path prefix. `scripts/ota.mjs` already appends `/uploads/.../ota/files/<hash>.hbc` to `OTA_BASE_URL`, and passing a URL that included `/uploads/.../ota` doubled the prefix inside `launchAsset.url`. Checking only `HTTP/2 200` on `GET /update` would have missed a 404 bundle download. Switching `OTA_BASE_URL` back to the bare origin and running a `HEAD` request against the extracted `launchAsset.url` (confirming `HTTP/2 200` and the 4.97 MB bundle) caught the mistake before the phone pulled the update.

## Current status of offline push and audio

The lightweight Python push sidecar for background FCM lock-screen alerts is running in our office test environment, while production school deployment waits on site approval plus Firebase project credentials (`google-services.json` and a service account key). Audio playback covers the 30 seconds after an alert triggers; pre-trigger rolling audio clips still depend on firmware and backend support.
