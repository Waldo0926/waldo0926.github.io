---
layout: post
date: 2026-12-06 09:30:00 +0800
project: Data & ML
description: "Streaming 1,471,793 gzipped tweets through a 63-line Python csv.reader boundary, Unix pipes and base R, plus the edge cases that broke naive shell commands."
ref: million-row-tweets-streaming-pipeline
lang: en
source_repo: million-row-tweet-analysis-bash-r
source_checked: 2026-12-06
title: "Streaming 1.47 million gzipped tweets with Bash, Python csv.reader and base R"
tags: [Bash, Python, R, Data Engineering, CSV]
image: /assets/og/million-row-tweets-streaming-pipeline.png
---

When I turned my FIT1043 tweet-analysis coursework into [million-row-tweet-analysis-bash-r](https://github.com/Waldo0926/million-row-tweet-analysis-bash-r), the goal was to analyze a 1,471,793-row Sentiment140-style `.csv.gz` archive (626,684 unique users) without extracting the archive to disk or loading the whole table into pandas.

Unix pipes handle streaming well, but naive shell one-liners quietly give wrong numbers on real CSV files.

## Why `awk -F','` corrupts tweet text

The quick classroom command was `awk -F',' '{print $6}'`. Sentiment140 has six headerless columns (sentiment, id, timestamp, query, user, text), and tweet text frequently contains commas inside quotes, like `"coffee is bad, work is worse"`. Splitting on raw commas cuts off everything after the first comma inside the tweet.

Instead of abandoning shell pipes, I put a 63-line Python helper (`scripts/stream_csv.py`) at the parsing boundary. It opens `.csv.gz` directly via `gzip.open(..., "rt", encoding="latin-1", newline="", errors="replace")`, iterates rows with `csv.reader`, replaces embedded newlines with spaces, and emits one column per line:

```bash
python3 scripts/stream_csv.py data.csv.gz --field text --sentiment 0 \
  | grep -iwF -- "coffee" \
  | wc -l
```

That keeps memory flat while letting `grep`, `tr`, `LC_ALL=C sort`, `uniq -c`, and `wc -l` do the counting. On the 1.47M-row reference archive, whole-word counts came out to `2,311` negative vs `3,662` positive tweets for `coffee`, and `40,102` negative vs `17,288` positive for `work`.

## Why `tail` gave the wrong end date

Looking at the first and last lines of the file gives:

| Check | Timestamp |
| --- | --- |
| First record (`head`) | `Mon Apr 06 22:19:49 PDT 2009` |
| Last record (`tail`) | `Tue Jun 16 08:40:50 PDT 2009` |
| Global minimum | `2009-04-06 22:19:49` |
| Global maximum | `2009-06-25 10:28:31` |

The archive is not globally sorted by time. Checking `head` and `tail` misses nine full days at the end of June. `scripts/date_range.py` streams every row, strips the timezone token (`PDT`) before `datetime.strptime`, and tracks the actual min and max across all rows.

## Locale and timezone issues in base R

For the daily mention chart, `scripts/extract_mentions.py` pulls timestamps for whole-word `Australia` mentions while filtering out `@...australia...` handles (`1,286` tweets, peaking at `97` on `2009-06-06`). Then `r/daily_activity.R` aggregates by day and renders the bar chart using base R only.

Two things broke across machines when parsing strings like `Mon Apr 06 22:19:49 PDT 2009` in R:

- Platform `strptime` support for timezone abbreviations like `PDT` is inconsistent, so the script strips the 3 to 4 letter zone token first with `sub(' [A-Z]{3,4} ', ' ', ts_clean)` and parses as UTC.
- Non-English system locales reject English weekday and month names (`Mon`, `Apr`). The script saves `Sys.getlocale("LC_TIME")`, switches to `"C"` with `on.exit()` cleanup, and falls back from `%d` to `%e` if any single-digit day fails to parse.

## Edge cases I spotted when reviewing the scripts

Re-reading the shell scripts with `set -euo pipefail` turned up three subtler bugs still worth fixing in the next pass:

- **`grep` exit code 1 on zero matches**: in `scripts/keyword_sentiment.sh`, `stream_csv.py | grep -iwF -- "$KEYWORD" | wc -l` aborts the whole script under `set -euo pipefail` whenever a keyword has zero matches, because `grep` exits `1`. Wrapping it with `{ grep -iwF -- "$KEYWORD" || true; }` (or checking `$? -eq 1`) avoids crashing on rare terms.
- **`sort | head` and `SIGPIPE`**: `scripts/top_words.sh` ends with `sort -nr | head -n "$TOP_N"` under `set -o pipefail`. On small fixtures `sort` finishes writing into the pipe buffer before `head` exits, but on a million-row stream `head` closes stdin early and sends `SIGPIPE` (exit `141`) back to `sort`, making the pipeline return non-zero.
- **Over-broad handle exclusion**: `scripts/extract_mentions.py` skips an entire tweet whenever `handle.search(text)` matches `@...australia...`. A tweet that both tags `@australia123` and says `Australia` in the body gets dropped. Stripping `@[A-Za-z0-9_]+` before running the word search would avoid dropping real mentions.

The scripts, reference CSVs, and `unittest` fixtures (including quoted commas and `@australia123`) are in [million-row-tweet-analysis-bash-r](https://github.com/Waldo0926/million-row-tweet-analysis-bash-r).
