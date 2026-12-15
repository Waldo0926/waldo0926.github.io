---
layout: post
date: 2026-12-06 11:00:00 +0800
project: SecureView
description: "Why SecureView's security agent uses 13 deterministic rules instead of an LLM, pins read-only and metadata-only boundaries in unit tests, pairs with an isolated ciphertext tamper lab, and enforces audit protection via MySQL grants."
ref: secureview-deterministic-security-agent
lang: en
source_repo: jsonrar/fyp-secure-file-platform
source_checked: 2026-12-06
title: "A deterministic security agent, an isolated tamper lab and MySQL-enforced audit boundaries"
tags: [Security, Python, MySQL, Docker, Testing]
image: /assets/og/secureview-deterministic-security-agent.png
---

Earlier posts covered how [SecureView]({% post_url 2026-10-24-secureview-keys %}) encrypts files in the browser so the server never sees keys or plaintext. For the project's agent requirement, our supervisor asked for an agent that solves a real operational problem with clear inputs, rules, severity tiers (Critical, High, Medium, Low) and recommended actions, rather than bolting on a chat box.

## Why deterministic rules instead of an LLM

SecureView already records a hash-chained audit log, file integrity checks, throttle buckets and recovery requests. An administrator will not scan thousands of rows to notice credential stuffing or a corrupted object. Sending those audit logs (usernames, source addresses, file IDs) to an external language model would leak sensitive metadata and produce inconsistent triage.

Instead, `backend/app/services/security_agent_rules.py` implements 13 named deterministic rules with explicit thresholds over a 24-hour or 7-day window (capped at 5,000 newest events per type, with any cap disclosed in the report):

- **Integrity and audit chain**: `INTEGRITY_DAMAGE` (`MODIFIED` = Critical, `MISSING` = High, `ERROR` = Medium), `AUDIT_CHAIN_BROKEN` (Critical via `AuditQueryService.verify_chain`) and `SCAN_NOT_RUNNING` (no scan in 36 hours while files exist = Medium). For damaged files, the recommended action calculates which backup sets hold the original bytes from the file's check history and prints only the dry-run `scripts/restore_file.py --file-id ...` command.
- **Sign-in attacks and throttles**: `LOGIN_GUESSING_SOURCE` (10+ failures in 15 min = Medium, 30+ = High), `LOGIN_GUESSING_ACCOUNT` (10+ across 2+ addresses = Medium), `SIGN_IN_AFTER_GUESSING` (5+ failures in the prior 15 min on the same account or same address = High, Critical if an administrator), `SIGN_IN_THROTTLE_ACTIVE`, `SESSION_TOKEN_REUSE` (High) and `PASSWORD_CHANGE_GUESSING` (5+ in 15 min = Medium).
- **Activity and recovery**: `DOWNLOAD_BURST` (20+/10 min Medium, 60+ High), `SHARE_BURST` (10+/h Low), `UPLOAD_BURST` (30+/10 min Medium, 100+ High) and `RECOVERY_EXECUTED` (executed = Medium, pending > 24 h = Low).

Two subtle details came straight from running the platform. First, `SIGN_IN_AFTER_GUESSING` merges multi-victim sign-ins from the same address into a single finding after our 2026-10-09 load test cleanup produced 68 failures followed by 32 sign-ins and buried five real bursts under 32 duplicate alerts. Second, refused 429 login attempts are intentionally not written to the audit log so an attacker cannot flood the hash chain; `SIGN_IN_THROTTLE_ACTIVE` therefore reads only active block counts from `auth_login_throttles` without touching the hashed keys.

## Enforcing read-only and metadata-only boundaries in tests

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/secureview-deterministic-security-agent/agent-audit-boundaries-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/secureview-deterministic-security-agent/agent-audit-boundaries-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Three-column diagram of SecureView's deterministic 13-rule security agent, MySQL SELECT/INSERT-only audit grants for reconcile.py, and the isolated Docker _test tamper lab">
    </picture>
  </div>
  <figcaption>Defense-in-depth across the 13-rule deterministic agent, MySQL grant boundaries on <code>audit_logs</code>, and the isolated <code>_test</code> tamper drill.</figcaption>
</figure>

Promises in docs drift unless tests fail when someone crosses them. `tests/unit/test_security_agent_service.py` checks that the agent's SQL queries select only named metadata columns (never throttle hashes, keys, passphrases or ciphertext), fails if any agent module or daily script gains a database write path or audit append, and verifies no HTTP route can reach the trusted-job entry points (`verify_chain_for_trusted_job`, `report_for_scheduled_check`).

For proactive alerts, `mcs21-security-agent.timer` runs `backend/scripts/security_agent_check.py` daily at 06:00 Asia/Kuala_Lumpur (right after the 05:30 integrity sweep) with `ProtectSystem=strict` and the object store inaccessible. `tests/unit/test_security_agent_check.py` asserts that its stdout contains only priority counts, fired rule IDs and capped event types, never usernames, addresses or filenames. Exiting 3 on `critical + high > 0` triggers `mcs21-alert@%n.service`, which sends a fixed alert mail carrying no journal content so details stay behind the admin login.

## Proving detection with an isolated tamper drill

Because the audit log is append-only and hash-chained, we never inject fake events to demo alerts. Instead, `security-lab/run.sh` (Issue #90) brings up a disposable attacker lab in an internal-only Docker network with its own MySQL 8.4 `_test` database and encrypted-object volume. Both application containers drop all Linux capabilities, run with a read-only root filesystem, and mount nothing from production; both Python entry points independently refuse non-`_test` databases or production mounts.

Each run creates a synthetic encrypted file through the real `FileService` and verifies five states before destroying every container, volume and disposable credential:

1. Baseline ciphertext is `VALID`, durable status `ACTIVE` and downloadable.
2. Flipping one ciphertext byte returns `MODIFIED`, sets `CORRUPTED` and refuses download.
3. Restoring the original bytes heals status back to `ACTIVE`.
4. Temporarily removing the object returns `MISSING` without permanently mutating durable status.
5. Even if an attacker controls both disk and database and overwrites the `files` row digest to match tampered bytes, the integrity check compares against the original upload digest recorded inside the hash-chained audit log, returning `MODIFIED` and blocking download (with client AEAD tag authentication as the final layer if the audit log is also compromised).

## Protecting audit logs from reconciliation with MySQL grants

The same defense-in-depth mindset applies to cleanup. `backend/scripts/reconcile.py` (`docs/RECONCILIATION_RUNBOOK.md`, Issue #57) removes only four categories of dead rows past 30 days (`session_refresh_tokens`, `user_sessions`, `auth_login_throttles`, `email_verification_codes`) in one database transaction before deleting unreferenced ciphertext or staging files past a 60-minute grace period.

Even if a bug crept into `reconcile.py`, the runtime MySQL account `fyp_user` in `database/mysql/02-schema.sql` only holds `SELECT, INSERT` on `audit_logs` and `SELECT, UPDATE (last_log_id, current_hash, updated_at)` on `audit_chain_heads`. It physically cannot delete audit evidence. Both `test_reconcile.py` and `test_reconcile_mysql.py` intercept every SQL statement and fail if any protected table is referenced. Before deleting anything at 05:00, the service also locks `/run/lock/mcs21-backup.lock`, requires a completed daily backup under 3 hours old, and aborts with exit 3 deleting nothing if volume exceeds `--max-deletions` (1,000) or `--max-object-deletions` (10).
