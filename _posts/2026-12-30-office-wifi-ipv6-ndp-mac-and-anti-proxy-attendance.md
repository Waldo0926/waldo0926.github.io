---
layout: post
date: 2026-12-30 12:00:00 +0800
project: Internal Tools
description: "Adding mandatory office Wi-Fi checks, IPv6 NDP hardware MAC resolution behind Cloudflare Tunnel, cross-account device auditing, live-camera-only field visits, and an embedded company attendance view in Expo."
ref: office-wifi-ipv6-ndp-mac-and-anti-proxy-attendance
lang: en
source_checked: 2026-12-30
title: "Office Wi-Fi Check-Ins Behind Cloudflare Tunnel: IPv6 NDP MAC & Device Audits"
tags: [FastAPI, Networking, IPv6, React Native, Security]
image: /assets/og/office-wifi-ipv6-ndp-mac-and-anti-proxy-attendance.png
---

> **Anonymization note**: Company names, colleague names, office locations, private repository names, and real public IPs/MACs have been removed. All network addresses below use RFC 3849 and RFC 5737 documentation ranges.

One morning someone flagged a suspicious pair of attendance records: two colleagues clocked in within the same minute, even though one of them did not walk into the office until after 9:00 AM. At first glance it looked like one person had signed into the other's account on a spare phone to clock in for them.

Before jumping to conclusions, I queried the SQLite attendance table, device heartbeats, and login audit logs. Once the timestamps lined up, the real sequence turned out to be quite different.

At `08:37:30`, the late colleague signed in from a mobile carrier IPv4 address (example `198.51.100.42`). Half a second later, her own Android phone sent a heartbeat using the same `install_id` created two days earlier, completely different from the other colleague's device. At `08:38:03`, she submitted an office clock-in from a residential street 7.6 km from the office. It went through only because the new server release that blocks out-of-radius office clock-ins was deployed after 10:00 AM that morning. Twenty-five seconds later she tapped clock-out, then tapped "Undo clock-out" at `08:56` and again at `09:16`, keeping her status open with the original `08:38` timestamp. Meanwhile, the second colleague was at a warehouse 4.8 km away, accidentally tapped Office Clock-In first, and submitted a Field Visit photo two minutes later. The two phones were more than 4.6 km apart.

The investigation left four concrete gaps to close. GPS geofencing alone cannot stop location-spoofing apps, so office clock-ins also needed to verify office Wi-Fi presence. Field visits had to block gallery uploads completely. Logins and check-ins needed IP, MAC, client type, and device IDs to catch shared-device proxy clock-ins or browser logins. Finally, finance, managers, and leadership wanted to review full-company attendance directly inside the mobile app's Check-in tab instead of switching to a desktop browser.

## Why probing a LAN HTTP URL from the phone did not work

The internal ERP server sits on the office LAN while public traffic enters through Cloudflare Tunnel. The obvious way to prove office Wi-Fi presence is to have the client call a LAN address such as `http://192.168.1.50:16888`, then read the IPv4 ARP table for the phone's MAC.

That ran into two roadblocks right away. Browsers on an HTTPS page block fetches to `http://192.168.x.x` under Mixed Content and Private Network Access rules. On mobile, my production Android build has `usesCleartextTraffic` turned off, and an over-the-air JS update cannot change `AndroidManifest.xml`.

Checking the login audit logs gave me a much cleaner path. Every phone and laptop on office Wi-Fi arrived through Cloudflare Tunnel with a `CF-Connecting-IP` inside the exact same IPv6 `/64` prefix (example `2001:db8:4b00::/64`), and the Linux server sitting on that office Ethernet segment held a global IPv6 address in the same `/64`.

Because the server and the phones share one L2 broadcast domain, I tested sending a single non-blocking empty UDP packet to port 9 of a colleague's public IPv6 address from the server, waiting 250 ms, and reading the kernel neighbor table:

```text
$ ip -6 neigh show dev eth0
2001:db8:4b00::8120 lladdr aa:bb:cc:dd:ee:01 REACHABLE
```

It returned the phone's real hardware MAC over standard HTTPS through Cloudflare Tunnel, with no mixed-content error and no native APK rebuild.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/office-wifi-ipv6-ndp-mac-and-anti-proxy-attendance/wifi-ndp-mac-flow-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/office-wifi-ipv6-ndp-mac-and-anti-proxy-attendance/wifi-ndp-mac-flow-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Diagram of office Wi-Fi verification and IPv6 NDP MAC resolution behind Cloudflare Tunnel: phones on office Wi-Fi reach the backend over HTTPS with a matching /64 IPv6 address, triggering kernel NDP lookup to resolve the real hardware MAC. Mobile data or spoofed GPS requests fail the check with HTTP 400. Direct LAN and IPv4-only NAT traffic fall back gracefully to IPv4 ARP and cached office public IPv4.">
    </picture>
  </div>
  <figcaption>Everything stays on normal HTTPS through the tunnel, avoiding browser Mixed Content errors and requiring no APK reinstall.</figcaption>
</figure>

With that verified, I implemented server-side office Wi-Fi detection in three tiers. First, direct LAN requests without `X-Forwarded-For` or `CF-Connecting-IP` whose socket peer sits inside the configured office subnet pass immediately and resolve the MAC from `ip -4 neigh show`.

Second, the backend refreshes the host's non-container global IPv6 `/64` prefixes every 60 seconds, which tracks dynamic ISP prefix rotations automatically. When `CF-Connecting-IP` matches an active office `/64`, the request passes as office Wi-Fi and a short UDP knock plus `ip -6 neigh show` records the L2 MAC.

Third, for IPv4-only devices behind office NAT, the backend caches its own public IPv4 egress address every five minutes (plus an optional IP/CIDR allowlist in settings). Matching clients pass and attach the MAC of any recently seen bound Wi-Fi device for that user.

After widening the office geofence default from 500 m to 1 km, manual office clock-in now requires both office Wi-Fi and a GPS fix within 1 km. Spoofing office coordinates over cellular data still hits HTTP 400 and prompts the user to switch to Field Visit check-in. The Wi-Fi toggle remains configurable in Company Settings in case the office router ever goes down.

## Blocking gallery uploads and flagging shared devices

While auditing the web camera component, I found a leftover fallback button labeled "Use Device Camera" backed by `<input type="file" accept="image/*" capture="environment">`. On desktop browsers and many mobile browsers, that input still opens the photo gallery and lets people upload old photos.

I added a `strictLiveOnly` prop to the Vue camera component so Field Visit check-in and check-out remove the file input completely and only allow live `getUserMedia` capture (directing users whose browser blocks camera access to allow permissions or use the native app). On the FastAPI side, any `field_visit` check-in or check-out whose `photo_source` is not `live_camera` is now rejected with HTTP 400.

For device auditing, I added check-in and check-out IP, MAC, client type (`app`, `web`, or `wifi`), device ID, device model, Wi-Fi verification flag, and device conflict notes to `attendance_records` via startup `ALTER TABLE` migrations, and wired them into login audit logs and Excel exports. The web frontend persists a random browser device ID in `localStorage`, while the Expo app sends its existing `install_id` and device model via `X-Client-Type`, `X-Device-Id`, and `X-Device-Name` headers on every request.

Writing the backend regression test caught a subtle bug before deployment. I initially formatted the web device name with a Unicode middle dot (`·`), and `httpx` immediately threw `UnicodeEncodeError` because HTTP header values must be ASCII/Latin-1. Sanitizing `X-Device-Name` to pure ASCII on both Web and React Native prevents non-ASCII phone names from breaking requests in production.

On each check-in, the backend cross-checks the incoming device ID and MAC against the last 30 days of attendance records, registered app devices, and Wi-Fi devices. Matching another colleague triggers a red `shared_device` flag and records the colleague's name in the conflict note. Seeing an unfamiliar device ID for a user who has prior device history triggers a `new_device` warning, and browser check-ins display a clear Web badge.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/office-wifi-ipv6-ndp-mac-and-anti-proxy-attendance/anti-proxy-and-role-ui-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/office-wifi-ipv6-ndp-mac-and-anti-proxy-attendance/anti-proxy-and-role-ui-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Diagram of the three-layer anti-proxy design and role-aware mobile view: layer 1 enforces office Wi-Fi plus 1 km GPS for office clock-in and live-camera-only watermarked photos for field visits; layer 2 checks pure-ASCII device headers plus IP/MAC to flag shared_device and new_device; layer 3 embeds Company Attendance inside the Expo Check-in tab with tailored entry points for staff, finance/managers, and executives.">
    </picture>
  </div>
  <figcaption>Entry guards, device conflict checks, and the role-aware mobile Check-in tab all read from the same backend fields, shipped over the air.</figcaption>
</figure>

## Embedding company attendance inside the mobile Check-in tab

Previously, company-wide attendance existed only on the web app, and backend access excluded a manager role that also needed oversight. I centralized the permission check in `can_view_all_attendance`, exposed it on `/auth/me`, and embedded the company view directly inside the Expo Check-in tab instead of hiding it in a secondary menu.

The layout adapts to each role. Regular staff still see only their personal clock card, a live Office Wi-Fi status pill, and their own check-in history. Finance and managers get a live "Company check-ins today" summary card on both Home and Check-in showing checked-in, missing, and flagged counts, with a top segmented control to switch into the company view. Executives who rarely clock in personally land directly on the company view by default and can switch to personal check-in in one tap.

Inside the embedded company view, I added Today, 7-day, and Month windows, mode and anomaly filter pills, a bottom-sheet staff picker, a collapsible missing-staff list, full-screen watermark photo viewing, and the per-record client/device/IP/MAC audit block. Because no native modules changed, the Expo runtime stayed on version 4 and the update went out over the air right after merge.

## Edge cases that remain

Cellular remote clock-ins and shared-phone proxy attempts are now blocked or flagged, though three practical edge cases stay on my radar. Pure IPv4 NAT clients without a previously bound Wi-Fi device still prove office router egress, yet they cannot yield a per-device L2 MAC. Modern iOS and Android devices enable randomized Wi-Fi MACs by default; unless staff disable rotation for the office SSID, cross-day MAC correlation is weaker and detection leans mostly on the persistent `install_id`. Finally, someone on a home network connected to a company-hosted VPN could share the office public IPv4 egress while spoofing GPS; if that ever becomes an issue, splitting VPN egress from office Wi-Fi or requiring a live ARP match for IPv4 clients will close that gap too.
