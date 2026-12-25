---
layout: post
date: 2026-12-26 00:40:00 +0800
project: Monash Hub
description: "I moved all 24 pages of the MUMGuide WeChat Mini Program to Skyline without adding a UI library, keeping the whole bundle at 1.295 MB. Along the way I hit six concrete bugs: shadow-root box overflow, diagonal border chords on progress rings, zero-width flex components, WebView tab-bar CSS variable loss, card height jitter, and a real-device Android bug where tree-shaking turned custom-tab-bar into an empty slot."
ref: skyline-redesign-24-miniprogram-pages
lang: en
source_checked: 2026-12-26
preview: skyline-redesign-24-miniprogram-pages
title: "Moving a 24-Page WeChat Mini Program to Skyline: Layout Redesign and Six Real Bugs"
tags: [WeChat Mini Program, Skyline, TypeScript, CSS, UI]
image: /assets/og/skyline-redesign-24-miniprogram-pages.png
---

When I first built the WeChat Mini Program for Monash Hub (MUMGuide), I cared about getting the data working: key dates, 2025 to 2027 handbook search, local course planning, WAM and GPA calculation, tuition lookup, and official guides. Twenty-four pages later, every screen still looked like a generic grey form stacked with hairline borders. It worked, but reading a long policy page or scanning a semester plan on a phone felt cramped.

This week I redesigned all 24 pages on WeChat's Skyline renderer with `glass-easel`, added a floating frosted-glass tab bar and `open-container` card transitions, and kept WebView fallback intact. I did not pull in Vant, TDesign, or any third-party UI kit. The entire `miniprogram/` directory sits at **1.295 MB** (under WeChat's 2 MB main package cap, so no subpackages were needed), every API response and local storage key (`mamo_course_plan_v1`, `mamo_marks_entries_v1`) stayed unchanged, and all 44 unit tests across 14 files continued to pass.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/skyline-redesign-24-miniprogram-pages/showcase-light-dark-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/skyline-redesign-24-miniprogram-pages/showcase-light-dark-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Four screenshots of MUMGuide Mini Program v2: Home, Course Plan, and WAM/GPA in Skyline light mode, plus the lower Home view on a real Android phone showing the floating frosted-glass tab bar">
    </picture>
  </div>
  <figcaption>Left to right: Home, Course Plan, and WAM/GPA in Skyline light mode; rightmost is a real Android phone capture showing the floating frosted-glass tab bar after PR #26.</figcaption>
</figure>

## 1. Visual hierarchy before adding animations

Most of the redesign came from cutting noise rather than adding decoration.

- **Five soft pastel tones, reserved for summary cards.** Lime marks key dates and completion, sky marks course planning and degrees, peach marks WAM and cost totals, pink marks guides and articles, and butter marks tuition tools and course headers. Long reading surfaces (official policy details, unit overviews, and the parent handbook) stay plain white in light mode and dark slate in dark mode so body text remains easy to read.
- **One shell and 13 lightweight components.** Instead of copying navigation bars, empty states, and modals across 24 pages, I built a single `page-shell` (custom status-bar and capsule-aligned header, `<scroll-view type="list">`, and an overlay slot for sheets and fixed action bars) plus 12 focused components (`hero-card`, `stat-card`, `list-row`, `chip-row`, `segment`, `rolling-number`, `progress-ring`, `bar-chart`, `check-item`, `empty-state`, `error-state`, and `bottom-sheet`).
- **Keep old user data untouched.** Existing students already have plans saved under `mamo_course_plan_v1` and grades under `mamo_marks_entries_v1`. I added two separate optional keys (`mamo_plan_degree_v1` for the chosen degree and `mamo_plan_credits_v1` for server-verified credit totals) so the Home page only draws a degree progress ring when a real degree target and verified credit count exist. Before a check completes, it shows the unit count instead of guessing `units * 6`.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/skyline-redesign-24-miniprogram-pages/skyline-architecture-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/skyline-redesign-24-miniprogram-pages/skyline-architecture-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Layered architecture of the 24-page Mini Program (app tokens, 13 custom components, 24 pages, unchanged local storage) alongside four Skyline rendering fixes">
    </picture>
  </div>
  <figcaption>Left: the four layers holding all 24 pages in 1.295 MB. Right: the four Skyline rendering fixes found during visual testing.</figcaption>
</figure>

## 2. Five Skyline layout bugs caught in DevTools

Switching pages to `"renderer": "skyline"` with `"defaultDisplayBlock": true` and `"defaultContentBox": true` surfaced differences that never show up in WebView.

### 1. Shadow roots ignore global tag selectors
In `app.wxss`, writing `view, text { box-sizing: border-box; }` works on WebView pages, yet under `glass-easel` those tag rules do not apply cleanly inside custom component shadow roots. Every full-width card with horizontal padding overflowed the right edge of the viewport on the first Skyline run. Putting explicit `box-sizing: border-box` on each padded class fixed it everywhere.

### 2. Rounded partial borders draw straight chords in Skyline
My first `progress-ring` used the classic CSS trick of a circular element with two transparent borders and two colored borders rotated by percentage. WebView renders smooth arcs; Skyline mitered the color boundary into a diagonal straight line cutting across the ring. Rewriting the ring with two solid rotating half-wedges clipped inside circular halves, topped by a solid inner mask circle matching the card background, rendered crisp arcs in both Skyline and WebView.

### 3. Flex children collapse and unbounded `scroll-view` flattens sheets
Two more component bugs showed up as soon as real data loaded:

- Placing `<bar-chart>` directly inside a flex container collapsed it to zero width in Skyline until its stylesheet declared `:host { display: block; width: 100%; }`.
- Inside `bottom-sheet`, wrapping short options in a `<scroll-view>` with `max-height` caused Skyline to collapse the scroll region to zero, leaving only the sheet title bar at the bottom of the screen. Defaulting to a normal `<view>` and switching to an explicit `height: 56vh` `<scroll-view>` only when `scrollable` is true fixed both short sheets and searchable degree pickers.

### 4. `custom-tab-bar` does not inherit `page` CSS variables in WebView
When I flipped DevTools back to WebView mode to verify the fallback path, the floating glass tab bar turned completely transparent. In WebView, `custom-tab-bar` lives outside the `page` element, so CSS custom properties declared on `page` never reach it. Defining self-contained light and dark variables directly on `.ctb-shell` made the bar match in both engines.

### 5. Card height jump and double-tap duplicate routes
On Home, the top key-date card shifted vertically between loading, offline, and loaded states. Setting a matching `min-height` held the card at `255.2px` across loaded and offline states. Separately, tapping an `open-container` card twice quickly pushed two copies of the same page onto the stack, so I added a short route lock in `utils/nav.ts` and a home fallback in `safeNavigateBack` when a page is opened directly from a shared link.

## 3. The sixth bug only happened on a real Android phone

Everything looked clean across all 24 pages in the simulator, so I merged the redesign and scanned the preview code on an Android phone (OnePlus, WeChat `8.0.76`, base library `3.18.3`, dark mode).

The dark palette and cards rendered cleanly, yet the bottom tab bar was completely gone. Scrolling up and down showed nothing at the bottom.

My first guess was Skyline positioning: the official Skyline docs require `custom-tab-bar` to use `position: absolute` with `pointer-events: auto` instead of `position: fixed`, and `this.getTabBar()` uses an async callback under Skyline. I shipped that fix in PR #24, scanned again, and the tab bar was still missing.

Opening Remote Debugging (`真机调试`) and expanding `<custom-tab-bar/index>` in the WXML tree gave the answer in two seconds:

```html
<custom-tab-bar/index>
  #shadow-root
    <slot></slot>
</custom-tab-bar/index>
```

There was no `.ctb-shell`, no `.ctb-dock`, and no icons inside the shadow root at all. Under `glass-easel`, an unregistered or missing component falls back to a bare `<slot></slot>`.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/skyline-redesign-24-miniprogram-pages/tabbar-real-device-bug-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/skyline-redesign-24-miniprogram-pages/tabbar-real-device-bug-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Side-by-side comparison of why custom-tab-bar rendered in the simulator yet became an empty slot on Android, and the three configuration fixes that restored it">
    </picture>
  </div>
  <figcaption>Left: why the simulator hid the bug until upload/remote debug. Right: the packaging and framework fix in PR #25.</figcaption>
</figure>

Two configuration issues had stacked together:

1. **`ignoreUploadUnusedFiles: true` in `project.config.json`.** Because `custom-tab-bar/index` is mounted implicitly by WeChat rather than listed in any page's `usingComponents`, the uploader's static dependency pass treated it as unused and stripped it out of the preview bundle. The local simulator reads files directly from disk and never runs that filter, so the bug was invisible until the code left my laptop.
2. **Missing app-level `"componentFramework": "glass-easel"` in `app.json`.** I had added `"componentFramework": "glass-easel"` to all 24 page configs, but left it out of `app.json`, leaving the globally mounted `custom-tab-bar` outside the `glass-easel` declaration.

Setting `"ignoreUploadUnusedFiles": false` and `"ignoreDevUnusedFiles": false` in `project.config.json`, adding `"componentFramework": "glass-easel"` at the top level of `app.json`, and keeping renderer-aware positioning (`absolute` on Skyline, `fixed` on WebView) fixed it on the next scan. The floating frosted-glass tab bar appeared immediately on the OnePlus in dark mode.

## 4. What I still check manually

DevTools automation covered all 24 pages in Skyline light mode and verified local storage compatibility, but two checks still need manual passes before every release: toggling dark mode on real hardware (DevTools CLI cannot flip the simulator's dark toggle) and testing small-screen wrapping on real iOS and Android devices. In fact, looking at the real Android screenshot immediately showed that a leftover "try searching" chip block at the very bottom of Home felt disconnected from the top search bar, so I removed it in PR #26 since the search page already shows those same terms right at the top.
