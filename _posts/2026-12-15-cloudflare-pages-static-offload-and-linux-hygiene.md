---
layout: post
date: 2026-12-15 01:05:00 +0800
project: Infra & GPU Ops
description: "Moving static docs and blog sites to Cloudflare Pages without rebuilding twice, dodging a password-protected Nginx subpath trap before cutting DNS, and fixing two quiet cron and fstab bugs."
ref: cloudflare-pages-static-offload-and-linux-hygiene
lang: en
title: "Offloading Static Sites to Cloudflare Pages and Catching a Subpath Auth Trap Before DNS Cutover"
tags: [Cloudflare Pages, Nginx, Linux, systemd, DevOps]
image: /assets/og/cloudflare-pages-static-offload-and-linux-hygiene.png
---

> **Domain migration (2026-12-20)**: The blog and tools documentation domains have since moved from `blog.secureview.tech` and `docs.secureview.tech` to [sxwen.com](https://sxwen.com) and [docs.sxwen.com](https://docs.sxwen.com) (with 301 redirects from the legacy subdomains); the Cloudflare Pages branch-offload architecture described below remains unchanged.

> **Anonymization note**: Server hostnames, public IPs, and user identifiers in this post are generalized; public project repositories and domain structure match production behavior.

Keeping pure static HTML sites on an application VPS means paying for bandwidth, cron sync jobs, and Certbot renewals on files that never talk to a database. Ahead of reviewing how my four Linux nodes split workloads, offloading static sites to Cloudflare Pages and GitHub Pages was the cleanest way to cut unnecessary Nginx vhosts.

What looked like a ten-minute DNS swap nearly broke a private subpath until a pre-cutover Nginx check caught it, and the surrounding host sweep surfaced two quiet Linux bugs running in the background.

## 1. Connecting pre-built branches (`gh-pages` and `site`) to Cloudflare Pages

Both my tools documentation site (`docs.secureview.tech`) and this blog (`blog.secureview.tech`) already had GitHub Actions pipelines compiling their output into dedicated branches:

- `monash-tools-docs` compiles Astro Starlight onto `gh-pages`, and that workflow also clones the Chrome extension repo to package a ready-to-download `.zip` inside `downloads/`.
- `waldo0926.github.io` builds Jekyll into a standalone `site` branch specifically so the primary `waldo0926.github.io` domain continues working on `main` without collision.

If I connected Cloudflare Pages to `main` and asked Cloudflare to run build commands, it would miss the packaged Chrome extension zip or risk stepping on existing `*.github.io` settings. Instead, pointing Cloudflare Pages directly at the **compiled branches** (`gh-pages` for docs, `site` for the blog) with empty build command and `/` output directory meant Cloudflare simply serves the exact artifact CI already tested.

Before touching Nginx or cron on the VPS, I checked DNS propagation across multiple resolvers using `dig @1.1.1.1` and tested edge responses directly with `curl --resolve`. Even when local workstation DNS still cached the old VPS IP for a few minutes, confirming `HTTP/2 200` and `server: cloudflare` on `install.sh`, the `.zip` archive, and the blog root verified zero downtime. Only then did I remove the VPS `/opt/blog/sync.sh` cron entry and disable the Nginx vhosts for those two domains. One subtle dependency stayed on the VPS on purpose: `monash-tools-docs`'s cron script was slimmed down to just `git pull` the source `repo/` directory so `wechat-bot` continues indexing the latest public Chinese `.mdx` files every six hours.

## 2. Checking Nginx before flipping DNS saved a private subpath

The third candidate for static offload was `ed-web`, a zero-backend client-side forum reader published on `monashed.secureview.tech/app/`. Moving `monashed.secureview.tech` straight to Cloudflare Pages seemed obvious until I read `/etc/nginx/sites-available/monashed` line by line before changing DNS.

The server block revealed a mixed setup:

- The root of `monashed.secureview.tech` serves an hourly private static digest protected behind `auth_basic`, `noindex` headers, and rate limits.
- Only `location ^~ /app/` turns `auth_basic off;` to serve the open-source static files for `ed-web`.

Flipping the apex `A` record of `monashed.secureview.tech` to Cloudflare Pages would have cut off the private digest completely and broken `/app/` routing. Keeping `monashed.secureview.tech` on the VPS while enabling a dedicated GitHub Actions Pages workflow on `ed-web` (publishing to `waldo0926.github.io/ed-web/`) immediately provided a VPS-free public mirror without disturbing the private root.

## 3. Two quiet Linux bugs caught in the same sweep

Checking the rest of the fleet alongside the static cutover turned up two classic Linux issues that had been sitting silently in logs:

1. **Cron failing `systemctl --user` every 15 minutes**: My multi-node audit script ran cleanly in interactive SSH sessions, yet every cron run reported two `[FAIL]` alerts (`Failed to connect to bus: No medium found`) on user-level systemd units. Cron starts with a stripped environment missing `XDG_RUNTIME_DIR` and `DBUS_SESSION_BUS_ADDRESS`. Injecting `XDG_RUNTIME_DIR=/run/user/<uid>` and `DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/<uid>/bus` inside `check_user_service()` fixed cron checks immediately without touching systemd linger configuration.
2. **A 128 GB SSD sitting unmounted while `/` hit 85%**: One standby home box (`3.7 GB` RAM) kept triggering disk warnings (`23 GB / 28 GB` used, `4.1 GB` free) while `lsblk` showed a healthy `119.2 GB` ext4 partition (`/dev/sdb1`) completely unused. Checking `/etc/fstab` explained why: an older `/data` line referenced an obsolete disk UUID, so `/dev/sdb1` had never mounted since an earlier disk swap.

After backing up `/etc/fstab` and replacing the stale UUID with `/dev/sdb1`'s real UUID, `mount /data` immediately restored `117 GB` of usable capacity (`55 GB` free). Vacuuming `1 GB` of old systemd journals (`journalctl --vacuum-size=150M`), clearing `apt`, `pip`, and `uv` caches, and archiving an inactive `4.9 GB` directory from `/root` onto `/data` dropped root disk usage from **85% (4.1 GB free) down to 60% (11 GB free)** without deleting a single file.
