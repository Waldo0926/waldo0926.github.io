---
layout: post
date: 2026-12-04 14:45:00 +0800
project: Q&A bot
description: "Four fixes after a few days with the 10 pm KB digest: grounding the admin prompt's command list, checking existing Q&As before saving plain notes, parsing PC WeChat quote-replies, and filtering Australian pages out of Malaysia summaries."
ref: bot-auto-kb-four-bugs
lang: en
source_checked: 2026-12-04
title: "Four fixes after a week of auto-updating the bot's KB"
tags: [Python, SQLite, RAG, WeChat]
image: /assets/og/bot-auto-kb-four-bugs.png
---

A few days after shipping [web fallback and the 10 pm review digest]({% post_url 2026-11-28-bot-web-fallback-auto-kb %}), the first non-empty summary arrived on 2 December. Going through it and adding two i-Kad renewal notes turned up four bugs.

## Missing commands in the admin prompt

After I sent a paragraph explaining that students on multi-year visas still need to renew their i-Kad yearly through SORS, the bot saved it as `#116` with the first 15 characters as the question ("非一年签证的同学也需要跟续学生"). I asked why `#116` had that phrasing and said it should match when someone mentions i-Kad.

The admin helper told me to send `同义词 116 i-Kad` or `改 116 触发词 i-Kad`. I sent `改 116 触发词 i-Kad`. Because `改` updates the answer body rather than the trigger phrasing, `#116`'s answer was replaced with the text "触发词 i-Kad".

The prompt in `wxbot/admin_nlp.py` had not listed the real command formats, so the model made up plausible syntax. I added the exact command list to the prompt and forbade inventing others, and added `KB.set_phrases()` so phrasings can be replaced directly ("把 `#116` 的问法改成 怎么续 i-Kad / i-Kad 续签"). Asking about a bad trigger now produces a phrasing-change preview that waits for `1` to confirm (with `撤销` undo).

## Supplements did not look up existing Q&As

Proposal `P1` in the digest referred to `#11` (visa renewal). I sent a short note saying visa renewal already includes i-Kad and its card fee. Instead of associating it with `#11`, the bot created `#117` with the phrasing "续签包括了续 i-Kad". After undoing it and resending with `P1 补充问法 签证怎么续签:`, it split on the colon and created `#117` again.

`Brain._remember()` had only matched the truncated 15-character prefix against `qa_phrase` with a `0.6` threshold. It did not search the full text, existing answer bodies, or RAG Q&A chunks, so it missed `#11`.

`wxbot/kb.py` now includes `search_qa_full()` across both phrasings and answers, and `admin_nlp.analyze_owner_note()` passes candidates from phrasing match, full-text match, RAG Q&A chunks and open `P*` proposals to the model before saving. If a note extends an existing Q&A, the bot shows a merged answer and suggested trigger phrasings, letting me reply `1` to update the old entry or `2` to save a new one. For a genuinely new topic, it proposes two or three normal student questions instead of taking the first 15 characters. When the model is unavailable, the rule path also checks full-text matches before creating a new entry.

## Quote-replies in PC WeChat

The first time I asked about `#116`, I used WeChat's quote-reply on the bot's message and got no reply. I had to send it again without quoting.

`wxbot/pcwx.py` previously accepted only `Type == 1` plain text. A quote-reply in PC WeChat arrives as `Type == 49` XML with `<type>57</type>`, the reply text in `<title>`, and the quoted text in `<refermsg><content>`. A `parse_quote()` helper now passes both text and `quoted` to `Brain.handle()`, while other `Type == 49` messages such as links or files remain ignored.

## Australian pages in the Malaysia summary

In the same 22:00 summary, auto-saved `#115` was an English snippet ("If you can't reach us by phone") from `monash.edu/esolutions/contact` matched to a question about a week-old support ticket. Proposals `P3` and `P4` matched sick-day extensions and orientation to an Australian letter-ordering page and a scam notice, with raw `## ` Markdown headings still in the text.

Tavily had returned low-relevance Australian `monash.edu` pages. The bot still attached the Australia campus header, sent them, auto-saved them and queued update proposals.

In `wxbot/websearch.py`, Tavily results now strip `## ` headings, drop hits below `0.45`, and filter out Australia-only quotes unless the question asks about Australia. They are no longer sent to Malaysia campus users, saved as `auto_web`, or queued as `update_qa` proposals.

After merging the fixes and removing `#115`, `#116` and the two invalid proposals, resending the same i-Kad notes matched `#11` and asked whether to merge them.
