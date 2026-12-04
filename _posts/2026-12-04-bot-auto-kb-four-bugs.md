---
layout: post
date: 2026-12-04 14:45:00 +0800
project: Q&A bot
description: "Four concrete bugs that showed up the first evening I actually used the 10 pm KB digest: a hallucinated command that wiped an answer, supplements turning into new Q&As, silent quote-replies in PC WeChat, and Australian scam pages landing in the Malaysia KB."
ref: bot-auto-kb-four-bugs
lang: en
source_checked: 2026-12-04
title: "Four bugs from the first week of auto-updating the bot's KB"
tags: [Python, SQLite, RAG, WeChat]
image: /assets/og/bot-auto-kb-four-bugs.png
---

A few days after shipping [web fallback and the 10 pm review digest]({% post_url 2026-11-28-bot-web-fallback-auto-kb %}), the first non-empty summary arrived on 2 December. Trying to act on it for ten minutes surfaced four real bugs faster than any unit test had.

## 1. The LLM invented a command that wiped my answer

I sent a paragraph explaining how students on multi-year visas still need to renew their i-Kad yearly through SORS. The bot stored it as `#116`, but took the first 15 characters as the question ("非一年签证的同学也需要跟续学生"). I asked why `#116` had that phrasing and said it should trigger on i-Kad.

The admin helper replied politely, telling me to send `同义词 116 i-Kad` or `改 116 触发词 i-Kad`. I trusted it and sent `改 116 触发词 i-Kad`. In this bot, `改` replaces the answer body, not the trigger phrase. My whole paragraph on i-Kad renewal was instantly overwritten with the literal text "触发词 i-Kad".

The prompt in `wxbot/admin_nlp.py` had not pinned the exact list of real commands, so the model invented plausible-sounding syntax. I fixed both sides: the prompt now lists every real command verbatim and forbids inventing new ones, and `KB.set_phrases()` lets me change phrasings directly ("把 `#116` 的问法改成 怎么续 i-Kad / i-Kad 续签"). When I ask why an entry has a bad trigger, the bot now proposes the new phrasings and waits for `1` to confirm (with `撤销` undo) instead of lecturing me with commands.

## 2. Plain supplements always turned into brand-new entries

Proposal `P1` in the 10 pm digest was about `#11` (visa renewal). I sent a follow-up paragraph noting that visa renewal already covers i-Kad and its card fee. Instead of matching `#11`, the bot created `#117` with the truncated question "续签包括了续 i-Kad". I undid it and tried again prefixed with `P1 补充问法 签证怎么续签:`, and it split on the colon and created `#117` again.

`Brain._remember()` had only searched `qa_phrase` using the truncated 15-character prefix and required a score of at least `0.6`. It never searched the full text, never checked existing answer bodies, and never queried the RAG index, so it had no way to connect my paragraph to `#11`.

`wxbot/kb.py` now has `search_qa_full()` to search both phrasings and answers, and `admin_nlp.analyze_owner_note()` gathers candidates from phrasing search, full-text answer search, RAG Q&A chunks and open `P*` proposals before saving. If a note belongs to an existing Q&A, the bot proposes a merged answer plus suggested trigger phrasings and lets me pick `1` to update the old entry or `2` to save a new one. If it is genuinely new, the model generates two or three natural student questions instead of slicing the first 15 characters. Even when the LLM is unavailable, the rule fallback now runs full-text matching before creating a new entry.

## 3. Quote-replies in PC WeChat were silently dropped

The first time I asked about `#116`, I used WeChat's quote-reply feature on the bot's message and got total silence. I had to retype the message without quoting and include `#116` manually.

The cause in `wxbot/pcwx.py` was one line: `if str(msg.get("Type")) != "1": return None`. Plain text arrives as `Type == 1`, while a quote-reply in PC WeChat arrives as `Type == 49` XML with `<type>57</type>`, the reply text in `<title>` and the quoted message in `<refermsg><content>`. Adding a short `parse_quote()` helper passes both the text and `quoted` through to `Brain.handle()`, while still ignoring other `Type == 49` cards such as shared links or files.

## 4. Australian contact and scam pages slipped into the Malaysia digest

In that same 10 pm digest, the auto-saved `#115` was an English snippet ("If you can't reach us by phone") from `monash.edu/esolutions/contact` matched to a question about a week-old support ticket. Two `update_qa` proposals (`P3` and `P4`) were worse: they suggested replacing Malaysia Q&As on sick-day extensions and orientation with an Australian letter-ordering page and a scam warning page, complete with raw `## ` Markdown headings.

Tavily had returned low-relevance Australian `monash.edu` pages. The bot still attached the Australia campus warning header, sent them, auto-saved them and queued update proposals against Malaysia entries.

In `wxbot/websearch.py`, Tavily results now strip Markdown `## ` headings, drop hits scoring below `0.45`, and reject Australia-only quotes unless the student actually asked about Australia. They are no longer sent to Malaysia students, auto-saved into `auto_web`, or turned into `update_qa` proposals.

After merging those fixes with regression tests and deleting `#115`, `#116` and the two bad proposals, resending the same i-Kad notes finally pulled up `#11` and offered to merge them properly.
