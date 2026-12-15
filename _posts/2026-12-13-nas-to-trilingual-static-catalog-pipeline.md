---
layout: post
date: 2026-12-13 23:10:00 +0800
project: Web & Showcase
description: "Building an automated pipeline that turns a read-only Samba NAS folder into 55 trilingual static product pages, source-checked Gotenberg PDF spec sheets, and QR cards, plus four real production bugs I caught."
ref: nas-to-trilingual-static-catalog-pipeline
lang: en
title: "Turning a Shared NAS Folder into a Trilingual Static Catalog with Source-Checked Specs"
tags: [Python, LLM, Gotenberg, Docker, Automation]
image: /assets/og/nas-to-trilingual-static-catalog-pipeline.png
---

> **Anonymization note**: Hostnames, internal addresses, directory names, product models, and scene labels in this post are anonymized; no specific organization, client, or proprietary asset is disclosed.

Sales teams often store brochures, Word spec sheets, PowerPoint decks, and demo videos inside shared Samba NAS folders. Those folders work well for internal file sharing, yet sending a customer a readable link from a phone requires extracting clean public PDFs, stripping internal pricing sheets, translating specifications into three languages (`zh`, `en`, `ms`), and generating printable QR cards.

I built a nightly Dockerized Python pipeline that mounts the approved NAS product directory read-only and rebuilds a static catalog website without duplicating manual data entry.

## 1. Pipeline architecture and source-grounding

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/nas-to-trilingual-static-catalog-pipeline/nas-catalog-pipeline-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/nas-to-trilingual-static-catalog-pipeline/nas-catalog-pipeline-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Four-stage pipeline from read-only Samba NAS mount through pricing regex isolation, local gemma4:12b JSON extraction with numeric verification, to 55 trilingual static pages, Gotenberg PDFs, and QR cards">
    </picture>
  </div>
  <figcaption>Four-stage nightly pipeline turning a read-only Samba NAS directory into 55 trilingual product pages, Gotenberg PDFs, and QR cards.</figcaption>
</figure>

The pipeline runs in three stages on a cron schedule:

1. **`catalog.py` (parse and filter)**: Recursively walks each approved product folder using `PyMuPDF`, `python-docx`, `python-pptx`, and `openpyxl`. Every document is tagged with a priority tier (top-level published files vs. supplementary subfolders vs. archived history) and checked against a pricing regex (`RM`, `MYR`, `USD`, unit price, cost, quotation keywords). Any price-flagged document is recorded in `review.txt` and never copied to the public site.
2. **`specs.py` (structured extraction and anti-hallucination gate)**: Sends up to 30 KB of extracted source text to a local Ollama model (`gemma4:12b`) using JSON Schema structured output to extract `tagline`, `summary`, `highlights`, and up to 18 technical rows in English, then translates those strings into Simplified Chinese and Malaysian Malay while keeping numeric values untouched. Before saving, every row passes a deterministic verifier:

```python
def verified(value: str, source_norm: str) -> bool:
    nums = re.findall(r"\d+(?:\.\d+)?", value)
    if nums:
        return all(n in source_norm for n in nums)
    words = [w for w in re.findall(r"[a-z]{4,}", value.lower())]
    return not words or any(w in source_norm for w in words)
```

Any row whose numbers do not appear verbatim in the normalized source text is moved to `"dropped"` instead of reaching a public PDF.

3. **`build_site.py` (static site, Gotenberg PDFs, and QR cards)**: Copies approved public PDFs and videos under 400 MB, renders PDF cover thumbnails, sends HTML templates to a local Gotenberg Chromium instance to generate A4 trilingual one-page spec sheets, writes 55 static pages, and outputs 300 DPI QR cards back to a sales template folder on the NAS.

## 2. Four real bugs discovered in production

Running this across 55 real NAS folders uncovered four edge cases that only show up on messy human-maintained data:

### Bug 1: Two products in one Word document
One product folder contained a `.docx` spec sheet whose first table actually belonged to a different model (`Model B`), followed by a second table for `Model A`. Because the LLM extracted the first matching spec table cleanly, all numeric values passed the anti-hallucination check, yet the generated `tagline` and `summary` described `Model B` on `Model A`'s page. Deterministic number checking guarantees grounding in the file, not that someone placed the right file in the folder. Fix: split/correct the metadata JSON and audit product names against folder keys.

### Bug 2: Traditional Chinese leaking into Simplified output
Even when prompted for Simplified Chinese, the local 12B model occasionally emitted Traditional Chinese characters (`開發`, `邏輯`, `編程`, `軟體`, `硬體`) on two technical spec sheets. Scanning all generated `zh` JSON payloads against a strict Traditional-only character set caught both files immediately so they could be normalized to clean Simplified Chinese.

### Bug 3: 685 MB print-master PDFs and 0-page files
When adding a general company catalogues category (`Catalogues & Solution Overviews`), several top-level PDFs turned out to be unflattened print-production masters ranging from 154 MB to 685 MB, alongside one malformed 248 MB PDF that reported `len(doc) == 0` pages in `PyMuPDF`. Copying 685 MB files onto a public web directory would stall customer downloads and bloat backups. Fix: enforce a 100 MB ceiling (`MAX_CAT_PDF`) for catalogue collections (logging skipped print masters into `review.txt`) and guard `thumb_from_pdf()` when `len(doc) == 0`.

### Bug 4: Video-only products and nightly cron dependency on Ollama
Two robotics demo folders held only `.mp4` demonstration videos (`status: "no_source"`), leaving blank cards without cover images. Extracting a representative video frame via `jellyfin-ffmpeg` into `cover.jpg` and introducing explicit `"video_only"` and `"overview"` JSON statuses let `build_site.py` render clean trilingual introductions without fabricating hardware specs or generating empty spec PDFs. Meanwhile, guarding `rebuild.sh` so `specs.py` only runs when a folder lacks a JSON file prevents the nightly site rebuild from failing whenever the local company Ollama instance has no loaded model.
