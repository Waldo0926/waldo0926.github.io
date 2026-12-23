---
layout: post
date: 2026-12-23 22:25:00 +0800
project: Infra & GPU Ops
description: "Building a self-hosted browser remote demo gateway for a dual-OS interactive flat panel with scrcpy 3.1 and Apache Guacamole, and debugging six live issues: adb forward dummy-byte EOF race, 32-bit scid sign overflow, guacamole-lite crash, RDP dual-session aborts, and taskbar click offsets."
ref: dual-os-smartboard-live-remote-gateway
lang: en
preview: dual-os-smartboard-live-remote-gateway
title: "Building a Dual-OS Remote Demo Gateway with scrcpy and Guacamole: Six Live Bugs"
tags: [Node.js, Docker, scrcpy, Guacamole, WebCodecs, Nginx]
image: /assets/og/dual-os-smartboard-live-remote-gateway.png
---

> **Anonymization note**: Company names, product and vendor names, real domains, internal IP addresses, MAC addresses, custom ports, and passcodes are omitted or replaced with RFC 5737 / placeholder LAN addresses.

The interactive flat panel in the meeting room runs two operating systems: an Android 14 board inside the panel, and a plug-in Windows OPS PC module on the back. I wanted to demo both remotely in a browser without relying on the vendor cloud MDM portal. Checking the tenant quota first ruled out the MDM portal pretty quickly: remote control was capped at 10 hours total (`0.79` hours already used), 22 GB of traffic, and a single exclusive viewer at a time.

The panel and an existing Linux box sit on the same wired office LAN, about 0.94 ms apart. Enabling developer options opened network ADB on port `5555`, and the Windows OPS module sits on the same subnet. Because the two rooms are separate, running an HDMI capture cable would have been messy and one-way only (no mouse or touch control back to the panel). Hosting a small LAN gateway on that Linux box turned out to be much simpler and costs nothing per month.

## 1. Gateway layout: raw Android stream alongside HTML5 RDP

The deployment is two containers under Docker Compose. `guacd` stays on the internal Docker network and translates RDP or VNC into the Guacamole protocol. A Node.js gateway bundles `adb`, `scrcpy-server` v3.1, `guacamole-lite`, and passcode auth, with ADB keys persisted on a host volume so container restarts do not force someone to walk over and tap Allow Debugging again.

Nginx terminates HTTPS in front and proxies two WebSocket paths (binary H.264 frames for Android and Guacamole text instructions for Windows). In the browser, Android tries `WebCodecs VideoDecoder` first and falls back to `JMuxer`, while Windows renders through self-hosted `guacamole-common.min.js`. The UI switches between Android, OPS Windows, and a side-by-side dual-screen layout, backed by a single-presenter control lock and 2-hour read-only spectator QR links.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/dual-os-smartboard-live-remote-gateway/dual-os-gateway-topology-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/dual-os-smartboard-live-remote-gateway/dual-os-gateway-topology-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Four-column schematic: browser canvases for Android and Windows OPS connect through Nginx WSS to a Docker Compose host running a Node.js gateway and internal guacd sidecar, reaching the Android 14 panel over ADB 5555 and the plug-in Windows OPS module over RDP 3389 on the wired LAN.">
    </picture>
  </div>
  <figcaption>Figure 1: Self-hosted dual-OS gateway over the office LAN. Control locks and spectator tokens are checked at the Node.js gateway, and guacd stays off the public network.</figcaption>
</figure>

## 2. Three low-level snags with scrcpy

Once the panel accepted the ADB key, I expected `scrcpy-server` to stream right away. Three protocol details got in the way first.

First, `adb forward` creates a startup EOF race. My initial browser WebSocket kept failing with `video socket closed`. With `tunnel_forward=true`, the host port opened by `adb forward` accepts a TCP connection immediately, even before `scrcpy-server` binds its abstract socket, then drops the socket with EOF. Retrying `net.createConnection()` alone kept hitting that empty socket. I replaced it with `connectVideoWithDummyByte()`, which loops until it actually reads the 1-byte `0x00` dummy byte, then immediately opens the control socket. I also merged `stdout` and `stderr` capture from `adb shell` so errors stopped disappearing. Cold start landed around 1.38 s to first frame, delivering 104 packets (252 KB, SPS `avc1.42c020`) in 5.5 s across three back-to-back switches between `1280×720` and `1920×1080`.

Second, roughly half of all startups crashed inside Java with this exception, then worked again on retry:

```text
java.lang.NumberFormatException: For input string: "acf9dedb"
    at com.genymobile.scrcpy.Server.internalMain(Server.java:218)
```

I was generating `scid` with `crypto.randomBytes(4).toString('hex')`, which produces an unsigned 32-bit hex string. Whenever bit 31 is `1` (about 50% of runs), Java's signed `Integer.parseInt(scid, 16)` overflows. Masking the top bit fixed it in one line:

```js
const scid = ((crypto.randomBytes(4).readUInt32BE(0) & 0x7fffffff) || 1)
  .toString(16)
  .padStart(8, '0');
```

Third, Chinese text input fails with `INJECT_TEXT`. Control message `type=1` only handles ASCII and silently drops Unicode characters. I added `sendClipboardPaste()` using `scrcpy 3.1`'s `SET_CLIPBOARD` (`type=9`, `paste=1`) to push UTF-8 text and paste it in one message. Windows lock-screen password fields ignore clipboard paste, so the OPS panel keeps direct keysym forwarding for typing passwords.

## 3. OPS Windows: an upstream crash, session kicks, and a dead taskbar

Getting Windows frames through `guacd` 1.5.5 and `guacamole-lite@1.2.0` was fast. Debugging three unrelated glitches afterward took most of the afternoon.

During auth testing, sending a bogus token crashed the entire Node.js gateway container. In `guacamole-lite@1.2.0`, a failed token decode still falls through into `ClientConnection.prototype.connect()` with `this.connectionSettings` set to `undefined`. Wrapping the prototype method to return early when `connectionSettings.connection` is missing stopped the crash. Invalid tokens now return a clean `INVALID_TOKEN` frame while the server keeps running.

Next, hitting Save and Connect in the OPS settings drawer kept triggering `[520] Aborted`, with `guacd` logging `Disconnected by other connection`. Two things were happening at once: the submit handler called `switchTab('ops')` and `ensureOpsConnected(true)` back to back, launching two parallel RDP sessions that kicked each other off single-session Windows Pro. Adding a monotonic `opsConnectSeq` guard dropped stale connection callbacks. Switching the physical flat panel to the OPS HDMI input also grabs the same console session and disconnects the browser, so during live demos I leave the physical panel on Android and use the browser's side-by-side view.

The trickiest symptom was a desktop where icons clicked normally, yet the bottom taskbar and Start menu ignored every click. Three CSS and geometry bugs stacked up:

1. A global `.sb-viewport canvas { width: 100%; height: 100%; object-fit: contain; }` rule stretched Guacamole's layered internal `<canvas>` elements and cursor layer inside `#sb-ops-display`.
2. `transform-origin: center center` on `.sb-ops-display-wrap > div` conflicted with Guacamole's internal `0 0` origin.
3. `Guacamole.Mouse` relies on legacy `offsetLeft` / `offsetTop` walking, which drifted vertically by `Δy` inside a flex-centered container and sent bottom-edge clicks below the thin taskbar.

Scoping the `object-fit` rule strictly to `#sb-android-vp`, setting `max-width: none` on `#sb-ops-display canvas`, removing the extra `transform-origin`, and mapping mouse, touch, wheel, and right-click coordinates directly through `getBoundingClientRect()` cleared it up:

```js
function mapOpsPointer(ev, dispEl, client) {
  const rect = dispEl.getBoundingClientRect();
  const disp = client.getDisplay();
  const dw = disp.getWidth(), dh = disp.getHeight();
  if (!dw || !dh || !rect.width || !rect.height) return null;
  return {
    x: Math.max(0, Math.min(dw - 1, Math.round((ev.clientX - rect.left) * dw / rect.width))),
    y: Math.max(0, Math.min(dh - 1, Math.round((ev.clientY - rect.top) * dh / rect.height))),
  };
}
```

I also aligned RDP dimensions with `w & ~3` and `h & ~1` at 24-bit color depth and added a toolbar button that sends the Windows key (`0xffeb`). After that, Start menu and taskbar clicks landed right where the cursor showed.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/dual-os-smartboard-live-remote-gateway/scrcpy-handshake-and-ops-coords-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/dual-os-smartboard-live-remote-gateway/scrcpy-handshake-and-ops-coords-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Two-panel debugging diagram: left shows the adb forward premature TCP EOF race, dummy-byte retry loop, and 32-bit scid sign-bit overflow mask; right shows flex container offsetParent vertical drift Δy missing the taskbar and the getBoundingClientRect direct mapping formula.">
    </picture>
  </div>
  <figcaption>Figure 2: Left shows the scrcpy dummy-byte retry loop and 31-bit scid mask; right shows why legacy offsetParent math missed the Windows taskbar.</figcaption>
</figure>

## 4. Deleting the 91 KB mock board and hardening auth

Early on I kept a 91 KB client-side fake simulator (mock clock, mock app icons, mock whiteboard) for visitors who had not entered a passcode. Once both live systems worked properly, the fake UI only got in the way. I deleted it and left a roughly 180-line shell: unauthenticated visitors see a centered passcode card, and anyone opening a `?spectator=` QR link goes straight into read-only view.

While cleaning up `server.js`, I also stripped the hardcoded fallback passcode so missing configuration fails closed instead of silently accepting a default string. Rotating the production `.env` passcode turned the old one into `401` and the new one into `200`.

## What is still left to do

- Android audio forwarding is not wired up yet; right now only H.264 video and touch/text input cross the gateway.
- Presenter lock handoff between two demo staff is still manual; I want a clean takeover prompt instead of forcing one side to sign out.
- Reconnect backoff on flaky mobile hotspots uses a fixed delay rather than capped exponential backoff.
- Session access logs do not yet record structured join and leave audit events for spectator links.
