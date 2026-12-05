---
layout: post
date: 2026-12-05 15:00:00 +0800
project: Q&A bot
description: "Growing the Q&A bot's eval set from 50 questions to about 1000: the checks on generated questions, how eval and the live bot share Groq's free tier, and the changes made after hitting the daily token cap."
ref: bot-eval-free-tier
lang: en
source_checked: 2026-12-05
title: "Preparing 1000 eval questions on a free tier"
tags: [Python, RAG, WeChat]
image: /assets/og/bot-eval-free-tier.png
---

The bot's RAG mode can use different free models, and comparing them needs an eval. Until now the eval had 50 questions I wrote by hand, in `eval/questions.jsonl`, with results in `docs/EVAL.md`. This post is about growing that to about 1000 questions. There are no results yet.

## 50 questions are not enough

With 50 questions, the 95% interval of a score is about 25 points wide. If two models differ by ten or fifteen points, I cannot tell whether one is really better or the questions just happened to suit it. With about 1000 questions the interval comes down to about 6 points.

Writing 1000 by hand is not realistic, so `eval-generate` (`wxbot/evalgen.py`) has a model write them from the material the bot answers from.

## Writing questions with `eval-generate`

There are four sources: taught Q&A pairs that have a link, the 马莫百科 articles, the Hub's FAQ, and a fixed sample of 400 Hub pages (270 Malaysian, 130 global). Each document gets two questions, worded the way a student or parent would type them in WeChat, mixed Chinese and English allowed. The document's link is the expected link, and the reference points come from the same document.

About 120 more are questions the bot cannot answer and should forward, such as someone's own application, another university, or an opinion about a lecturer.

The questions are written by `openai/gpt-oss-120b`, which is not one of the models being compared. They go to `data/eval/questions-big.jsonl`: the 50 hand written ones first, then the generated ones from `g0001`, each with a `from` field naming its document, so scores can later be split by source.

## Checks on the generated questions

A model writing its own test can make it too easy, or get it wrong. There are three checks:

1. Reference points must be copied word for word from the document, and the program checks that they are really in it, the same way the RAG answer's quotes are checked. In the first try the model wrote "国际学生没有马来语课" for a page whose table actually lists a Malay language unit for international students. A point not found in the document is dropped, and so is a question left with no points.
2. A question that is too close to the document's title (more than 80% of its character pairs), or copies a taught phrasing, is dropped. The bot could get these right by matching words, so they test nothing.
3. Near duplicates of a question already kept (similarity above 0.85) are dropped.

Question writing also gets cut off by the daily quota, so each document is saved to a progress file as soon as it is done, and running it again carries on.

## Eval and the live bot share one quota

The live bot and the eval use the same Groq free account. The free tier gives each model 1000 requests a day and 8000 tokens a minute. If the eval kept going, a student could ask a question after the quota was gone, get a 429 from the model, and the question would just be forwarded to me.

So for the model the live bot uses, the eval leaves 300 requests a day and 4000 tokens a minute free, and waits when it reaches that line (`WXBOT_EVAL_RESERVE`, `WXBOT_EVAL_TOKEN_RESERVE`). For other models it leaves 20 requests.

Two more changes are for long runs:

- Each finished question is written to `data/eval/progress/<name>.jsonl`, so a stopped run with the same name carries on from there. `--fresh` starts over.
- A 429 is not counted as a wrong answer. The question is asked again after the wait the provider gives. Before this, a 429 was recorded as no reply, which would pull a long run on the free tier well down.

A run like this takes days, so instead of `--pipe --wait` it is started on the VPS as a background unit with `systemd-run --unit=wxbot-eval-qwen` and followed with `journalctl`.

## The daily token cap

After all that, question writing hit another Groq limit on its first day: each model gets at most 200000 tokens a day. The headers do not show this number until it is used up. An eval on the live bot's model could have used up the bot's whole day.

Now every model call the eval makes is added to `data/eval/tokens.jsonl`, and the eval counts its own use for the day. On the live bot's model it takes at most 120000 a day (`WXBOT_EVAL_LIVE_DAILY_TOKENS`), and on other models at most 190000 (`WXBOT_EVAL_DAILY_TOKENS`). Leaving 80000 for the bot is based on what it uses: about 10000 on a normal day, and 57740 on orientation day, the busiest so far.

A RAG answer costs about 1500 tokens, so one model gets about 80 questions a day, and all 1000 would take nearly two weeks. That is why `--sample N` was added. It runs a fixed random N of the questions, ordered by a hash of the question id, so every run gets the same ones, and a bigger N still includes all of a smaller one. Questions already in the progress file are not asked again. The rules and the baseline use no model and can run the whole set.

## The judge and hand labels

A judge model marks each answer 0 or 1 against the reference points. The judge can now be a reasoning model, with `WXBOT_JUDGE_MAX_TOKENS` and `WXBOT_JUDGE_EXTRA` for its token limit and reasoning settings.

Right now `gpt-oss-120b` both writes the questions and judges them, which is a weakness, since it may favour its own wording. So `label-export` and `label-import` were added: a run is exported as a spreadsheet, I mark each answer by hand, and after importing it the report shows how often the judge agrees with me, with Cohen's kappa. Kappa takes out the agreement you would get by chance, so it says more than the plain agreement rate.

A few other changes to the eval:

- By default the eval no longer goes through the Tavily web search or the AI life answer; `--web` turns them on. With them on, eval questions had been saved into the live knowledge base.
- `--baseline` replies with only the top retrieved link, with no rules and no model, as a floor for the other runs. This follows Tian et al. (IJCAI 2023), where a plain baseline did better than the methods it was compared with.
- `--variants` asks each question again reworded and checks whether the right link still comes back, using the same rewordings as the metamorphic tests in [the previous post]({% post_url 2026-12-05-bot-misses-export %}).
- `eval-diff` compares two runs question by question, showing where one got it right and the other did not.

These changes are in wechat-bot #105, #108, #109 and #110, and how to run the eval is in sections 10 and 11 of the operations guide. The eval will go slowly at the daily quota, and I will write a comparison once a few models have results.
