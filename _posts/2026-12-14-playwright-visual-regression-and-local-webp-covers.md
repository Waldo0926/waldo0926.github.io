---
layout: post
date: 2026-12-14 21:35:00 +0800
project: Web & Showcase
description: "Moving 41 product covers from slow cross-tunnel JPEGs to 1.1 MB local WebP assets and turning four real desktop and mobile UI bugs into automated Playwright CI gates."
ref: playwright-visual-regression-and-local-webp-covers
lang: en
title: "From 9.7 MB Remote Covers to 1.1 MB Local WebP and Playwright Visual CI Gates"
tags: [Playwright, Next.js, WebP, CI, Accessibility]
image: /assets/og/playwright-visual-regression-and-local-webp-covers.png
---

> **Anonymization note**: Hostnames, internal addresses, directory names, product models, and scene labels in this post are anonymized; no specific organization, client, or proprietary asset is disclosed.

Passing unit tests and `next build` proves that TypeScript types align and static pages compile, yet it says nothing about whether product photos load smoothly, whether a translated navigation bar wraps vertically on a laptop, or whether floating mobile widgets collide on a `390px` viewport.

After deploying the first build of the trilingual catalog site, an automated headless browser walkthrough across desktop (`1440x900`) and mobile (`390x844`) caught four concrete defects that manual spot checks had missed.

## 1. Replacing 9.7 MB cross-tunnel JPEGs with 1.1 MB local WebP

Initially, every product card pointed its `<img>` source directly at an external showcase subdomain (`https://showcase.example.com/p/products/<slug>/cover.jpg`). Inspecting the live grid exposed two issues at once:

1. Fetching dozens of multi-hundred-kilobyte JPEGs concurrently across a tunnel stalled initial page load and left cards showing raw broken-image icons while loading.
2. Fourteen entries in the 55-item catalog (newly added accessories and comparison sheets) did not have a `cover.jpg` file on disk yet, causing guaranteed 404 requests.

Rather than serving heavy JPEGs over a separate subdomain, a short Pillow script on the workstation resized all 41 existing cover photos to an `800x600` bounding box and encoded them as quality-82 WebP files directly inside `public/products/<slug>.webp`, shrinking total payload from `9.7 MB` down to `1.1 MB`. During catalog generation, `scripts/sync-catalog.mjs` checks whether each local `.webp` exists on disk: items with a file get `/products/<slug>.webp`, while the remaining 14 items get `""` so the browser never triggers a 404. A shared `ProductCover` component renders an architectural gradient card with the category pill and product title whenever `src` is empty or fails to load, eliminating broken-image icons across the grid, comparison drawer, and hero view.

## 2. Three layout and data bugs caught in real viewports

Inspecting rendered DOM bounding boxes across `en`, `zh`, and `ms` exposed three subtle defects:

- **Laptop header wrapping**: At `1440px` width, adding the `3D Hub`, `Pause FX`, language pills, and consultation CTA caused the Simplified Chinese and English nav links to wrap onto two lines inside a fixed-height header. Adding `whitespace-nowrap shrink-0`, tightening horizontal gap at `lg`, and hiding auxiliary text labels below `2xl` (while keeping icon + `aria-label` + tooltip) restored single-line alignment across all three languages.
- **Floating widget collisions on mobile**: On `390x844`, opening two items in the product comparison drawer placed its bottom-left pill (`bottom-16 left-4`) directly under the bottom-right AI assistant button (`bottom-16 right-4`), while the fixed mobile action bar clipped the footer copyright line. Raising footer bottom padding (`pb-28 md:pb-0`) and stacking the mobile comparison pill cleanly above the assistant button (`bottom-32 left-4 md:bottom-5`) resolved both overlaps.
- **Duplicate titles and untranslated demo links**: Auditing the rendered catalog showed two models sharing an identical `product_name` copied from an earlier spec template, a missing letter typo in one model title, and a hard-coded Chinese showcase CTA leaking onto `/en` product pages. All three were fixed structurally inside `sync-catalog.mjs` and guarded by unit assertions in `tests/catalog.test.ts` rather than patched by hand in JSON.

## 3. Encoding visual and SEO checks into Playwright CI

To stop these exact regressions from ever slipping back in, I added a lightweight Playwright E2E suite (`e2e/smoke.spec.ts`) wired into GitHub Actions (`npm run test:e2e`) alongside the existing lint, typecheck, and Vitest job. Every pull request now starts the compiled Next.js server against a temporary SQLite file and verifies five end-to-end invariants in real Chromium:

1. **Zero `noindex` and single-line header**: Visits `/en`, `/zh`, and `/ms`, asserts `meta[content*="noindex"]` count is `0`, and checks every header navigation link's `boundingBox().height <= 44`.
2. **Zero broken images and interactive compare**: Opens `/en/products`, verifies all 55 cards render with zero `img.complete && img.naturalWidth === 0` elements, filters by keyword, selects two items, and asserts the comparison dialog opens.
3. **Localized 3D CTA check**: Visits `/en/products/model-a` and asserts no Chinese characters leak into the showcase button label.
4. **Live enquiry and assistant flow**: Submits a real form payload on `/en/contact`, checks the returned `REQ-YYYYMMDD-XXXX` reference pattern, and clicks a prompt in the floating assistant.
5. **SEO endpoint verification**: Fetches `/robots.txt` and `/sitemap.xml`, using a line-anchored regex (`/^Disallow:\s*\/\s*$/m`) so `Disallow: /api/` is allowed while a site-wide `Disallow: /` fails the build immediately.

Pairing local asset optimization with real browser bounding-box assertions turns one-off visual polish into permanent CI protection.
