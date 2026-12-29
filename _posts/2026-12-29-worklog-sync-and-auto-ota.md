---
layout: post
date: 2026-12-29 23:30:00 +0800
project: Web & Showcase
description: "After submitting my daily work log on the web, the mobile app's home card still showed To do. Fixing that local key turned up several similar cache mismatches, and I added automatic OTA publishing on merge to main."
ref: worklog-sync-and-auto-ota
lang: en
source_checked: 2026-12-29
title: "Work Log Status Sync Across Devices and Auto-Publishing Expo OTA on Merge"
tags: [React Native, Expo, FastAPI, GitHub Actions, OTA]
image: /assets/og/worklog-sync-and-auto-ota.png
---

> **Anonymization note**: Company names, staff names, server addresses, internal paths, and private repository details have been removed. Code snippets and diagrams are rewritten as generic examples.

Past ten at night, I finished submitting my daily work log on the web and switched back to the companion Expo app. The work log card on the home screen was still pink and still said "To do". When I tapped into the list screen, today's report was sitting right at the top.

## The home card only checked a local flag

The home screen never asked the server whether I had submitted today's log. It only read one AsyncStorage key, `worklog:sent`:

```tsx
const [logSentDay, setLogSentDay] = useState<string | null>(null);
useFocusEffect(
  useCallback(() => {
    readJson<string>('worklog:sent').then(setLogSentDay).catch(() => {});
  }, []),
);
const wroteLogToday = Boolean(attendance?.today && logSentDay === attendance.today);
```

Only the phone's native editor wrote `worklog:sent` on submit. Submitting from the desktop web app, editing a rich-text log inside the embedded WebView, or signing out and back in (sign-out deletes `worklog:sent`) all left that key empty. The list screen still showed the report because it fetches `/work-logs?scope=mine` directly, yet it never wrote that result back to local storage.

Grepping for `worklog:sent` turned up a second caller: the phone's local end-of-day reminder. Anyone who submitted on the web would still get nudged to write a log they had already sent.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/worklog-sync-and-auto-ota/worklog-state-sync-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/worklog-sync-and-auto-ota/worklog-state-sync-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Before and after diagram: previously the mobile home card and daily reminder only read local key worklog:sent, drifting whenever a log was submitted on the web or after sign-out. After the fix, /workspace/todos returns today and wrote_worklog_today, with local storage kept only for instant UI updates and offline fallback.">
    </picture>
  </div>
  <figcaption>Top: checking only a local key breaks as soon as a log is submitted on the web or after re-login. Bottom: reading today's flag from the server with a fallback for older backends.</figcaption>
</figure>

The app already polls `GET /api/v1/workspace/todos` every 45 seconds and on foreground resume. I added top-level `today` (in the company's UTC+8 timezone) and `wrote_worklog_today` fields there, outside `counts` so `counts.total` does not change. `/work-logs/summary` got matching `today` and `mine_submitted_today` fields.

In the app, `DataProvider` now exposes one `wroteLogToday` boolean computed by `resolveWroteWorkLogToday()` for both the home card and local reminders:

```ts
export function resolveWroteWorkLogToday({ today, todos, localSentDay, isFinance }) {
  if (isFinance || !today) return false;
  if (typeof todos?.wrote_worklog_today === 'boolean' && (!todos.today || todos.today === today)) {
    return todos.wrote_worklog_today;
  }
  return localSentDay === today;
}
```

The `todos.today === today` check matters on cold start. When the app opens, it paints yesterday's cached `cache:todos` before the network replies; without matching the date, yesterday's `true` would briefly mark today as done. If the app talks to an older backend that does not return `wrote_worklog_today` yet, `DataProvider` falls back to `/work-logs?scope=mine&date_from=<today>` so the deploy order between app and backend does not matter.

I also cleared the server-side reminder badge. When the scheduled check sends a personal `worklog_reminder` alert, submitting the log previously left that unread dot in the bell inbox. Now submitting a log (and the cleanup pass in `/workspace/todos`) marks that user's `wl_remind:{today}:{user_id}` notification as read while leaving supervisor and final-approver team summaries untouched.

## Other places where local state drifted

Since one local key had drifted from the server, I checked every `readJson`, `writeJson`, `removeKey`, and date helper in the app and found a few more bugs of the same shape.

Sign-out in `session.tsx` deleted `cache:todos`, `cache:attendance`, and `worklog:sent`, but missed `cache:announcements` and `cache:hours`. Switching accounts on a shared test phone briefly flashed the previous user's unread notice count and publish button. I moved all per-user keys into `clearUserCaches()` and called it on both sign-out and fresh sign-in.

Several detail screens never told `DataProvider` to refresh after changing data. Opening a team chat room marked messages read on the server, yet returning to the home tab left the chat badge stuck until the next 45-second poll. Submitting leave requests and feedback behaved the same way. I added `refresh()` after chat reads, leave submission, feedback changes, and work log edits, plus a debounced 15-second `refreshIfStale()` when the Home, To-do, or Apps tabs regain focus.

Date math had one outlier too. Attendance, leave, and work logs all computed "today" in UTC+8, while the training creation screen called `new Date()` in the phone's local timezone. Crossing midnight in another timezone shifted the default date by a day. I extracted one shared UTC+8 date helper and switched all three screens to it. The work log detail screen also only showed whether the final approver had read the log, while the list showed both the supervisor and final approver, so I aligned the footer.

## Full-day leave versus half-day leave

While reading the backend work log summary, I noticed that `missing_today_staff` in both the work log summary and the attendance summary did not exclude staff on approved leave. The scheduled reminder job in `reminders_service.py` did exclude them, but only checked `start_date <= today <= end_date` without looking at half-day sessions. Someone taking a morning off and working the afternoon should stay on the list; someone on full-day annual or medical leave should not.

I extracted `full_day_leave_user_ids(db, day)` to check `start_session` and `end_session` on single-day and boundary dates, and reused it across the work log summary, attendance summary, and missing-log reminder job.

## The tests passed locally and failed in CI

Running the new `test_worklog_sync.py` alongside `test_workspace.py`, `test_attendance.py`, and related suites passed all 50 tests locally. When GitHub Actions ran the full 231-test backend suite on the PR, all three new tests failed:

```text
FAILED tests/test_worklog_sync.py::test_workspace_todos_and_worklog_summary_track_today_submission_status - assert True is False
FAILED tests/test_worklog_sync.py::test_submitting_worklog_auto_closes_personal_missing_reminder_only - assert 0 == 1
FAILED tests/test_worklog_sync.py::test_missing_today_staff_excludes_approved_full_day_leave_only - assert 10 in {3, 4, 5, 7, 11, 12, ...}
```

The whole suite shares one temporary SQLite file and runs alphabetically by filename, putting `test_worklog_sync.py` near the end. Earlier tests had already submitted today's logs for the seeded demo accounts, so checking that today's flag started as `False` hit leftover rows. Switching those three tests to create isolated temporary users and delete their rows in `finally` made all 231 tests pass.

The mobile app PR caught one lint error in CI as well. In the leave form, `const today = getOfficeToday()` ran in render and sat in a `useCallback` dependency array, tripping React Compiler's `preserve-manual-memoization` rule. Holding it in `useState(() => getOfficeToday())` and adding the missing `refresh` dependency to the chat WebSocket `useEffect` cleared lint and all 57 Vitest tests.

## Making OTA publish on merge

After both PRs merged, the backend deployed automatically through [the dedicated deploy runner I set up earlier]({% post_url 2026-12-28-self-hosted-ci-runners-after-quota-exhausted %}), while the mobile app still required SSHing into the Linux host to run `deploy/publish-ota.sh` by hand. Running that step manually after every small JS fix is easy to forget, leaving phones on the previous bundle.

The Docker container that runs mobile PR checks has no access to the host's RSA signing key or the static upload folder. I kept it that way, registered a separate host-side systemd user runner for the mobile repo, and added a `deploy_ota` job to `.github/workflows/ci.yml` that runs only on `push` to `main` (or manual dispatch) after `check` passes.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/worklog-sync-and-auto-ota/auto-ota-pipeline-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/worklog-sync-and-auto-ota/auto-ota-pipeline-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Two-runner OTA pipeline diagram: PRs run inside an isolated CI container with no signing keys or LAN access; merges to main trigger a dedicated host deploy runner that compares native.json against the published APK runtime, publishing signed OTA manifests when they match or skipping cleanly when a new APK is needed.">
    </picture>
  </div>
  <figcaption>PR checks stay inside the keyless container; the host runner publishes signed OTA updates only after merge to main when runtimes match.</figcaption>
</figure>

The runtime guard before publishing is seven lines of shell:

```bash
RUNTIME="$(sed -n 's/.*"runtime": "\([0-9]*\)".*/\1/p' native.json)"
INSTALLED="$(sed -n 's/.*"runtime": "\([0-9]*\)".*/\1/p' "$UPLOADS/version.json" 2>/dev/null || true)"
if [ "$RUNTIME" != "$INSTALLED" ]; then
  echo "Published APK runtime is ${INSTALLED:-none}, code requires $RUNTIME. Skipping auto-OTA until a new APK is released."
  exit 0
fi
bash deploy/publish-ota.sh
```

When `native.json` matches the live APK's `version.json`, the runner exports both bundles, signs the manifests with the host RSA key, and swaps `android-<runtime>.json` and `ios-<runtime>.json` atomically. When a PR bumps the runtime for a native change, `deploy_ota` prints a note and exits 0 instead of marking `main` red. Setting `cancel-in-progress: false` on the deploy concurrency group keeps back-to-back merges from writing manifests at the same time.

I published the sync-fix bundle manually once first and verified with `curl` (`expo-platform: android`, `expo-runtime-version: 4`) that the live update endpoint served the new version. The PR adding `deploy_ota` passed `CI / check` and skipped deployment on the pull request as expected; its first automatic publish will run once that PR is merged to `main`.

## What is still manual

- Any change that adds a native plugin, permission, or SDK upgrade still needs a manual APK build and publish on the host. Auto-deploy only covers JS and asset OTA updates.
- If a phone stays parked on the Home tab without switching tabs, backgrounding, or pulling to refresh, a log submitted on another device still waits up to 45 seconds for the next poll.
