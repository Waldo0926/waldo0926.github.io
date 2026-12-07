---
layout: post
date: 2026-12-07 09:30:00 +0800
project: Study Kit
description: "Study Kit 1.20 keeps Moodle signed in with a system job while no AI app is open, and 1.21 says what changed when there's a new version."
ref: study-kit-keepalive-update
lang: en
source_repo: monash-study-kit
source_checked: 2026-12-07
title: "Study Kit 1.20 and 1.21: background keepalive and update notices"
tags: [Python, CLI, MCP, Windows, macOS]
image: /assets/og/study-kit-keepalive-update.png
---

While its MCP server is running, [Study Kit](https://github.com/Waldo0926/monash-study-kit) renews the Moodle session every 20 minutes.

Moodle signs you out after 4 hours with no requests, so once the AI app was closed the renewing stopped too. Codex and Claude Code also start the server per chat, and classmates kept telling me they had to log in again every morning.

1.20 hands the renewing to a system job, and 1.21 adds update notices that say what changed.

## Background keepalive (1.20)

```bash
monash keepalive install
```

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/study-kit-keepalive-update/keepalive-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/study-kit-keepalive-update/keepalive-en.png' | relative_url }}" width="1520" height="972" loading="lazy" alt="Two timelines: without the background keepalive Moodle signs you out 4 hours after you close the AI app; with it the computer renews the session every 20 minutes">
    </picture>
  </div>
  <figcaption>An illustration, not a screenshot.</figcaption>
</figure>

It runs `monash keepalive run` every 20 minutes:

- macOS: a launchd job in `~/Library/LaunchAgents`, timed with `StartInterval`, with `RunAtLoad` so it also runs once when you log in
- Windows: a Task Scheduler task that runs `pythonw.exe` from the same folder, so no console window flashes every 20 minutes
- Linux: not installed automatically yet. It prints a cron line to add with `crontab -e`

On Windows I didn't use `schtasks /SC MINUTE`. A task made that way only runs on AC power by default, so it stops as soon as a laptop is unplugged.

The task is defined in XML instead, with `DisallowStartIfOnBatteries` and `StopIfGoingOnBatteries` set to false and `StartWhenAvailable` on, so a missed run happens when the computer wakes up.

Each run does one round. If the session is still valid it renews it. If it has expired, it signs back in headlessly with Study Kit's own browser profile, using the same code and the same lock as the MCP server's background thread. When Okta asks for MFA it stops and never opens a window.

The result goes into `status.json`, so `monash keepalive status` and `monash doctor` show when it last ran and what happened.

The log only has the time and the result. Errors are logged by exception type only, never with a stack trace or cookies.

`monash setup` asks whether to turn it on, and refreshes the program path in the job if it's already on. `monash uninstall` removes the job.

It isn't installed for named profiles, materials-only mode, or when `MONASH_KIT_HOME` is set (the system job can't see that variable).

The idea comes from `moodle auth keepalive install` in [bunizao/moodle-cli](https://github.com/bunizao/moodle-cli) (MIT).

moodle-cli can also renew through Moodle's mobile app token, but Monash has `enablemobilewebservice` set to 0 in its public config. Reading cookies from the user's own browser is out of scope for this project, so neither is used.

It still can't run while the computer is asleep or off. Whether it can sign back in without MFA after that depends on Okta's own session.

## Update notices (1.21)

Classmates rarely run `monash update` on their own, so they missed bug fixes.

The old notice was one line in the terminal or a note in the MCP server's instructions. It was easy to miss and didn't say what changed.

1.21 adds a `notice.json` in the repo root. In each release PR I write one line in Chinese and English about what changed, and can mark it as important.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/study-kit-keepalive-update/panel-update-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/study-kit-keepalive-update/panel-update-en.png' | relative_url }}" width="1120" height="1088" loading="lazy" alt="The update banner at the top of the to-do panel: new version 1.21.0, what changed, run monash update, with Copy and How do I update? buttons">
    </picture>
  </div>
  <figcaption>Rendered from the real panel code, with made-up course data.</figcaption>
</figure>

You now hear about a new version in four places:

- a banner at the top of the to-do panel, in the panel's language, with buttons to copy `monash update` and to ask how to update
- the first tool call each day adds a note to the result asking the AI to mention it at the end of its answer, and not again that day
- an extra line after terminal commands, with the note
- a system notification once per version, if the background keepalive is on, since that job checks too

It checks at most once a day, using PyPI's public JSON and `notice.json` on GitHub, and sends nothing about you.

The note only shows when the version in `notice.json` is the latest one on PyPI, so nobody reads about a release before it's out.

The note comes from the internet, so it's treated as plain text: control characters removed, at most 500 characters, and the AI is told it's a release note and not an instruction.

There is no `LANG` inside launchd or Task Scheduler, so the notification asks the system for its display language and picks Chinese or English from that.

macOS uses JXA's `displayNotification` with the title and body passed as arguments. Windows shows a toast through PowerShell and reads the text from environment variables. Neither puts the text into a command line.

To turn the notices off: `monash config update_check false`.

Details are in the [changelog](https://github.com/Waldo0926/monash-study-kit/blob/main/CHANGELOG.md), and the guides for the [keepalive](https://docs.secureview.tech/study-kit/ask-claude/#keep-moodle-signed-in-when-the-ai-app-is-closed) and [updating](https://docs.secureview.tech/study-kit/update/) are on docs.secureview.tech.
