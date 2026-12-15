---
layout: post
date: 2026-12-13 23:15:00 +0800
project: Infra & GPU Ops
description: "Lessons from sharing a single 20 GB VRAM workstation across 15+ team services: handling GPU contention without killing active inference, separating Tunnel vs VPN boundaries, and Nginx sub-path routing precedence."
ref: single-gpu-workstation-governance-and-tunnel-boundaries
lang: en
title: "Running 15+ Team Services on One 20 GB GPU Workstation: VRAM Contention, Tunnel Boundaries, and Nginx Routing"
tags: [Linux, Docker, GPU, Nginx, Cloudflare]
image: /assets/og/single-gpu-workstation-governance-and-tunnel-boundaries.png
---

> **Anonymization note**: Hostnames, internal addresses, directory names, product models, and scene labels in this post are anonymized; no specific organization, client, or proprietary asset is disclosed.

Earlier I documented how to isolate a second personal LLM instance on a shared 20 GB VRAM Linux workstation in [the isolated GPU stack post]({% post_url 2026-12-05-shared-gpu-isolated-stack %}). Since then, the same host (`192.168.x.x` on LAN, `10.x.0.1` over WireGuard) accumulated more than 15 team services: an ERP app, CRM, password vault, PDF toolkit, full-text NAS search, promo image generator, media server, workflow automation, 3D showcase gateway, and CAD estimator.

Running everything on one box worked well until daily usage exposed three practical friction points: GPU starvation, messy LAN port access, and Nginx sub-path collisions.

## 1. Checking GPU utilization before releasing VRAM

The image studio service checks `nvidia-smi` before starting a ComfyUI job and holds requests in queue unless at least `8000 MiB` of VRAM is free. During a server audit, `nvidia-smi` showed `19,700 MiB / 20,475 MiB` used because the isolated `ollama-personal` daemon (`127.0.0.1:11435`) was holding a 26B model in memory.

Instead of blindly restarting the daemon or forcing a model unload, checking live activity first saved an active job:

```bash
nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total --format=csv,noheader
# 92 %, 19700 MiB, 20475 MiB
```

GPU compute utilization sat between 89% and 98% continuously with a moving `expires_at` timestamp in `/api/ps`, meaning an offline inference batch was actively running. The safe fix was twofold:

1. Shorten `OLLAMA_KEEP_ALIVE` from `5m` to `2m` in the user-level systemd unit and run `systemctl --user daemon-reload` without restarting the running process, so VRAM automatically drains two minutes after the active batch finishes.
2. Keep `flock /tmp/gpu_job.lock` around scheduled batch scripts and clear stale failed transient units (`systemctl --user reset-failed`) so monitoring dashboards report real failures cleanly.

## 2. Three-tier network boundaries instead of exposing everything

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/single-gpu-workstation-governance-and-tunnel-boundaries/three-tier-boundaries-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/single-gpu-workstation-governance-and-tunnel-boundaries/three-tier-boundaries-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Diagram of three-tier network boundaries (public showcase, authenticated team apps over Cloudflare Tunnel, and LAN/WireGuard-only internal tools), plus VRAM keep-alive tuning and Nginx ^~ precedence">
    </picture>
  </div>
  <figcaption>Three-tier network boundary across 15+ team services on one 20 GB GPU host, alongside VRAM keep-alive draining and Nginx <code>^~</code> routing.</figcaption>
</figure>

Team members disliked memorizing a dozen port numbers (`:8088`, `:8090`, `:8094`, `:8097`, `:8444`) and installing a self-signed Root CA just to open the password vault on mobile devices. At the same time, exposing internal tools blindly onto the internet is unsafe when half of them have no built-in login.

Splitting services into three tiers keeps the boundary simple:

| Tier | Exposure | Examples | Why |
| :--- | :--- | :--- | :--- |
| Public showcase | Cloudflare Tunnel, no auth | 3D hub, product catalog, online product trial | Shared directly with clients and mobile QR scans |
| Authenticated team apps | Cloudflare Tunnel + app login | ERP, CRM, password vault, optional PDF/AI tools | Built-in auth + free edge TLS removes self-signed Root CA friction |
| LAN / WireGuard only | `192.168.x.x` / `10.x.0.1` | Samba NAS, NAS password portal, full-text search, draw.io, image studio, CAD estimator, status page | No login gate or high local I/O; never expose to the public internet |

One subtle trap appeared in the internal portal HTML: its link builder used `location.hostname + ":" + port`. That works when opened via LAN IP or VPN IP, yet the moment a portal sits behind an HTTPS domain (`work.example.com`), every internal card breaks by generating `https://work.example.com:8097`. Any unified portal bridging public subdomains and LAN-only tools needs explicit host awareness (HTTPS domain links for Tier 1 and Tier 2, LAN/VPN toggleable IP links for Tier 3).

## 3. Nginx `^~` precedence when migrating a root app to `/p/.../`

Originally, the 3D showcase gateway served one legacy scene (**Scene A**) directly at `/` while mounting newer projects dynamically via regex:

```nginx
location ~ ^/p/([a-z0-9_-]+)$ { return 301 /p/$1/; }
location ~ ^/p/([a-z0-9_-]+)/$ { rewrite ^/p/([a-z0-9_-]+)/$ /p/$1/index.html last; }
location ~ ^/p/([a-z0-9_-]+)/assets/(.+)$ { alias /usr/share/nginx/projects/$1/site/assets/$2; }
location ~ ^/p/([a-z0-9_-]+)/(.+)$ { alias /usr/share/nginx/projects/$1/site/$2; }
```

When `/` became a unified showcase landing page and **Scene A** moved to `/p/scene-a/`, a plain prefix block like `location /p/scene-a/` would lose to the regex block `location ~ ^/p/([a-z0-9_-]+)/(.+)$` and return `404` because Nginx evaluates regex locations after plain prefixes unless `^~` is set. Adding `^~` stops regex matching on that prefix:

```nginx
location = /p/scene-a { return 301 /p/scene-a/; }
location ^~ /p/scene-a/assets/ { alias /usr/share/nginx/scene_a/assets/; expires 7d; }
location ^~ /p/scene-a/ { alias /usr/share/nginx/scene_a/; index index.html; try_files $uri $uri/ =404; }
```

After reloading the container and regenerating the QR cards for the moved path, both `/` and `/p/scene-a/` served cleanly without touching the generic `/p/<slug>/` auto-mount pipeline.
