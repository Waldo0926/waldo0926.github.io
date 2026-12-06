---
layout: post
date: 2026-12-06 18:30:00 +0800
project: Monash Hub
description: "Adding cookie-backed SSR dark mode, trimming Google Fonts from five to two, filtering messy search logs, and enforcing CSS rules with an 87-file CI script on Monash Hub."
ref: hub-ssr-dark-mode-design-check
lang: en
source_repo: monash-hub
source_checked: 2026-12-06
title: "SSR dark mode, a CI CSS check and cleaning real search logs on Monash Hub"
tags: [Nuxt, Vue, CSS, SSR, CI]
image: /assets/og/hub-ssr-dark-mode-design-check.png
---

After [rebalancing the home page layout]({% post_url 2026-11-27-hub-home-layout-and-e2e %}), I did a broader frontend pass in [PR #321](https://github.com/Waldo0926/monash-hub/pull/321) across 44 files. Most of the visible changes were dark mode, `Cmd/Ctrl + K` search and tighter mobile spacing, but the parts worth keeping notes on are the engineering details that prevent regressions once new pages are added later.

## Dark mode via a cookie so SSR does not flash

Reading a theme from `localStorage` only works after client JS runs, so reloading a dark page flashes white first. In `frontend/composables/useTheme.ts`, I stored the preference (`auto`, `light`, or `dark`) in a one-year `mh_theme` cookie (`sameSite: 'lax'`) instead.

`frontend/app.vue` passes that value into `useHead({ htmlAttrs: { lang: htmlLang, 'data-theme': htmlTheme } })`. When a visitor explicitly picks `light` or `dark`, Nuxt emits `<html data-theme="...">` during SSR before any stylesheet finishes painting. When the preference is `auto`, the cookie is cleared (`null`), `data-theme` is omitted, and `matchMedia('(prefers-color-scheme: dark)')` tracks OS changes on the client.

## Checking 87 Vue and CSS files in CI

When I collected scattered hex colours into `frontend/assets/css/tokens.css`, I knew hardcoded colours and `transition: all` would creep back in over time. `frontend/scripts/check-design.mjs` is a small zero-dependency Node script wired into CI that walks `assets/css`, `components`, `layouts` and `pages` (87 files), extracts `<style>` blocks, and fails the build on four patterns:

- `transition: all` instead of naming the CSS properties being animated
- `text-transform: uppercase` outside text inputs (`.code-input`, `.composer-code`, `input`)
- decorative `.eyebrow` or `.kicker` pre-heading classes
- raw `#hex` colours outside `assets/css/tokens.css`, `components/GoogleSignIn.vue` (brand SVG), or `@media print` blocks (tracked by brace depth so print styles can still set plain black on white)

Running `npm run check:design` takes a fraction of a second and keeps dark-mode contrast from breaking whenever a component is edited later.

## Trimming fonts and cleaning real home searches

Two smaller fixes came straight from inspecting real traffic:

- **Fewer webfonts (`frontend/app.vue`)**: I trimmed Google Fonts from five families down to two (`IBM Plex Sans` and `Source Serif 4`), left Chinese text on system fonts, and used `tabular-nums` for aligned numbers instead of loading a third monospace family. In China read-only mode (`cnReadonly`), Google Fonts links are skipped altogether so nothing stalls waiting on `fonts.googleapis.com`.
- **Filtering popular search logs (`frontend/utils/popularTerms.ts`)**: Showing raw frequent queries under the home search box occasionally surfaced full questions (`"去maybank办银行卡需要带什么材料?"`) or typos (`"etx"`). `isCleanPopularTerm` always keeps valid unit/course codes (`CODE_RE`), drops strings containing question punctuation, counts CJK characters as width 2 and drops anything over weight 22, and removes 1 to 3 letter lowercase Latin typos unless they appear in a 25-word allowlist (`ai`, `cs`, `wam`, `gpa`, `wes`, `emgs`, `sst`, etc.).

## Small cross-page fixes that showed up on phones

A few layout bugs only stood out when testing at `390x844`:

- `SiteAssistant.vue` moved out of a bottom-right floating button into the header so it stopped covering the footer and `/marks` results on small screens.
- `LanguageSwitcher.vue` explicitly syncs the native `<select>` DOM value in `onMounted` and `watch(locale)`, hides browser duplicate carets (`appearance: none`, `::-ms-expand`, `::picker-icon`), and reloads on change so SSR header links and the selector stay in the same language.
- `useCampusPreference.ts` stores `mh_home_campus` (`malaysia` by default, or `australia`) in a cookie so switching campus carries across `/`, `/units` and `/guides`, and `CommandPalette.vue` adds global `Cmd/Ctrl + K` search without showing two search bars at the top of the home page.

All 25 frontend test files (118 tests), `check-design.mjs` (87 files, 0 issues), `check-chinese-copy.mjs`, and Playwright browser tests passed before merging [PR #321](https://github.com/Waldo0926/monash-hub/pull/321).
