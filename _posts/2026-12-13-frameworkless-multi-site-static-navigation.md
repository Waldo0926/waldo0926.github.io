---
layout: post
date: 2026-12-13 23:20:00 +0800
project: Web & Showcase
description: "Unifying independently built static showcase sites under one domain with a responsive trilingual nav bar, cross-site language persistence, and a ?solo=1 mode that hides cross-links for single-client shares."
ref: frameworkless-multi-site-static-navigation
lang: en
title: "Connecting Multiple Static Showcase Sites Without a Framework: Unified Nav, Cross-Site i18n, and Solo Mode"
tags: [JavaScript, HTML, CSS, Nginx, UX]
image: /assets/og/frameworkless-multi-site-static-navigation.png
---

> **Anonymization note**: Hostnames, internal addresses, directory names, product models, and scene labels in this post are anonymized; no specific organization, client, or proprietary asset is disclosed.

When showcase assets grow organically, you end up with separate static builds served on different paths of the same domain (`showcase.example.com`):

- `/hub/` for a multi-scene 3D gallery (`index.html` + `projects.json` + drop-in `switcher.js`)
- `/p/products/` for a nightly Python-generated product catalog
- `/p/interactive-demo/` for a standalone single-file HTML product simulator

Each part worked on its own, yet visitors landing on one URL could not easily jump to the other two, and switching to English or Malay on one page reset back to Chinese as soon as they clicked into another section. Worse, introducing a shared build pipeline or React shell just to add a header bar would slow down independent updates.

## 1. Root portal plus a lightweight shared top bar

Instead of introducing a bundler, I placed a plain three-card landing page at `/` and injected the same four-link pill bar (`Showcase Home`, `3D Space Hub`, `Product Centre`, `Interactive Demo`) into the header of each existing site, including inside the `head()` template of the Python catalog generator so nightly rebuilds preserve it automatically.

Inside the drop-in `switcher.js` (which powers the top-right space dropdown across every 3D scene page), adding two compact links below the hub button gives visitors a direct jump back to `/` or `/p/products/` without touching individual scene HTML files.

## 2. Cross-site trilingual synchronization

The existing sites already used slightly different `localStorage` keys (`site-lang` in the catalog generator vs. a legacy scene key in the 3D gallery). Rather than rewriting older pages to migrate storage keys, each language switcher reads `?lang=` from the URL first, falls back to either stored key, and writes both keys on change:

```js
function detectLang() {
  const qp = new URLSearchParams(location.search).get('lang');
  if (qp && I18N[qp]) return qp;
  try {
    const s = localStorage.getItem('site-lang') || localStorage.getItem('legacy_scene_lang');
    if (s && I18N[s]) return s;
  } catch {}
  return 'zh';
}
```

Whenever a user switches languages, the page also updates `document.documentElement.lang`. In `switcher.js`, a single `MutationObserver` watches `<html lang>` so the dropdown menu and its cross-site links re-render immediately in the matching language:

```js
new MutationObserver(render).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ['lang'],
});
```

## 3. Preserving `?solo=1` client isolation

There is one important constraint when sharing links externally: when sending a QR code or URL for a specific project to Client X, the customer should only see Client X's scene and never browse other clients' projects from the top bar.

Previously, `switcher.js` only hid `.space-link` when `?solo=1` was present in the URL. Tagging the new navigation bar on standalone demo pages with `data-cross-project="1"` lets the exact same 6-line guard handle everything:

```js
const SOLO = new URLSearchParams(location.search).get('solo') === '1';

if (SOLO) {
  document.querySelectorAll('.space-link, [data-cross-project]').forEach(el => {
    el.style.display = 'none';
  });
  return;
}
```

Because `switcher.js` returns early when `SOLO` is true, it does not even fetch `projects.json` or inject the dropdown DOM. Internal sales demos get unified cross-site navigation, while `?solo=1` links stay cleanly isolated for single-client presentations.
