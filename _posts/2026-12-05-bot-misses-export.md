---
layout: post
date: 2026-12-05 14:40:00 +0800
project: Q&A bot
description: "Exporting the questions the bot failed on in the last 90 days with misses-export, then fixing the AI life answer, thanks detection, the topic word list and the automatic causes, plus metamorphic tests for visa and exam questions."
ref: bot-misses-export
lang: en
source_checked: 2026-12-05
title: "Fixes after reading 225 missed questions"
tags: [Python, SQLite, WeChat]
image: /assets/og/bot-misses-export.png
---

The eval questions in `docs/EVAL.md` are 50 that I wrote myself, and they read differently from what students actually send. The questions the bot really failed on are in the `log` table of the database, so I wrote an export tool and went through them one by one.

## `misses-export` and `misses-summary`

Both commands are in `wxbot/study.py`:

```sh
python -m wxbot misses-export   # recent questions that went wrong, as a CSV
python -m wxbot misses-summary  # count them by cause and by result
```

`misses-export` takes four kinds of record: forwarded to me, held back without forwarding, answered only with a "你问的是不是…" guess, and sent to the AI life answer. The same text is merged into one row with a count and the first day it appeared. No user id is written. Each row has a cause filled in by the program and a column next to it that I can edit; if I fill it in, mine is used. `misses-summary` counts cause against result. The way of grouping follows the empirical study of bugs in visualisation libraries by Lu, Tian et al. (FSE 2025).

After merging, the last 90 days came to 225 distinct questions, and I read all of them.

## 10 small talk pairs saved by the AI life answer

`WXBOT_AI_LIFE=1` was on in production during this time. It lets a free model answer questions that have nothing to do with the university, like where to buy groceries nearby. 10 messages in the export went this way. All of them were remarks students made to me rather than questions, and every answer was saved as a question and answer pair.

Now a message has to ask something, or be about everyday life, before it goes to the AI. The program does not delete the 10 saved pairs; I have to remove them myself.

## Thanks and English emoji still forwarded

`好嘟感谢学长`, `OK谢谢，不好意思`, `非常感谢你的耐心回答`, `感谢，我的问题已经解决了`, `神医[强]` and `没关系 早点休息` were all still forwarded to me, even though the bot was already meant to hold this kind of message.

Some WeChat emoji have English names, like `[Worship]`. The old pattern only accepted names of up to four characters in the brackets, so a message with only `[Worship]` reached me. These now count as the end of the chat and are not forwarded.

## Missing topic words

Panopto, elective, prerequisite, prohibition, MPU, MDAC, iKad, 寒假, 暑假, 选修, 必修, 辅修, 先修, 互斥 and IT 部门 were not in the study word list in `wxbot/triage.py`. A question that only mentioned these was taken as unrelated and not forwarded. They are in the list now.

## Wrong automatic causes

Many of the causes the program filled in were wrong:

- `2001` in `1001 明年学2001` is a unit code but was read as a year
- "开学生证明" contains "开学", so it was read as a question about dates
- anything with "学校" in it went under policy
- questions about Panopto or 寒假 were marked out of scope

New causes were added: thanks and greetings, follow ups that need the message before, places and maps, accounts and systems, unit rules, and remarks that are not questions. Mixed Chinese and English is now checked last, since most messages have some English in them and checking it early put too many questions there.

## Metamorphic tests and an allow list for the AI answer

This part was done before the export (#105). The AI life answer has a risk check in front of it, and visa or exam questions should be stopped there and forwarded to me. Students word these in too many ways to list, so there is no complete answer key to check against.

Tian et al. (EMSE 2021) use metamorphic testing, which checks whether the result should change when the input is changed. Here that means the same question worded differently should get the same risk result. `wxbot/metamorphic.py` has three ways of rewording:

1. swap a topic word for what students type instead, such as 签证 to sp, 准证 or student pass
2. swap it for the English word, as in "我的 visa 快到期了"
3. put an unrelated remark in front, such as "我住在 Sunway 附近，"

Tested on 12 high risk questions and 4 life ones, `我的sp快expire了`, `pass 快过期了怎么弄`, `i-Kad 丢了`, `我还能留在马来西亚打工吗`, `卷子没过咋整`, `fail 了一门会怎样`, `sick 没去 quiz 咋办` and `分数什么时候出` were all marked low risk. With the AI life answer on, a free model would have answered them.

The fix has two parts. These words were added to the block list, and the AI answer became an allow list: only questions that read as everyday life, or mention nothing the bot covers, go to the AI, and anything else about study comes to me. The check also reads what the same person sent in the last `WXBOT_PENDING_QUIET_S` seconds, so sending "我的签证快到期了" and then "附近哪里能办" does not make the second message a life question. The missed questions are now cases in `tests/test_metamorphic.py`.

These changes are in wechat-bot #105, #107 and #108, with details in the [CHANGELOG](https://github.com/Waldo0926/wechat-bot/blob/main/CHANGELOG.md). The roughly 1000 generated eval questions added after that are still running, and I will write about them when there are results.
