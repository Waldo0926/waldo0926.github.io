---
layout: post
date: 2026-12-28 07:30:00 +0800
project: Web & Showcase
description: "Building a self-hosted customer chat stack with Chatwoot 4.21 and a local Ollama model: deterministic routing behind a verbatim quote guard, an /api/chat-only nginx bridge gateway, HMAC-SHA256 5-minute webhook verification with delivery deduplication, and clean bot-to-human takeover."
ref: self-hosted-chatwoot-ollama-human-takeover
lang: en
source_checked: 2026-12-28
title: "Self-Hosted Chatwoot + Local Ollama Chat: Human Takeover State Machine, Webhook Security, and Fallbacks"
tags: [Chatwoot, Ollama, Webhook, Docker, SQLite, Nginx]
image: /assets/og/self-hosted-chatwoot-ollama-human-takeover.png
---

> **Anonymization note**: This note covers the engineering design of a self-hosted customer chat and human takeover stack built during my internship. Company names, product names, domains, server aliases, internal ports, real file paths, and private repository details have been removed, and configs are rewritten as generic examples.

While checking a website inquiry form in late December, I discovered it had been failing silently for ten days because the application container lacked write permissions on its mounted `data/` directory, and `/api/health` never tested writability. At the same time, the site's chat widget only matched static keywords with no way to hand off to staff or give colleagues a shared inbox.

After fixing permissions and making `/api/health` return `503` whenever `data/` is not writable, I replaced the keyword widget with a self-hosted stack: Chatwoot 4.21 (Rails, Sidekiq, PostgreSQL with pgvector, and Redis) as the staff inbox, a local 12B Ollama model for open-ended catalog questions, and a signed webhook bridge managing bot-to-human handoff.

## 1. Deterministic routing first, plus a minimal Ollama bridge gateway

Most visitor questions should never touch an LLM. Before calling any model, `/api/chat` runs deterministic routing:

- Prices, warranty lines, office address, contact info, and FAQs come straight from structured catalog data. If a product has no warranty line in the catalog, the reply says so and offers a person instead of letting a model invent terms.
- Fault reports, repairs, and explicit "talk to a person" requests return a fixed confirmation and hand off to staff immediately.
- Open-ended product questions search the catalog and pass context to the local Ollama model behind a verbatim quote guard: the model may only cite verified catalog sentences, falling back to plain search results otherwise. Two unanswered turns in a row also surface a handoff button.

Because Ollama runs on the host loopback, exposing its full port to containers or the office LAN would also expose model pull and delete APIs. Instead, a tiny nginx gateway listens only on the Docker bridge address, accepts only `POST /api/chat`, caps request bodies at `256k`, and returns `404` for everything else:

```nginx
server {
    listen 172.17.0.1:18080;
    server_tokens off;

    allow 172.16.0.0/12;
    deny all;

    client_max_body_size 256k;

    location = /api/chat {
        limit_except POST { deny all; }
        proxy_pass http://127.0.0.1:11434;
        proxy_http_version 1.1;
        proxy_set_header Host 127.0.0.1;
        proxy_read_timeout 60s;
    }

    location / {
        return 404;
    }
}
```

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/self-hosted-chatwoot-ollama-human-takeover/chatwoot-ollama-architecture-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/self-hosted-chatwoot-ollama-human-takeover/chatwoot-ollama-architecture-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Self-hosted customer chat architecture: visitor traffic hits deterministic routing and an /api/chat-only Ollama gateway behind a quote guard, syncing to Chatwoot 4.21 over a private Docker network with signed webhooks back to SQLite.">
    </picture>
  </div>
  <figcaption>End-to-end flow: deterministic routing, an <code>/api/chat</code>-only Ollama bridge, and two-way sync with Chatwoot.</figcaption>
</figure>

## 2. Clean bot-to-human takeover and honest degradation

Sharing one thread between a bot and human agents fails easily in two ways: the bot keeps talking after an agent jumps in, or never wakes back up after the agent finishes. Mapping ownership onto Chatwoot's built-in conversation statuses (`pending`, `open`, `resolved`) keeps both sides out of each other's way:

1. Normal bot conversations start in `pending`, archived in the inbox without buzzing staff.
2. When a visitor clicks handoff or reports a fault, the conversation flips from `pending` to `open`, receives a `needs-human` label (plus an after-sales label for faults), and attaches a private note carrying the current page URL, locale, and recent messages so staff have full context right away.
3. Staff do not have to wait for a handoff click: any staff reply, self-assignment, or manual switch to `open` silences the bot on that thread immediately.
4. Marking the conversation `resolved` (or back to `pending`) hands control back to the bot and tells the widget the agent has closed the chat.

While staff own a conversation, the widget polls `/api/chat/messages` every 4 seconds when open and every 15 seconds when collapsed. A sibling embed script (`/embed/chat.js`) serves related static showcase pages with single-origin CORS so every site shares one inbox and locale sync.

If Chatwoot itself goes offline, the bot keeps answering from local data, while clicking handoff reports "not connected" and shows direct fallback contact options rather than pretending a colleague will reply.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/self-hosted-chatwoot-ollama-human-takeover/takeover-state-machine-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/self-hosted-chatwoot-ollama-human-takeover/takeover-state-machine-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Left: pending, open, and resolved bot/human ownership state machine plus offline fallback. Right: HMAC-SHA256 5-minute signature verification, X-Chatwoot-Delivery deduplication, and SQLite message sync states.">
    </picture>
  </div>
  <figcaption>Left: bot and human ownership transitions with offline fallback. Right: webhook checks and per-message sync state.</figcaption>
</figure>

## 3. Webhook verification, deduplication, and message sync tracking

The web backend exposes `/api/chat/webhook` and `/api/chat/agent-bot` to Chatwoot over the private Docker network. Both endpoints enforce three safeguards:

- Signature and replay window: Chatwoot signs payloads with `sha256=HMAC(secret, "<timestamp>.<body>")` in `X-Chatwoot-Signature`. Unsigned requests, bad signatures, or timestamps older than five minutes get a `401`.
- Idempotent delivery: `X-Chatwoot-Delivery` IDs are stored in a SQLite `webhook_events` table so redelivered webhooks are dropped cleanly instead of duplicating agent replies in the widget.
- Per-message sync state: visitor and bot messages track `synced`, `sync_failed`, or `local_only` in `chat.sqlite`, while staff replies move from `new` to `delivered`. Finding messages that missed Chatwoot takes one SQL query instead of grepping logs.

Supporting `/api/chat/agent-bot` also means any future official messaging channel attached as a Chatwoot inbox inherits the exact same routing and handoff logic. One deployment snag worth noting: running `docker compose run --rm chatwoot-rails bundle exec rails db:chatwoot_prepare` inside an SSH-piped script consumes stdin and aborts subsequent commands unless redirected with `< /dev/null`.

## 4. What was verified and what remains

Lint, typecheck, production build, and 47 unit tests (14 new for chat and webhooks) passed, and live checks on the running stack confirmed price, warranty, and product answers, handoff with labels and private notes, signed staff replies appearing in the widget, forged webhooks returning `401`, duplicate deliveries dropped, and `/api/health` verifying both SQLite databases are writable.

Three operational items remain:

- Configuring SMTP so Chatwoot can send invite and offline notification emails.
- Adding Chatwoot's PostgreSQL volume and attachment storage to automated backups.
- Connecting any future messaging channel strictly through official API inboxes rather than unofficial bridges that risk account restrictions.
