---
layout: post
date: 2026-12-10 17:40:00 +0800
project: Infra & GPU Ops
description: "The backend is an encrypted jar with no source, so every fix had to live in Nginx and the frontend's static files: alarm recordings stuck at 0:00, an auth_request gate that stops a read-only account from writing, WhatsApp alerts in place of an app push that never fired, and a three-language layer in the frontend."
ref: closed-alarm-platform-gateway-fixes
lang: en
title: "An Alarm Platform Without Backend Source: Fixing Playback, Read-Only Accounts and WhatsApp Alerts"
tags: [Nginx, Docker, Python, MySQL, JavaScript]
image: /assets/og/closed-alarm-platform-gateway-fixes.png
---

> **Anonymization note**: Host addresses, service ports, table names, and endpoint paths in this write-up are anonymized; no vendor, site, or proprietary source code is disclosed.

This is the same server as the [hardening post](/2026/12/09/ubuntu-docker-server-hardening/).

The alarm platform's backend is a vendor `app.jar` protected by a bytecode-encryption loader, so it cannot be decompiled, and the frontend only exists as a built `dist` folder. The only things I can change are the Nginx config, the data in the database and the frontend's static files.

Between the afternoon of 9 Dec and the morning of 10 Dec several issues came in from the site. The four below were all worked around within that limit.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/closed-alarm-platform-gateway-fixes/gateway-bypass-arch-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/closed-alarm-platform-gateway-fixes/gateway-bypass-arch-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Architecture diagram showing how Nginx sub_filter, auth_request readonly_guard, frontend ui-v2.js trilingual layer, and MySQL WhatsApp sidecar containers work around an encrypted vendor app.jar">
    </picture>
  </div>
  <figcaption>All four fixes implemented in Nginx, static frontend assets, and sidecar containers while leaving the encrypted vendor <code>app.jar</code> untouched.</figcaption>
</figure>

## 1. Alarm recordings stuck at 0:00

Opening a recording on the alarm page showed `0:00 / 0:00` and nothing played. Four problems were stacked together:

1. The frontend first calls `/api/v1/audio/file-url` for the recording address, which returns `{"host":"10.10.0.10","port":"9010","path":""}`. The hardening post used `sub_filter` to rewrite the internal address for `9005` but missed `9010`, so over public HTTPS both the page and the app built recording URLs that pointed into the LAN.
2. The `/audio/` location had `add_header Content-Type audio/x-wav;`. `add_header` does not replace an existing header, so responses carried two `Content-Type` headers, `application/octet-stream` and `audio/x-wav`. With `X-Content-Type-Options: nosniff` on top, the browser refused to play. There were also no CORS headers exposing `Range`.
3. The frontend did not strip the default `:443` when building the URL, and closing the popup did not pause the `<audio>` element.
4. Separately, 6 old alarms have `alarm_audio_url` set to `NULL` because the backend failed to save the recording. Those cannot be recovered. The other 127 are complete 16 kHz mono WAV files.

In Nginx, the `sub_filter` rules for `/api/` and `/open/api/` now also rewrite `"port":"9010"`, to `443` for public requests. `/audio/` no longer uses `add_header Content-Type` and has this instead:

```nginx
types { audio/wav wav; audio/mpeg mp3; audio/ogg ogg; }
default_type audio/wav;
```

`Content-Type` is now decided by `types` and `default_type`, not added with `add_header`. CORS headers and `Access-Control-Expose-Headers` were added so the frontend can read the `Range` related response headers.

The frontend chunk now handles `:443`, the popup is 440px wide, and closing it pauses the player. Requesting a recording through the public domain now returns `200` and `206` with type `audio/wav`. The site also played an alarm recording in the mobile app and it worked.

## 2. A read-only account could edit rules

The site wanted a view-only account, `user1`, for teachers. In the database its role is `User (View Only)` (`role_id=3`, `role_str=user`), and `sys_role_perm` only gives it `:view` on a few pages.

The trouble is that permissions in this system only cover page routes. The write APIs for editing rules, changing devices, toggling keywords and handling alarms have no permission keys of their own, and the backend does not block `POST`, `PUT` or `DELETE` by role. So `user1` could see every edit button, and clicking them really wrote to the database.

The backend could not be changed, so the check went into the gateway. I added a small Python guard container, `readonly_guard`, on the Docker network `app_net`, listening on `8099`. It takes the Bearer token from the request, calls the backend's own `GET /api/v1/auth/session-info` to get the current user, then looks up `sys_user_role_relation` and `sys_role` to decide whether that user is read-only. Admin accounts and the warden accounts used by the app are not affected.

Then `auth_request` goes on `/api/` and `/open/api/` in Nginx. Simplified, it looks like this:

```nginx
location /api/ {
    auth_request /_readonly_guard;
    error_page 403 = @readonly_denied;
    # existing proxy_pass and sub_filter unchanged
}

location @readonly_denied {
    default_type application/json;
    return 200 '{"code":405,"msg":"..."}';
}
```

The guard's rules:

- `GET` (WebSocket included), `HEAD` and `OPTIONS` pass.
- 10 `POST` paths for login, queries and statistics are on an allow list and pass.
- Every other `PUT`, `DELETE`, `PATCH` and `POST` is blocked.
- A few `GET` requests change state, such as `/reboot`, starting point cloud capture and switching cameras. Those are blocked one by one.

A blocked request does not get HTTP 403. It gets `200` with business code `code=405` and a message in Chinese and English. The frontend's Axios interceptor treats 403 as an expired login and throws the user back to the login page. With 200 and a business code, the frontend shows a normal error toast and the user stays where they are.

The frontend changed too. A new `GET /api/readonly-flag` is called once after login. For a read-only account it shows a read-only badge in three languages in the top bar, hides the add, edit, delete, save, restart, bind and upload buttons, and disables switches and upload widgets. Viewing tracks, recordings and details, searching and paging still work.

Hiding buttons is only for the user's benefit. What actually stops writes is the gateway, so even a direct call to a write API returns `只读账号无修改权限` (read-only account cannot modify). The site logged in once as `user1` and once as `admin` to check it: the read-only account could not change anything, and admin actions all worked.

## 3. No push when the app is in the background, so WhatsApp instead

The site reported that the mobile app showed alarms while it was open, but nothing at all once it was in the background or the phone was locked.

In the foreground the app pulls the alarm list over WebSocket (`app-alarm-msg-42`). Background alerts depend on the backend calling UniPush. What I found:

- The `uni_push` table held CIDs for 6 devices, `application-const.yml` had UniPush credentials, and the server could reach `https://restapi.getui.com/` with a `200`.
- But across 9 days of `sys-info.log` and `sys-error.log`, from 1 Dec to 9 Dec, there were only records of `/api/v1/push/register-device` saving CIDs. `uniAppPush` never ran once, and there was not even a log of a failed token request. The backend's alarm callback simply never calls push.
- Even if it did, Android phones in Malaysia do not have the Chinese vendors' push channels. Without FCM in the app, nothing arrives once the process is killed.

The jar could not be changed and the app could not be rebuilt, so this went around both.

There were three candidates: CallMeBot, free but only to one person; Meta Cloud API; or a self-hosted WhatsApp Web bridge such as whatsmeow, which can post to groups and needs a number to scan a QR code. After the site agreed, I went with the self-hosted bridge plus a container that polls the database:

```text
whatsapp_bridge    go-whatsapp-web-multidevice, bound to 127.0.0.1:3005 only
                   Basic Auth, --base-path=/wa-admin, proxied by Nginx for QR login
whatsapp_notifier  python:3.11-alpine + pymysql
                   rereads config.json every 3 s, polls alarm_event incrementally
```

The notifier is simple:

- It polls with `alarm_event_id > last_alarm_id` and keeps the cursor in `state.json`.
- On first start it sets the cursor to the current max ID, otherwise every old alarm would be sent again.
- For a new alarm it waits up to 8 seconds for the backend to write the recording path, then sends the details in Chinese and English with a public link to the recording.
- If `config.json` has no `targets`, it skips sending and does not move the cursor, so alarms from before the group is set up are not lost.

This uses the unofficial WhatsApp Web protocol, which can get a number banned. The QR code was scanned with a spare number that is not used for anything else. `/wa-admin` returns `401` without credentials, and once the group is set up that public entry can be removed.

One more fix came on 10 Dec. The night before, the `location_desc` of the devices in the database had been changed to shorter names. The notifier's English location dictionary was keyed on the full names, so it missed and WhatsApp showed the location in Malay. Adding both the 4 short names and the full names to the dictionary and rebuilding the container fixed it.

## 4. Three languages, in the frontend only

Rule names, atomic rule parameters, default alarm sounds, building, floor and room names and device names are all stored in Malay in MySQL. That is fine for the Malaysian teachers, but colleagues in China switching the interface to Chinese or English could not make sense of the rules they were editing.

The database cannot be translated, because the teachers and the mobile app read those fields directly. So I added a translation layer in the frontend, `ui-v2.js`, that leaves the data alone:

- It reads `localStorage.getItem("language")` for the current language (`zh-CN`, `en-US` or Malay).
- It only changes displayed text: 5 complex rules, 5 atomic rules, 18 atomic rule parameters, 5 default alarm sounds, `<el-select>` options, and the multi-level `.el-cascader` paths for buildings, floors and rooms.
- Editable `<input>` fields keep their original value, with a `.i18n-hint` line underneath showing the Chinese or English. What gets saved is still the Malay original.
- The unit in alarm details used to be garbled as `Mikrogram setiap meter padu??g/m?` and now shows `μg/m³`.

New versions reach browsers through the `?v=` query in `index.html`.

On the morning of 10 Dec I found that `index.html` had been rolled back at 20:36:08 the day before. It no longer loaded `ui-v2.js` or `ui-v2.css`, so the translations and the layout fixes were both gone. It is the same kind of problem as the overwritten `server.py` in the [other post](/2026/12/10/malay-asr-round-two/). After restoring from the backup folder the version became `?v=20261210a`, and `?v=20261210b` when read-only mode went in.

## Every step has a backup

Each of these changes is written up in `OPS_CHANGELOG.md` with the time, backup path and check result. Nginx changes go through `nginx -t` first, JS changes through `node --check`, and then `curl` checks what the public domain returns. I am not the only person changing this machine, so with these records I at least know which file changed when, and can roll back from the backups.
