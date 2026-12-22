---
layout: post
date: 2026-12-22 18:00:00 +0800
project: Infra & GPU Ops
description: "How I consolidated 21 self-hosted web apps onto one domain with Cloudflare Tunnel, gated 5 zero-auth internal tools behind Access email OTP before routing, exposed a Samba NAS safely over the web, and designed a dual-SAN cert migration so active overseas VPN clients never drop."
ref: zero-downtime-domain-migration-access-and-dual-san-vpn
lang: en
title: "Zero-Downtime Domain Migration, Access OTP, Web NAS & Dual-SAN VPN"
tags: [Cloudflare, Zero-Trust, VPN, Docker, Linux, Self-Hosting]
image: /assets/og/zero-downtime-domain-migration-access-and-dual-san-vpn.png
---

> **Anonymization note**: Hostnames, domains, IP ranges, directory names, account names, and tunnel identifiers in this post are replaced with documentation examples (`corp.example`, `legacy.example`, `192.0.2.x`, `10.x.0.1`). No real organization details, credentials, or keys are disclosed.

When an internal server grows organically for a few months, access links end up scattered everywhere. Some apps sit on a legacy personal domain, a few have corporate subdomains, half of them only work by LAN IP and port, and remote VPN profiles still point to the old hostname.

I recently cleaned up 21 self-hosted web services plus a Samba NAS and dual-protocol VPN on a single Linux host. The constraint was simple: unify everything under one corporate domain (`corp.example`) without interrupting active remote users or accidentally exposing unauthenticated internal tools.

## 1. Split the tunnel by ownership, and gate before routing

The first trap showed up during inventory. A legacy `cloudflared` user service was still serving two migrated business hostnames, so my first instinct was to stop it. Checking the live tunnel config saved me from an outage: that same legacy tunnel also served four unrelated standalone apps on `*.legacy.example`. I left the legacy tunnel running and only marked the two migrated hostnames for cleanup inside the old Cloudflare account.

On the corporate tunnel (`corp.example`), I grouped all 21 web services strictly by whether the origin app has built-in authentication:

* **16 direct HTTPS routes**: public marketing pages, portal, showcase sites, and apps that already enforce account logins (ERP, CRM, AI chat, PDF toolkit, password vault, video library, CMS admin, diagram tool, workflow editor, status page, and demo portal).
* **5 Cloudflare Access email OTP routes**: high-privilege or zero-auth internal tools (`nas`, `nas-pw`, `search`, `studio`, and `pa.corp.example`). For every single one of these, I created the Zero Trust Self-Hosted Application and attached an email domain One-Time PIN policy (24-hour session) **before** creating the public Tunnel route.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/zero-downtime-domain-migration-access-and-dual-san-vpn/access-topology-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/zero-downtime-domain-migration-access-and-dual-san-vpn/access-topology-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Anonymized access topology showing 16 direct HTTPS routes, 5 Cloudflare Access email OTP routes, an isolated legacy tunnel, and a single Linux host running FileBrowser Web NAS alongside LAN-only SMB 445.">
    </picture>
  </div>
  <figcaption>Consolidated access topology: 16 direct HTTPS apps, 5 Access email OTP apps, an isolated legacy tunnel, and LAN-only SMB 445.</figcaption>
</figure>

After adding the routes, I probed each gated subdomain with `curl` without cookies and verified all five returned HTTP `302` redirects to `cloudflareaccess.com`. None of them briefly leaked to the public internet.

## 2. Putting a Samba NAS behind Cloudflare Tunnel safely

Native SMB (port 445) cannot traverse an HTTP Cloudflare Tunnel, so colleagues outside the office previously needed a VPN just to grab a PDF. To give external browsers zero-VPN access (`nas.corp.example`) while keeping native SMB drive mounting on office LAN and WireGuard VPN, I deployed a lightweight FileBrowser container alongside Samba.

A few practical details mattered more than the Compose snippet itself:

* **Never mount backup trees.** Only the 7 active business folders went into the container. `Backups` and `lost+found` stayed completely unmounted.
* **Enforce read-only at the Docker mount layer.** The 4 shared asset libraries (approved product docs, 3D archives, media, and software) are mounted `:ro`. Even if a user account or web app bug tries to write or delete there, the kernel returns `Read-only file system`. I verified this directly with a `touch` test inside the container.
* **Isolate mutable shares per user.** The 3 writable folders (`Home`, `Departments`, `Projects`) are mounted `:rw`, with public signup, non-admin `execute`, and `share` disabled. Each user gets regex deny rules blocking other users' personal directories, unauthorized departments, and `.RecycleBin`.
* **Chunk uploads under Cloudflare's 100 MB request cap.** Setting FileBrowser's TUS chunk size to 20 MB lets colleagues upload large decks and videos cleanly through Cloudflare's proxy.
* **Watch out for decimal vs octal CLI flags.** Passing `--dir-mode 2770` to `filebrowser config set` was silently parsed as decimal `2770` (`0o5322`). Checking the printed summary caught it immediately, and I stopped the container briefly to set `--dirMode 0770` (`0o770`) and `--fileMode 0660`.
* **Track upstream maintenance status.** On first boot, the container logged that the original upstream FileBrowser project is archived as of September 2026 and no longer ships security fixes. Fronting it with Cloudflare Access OTP keeps unauthenticated traffic away from the login surface today, and I recorded migrating to a maintained fork on my follow-up list.

For the NAS password self-service portal (`nas-pw.corp.example`), it already bound strictly to `127.0.0.1`, LAN, and WireGuard VPN. Pointing the Tunnel route at `127.0.0.1` behind Cloudflare Access gave colleagues a safe public password page without opening any router ports or changing the app's IP allowlist.

## 3. Dual-SAN TLS so overseas VPN clients never disconnect

Migrating the VPN hostname (`vpn.legacy.example` to `vpn.corp.example`) was the riskiest part because colleagues travelling overseas actively relied on the old config.

Looking at each protocol separately simplified the design:

* **WireGuard (UDP 51820)** and **VLESS+Reality (TCP 443)** do not validate the server's own domain name on the server side. As long as both DDNS records point to the same WAN IP, legacy and corporate hostnames coexist immediately.
* **Hysteria2 (UDP 443)** strictly checks TLS SNI against the server certificate. Swapping the hostname in sing-box's inline ACME block would drop every active client sending `sni=vpn.legacy.example`. Worse, the two domains live in **two separate Cloudflare accounts**, and sing-box's inline ACME block is slated for removal in a future release anyway.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/zero-downtime-domain-migration-access-and-dual-san-vpn/dual-san-vpn-migration-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/zero-downtime-domain-migration-access-and-dual-san-vpn/dual-san-vpn-migration-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Comparison between breaking active Hysteria2 clients by replacing inline ACME in place versus issuing one Let's Encrypt dual-SAN certificate covering both vpn.corp.example and vpn.legacy.example via a Certbot dual-zone DNS-01 hook.">
    </picture>
  </div>
  <figcaption>Left: swapping inline ACME drops existing Hysteria2 clients. Right: one dual-SAN certificate keeps both hostnames alive while new profiles default to the corporate domain.</figcaption>
</figure>

The fix is a small dual-zone Certbot DNS-01 hook that picks the right API token file (`chmod 600`) based on `CERTBOT_DOMAIN`:

1. Create `_acme-challenge.<domain>` TXT records in Zone A (`corp.example`) and Zone B (`legacy.example`) and wait 25 seconds for propagation.
2. Issue one Let's Encrypt certificate carrying both SANs (`DNS:vpn.corp.example` and `DNS:vpn.legacy.example`).
3. Install renewed certs into sing-box's cert directory (`root:sing-box 640`) via a Certbot deploy hook, switch `hy2-in.tls` from inline ACME to static `certificate_path` and `key_path`, and reload sing-box without touching any user UUIDs or passwords.
4. Update the default `endpoint` and `meta.env` `HOST` to `vpn.corp.example` so every newly provisioned profile uses the corporate domain.
5. **Keep the legacy DDNS timer running.** On this host, the legacy DDNS service also ran an `ExecStartPost` script that kept `nftables` dynamic WAN IP sets updated. Disabling it blindly would have silently broken outbound firewall syncing.

I staged the full migration script with automatic backup and `ERR` rollback, validated it with `bash -n`, and left execution for an after-hours maintenance window.

## 4. Rollout checklist I kept for next time

1. Always audit **what else** runs inside an old tunnel or DDNS timer before disabling it.
2. For any zero-auth internal web app, create and verify the Zero Trust Access policy **before** attaching the public Tunnel hostname.
3. Combine container-level `:ro` mounts with per-user ACL rules when exposing a shared NAS over HTTP, and verify both with a real write attempt.
4. When moving a TLS-verified VPN domain across two DNS accounts, issue a dual-SAN cert first, test new configs in parallel, and only retire the old hostname after every active device switches over.
5. Close the loop with a single concise access guide (PDF and DOCX) so non-technical teammates know which links work directly, which ask for a 6-digit email code, and when they still need WireGuard.
