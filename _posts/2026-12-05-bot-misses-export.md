---
layout: post
date: 2026-12-05 14:40:00 +0800
project: Q&A bot
description: "I exported the 225 questions the bot failed on in the last 90 days and read every one. It showed the AI life answer replying to small talk, thanks that were still forwarded, missing topic words and wrong first guesses, and rewording tests found visa and exam questions slipping past the risk check."
ref: bot-misses-export
lang: en
source_checked: 2026-12-05
title: "Reading the 225 questions the bot failed on"
tags: [Python, SQLite, WeChat]
image: /assets/og/bot-misses-export.png
---

Until now I judged the bot mostly by the eval table in `docs/EVAL.md`. Those 50 questions were written by me though, so the table says nothing about how students really ask or which of their questions went wrong. That is all in the `log` table of the database, and nobody had gone through it properly.

## What gets exported

Two commands were added in `wxbot/study.py`:

```sh
python -m wxbot misses-export   # recent questions that went wrong, as a CSV
python -m wxbot misses-summary  # count them by cause and by result
```

`misses-export` takes the questions that were forwarded to me, held back without forwarding, answered only with a "你问的是不是…" guess, or sent to the AI life answer. The same text is kept once, with how many times it was asked and the first day. No user id is written. Each row has a cause guessed by the program and an empty column where I can correct it; if I fill it in, mine is used. `misses-summary` then counts cause against result. Sorting first and counting after follows the empirical study of bugs in visualisation libraries by Lu, Tian et al. (FSE 2025).

The first export covered 90 days and came to 225 distinct questions. I read all of them. These are the problems that came out.

## The AI life answer was answering small talk

`WXBOT_AI_LIFE=1` is on in production. It is meant to let a free model answer everyday questions that have nothing to do with the university, like where to buy groceries nearby. All 10 AI life answers in the export went to remarks students made to me, and none of them was a question. Worse, every one was saved into the knowledge base as a question and answer pair.

Now a message has to actually ask something, or clearly be about everyday life, before the AI may answer it. The 10 saved pairs are still in the database and I have to delete them myself; the program does not remove them.

## Thanks that were not recognised

`好嘟感谢学长`, `OK谢谢，不好意思`, `非常感谢你的耐心回答`, `感谢，我的问题已经解决了`, `神医[强]` and `没关系 早点休息` were all still forwarded to me. I had already said I do not want pointless forwards, and these are exactly that.

Some WeChat emoji also come through with English names, like `[Worship]`. The old pattern only accepted names of up to four characters inside the brackets, so `[Worship]` was not seen as an emoji and a message with only `[Worship]` in it reached me. These are all treated as the end of the chat now.

## Topic words the program did not know

Panopto, elective, prerequisite, prohibition, MPU, MDAC, iKad, 寒假, 暑假, 选修, 必修, 辅修, 先修, 互斥 and IT 部门 were missing from the study word list in `wxbot/triage.py`. A question whose only topic word was one of these was taken as unrelated to the university and dropped, so I never saw it. They are in the list now and such questions are forwarded.

## The automatic causes were wrong too

Going through the sheet, the guessed cause was often off:

- `2001` in `1001 明年学2001` is a unit code but was read as a year
- "开学生证明" contains "开学", so it was read as a question about dates
- anything with "学校" in it was put under policy
- Panopto and 寒假 questions were marked out of scope

So more causes were added: thanks and greetings, follow ups that need the message before, places and maps, accounts and systems, unit rules, and remarks that are not questions. Mixed Chinese and English is now the last guess, because nearly every message has some English and putting it first made it swallow everything.

## Before the export: rewording tests

Just before this I did a related check. The AI life answer sits behind a risk check that should stop visa and exam questions and forward them to me. Students word things in too many ways to list, so there is no full answer key to compare against.

Following the idea in Tian et al. (EMSE 2021), I stopped judging single sentences and looked at how two sentences should relate: the same question worded differently should get the same decision. `wxbot/metamorphic.py` has three ways of rewording:

1. swap a topic word for what students type instead, such as 签证 to sp, 准证 or student pass
2. swap it for the English word, as in "我的 visa 快到期了"
3. put an unrelated remark in front, such as "我住在 Sunway 附近，"

Run on 12 high risk questions and 4 life ones, `我的sp快expire了`, `pass 快过期了怎么弄`, `i-Kad 丢了`, `我还能留在马来西亚打工吗`, `卷子没过咋整`, `fail 了一门会怎样`, `sick 没去 quiz 咋办` and `分数什么时候出` all passed as low risk. With the AI life answer on, a free model would have answered them.

Besides adding these words to the block list, the AI answer became an allow list: only questions that read as everyday life, or mention nothing the bot covers, go to the AI, and anything else about study comes to me. The check also reads what the same person sent in the last `WXBOT_PENDING_QUIET_S` seconds, so "我的签证快到期了" followed by "附近哪里能办" does not make the second message a life question. The questions above are regression cases in `tests/test_metamorphic.py`, so a later change to the word lists cannot quietly undo this.

## Next

These changes are in wechat-bot #105 to #108, and the details are in the [CHANGELOG](https://github.com/Waldo0926/wechat-bot/blob/main/CHANGELOG.md). After that I added about 1000 generated eval questions, which are running slowly on the free tier. I will write about them once there are results.
