---
layout: post
date: 2026-12-24 01:55:00 +0800
project: Monash Hub
description: "Monash Hub showed the 2027 Semester 2 withdrawal deadline a day late because the parser never read the table header. Fixing it turned up orientation dates from the wrong campus, a Python \\b that isn't a boundary next to Chinese, and an import command that replaced 95% of the live vector index."
ref: withdrawal-date-off-by-one
lang: en
source_checked: 2026-12-24
preview: withdrawal-date-off-by-one
title: "An Off-by-One Withdrawal Date, and Three More Bugs I Found Fixing It"
tags: [Python, Regex, RAG, Parsing, WeChat Bot]
image: /assets/og/withdrawal-date-off-by-one.png
---

One of the key dates on Monash Hub is the last day to withdraw from a unit with a plain Withdrawn on your record. After that day it becomes a Withdrawn Fail, which counts as zero in your WAM while the credit points stay in the divisor.

Checking the site against the 2027 calendar, I found that it gave 5 October for Semester 2. The Malaysia campus calendar says 4 October. Anyone who trusted the site and withdrew on the last day would have ended up with a Withdrawn Fail.

Fixing that led me to three more bugs. The changes are in `monash-hub` #363 and #365, and `wechat-bot` #165, #166 and #167.

## 1. Semester 1 was right, so the bug didn't show

The date comes from Monash's census dates page, which has one row per teaching period and six columns. The `parse_census()` I wrote in October was given the cells and not the header. My comment described column five as the last day before Withdrawn Fail. The header says `Withdrawn Fail starts`, which is the first day of it.

So subtract a day? Here are the three 2027 teaching periods next to the Malaysia calendar:

| Teaching period | Column five | Minus one day | Malaysia calendar | What the Hub showed |
| --- | --- | --- | --- | --- |
| Semester 1 | 11 May | 10 May | **11 May** | 11 May |
| Semester 2 | 5 Oct | 4 Oct | **4 Oct** | 5 Oct |
| October intake | 21 Dec | 20 Dec | **20 Dec** | 21 Dec |

Subtracting a day fixes the last two rows and breaks the first. In Semester 1 the deadline at the Australian campuses is 10 May. Malaysia's is a day later, which happens to be the date I got by misreading the column. Checking against Semester 1 would never have caught this.

#363 changed two things:

- The parser now gets the header too, and only subtracts a day when column five really is `Withdrawn Fail starts`.
- If the Malaysia calendar prints its own deadline, that one is used. The census page only fills in years the calendar doesn't cover yet.

The Australian Semester 1 date also moved from 11 May to 10 May, which matches the Australian calendar.

## 2. Orientation week came from Australia

If one date could come from the wrong campus, others could too. I compared the rest of the 2027 Malaysia calendar with what the parser produced and found one more. The Hub had Semester 1 orientation on 18 to 26 February, and the calendar has 22 to 26 February.

18 February comes from Monash's semester dates summary, which is written for the Australian campuses. The parser had read the Malaysia dates as well. A later step then removed duplicates by keeping one orientation per semester and month, sorted by start date, and the Australian one started first.

Malaysia's orientation is now read from the campus calendar and nowhere else. The 2028 calendar isn't out, so the site shows no 2028 orientation for Malaysia. The summary page does give 17 February, but I can't tell whether that holds for Malaysia.

## 3. No word boundary in `27S2什么时候`

With the site fixed, the WeChat bot had to answer the same question: "27S2 什么时候退课截止" (when is the 27S2 withdrawal deadline). #165 made it pick the year and semester out of the question first. My first regex ended in `s2\b`, and every test passed.

They passed because I had typed a space after `27S2` in the test. Hardly anyone does that in WeChat:

```python
>>> re.search(r"s2\b", "27S2 什么时候退课", re.I)
<re.Match object; span=(2, 4), match='S2'>
>>> re.search(r"s2\b", "27S2什么时候退课", re.I) is None
True
```

For a Python `str`, `\w` includes Chinese characters. Both `2` and `什` are word characters, so there is no `\b` between them. In JavaScript `\w` is ASCII only and the same regex matches, so trying it in the browser console doesn't show the problem.

I changed it to `s2(?![0-9a-z])`, which only says that no Latin letter or digit may follow. `re.ASCII` would also work.

Then I searched both repos for `\b`. In Monash Hub's `keywords.py` I found my own comment from 27 September, explaining that `FIT2102有考试吗` (does FIT2102 have an exam) found no unit code for exactly this reason. I had fixed the unit codes and nothing else. There were more:

| Question | What happened |
| --- | --- |
| `clayton怎么租房` (renting near Clayton) | Hub search missed the campus and mixed pages from both. With a space it worked |
| `emgs怎么查进度`, `oshc怎么买` (EMGS status, buying OSHC) | Same |
| `nottingham大学怎么申请` (applying to Nottingham) | The bot didn't notice it was about another university and let it through |
| `最多可以选level 3吗` (is there a cap on level 3) | Q&A matching lost the `level 3` |

#167 and #365 fix these. None of the new test questions has the space.

## 4. Importing two answers replaced 95% of the index

The last step was to import two edited answers into the live bot. I ran the command from my own runbook:

```bash
sudo -u wxbot WXBOT_HOME=/opt/wechat-bot venv/bin/python -m wxbot \
  import-qa qa/mamo-topics.json --replace
```

It said right away that 2 answers had been replaced, and then it didn't exit. Seven minutes later it was still using almost four cores, and the bot's log had this line:

```text
search: only 6396 of 12796 passages have BAAI/bge-m3 vectors,
the rest were made with BAAI/bge-small-zh-v1.5
```

The live bot uses `bge-m3`. That setting is in `.env`, which only root can read, so a command run with `sudo -u wxbot` falls back to the default `bge-small`. After importing, `import-qa` fills in vectors for any passage that has none or has one from a different model. As far as this process could tell, that was all 12,796 of them, so it started again from the top.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/withdrawal-date-off-by-one/index-overwrite-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/withdrawal-date-off-by-one/index-overwrite-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Which model made the 12,796 vectors in the live index at four points: all bge-m3 before the import, 6,396 left when the bot restarted, 700 left and 12,096 from bge-small when the import was stopped, and 12,794 back after restoring from the backup, with the 2 edited answers embedded again separately">
    </picture>
  </div>
  <figcaption>Vectors in the live index by model. Blue is <code>bge-m3</code>, which the bot uses. Red is <code>bge-small</code>, written by mistake.</figcaption>
</figure>

The same cause had already bitten me on 6 December, in [the post about moving to `bge-m3`]({% post_url 2026-12-06-bot-speculative-retrieval-reranker %}). That time an eval ran without `.env`, read the index with the wrong model and scored a few points lower. I added the warning above and a note in the runbook to load `.env` before `ask`, `coverage` and `eval`. The note didn't mention `import-qa`, and a warning printed on reading does nothing to stop a write.

I was also lucky to see the warning. It only prints when more than half the vectors don't match, and 6,396 is 2 short of half. Another deploy happened to restart the bot at that moment. A little earlier and the log would have been empty.

Restoring was easy. I had backed up the database just before the import, and every row in the `chunk` table has an `id` and a `sha1` of its text. Where both matched, I copied the vector back from the backup. That was 12,094 rows in 2.8 seconds, and afterwards they all matched the backup. The other 2 were the edited answers, which I embedded again with `bge-m3`. Embedding everything again takes about 40 minutes.

It took about 8 minutes from the start of the import to the restore. During that time, passages without a `bge-m3` vector could only be found by keywords. Taught answers and date questions don't use vectors, so they weren't affected. The log has no second warning after the restart, which means nobody triggered a search between then and the restore. I can't tell from the log about the 4 minutes before it.

#166 does two things:

- `import-qa` checks which model built the index. If the current setting is different, it leaves the vectors alone and prints a message.
- A new `deploy/cli.sh` runs commands as `wxbot` through `systemd-run`, so systemd reads `.env`. The runbook now uses it everywhere.

The `index` command doesn't have this check, because it's how I re-embed everything when I change models. Run without `.env`, it will still redo the whole index with the default one.
