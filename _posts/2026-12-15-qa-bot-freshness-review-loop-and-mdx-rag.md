---
layout: post
date: 2026-12-15 00:45:00 +0800
project: Q&A bot
description: "How I fixed breakdown-table false alerts, translation-induced diff noise, and human approval blind spots in a student WeChat Q&A bot, published quotegate 0.2.0 to PyPI, and indexed Starlight MDX docs directly into RAG."
ref: qa-bot-freshness-review-loop-and-mdx-rag
lang: en
preview: qa-bot-freshness-review-loop
title: "Keeping a Student Q&A Bot Fresh Without Letting Automation Overwrite Curated Answers"
tags: [RAG, WeChat Bot, SQLite, PyPI, Starlight]
image: /assets/og/qa-bot-freshness-review-loop-and-mdx-rag.png
---

Curated answers in a student Q&A bot rot silently. Tuition estimates change, student visa links move, and handbook rules shift between semesters. The obvious fix is to let an automated check compare saved answers against freshly crawled university pages and propose edits.

This week showed two ways that automation breaks in practice: naive number checks flag valid totals against itemized fee rows, and naive page hashing treats translated phrasing tweaks as urgent policy updates. Fixing both required tightening the checks, pushing upstream diffs into one owner review queue, closing my standalone `quotegate` dependency loop on PyPI, and reusing one Starlight MDX documentation repository across both the docs website and WeChat RAG.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/qa-bot-freshness-review-loop-and-mdx-rag/freshness-loop-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/qa-bot-freshness-review-loop-and-mdx-rag/freshness-loop-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Two-track architecture diagram showing Track A (upstream English SHA-256 diff, page-level fact merge, local gemma4:26b draft, and WeChat owner approval queue) and Track B (single-source Starlight MDX docs synced via clean_mdx into 160 RAG chunks), converging in kb.sqlite and quotegate 0.2.0">
    </picture>
  </div>
  <figcaption>How upstream page diffs, owner approval drafts, Starlight MDX docs, and <code>quotegate 0.2.0</code> connect without overwriting curated answers automatically.</figcaption>
</figure>

## 1. Why breakdown tables broke automated fact checking

My nightly checker (`wxbot/crosscheck.py`) compares numbers, durations, percentages, and years in an owner-curated Q&A against retrieved chunks from the same official URL. That worked well for single-paragraph policies, until it met a Student Pass fee table.

The curated answer quoted the official page total for a new international student pass (around RM 2,515). A retrieved chunk from that same page contained one itemized table row reading `Student pass fee | RM60`. Because the checker compared against that single chunk's extracted numbers, it flagged the curated total as wrong and generated an `update_qa` proposal trying to overwrite the full multi-step visa explanation with the single pipe-delimited table row.

Two structural rules fixed both halves of that failure:

1. **Page-level fact merging before flagging**: For non-year numeric facts (`money`, `percent`, duration spans), `check_qa()` now merges fact sets across all retrieved chunks sharing the same official `url` before deciding a saved number disappeared from the page. An overall figure only alerts when no chunk from that page still carries it.
2. **No automatic replacements from raw table rows**: `queue_proposals()` still alerts the owner in the nightly 22:00 digest when numbers diverge, so nothing goes unnoticed, but skips auto-generating `update_qa` text replacements whenever the candidate snippet contains `|` table delimiters. It also preserves existing curated reference links (`row["url"] or f.url`) instead of swapping them to whatever chunk came first, and deduplicates findings already queued as proposals from appearing a second time in the same digest's stale-answer list.

## 2. Turning noisy page diffs into a single-inbox approval loop

A separate monitor running on my personal GPU workstation compared daily snapshots of official university pages and pushed a morning summary to WeChat. One morning it reported 6 priority pages and 56 general updates, and cut the fifth bullet off mid-bold-marker (`*   **`). Checking the actual pages revealed no policy edits at all: the university hub had re-run Chinese translation phrasing (such as changing "艺术与社会科学" to "文科与社会科学").

Four concrete bugs caused that noise and truncation:

- **Hashing translated output instead of upstream source**: Computing SHA-256 digests over exported Chinese Markdown turned every translation adjustment into an alert. Switching the comparator to track the upstream English `official_pages` payload eliminated false diffs across untouched pages.
- **Short prompts and `max_tokens: 500` caps**: Summarizing up to six modified pages in one 500-token completion after a `[:500]` slice per page missed changes lower down the page (where fee tables sit) and clipped the tail in Markdown asterisks. Expanding per-page windows, lifting the token ceiling, and stripping Markdown syntax fixed readability inside plain-text WeChat messages.
- **No action path from the notification**: Knowing six pages changed still forced manual SQLite queries to check whether any curated Q&A cited them.

Instead of letting a cron script mutate SQLite directly, I built a bridge into the bot's existing owner review queue (`python -m wxbot propose-update --json-stdin --mark-shown`). When an English diff hits a tracked URL matching `source='owner'` rows in `kb.sqlite`, a local `gemma4:26b` pass drafts a minimal update preserving the original structure and links, enforces WeChat's byte budget and duplicate guards, marks it as already surfaced so the 22:00 digest will not repeat it, and sends the assigned proposal ID (`P编号`) in the morning alert. Sending `建议 P编号` shows the untruncated draft before `采纳 P编号` writes it live.

To keep edits made directly via WeChat chat from drifting away from Git (`qa/*.json`), `Brain.qa_drift_summary()` now appends a Monday 09:00 diff summary into the weekly digest using `KB.diff_qa()`, reminding the owner when live answers need to be exported back to version control.

## 3. Closing the packaging loop with `quotegate 0.2.0`

Months earlier, I extracted the bot's deterministic quote-checking logic into a standalone zero-dependency library called [quotegate](https://github.com/Waldo0926/quotegate). Over the past few weeks, `wechat-bot` accumulated practical fixes (`其他`/`其余` exceptions, semicolon clause boundaries, ignoring `?` inside URL query strings, excluding unit codes like `FIT2004` from past-year filtering) that were ported into `quotegate`'s `0.2.0` source tree, yet `wechat-bot` was still running its own internal copy while PyPI remained on `0.1.0`.

Releasing `v0.2.0` to PyPI via Trusted Publishing hit one brief external snag: Sigstore's Rekor transparency log returned a transient HTTP 502 Bad Gateway during attestation. Rerunning the failed job published `0.2.0` cleanly, after which `wechat-bot` added `quotegate>=0.2.0` to `requirements.txt` and delegated `wxbot/rag.py`'s line parsing (`_parse()`) and sentence boundary expansion (`sentence()`) directly to `quotegate.parse()` and `quotegate.sentence()`. Domain-specific checks (table headers paired with rows, colon lists, campus headings, and retired service filters) stay cleanly in `_why_not()`, and all 1,026 tests in the suite continue passing.

## 4. One Starlight MDX source for both docs site and WeChat RAG

Students increasingly asked my WeChat bot about the free open-source study tools I maintain (`monash-study-kit`, Chrome Attendance Helper, Ed Web, and Monash Hub). Previously, the bot's knowledge base had zero coverage of those tools even though a dedicated bilingual Starlight site (`monash-tools-docs`) already documented installs, ChatGPT/Codex/remote setup, and troubleshooting (`monash doctor`).

Rather than maintaining two copies of installation steps, `wxbot/chunks.py` now defines `tools_docs` as a fifth chunk source alongside `qa`, `article`, `hub_guide`, and `hub_faq`, copied into place every 6 hours by `wechat-bot-mamo.service`. A lightweight cleaner (`clean_mdx()`) turns Starlight `.md` and `.mdx` files into plain text suitable for verbatim quoting in WeChat:

- Extracts YAML `title` and `description` frontmatter;
- Converts `<TabItem label="macOS">` tags into readable `macOS：` section labels and preserves `<LinkCard>` URLs;
- Unwraps Markdown code fences without breaking terminal install one-liners;
- Formats Markdown tables cleanly with ` | ` row separators (converting `<br />` inside cells to Chinese semicolons) so `rag.py` can still pair table rows with column headers;
- Explicitly skips `private-tools.md` and any underscore-prefixed or private paths so internal-only notes never enter the public RAG index.

Tested against the live `monash-tools-docs` tree, this produces 160 clean chunks across 27 public Chinese pages. Paired with 7 curated high-frequency tool cards in `qa/tools-topics.json` (which give deterministic millisecond replies without spending LLM tokens) and one-line tool hints added to the high-traffic Moodle and Attendance answers, documentation updates published to `docs.secureview.tech` now flow automatically into student WeChat answers on the next sync cycle.
