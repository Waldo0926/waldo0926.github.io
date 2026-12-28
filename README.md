# waldo0926.github.io

[![Blog](https://img.shields.io/badge/blog-sxwen.com-1e5eff?style=for-the-badge)](https://sxwen.com)
[![Build](https://img.shields.io/github/actions/workflow/status/Waldo0926/waldo0926.github.io/build.yml?branch=main&style=for-the-badge&label=build)](https://github.com/Waldo0926/waldo0926.github.io/actions/workflows/build.yml)
[![Jekyll](https://img.shields.io/badge/Jekyll-GitHub_Pages-cc0000?style=for-the-badge&logo=jekyll&logoColor=white)](https://jekyllrb.com)

![Home page: a short introduction, a project list, and the posts filtered by project](assets/readme/home.png)

My blog, built by GitHub Pages with Jekyll. It is served at sxwen.com by Cloudflare Pages directly from the `site` branch built by `.github/workflows/build.yml`. blog.secureview.tech redirects to sxwen.com, and waldo0926.github.io keeps working as a mirror. Layouts are in `_layouts/` and the only stylesheet is `assets/style.css`, with dark mode following the system. The home page is `_includes/home.html`, shown at `/` in English and `/zh/` in Chinese. The four main projects are in `_data/projects.yml` and each has its own page under `/projects/`; the short list at the bottom of the home page is `_data/more.yml`. The interface text for both languages is `_data/i18n.yml`. `jekyll-sitemap` writes `sitemap.xml`. Posts are in `_posts/`: one English and one Chinese file per post, sharing a `ref` so each links to the other. Lists show a small cover from `assets/thumbs/`, cut from the first picture in the post by `python3 scripts/thumbs.py`. Each post normally has a dedicated link-preview image in `assets/og/` (`image:` in its front matter), drawn by `node scripts/og.mjs` after adding a post; the build fails if one is missing.

我的博客，用 GitHub Pages 自带的 Jekyll 生成。线上地址 sxwen.com 由 Cloudflare Pages 直接托管 `.github/workflows/build.yml` 构建出的 `site` 分支产物，原地址 blog.secureview.tech 做 301 跳转，waldo0926.github.io 继续能打开，当备用。布局在 `_layouts/`，样式只有 `assets/style.css`，深色模式跟随系统。首页是 `_includes/home.html`，英文在 `/`，中文在 `/zh/`。四个主要项目写在 `_data/projects.yml`，每个项目在 `/projects/` 下面有自己的页面；首页最下面的短列表在 `_data/more.yml`。两种语言的界面文字在 `_data/i18n.yml`。`jekyll-sitemap` 生成 `sitemap.xml`。文章在 `_posts/`，每篇有英文和中文两个文件，用相同的 `ref` 互相链接。列表里的小封面在 `assets/thumbs/`，由 `python3 scripts/thumbs.py` 从文章的第一张图裁出来。每篇文章还有一张分享链接时显示的预览图，放在 `assets/og/`（front matter 里的 `image:`），加文章后跑一次 `node scripts/og.mjs` 生成；缺图的话构建会失败。

Preview locally / 本地预览：

```sh
gem install jekyll jekyll-feed jekyll-seo-tag jekyll-sitemap
jekyll serve
```

## Portfolio and search / 项目归档与搜索

- `_data/portfolio.json` lists public projects, GitHub **creation** years, status categories, technology tags and article groupings. GitHub creation year is **not** claimed as a project's original start date.
- `_data/areas.json` names the areas used to group and filter the repositories.
- `projects/index.md` and `zh/projects/index.md` render `_includes/portfolio.html`. `assets/portfolio.js` filters by keyword, area, technology, status, year and contribution, and keeps the choice in the URL, e.g. `?category=infra`.
- `/notes/` shows the newest 12 posts and puts the rest under their month. `assets/notes.js` filters by project, and `?project=SecureView` opens one of them.
- `search/index.md` and `zh/search/index.md` search the generated `search-index.json` in the browser, plus the repositories in `_data/portfolio.json`. The index only contains **published posts**.
- Published notes can set `source_repo` and `source_checked` in front matter to identify their code source and review date. The latter is a source-review date, **not** a live system validation or benchmark date.

公开项目和分类写在 `_data/portfolio.json` 和 `_data/areas.json` 里。`/projects/` 和 `/zh/projects/` 由 `assets/portfolio.js` 按关键词、领域、技术栈、状态、年份和贡献方式筛选，筛选项会写进 URL。`/notes/` 默认列出最新 12 篇，其余按月份收起来；`/search/` 直接在浏览器里搜已发布文章生成的 `search-index.json` 和项目列表。文章 front matter 里可以写 `source_repo` 和 `source_checked`，记下对应的代码仓库和核对日期。

## Project screenshots / 项目截图

Replace the file and keep its name and size; no code changes are needed. Use the live site, never a mockup, and check that no real name, student ID, email or key is visible.

直接换文件，文件名和尺寸不变，代码不用改。只用已经上线的网站截图，不用样稿，截图里不能有真实姓名、学号、邮箱和密钥。

| File | Shows | Size | Replace when |
| --- | --- | --- | --- |
| `assets/covers/hub.webp` | Monash Hub home page, Chinese | 1366 x 900 | the redesigned Monash Hub is live |
| `assets/covers/hub-en.webp` | Monash Hub home page, English | 1366 x 900 | the redesigned Monash Hub is live |
| `assets/covers/kit.webp`, `kit-en.webp` | Study Kit answer with sample data | 1400 x 794 | the answer format changes |
| `assets/readme/home.png` | this site's home page | 1440 x 900 at 2x | the Monash Hub cover changes |

Pictures inside posts stay as they are. They show how things looked when the post was written.

文章里的配图不换，那是写文章时的样子。

## Site regression checks / 站点回归检查

PR CI compiles the normal Jekyll site, checks internal links/fragments, then runs `node scripts/check_browser.cjs http://127.0.0.1:8877` with Playwright against that static build. It checks both languages in light and dark mode: the home page headline and introduction staying on one line at desktop widths, project pages, the project, area and search filters with their URLs, copy buttons, reading progress and contents on posts, contact cards lining up, and page overflow from 360px to 1920px. The built site is kept as the `blog-preview` artifact for review; none of these checks deploys.

PR CI 会先按正常流程编译 Jekyll 站点、检查站内链接和锚点，再用 Playwright 对这份静态页面跑 `node scripts/check_browser.cjs http://127.0.0.1:8877`。中英文的浅色和深色模式都会查：桌面端首页标题和简介有没有换行、项目页、筛选和搜索 URL、代码复制按钮、文章阅读进度和目录、联系方式卡片对齐，以及 360px 到 1920px 宽度下有没有溢出。编译好的页面会作为 `blog-preview` artifact 留下来方便看，检查本身不会部署站点。
