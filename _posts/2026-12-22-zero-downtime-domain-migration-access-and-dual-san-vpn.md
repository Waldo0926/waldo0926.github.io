---
layout: post
date: 2026-12-22 18:00:00 +0800
project: Infra & GPU Ops
description: "Notes from moving 21 self-hosted web apps onto one domain with Cloudflare Tunnel, putting 5 zero-auth internal tools behind Access email OTP before routing, adding a browser NAS next to Samba, and preparing a dual-SAN cert so active VPN clients do not drop."
ref: zero-downtime-domain-migration-access-and-dual-san-vpn
lang: en
title: "Zero-Downtime Domain Migration, Access OTP, Web NAS & Dual-SAN VPN"
tags: [Cloudflare, Zero-Trust, VPN, Docker, Linux, Self-Hosting]
image: /assets/og/zero-downtime-domain-migration-access-and-dual-san-vpn.png
---

> **Anonymization note**: Hostnames, domains, IP ranges, directory names, account names, and tunnel identifiers in this post are replaced with documentation examples (`corp.example`, `legacy.example`, `192.0.2.x`, `10.x.0.1`). No real organization details, credentials, or keys are disclosed.

After a few months of adding services to one Linux server, the links ended up all over the place. Some ran on an old personal domain, some on the company domain, a bunch only worked as `192.0.2.x:<port>`, and colleagues travelling abroad still had VPN profiles pointing at the old hostname.

Today I moved the remaining web apps onto `corp.example`, set up a browser frontend for the Samba NAS, and staged a VPN domain change so nobody currently connected gets kicked off.

## 1. Checking the old tunnel before touching it

One legacy `cloudflared` user service was still serving two migrated hostnames on `legacy.example`. I almost disabled it, then checked its active ingress config in `journalctl` first. That same tunnel also carried four unrelated apps on `*.legacy.example`. I left the service running and marked only the two migrated hostnames to be removed in the old Cloudflare dashboard.

On the `corp.example` tunnel, there are now 21 web routes split into two groups. Sixteen already have their own login or serve static pages (website, portal, showcase, ERP, CRM, AI chat, PDF tools, password vault, video library, CMS admin, draw.io, n8n, uptime status, and a demo site), so they go straight through HTTPS. Five internal tools either have no login screen at all or touch sensitive files: `nas`, `nas-pw`, `search`, `studio`, and `pa.corp.example`. For those five, I created the Cloudflare Access self-hosted app and attached an email domain One-Time PIN policy (24-hour session) before adding each Tunnel route.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/zero-downtime-domain-migration-access-and-dual-san-vpn/access-topology-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/zero-downtime-domain-migration-access-and-dual-san-vpn/access-topology-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Anonymized access topology showing 16 direct HTTPS routes, 5 Cloudflare Access email OTP routes, an isolated legacy tunnel, and a single Linux host running FileBrowser Web NAS alongside LAN-only SMB 445.">
    </picture>
  </div>
  <figcaption>Access layout after moving to corp.example: 16 direct HTTPS apps, 5 Access email OTP apps, the untouched legacy tunnel, and LAN-only SMB 445.</figcaption>
</figure>

Right after creating each route, I checked it with a cookieless `curl` request to confirm it returned HTTP `302` to `cloudflareaccess.com`. Right after adding `nas.corp.example`, my Mac returned status `000` only because I had queried that nonexistent name a few minutes earlier and cached the negative DNS lookup. Checking against `1.1.1.1` cleared up the confusion right away:

```text
$ dig +short @1.1.1.1 nas.corp.example
198.51.100.10
$ curl -s -o /dev/null -w "%{http_code} %{redirect_url}\n" \
  --resolve nas.corp.example:443:198.51.100.10 https://nas.corp.example
302 https://example.cloudflareaccess.com/cdn-cgi/access/login/nas.corp.example...
```

## 2. Adding a web UI next to Samba

SMB on port 445 cannot go over an HTTP Cloudflare Tunnel, so staff outside the office had to turn on WireGuard just to pull a PDF. I put a FileBrowser container next to Samba on `nas.corp.example` so browsers can open it without VPN, while office laptops and WireGuard users keep mounting SMB directly.

I only mounted the 7 active business folders into the container and left `Backups` and `lost+found` out completely. Four shared asset libraries (`Products`, `3D Archive`, `Media`, and `Software`) are mounted `:ro`, so even if something goes wrong in the web app, writes fail at the filesystem level:

```text
$ docker exec web-nas touch /srv/Products/.ro_test
touch: /srv/Products/.ro_test: Read-only file system
```

The three writable folders (`Home`, `Departments`, and `Projects`) are mounted `:rw`. Public signup, `execute`, and `share` are turned off for normal accounts, and each user gets regex deny rules hiding other users' `Home` directories, departments they do not belong to, and `.RecycleBin`. I set the TUS chunk size to 20 MB so uploads stay well under Cloudflare's 100 MB request cap.

Two small surprises popped up in the container output. First, passing `--dir-mode 2770` to `filebrowser config set` was parsed as decimal instead of octal:

```text
Directory Creation Mode: 0o5322
```

I stopped the container, reset it with `--dirMode 0770 --fileMode 0660`, and checked that it printed `0o770`. Second, the startup log printed a deprecation notice:

```text
NOTICE: File Browser is being wound down.
NOTICE: The project is archived on 2026-09-01, after which there will be no
NOTICE: further releases and no security fixes.
```

Since Cloudflare Access already sits in front of the login screen, I left it running for now and noted a future swap to a maintained fork on my to-do list.

The NAS password change portal (`nas-pw.corp.example`) already bound only to `127.0.0.1`, LAN, and WireGuard. Pointing the Tunnel route at `127.0.0.1` behind Cloudflare Access put it online without touching its IP allowlist or opening a router port.

## 3. Preparing a dual-SAN cert for the VPN hostname change

Moving the VPN address from `vpn.legacy.example` to `vpn.corp.example` was the trickier part because colleagues travelling abroad were actively using the old config.

WireGuard (UDP 51820) and VLESS+Reality (TCP 443) do not check the server's own hostname, so pointing both DDNS records at the same WAN IP lets old and new clients work side by side. Hysteria2 (UDP 443) does check TLS SNI against the certificate. Replacing `vpn.legacy.example` inside sing-box's inline ACME block would immediately fail handshakes for every client still sending the old SNI. On top of that, the two domains live in two different Cloudflare accounts, and sing-box is phasing out inline ACME config in future releases anyway.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/zero-downtime-domain-migration-access-and-dual-san-vpn/dual-san-vpn-migration-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/zero-downtime-domain-migration-access-and-dual-san-vpn/dual-san-vpn-migration-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Comparison between breaking active Hysteria2 clients by replacing inline ACME in place versus issuing one Let's Encrypt dual-SAN certificate covering both vpn.corp.example and vpn.legacy.example via a Certbot dual-zone DNS-01 hook.">
    </picture>
  </div>
  <figcaption>Left: swapping inline ACME drops existing Hysteria2 clients. Right: one dual-SAN certificate serves both hostnames while new configs default to corp.example.</figcaption>
</figure>

I wrote a small Certbot DNS-01 hook that picks between two `chmod 600` token files depending on `CERTBOT_DOMAIN`. It creates `_acme-challenge` TXT records in both Cloudflare accounts, waits 25 seconds, issues one Let's Encrypt certificate covering both `DNS:vpn.corp.example` and `DNS:vpn.legacy.example`, and cleans up the TXT records afterward. A deploy hook copies the renewed files to sing-box's cert folder (`root:sing-box 640`) and reloads the service.

Inside the script, `hy2-in.tls` switches from inline ACME to static `certificate_path` and `key_path` without modifying any UUIDs or passwords, while `/etc/wireguard/endpoint` and `meta.env` switch to `vpn.corp.example` so newly generated configs use the new domain. While checking the systemd drop-ins for the old DDNS timer, I noticed one more catch:

```ini
[Service]
ExecStartPost=-/usr/local/sbin/proxy-guard-sync.sh
```

The old timer also triggers the script that updates `nftables` dynamic WAN IP sets. Stopping it blindly would have broken firewall syncing, so it stays enabled for now.

## What is still left to do

I validated the migration script with `bash -n` and added timestamped backups plus an `ERR` rollback trap, then left it waiting for an off-hours maintenance window. After that runs, I still need to remove the two migrated hostnames from the legacy Cloudflare account, move active overseas devices over to `vpn.corp.example` when convenient, and eventually replace the archived FileBrowser container with an actively maintained fork.

I also generated a 3-page bilingual PDF and Word guide so non-technical teammates know which links open directly, which ask for a 6-digit email code, and when they still need WireGuard to mount SMB drives.
