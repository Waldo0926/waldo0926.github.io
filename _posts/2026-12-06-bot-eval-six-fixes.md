---
layout: post
date: 2026-12-06 14:00:00 +0800
project: Q&A bot
description: "Six concrete failure modes uncovered by running the 1,208-question Q&A bot eval and metamorphic tests: colloquial policy bypasses, a quote-hating judge, high-IDF frame words, duplicate quotes, eager Hub cards and background retries."
ref: bot-eval-six-fixes
lang: en
source_repo: wechat-bot
source_checked: 2026-12-06
title: "Six failure modes the 1,208-question bot eval exposed"
tags: [Python, RAG, Testing, SQLite, WeChat]
image: /assets/og/bot-eval-six-fixes.png
---

Once the [large eval set]({% post_url 2026-12-05-bot-eval-free-tier %}) finished generating (1,208 questions in total) and began running end to end, it paid for itself immediately. Most of the score gains did not come from swapping models. They came from six concrete bugs and blind spots across `wechat-bot` PRs #105, #106, #113, #121, #123 and #125.

## 1. Colloquial phrasing bypassed the high-risk gate (#105)

With `WXBOT_AI_LIFE=1` turned on, a free model answers everyday campus-life questions while visa, exam and academic-policy questions must escalate to a human. Writing metamorphic tests (`wxbot/metamorphic.py`: synonyms, English words and unrelated prefixes over 12 high-risk seeds and 4 life seeds) showed that the filter only recognized formal phrasing. Queries like `我的sp快expire了`, `i-Kad 丢了`, `卷子没过咋整`, `fail 了一门会怎样`, `sick 没去 quiz 咋办` and `results 什么时候出` all passed as low risk.

Three changes closed the gap: adding `_COLLOQUIAL_POLICY` terms, turning the AI life gate from a block-list into an allow-list (`ai_life_allowed`) so general study questions go to the owner, and inspecting messages from the same user within `WXBOT_PENDING_QUIET_S` (90 s) so a follow-up like `附近哪里能办` right after a visa question stays escalated.

## 2. Hub cards preempted RAG, and lists were cut in half (#113)

The bot used to return Monash Hub key-date tables and degree/unit overview cards as final answers even when the question asked something the card did not cover (`在哪`, `怎么`, `能不能`, `认证`, `学费`, `申请`). Out of 64 eval questions that hit such a card, only 12 were right. Now, when the question contains one of those words and the card does not, RAG runs first (requiring any named unit code to appear in the reply) and the card is only used if RAG returns nothing.

The same run showed 172 answerable questions forwarded even when the right page was retrieved, mostly because quotes were dropped as bare list headers (116), list items (109) or table rows (110). Sending a list block together with its header and a table row under its first row (capped at 360 characters, still dropping dangling headers like `上述` or `以上`) lifted GLM-5.3-Flash accuracy on 1,163 paired questions from 46% to 53% (+114 / -37, McNemar `chi2 = 38.3`).

## 3. Repeated sentences across official and Hub pages (#121)

An official Monash page and the Hub's Chinese copy often carry the same sentence. The model quoted both, sending the exact same line up to four times (as on the `eduroam` eval question). In the `bge-m3` eval run, 81 of 743 passage answers had repeated quotes. `quotes()` in `wxbot/rag.py` now keeps one copy per sentence, preferring the taught Q&A or Hub FAQ copy when present, and stops counting deduplicated lines as dropped quotes in `ok cut N`.

## 4. The judge rejected exact-match quote replies (#123)

While auditing errors on `gemma4:26b`, I noticed that across three runs, 127 of 1,143 replies containing every expected reference point word for word were marked wrong. When asked why, `gemma4:26b` explained that the bot only copied the source and did not answer like a bot. The judge prompt had warned against link-only replies, and the model extended that rule to quote-only replies.

Updating `JUDGE_SYSTEM` in `wxbot/evaluate.py` to state that quoting sources is the bot's reply format flipped 120 of those 127 replies to right with 0 of 39 previously right replies turning wrong. Re-judging all five runs raised every score by about 6 points (`bge-small` 57% to 63%, `bge-m3` 61% to 67%, `bge-m3` + reranker 63% to 69%) while keeping the exact ranking (`bge-small` to `bge-m3`: +89 / -42, McNemar `chi2 = 16.2`).

## 5. High-IDF frame words triggered a 0.75 false match (#125)

`"护照最晚什么时候要交？"` matched the taught Student Pass phrasing `"最晚什么时候到学校"` at 0.75. Words like `最晚` and `什么时候` describe what shape of answer is wanted rather than the topic, yet they are rare across taught phrasings, giving them high IDF.

Raising `WXBOT_QA_STRONG` from 0.6 to 0.8 broke the hand-written `"census date 是什么"` check, so the threshold stayed at 0.6. Instead, `wxbot/kb.py` now halves the score when a question and a taught phrasing share only frame words (unless the question itself has no other content words). That keeps it out of direct replies and "你问的是不是…" prompts while still surfacing it in the near-miss report. Across all 1,208 questions, 6 deadline questions stopped returning the wrong visa answer (`qa#60`), and 5 of those 6 were answered correctly by RAG (+5 / -0, with the sixth right both ways).

## 6. Background quote retry and SQLite SAVEPOINT conflict checks (#106)

Three maintenance safeguards landed alongside the eval fixes:

- When every quote from a RAG reply is dropped, `wxbot/rag.py` sends `_why_not` reasons back to the model once in the background (`retry_messages`) without keeping the student waiting; if the retry passes the same checks, it replaces the cached miss for the next student.
- Before accepting a suggested `add_phrase` (at 22:00 or on `采纳`), `KB.phrase_conflicts` inserts the phrasing inside a SQLite `SAVEPOINT` under an `RLock`, runs the real `match_qa` across all 771 taught phrasings and the last 30 days of confident answers, and rolls back (~1 s) to flag any match that would be hijacked.
- `wxbot/crosscheck.py` checks about 30 taught answers a night against Hub guides (bigram overlap >= 0.35) and lists mismatched amounts or outdated years in the 22:00 digest.
