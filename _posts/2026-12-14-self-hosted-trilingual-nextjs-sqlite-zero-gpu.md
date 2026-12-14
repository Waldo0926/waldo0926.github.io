---
layout: post
date: 2026-12-14 21:25:00 +0800
project: Web & Showcase
description: "Rebuilding a trilingual corporate website on Next.js 15 with built-in node:sqlite, zero-GPU grounded product search, and Cloudflare Tunnel cutover lessons."
ref: self-hosted-trilingual-nextjs-sqlite-zero-gpu
lang: en
title: "Self-Hosting a Trilingual Next.js 15 Site with Built-In SQLite and Zero-GPU Product Search"
tags: [Next.js, SQLite, Docker, Cloudflare, SEO]
image: /assets/og/self-hosted-trilingual-nextjs-sqlite-zero-gpu.png
---

> **Anonymization note**: Hostnames, internal addresses, directory names, product models, and scene labels in this post are anonymized; no specific organization, client, or proprietary asset is disclosed.

Earlier I described [how a nightly Python pipeline turned a shared NAS folder into 55 trilingual static product sheets](/2026/12/13/nas-to-trilingual-static-catalog-pipeline/). That solved sales distribution, yet the public corporate domain still redirected to an external site whose `robots.txt` set `Disallow: /`, whose `sitemap.xml` was empty, whose contact form only opened `mailto:`, and whose pages exposed barely a quarter of the hardware catalog.

Instead of patching an opaque build output, I rebuilt the entire trilingual site (`en`, `zh`, `ms`) from scratch in Next.js 15 App Router and deployed it in a loopback-bound Docker container on the office Linux host.

## 1. Zero-compile SQLite persistence via `node:sqlite`

Contact forms on small company sites fail silently in two common ways: `mailto:` links drop leads when visitors browse on a phone without a configured mail app, and direct webhook calls drop leads whenever the downstream workflow engine or CRM restarts.

To avoid both failure modes without adding a separate database container, the `POST /api/inquiries` handler validates submissions with Zod, enforces an in-memory sliding-window IP rate limit and hidden honeypot check, writes every lead first to a local SQLite database with a generated reference code, and only then forwards the JSON payload asynchronously to an internal `n8n` webhook with a 5-second timeout. If the webhook fails or is temporarily unconfigured, the row stays intact with `webhook_status` marked `"failed"` or `"skipped"`.

Using Node 22's built-in `node:sqlite` (`DatabaseSync`) eliminated native C++ compilation (`better-sqlite3` / `node-gyp`) across both macOS local builds and Alpine Linux Docker images. One bundler gotcha surfaced immediately: Next.js attempts to analyze built-in `node:` imports during bundling unless explicitly marked external in `next.config.ts`:

```ts
const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["node:sqlite"],
};
```

That single configuration line kept the Docker runtime image minimal on `node:22-alpine` while preserving synchronous, ACID-backed SQLite writes inside `/app/data/inquiries.sqlite`.

## 2. Keeping a public Q&A widget off the shared GPU

The host workstation runs a single 20 GB GPU reserved for 3D rendering, video restoration, and internal knowledge tools. Wiring a public website chat bubble directly to local Ollama would let external visitors stall or OOM internal GPU workloads.

Instead, `POST /api/assistant` defaults to deterministic, zero-GPU trilingual retrieval over the 55-item catalog, four institutional solution blueprints, and live 3D showcase portals. Queries pass through an `en`/`zh`/`ms` synonym expander (linking domain terms like `smartboard`, `interactive`, `recording`, `drone`, and `3d` across all three languages), rank matching products by field weight, return clickable links, and always append a fixed disclaimer stating that confirmed pricing, stock, and warranty require a formal human quotation. An optional external OpenAI-compatible API adapter behind a daily request cap (`ASSISTANT_DAILY_LLM_CAP`) remains disabled unless explicitly configured.

## 3. Build-time price filtering and preview `noindex` isolation

Syncing 55 catalog entries directly from internal workspace metadata carries a real leak risk: dealer spreadsheets and internal cost sheets live alongside public brochures. The build-time sync script (`scripts/sync-catalog.mjs`) runs a strict Zod filter dropping every document where `price_flag === true` or `tier > 0` (excluding 194 internal documents in the first run), and unit tests scan the generated JSON artifact to guarantee those documents never enter source control.

A second SEO trap appeared once the site needed both a staging preview domain (`preview.example.com`) and production domains (`example.com`, `www.example.com`) pointing at the exact same container: search engines could index the preview host as duplicate content. Rather than embedding `<meta name="robots" content="noindex">` in HTML, a lightweight `src/middleware.ts` checks the incoming `Host` header and injects `X-Robots-Tag: noindex, nofollow` strictly when `host.startsWith("preview.")`:

```ts
export function middleware(request: NextRequest) {
  const response = NextResponse.next();
  const host = (request.headers.get("host") || "").toLowerCase();
  if (host.startsWith("preview.")) {
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
  }
  return response;
}
```

Combined with a generated `sitemap.xml` (237 localized `hreflang` URLs), `Organization`, `Product`, `BreadcrumbList`, and `FAQPage` JSON-LD blocks, and offline-safe Google Fonts links (avoiding build-time `next/font` network fetches inside sandboxed CI and Docker builds), the production origin became cleanly indexable without touching the preview guard.

## 4. Credential-free shipping and the DNS cache split

Because the Linux server hosts shared office tools, zero GitHub credentials are stored on the machine. Deployments pack a clean branch archive from the workstation using `git archive`, copy the tarball over SSH to `/tmp`, extract it into an isolated app folder, and rebuild the container bound exclusively to `127.0.0.1` behind Cloudflare Zero Trust Tunnel.

During domain cutover, deleting the legacy 301 redirect rule and attaching both the apex and `www` hostnames to the tunnel looked broken from the workstation browser: Chrome showed a blank page with a certificate mismatch (`404`). Querying different resolvers revealed why. Public `8.8.8.8` already returned the new Cloudflare edge proxy IPs and served HTTP 200 across every route, whereas `1.1.1.1` and local Tailscale DNS caches still held the previous hosting provider's IP (`203.0.113.22`) until TTL expiration and a local `dscacheutil -flushcache` cleared them. Verifying against the edge IP directly via `curl --resolve` separated propagation lag from actual tunnel misconfiguration in under a minute.
