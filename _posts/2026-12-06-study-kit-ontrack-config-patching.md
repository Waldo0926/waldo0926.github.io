---
layout: post
date: 2026-12-06 12:00:00 +0800
project: Study Kit
description: "Adding pure-Python OnTrack/Doubtfire support with strict upload and MCP boundaries, patching Hermes YAML configs without a YAML library, and fixing Windows UTF-8 BOM breakage across 7 AI clients."
ref: study-kit-ontrack-config-patching
lang: en
source_repo: monash-study-kit
source_checked: 2026-12-06
title: "Pure-Python OnTrack support, dependency-free YAML patching and Windows BOM fixes"
tags: [Python, CLI, MCP, Security, Windows]
image: /assets/og/study-kit-ontrack-config-patching.png
---

Between `v1.18.0` and `v1.19.1` (`monash-study-kit` PRs #64, #66, #67 and #68), most of the work went into three things: adding OnTrack support without dragging in Node.js, connecting another AI client without adding a YAML dependency, and fixing a Windows encoding bug that broke setup across seven clients at once.

## Pure-Python OnTrack / Doubtfire support (`v1.18.0`, `v1.18.1`)

FIT units at Monash use OnTrack (Doubtfire) for task sheets, submissions and tutor feedback. Inspired by `bunizao/ontrack-cli` (MIT), PR #64 added `monash ontrack` using only the Python standard library and the existing `pypdf` dependency. It stays off by default (`ontrack_enabled`) so students without OnTrack pay zero overhead. In `v1.18.1` (PR #66), `ontrack_url` defaulted to `https://ontrack.infotech.monash.edu`, so `monash ontrack login` works without passing `--url` while still respecting `--url`, `MONASH_KIT_ONTRACK_URL`, `ONTRACK_BASE_URL` and `monash config ontrack_url`.

Auth reuses Study Kit's isolated `browser-profile` for interactive sign-in and silent headless renewal, backed by `POST /api/auth/access-token` refresh-cookie renewal and a `--paste` fallback. Because the client handles student tokens and real assignment files, `ontrack.py` enforces a few strict boundaries:

- Credentialed requests block HTTP redirects so a misconfigured or hijacked endpoint cannot forward tokens cross-origin, and tokens are redacted from errors and logs.
- Downloads validate ZIP, PDF and `Content-Range` headers under a 256 MiB cap; uploads reject symlinks and guard against TOCTOU races under a 100 MiB cap.
- Mutating CLI commands (`set`, `submit`, `chat-send`, and single-task `chats` which marks comments read upstream) require `--confirm` or `--yes` and support `--dry-run`.
- MCP access fails closed: read-only tools (`ontrack_units`, `ontrack_tasks`, `ontrack_task_sheet`, `ontrack_chats`) stay behind `ontrack_enabled`; preview-and-confirm writes (`ontrack_prepare_action` and `execute_student_action`) stay behind `ontrack_write_enabled`, never expose file submission via MCP, and are blocked in `materials_only` profiles.

When enabled, synced OnTrack tasks and unread tutor comments also appear in `monash todo`, `monash semester`, `monash status` and `monash doctor`.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/study-kit-ontrack-config-patching/ask-ontrack-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/study-kit-ontrack-config-patching/ask-ontrack-en.png' | relative_url }}" width="1520" height="862" loading="lazy" alt="Example Study Kit MCP reply summarizing OnTrack task statuses (Complete, Resubmit with unread tutor comment, and Not Started) using made-up course data">
    </picture>
  </div>
  <figcaption>Example OnTrack task summary returned through Study Kit MCP (made-up course data).</figcaption>
</figure>

## Patching Hermes YAML without a YAML library (`v1.19.0`)

A classmate asked whether Study Kit works with the Gemini desktop app. It does not, because the Gemini desktop and web apps cannot launch local MCP tools, whereas Gemini CLI and Hermes Agent can.

PR #67 added `monash connect hermes` to write the `monash` entry under `mcp_servers` in `~/.hermes/config.yaml` (or `$HERMES_HOME/config.yaml`). Study Kit has no YAML parser in its runtime dependencies, and adding one just to insert six lines felt heavy. Following the same approach as the existing Codex TOML writer, `clients.py` edits the YAML file line by line:

- Saves a backup before writing and modifies only the `monash` block, leaving other servers and comments untouched.
- Refuses to rewrite inline `mcp_servers` maps or tab-indented files, printing the YAML snippet for manual paste instead.
- Treats `mcp_servers: {}` as empty, and leaves `mcp_servers: {}` rather than `null` when `--remove` deletes the last server.

Tests verify round trips through PyYAML when installed, plus Windows paths, `--print`, `--remove`, `monash connect` status and `monash uninstall`.

## Windows UTF-8 BOM and config edge cases (`v1.19.1`)

Right after `v1.19.0`, testing on Windows turned up a class of config-parsing bugs across every supported client (PR #68):

- If a user opened and saved their desktop app config in Windows Notepad or PowerShell 5, it gained a UTF-8 BOM (`\ufeff`). `monash setup` crashed at the final step with a JSON error, and the same bug affected Codex, Cursor, VS Code, Windsurf, Gemini CLI and Hermes (all 7 clients). Reading configs with `utf-8-sig` fixed all of them.
- Invalid JSON in the desktop app config used to throw a raw parse error in both `monash setup` and `monash uninstall`; setup now leaves the broken file alone and prints the snippet, and uninstall continues and tells the user what to remove. `"mcpServers": null` is also treated as empty instead of crashing `monash connect`.
- The line-by-line Hermes matcher was too loose and mistook top-level keys like `mcp_servers_disabled:` for `mcp_servers:`; it now matches only the exact `mcp_servers:` key.
- Querying Ed without a token used to create an empty `ed.db`, making `monash todo`, `monash semester` and `study_todo` stop saying Ed had not been synced. `_ed_conn` in `todo.py` now checks for a finished row in `runs` (`finished_at`).
- MCP `initialize` in `mcp_server.py` now checks `SUPPORTED_PROTOCOLS` instead of echoing back arbitrary client protocol versions.
