---
layout: post
date: 2026-12-28 06:30:00 +0800
project: Q&A bot
description: "Connecting unanswered questions and manual handoff across WeChat, the Monash Hub web panel, and the Android app through one /web/ask protocol, fixing the switchboard-number bug, batching owner alerts, and registering React Native background tasks at index.js."
ref: qa-bot-human-handoff-across-three-clients
lang: en
source_checked: 2026-12-28
title: "Handing Unanswered Bot Questions to a Person Across WeChat, Web, and Android"
tags: [Python, WeChat Bot, FastAPI, React Native, UX]
image: /assets/og/qa-bot-human-handoff-across-three-clients.png
---

The MUMGuide Q&A bot started inside a WeChat Official Account. Whenever it missed a question, it placed the message in my pending queue, and my reply went straight back to the student over WeChat.

Once I wired the same bot into the Monash Hub web Ask panel and the Android app via `POST /web/ask`, two gaps showed up right away. Unanswered questions on the website or app just told the student to ask again on WeChat. Worse, typing "转人工" (talk to a person) in the Ask panel ran a normal knowledge search and returned the university switchboard phone number.

On 27 December I connected the full handoff path across `wechat-bot` (#171, #172), `monash-hub` (#390, #391, #392), and the Android app.

## 1. Intercepting handoff before search and extending `/web/ask`

I wanted all three clients to share the same pending queue without breaking older app installs already on phones. `POST /web/ask` is only called server-to-server by Monash Hub with a bearer secret (`WXBOT_WEB_SECRET`), never directly from a browser. I added three opt-in fields that default to off:

- `forward: true`: when nothing answers (`route == "miss"`), store the question in my pending queue and return `route: "forwarded"`. Older apps omit it and keep their previous behaviour, so the bot can deploy first.
- `human: true`: sent when the student taps "Ask the author" or "Still stuck? Ask the author" under a reply. It skips retrieval and model calls completely and forwards the text as written.
- `replies: true`: returns any replies I wrote for that visitor ID within the last 30 days, plus a `waiting` boolean showing whether an unanswered question is still open.

I also moved `human_request()` ahead of every search step so explicit requests for a person never touch the knowledge base:

- Sending "转人工" followed by the actual question forwards it directly.
- Sending only "转人工" on the website or app returns `route: "human"` asking the student to write their question first. In WeChat, sending only "转人工" with no previous question forwards the very next message they type.
- Small talk, noise, adverts, and greetings like "Who are you?" are never forwarded. Greetings return `route: "intro"` with no body so the web and app panels introduce themselves in the page's language instead of pasting a WeChat-specific blurb.
- Replies sent back to web and app clients pass through `for_web()`, which strips WeChat-only tails such as the "reply 人工" hint and links telling Monash Hub readers to visit Monash Hub.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/qa-bot-human-handoff-across-three-clients/three-client-handoff-flow-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/qa-bot-human-handoff-across-three-clients/three-client-handoff-flow-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Architecture diagram showing WeChat, Monash Hub web panel, and Android app feeding one pending queue with SHA-256 visitor hashing, 5-per-day limits, 10-minute owner batching, and channel-specific reply delivery.">
    </picture>
  </div>
  <figcaption>WeChat, web, and Android share one pending queue, separated by hashed visitor IDs and returning replies over each client's own channel.</figcaption>
</figure>

Browsers and the Android app do not have a WeChat `openid`; each generates a random local visitor ID. To keep raw client strings out of logs and prevent collisions with WeChat IDs, `wechat-bot` hashes them with a prefix:

```python
def visitor_id(raw: str) -> str:
    return "web:" + hashlib.sha256(raw.encode()).hexdigest()[:16]
```

Rate limits stay simple: one visitor can forward up to five questions per day, matching WeChat, with no global daily cap across visitors so one noisy user cannot block everyone else. Notifications to me about web and app questions are grouped at most once every 10 minutes (`WXBOT_WEB_NOTE_GAP_S`), sending any queued questions together as one list instead of buzzing my phone per message.

## 2. Getting replies back without server push

On WeChat I can push a reply as soon as I write it. Anonymous browser tabs have no push channel.

On Monash Hub (#390, #391), I added `POST /api/v1/assistant/replies` (rate-limited at 600 requests per hour per IP). Forwarded questions and replies live in `localStorage` for 30 days. While an unread reply exists, the Ask button carries a red dot, and the forwarded confirmation card spells out the three steps (sent, waiting for a reply, red dot on Ask) alongside a copyable WeChat ID.

While restyling the Ask panel in #392, I caught a subtle UI bug: clicking Retry on a failed message to the author had been resending it as a normal search instead of keeping `human: true`. That is fixed now too.

For the Android app, polling runs on launch, on returning to the foreground, and once a minute while the Ask screen is open. I also wanted a local notification when the app is closed, so I added `expo-background-task` and `expo-task-manager` (bumping native runtime from 4 to 5 in APK `1.2.0`). Only phones that have actually forwarded a question register the background task, at a minimum 30-minute interval, and notification permission is requested only if the student taps "Notify me when there is a reply".

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/qa-bot-human-handoff-across-three-clients/human-route-and-bg-task-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/qa-bot-human-handoff-across-three-clients/human-route-and-bg-task-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Left: how typing talk to a person previously fell into search vs being intercepted first. Right: why registering React Native background tasks inside a screen fails on cold wake-up and must happen in index.js.">
    </picture>
  </div>
  <figcaption>Left: intercepting manual handoff ahead of search. Right: why background task handlers must be registered in <code>index.js</code>.</figcaption>
</figure>

That brought up an easy React Native trap. If you define and register a background task inside the Ask screen component, it works fine while the app stays in memory. Once Android kills the process and later wakes the JS runtime in the background, the screen never mounts and the task handler does not exist. Moving task registration to the top-level `index.js` entrypoint fixed it. On an Android 15 emulator against a mock reply endpoint, killing the app still fired a local notification that opened straight to the Ask screen.

## 3. What has not been verified on live devices yet

- Unit tests in `wechat-bot`, Playwright suites (`inbox.spec.ts`, `ask.spec.ts`) on Monash Hub, and the emulator kill-and-notify test all pass, though the web and app tests ran against mocked bot endpoints.
- Background reply notifications have not been tried on physical Chinese OEM phones yet; if a phone stops background tasks, the local alert will not fire, while the red dot and saved thread inside the app still update on open.
- End-to-end testing across the live bot and the new APK on a physical phone is next.
