# waldo0926.github.io

[![Blog](https://img.shields.io/badge/blog-blog.secureview.tech-1e5eff?style=for-the-badge)](https://blog.secureview.tech)
[![Build](https://img.shields.io/github/actions/workflow/status/Waldo0926/waldo0926.github.io/build.yml?branch=main&style=for-the-badge&label=build)](https://github.com/Waldo0926/waldo0926.github.io/actions/workflows/build.yml)
[![Jekyll](https://img.shields.io/badge/Jekyll-GitHub_Pages-cc0000?style=for-the-badge&logo=jekyll&logoColor=white)](https://jekyllrb.com)

![Home page: a short introduction, a project list, and the posts filtered by project](assets/readme/home.png)

My blog, built by GitHub Pages with Jekyll. It is served at blog.secureview.tech from my VPS: `.github/workflows/build.yml` builds the same site into the `site` branch and immediately triggers `/opt/blog/sync.sh` over a restricted SSH key, with a 10-minute cron fallback (`deploy/vps/`). waldo0926.github.io keeps working as a mirror. Layouts are in `_layouts/` and the only stylesheet is `assets/style.css`. The bilingual public project archive is at `/projects/` and `/zh/projects/`. The home page is `_includes/home.html`, shown at `/` in English and `/zh/` in Chinese; its project list is `_data/projects.yml` and the interface text for both languages is `_data/i18n.yml`. `jekyll-sitemap` writes `sitemap.xml`. Posts are in `_posts/`: one English and one Chinese file per post, sharing a `ref` so each links to the other. The English file can set `preview` to show an include from `_includes/preview/` on the home page card. Each post normally has a dedicated link-preview image in `assets/og/` (`image:` in its front matter), drawn by `node scripts/og.mjs` after adding a post; the build fails if one is missing.

我的博客，用 GitHub Pages 自带的 Jekyll 生成。线上地址 blog.secureview.tech 放在我的 VPS 上：`.github/workflows/build.yml` 把同样的网站构建到 `site` 分支后会立即通过受限 SSH 密钥触发 `/opt/blog/sync.sh` 同步，同时保留每 10 分钟一次的 cron 作为兜底（`deploy/vps/`）。waldo0926.github.io 继续能打开，当备用。布局在 `_layouts/`，样式只有 `assets/style.css`。公开项目归档在`/projects/`和`/zh/projects/`。首页是 `_includes/home.html`，英文在 `/`，中文在 `/zh/`；项目列表在 `_data/projects.yml`，两种语言的界面文字在 `_data/i18n.yml`。`jekyll-sitemap` 生成 `sitemap.xml`。文章在 `_posts/`，每篇有英文和中文两个文件，用相同的 `ref` 互相链接。英文文件可以用 `preview` 指定 `_includes/preview/` 里的预览，显示在首页的文章卡片上。每篇文章还有一张分享链接时显示的预览图，放在 `assets/og/`（front matter 里的 `image:`），加文章后跑一次 `node scripts/og.mjs` 生成；缺图的话构建会失败。

Preview locally / 本地预览：

```sh
gem install jekyll jekyll-feed jekyll-seo-tag jekyll-sitemap
jekyll serve
```

## Portfolio and search / 项目归档与搜索

- `_data/portfolio.json` lists public projects, GitHub **creation** years, status categories, technology tags and article groupings. GitHub creation year is **not** claimed as a project's original start date.
- `_data/areas.json` provides six bilingual homepage directions, five linking to filtered portfolio categories and one to writing.
- `projects/index.md` and `zh/projects/index.md` render `_includes/portfolio.html`. Filtering is performed locally by `assets/portfolio.js`, without sending keywords to a server.
- `search/index.md` and `zh/search/index.md` search the generated `search-index.json` in the browser. The index only contains **published posts**; Jekyll excludes `_drafts/` from standard builds.
- Published notes can set `source_repo` and `source_checked` in front matter to identify their code source and review date. The latter is a source-review date, **not** a live system validation or benchmark date.
- `_drafts/` contains incomplete, bilingual article outlines that require fact-checking. Their source files are public in the repository, but they aren't included as published blog pages.

## Site regression checks

PR CI compiles the normal Jekyll site, checks internal links/fragments, then runs `node scripts/check_browser.cjs http://127.0.0.1:8877` with Playwright against that static build. It checks both languages, all six direction links, combined project filters, Unicode search, URL reload/reset, empty results, desktop prose/TOC alignment and mobile overflow at 360px/390px. The built site is kept as the `blog-preview` artifact for review; none of these checks deploys.
