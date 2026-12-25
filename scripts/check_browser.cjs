// Checks the built site in a real browser.
//   node scripts/check_browser.cjs http://127.0.0.1:8877
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const baseURL = process.argv[2] || 'http://127.0.0.1:8877';
const ROUTES = ['notes', 'projects', 'search', 'about'];
const PROJECTS = ['monash-hub', 'qa-bot', 'secureview', 'study-kit'];
const POSTS = ['/2026/12/07/bot-quote-rag-73-to-83', '/2026/12/13/frameworkless-multi-site-static-navigation', '/2026/11/03/study-kit-course-materials'];

const fits = page => page.evaluate(() => {
  const row = document.querySelector('.header-row');
  return document.documentElement.scrollWidth <= innerWidth + 1 && row.scrollWidth <= row.clientWidth + 1;
});
const param = (page, name) => new URL(page.url()).searchParams.get(name);

async function checkLanguage(browser, prefix) {
  const zh = Boolean(prefix);
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.route(/cloudflareinsights/, route => route.abort());
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL).origin });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const open = async path => {
    const res = await page.goto(`${baseURL}${path}`);
    assert.equal(res.status(), 200, path);
    await page.evaluate(() => document.fonts.ready);
  };
  const postPath = path => `${path}${zh ? '-zh' : ''}/`;

  // Home: menu, one line headline and introduction, projects and links.
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    await open(`${prefix}/`);
    for (const selector of ['.hero h1', '.hero .lede']) {
      const lines = await page.locator(selector).evaluate(e => Math.round(e.offsetHeight / parseFloat(getComputedStyle(e).lineHeight)));
      assert.equal(lines, 1, `${selector} should be one line at ${width} ${prefix}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  const nav = await page.locator('header .nav a').evaluateAll(xs => xs.map(x => x.getAttribute('href')));
  assert.deepEqual(nav, ROUTES.map(r => `${prefix}/${r}/`), `menu ${prefix}`);
  const cards = await page.locator('.project-card').evaluateAll(xs => xs.map(x => x.getAttribute('href')));
  assert.deepEqual(cards, PROJECTS.map(p => `${prefix}/projects/${p}/`), `home projects ${prefix}`);
  assert.equal(await page.locator('.post-row').count(), 5);

  // Same page width and the right menu item everywhere.
  for (const width of [1440, 1920, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    let expected;
    for (const route of ROUTES) {
      await open(`${prefix}/${route}/`);
      assert.equal(await page.locator('header .nav a[aria-current="page"]').getAttribute('href'), `${prefix}/${route}/`);
      const box = await page.locator('.page').boundingBox();
      if (expected) assert(Math.abs(box.width - expected.width) < 1 && Math.abs(box.x - expected.x) < 1, `page width ${route} ${width}`);
      expected = box;
      assert(await fits(page), `overflow ${width} ${prefix}/${route}/`);
    }
  }

  // Project pages: every number has a source.
  await page.setViewportSize({ width: 1440, height: 1000 });
  for (const project of PROJECTS) {
    await open(`${prefix}/projects/${project}/`);
    assert.equal(await page.locator('.facts strong').count(), 3, project);
    for (const href of await page.locator('.facts a').evaluateAll(xs => xs.map(x => x.getAttribute('href')))) {
      assert(/^https:\/\/|^\/2026\//.test(href), `${project} fact without a source: ${href}`);
    }
    assert(await page.locator('.post-row').count() > 0, `${project} has no posts`);
  }
  await open(`${prefix}/projects/secureview/`);
  assert.equal(await page.locator('.actions a').first().getAttribute('href'), 'https://secureview.tech');

  // Repository list and its area filter.
  await open(`${prefix}/projects/?keep=1`);
  const repos = page.locator('.repo-row:visible');
  const allRepos = await repos.count();
  const areas = await page.locator('#portfolio-filter button').evaluateAll(xs => xs.map(x => x.dataset.category).filter(Boolean));
  assert.equal(areas.length, 5);
  let sum = 0;
  for (const area of areas) {
    await page.locator(`#portfolio-filter [data-category="${area}"]`).click();
    assert.equal(param(page, 'category'), area);
    assert(await repos.count() > 0, `empty area ${area}`);
    sum += await repos.count();
  }
  assert.equal(sum, allRepos, 'areas must add up to all repositories');
  await page.reload();
  assert(await repos.count() < allRepos, 'area filter lost on reload');
  await page.locator('#portfolio-filter [data-category=""]').click();
  assert.equal(await repos.count(), allRepos);
  assert.equal(param(page, 'category'), null);
  assert.equal(param(page, 'keep'), '1');
  await open(`${prefix}/projects/?category=homelab`);
  assert(await repos.count() < allRepos, 'old category name should still work');

  // Keyword and the other four filters, kept in the URL and cleared together.
  await open(`${prefix}/projects/?keep=1`);
  await page.locator('#portfolio-tools summary').click();
  for (const [name, value] of [['tech', 'Python'], ['status', 'historical'], ['year', '2026'], ['ownership', 'team']]) {
    await page.locator(`#portfolio-tools [name="${name}"]`).selectOption(value);
    assert.equal(param(page, name), value);
    assert(await repos.count() > 0, `nothing for ${name}`);
    if (name !== 'year') assert(await repos.count() < allRepos, `${name} filters nothing`);
    await page.locator('#portfolio-reset').click();
    assert.equal(await repos.count(), allRepos);
    assert.equal(param(page, name), null);
    assert.equal(param(page, 'keep'), '1');
  }
  await page.locator('#portfolio-tools [name="q"]').fill('ｏｌｌａｍａ');
  assert(await repos.count() > 0 && await repos.count() < 5);
  await page.locator('#portfolio-tools [name="q"]').fill('no-such-thing-987654');
  assert(await page.locator('#portfolio-empty').isVisible());
  await open(`${prefix}/projects/?status=historical&year=2026`);
  assert(await page.locator('#portfolio-tools details').evaluate(x => x.open), 'filters from a link should be visible');
  assert(await repos.count() < allRepos);

  // Writing: every post is there, with and without a filter.
  await open(`${prefix}/notes/`);
  const allPosts = await page.locator('.post-row').count();
  assert.equal(await page.locator('.notes-recent .post-row').count(), 12);
  assert.equal(await page.locator('#notes-filter button').first().locator('small').textContent(), String(allPosts));
  for (const button of await page.locator('#notes-filter button').all()) {
    await button.click();
    assert.equal(await page.locator('.post-row').count(), Number(await button.locator('small').textContent()));
  }
  await page.locator('#notes-filter [data-project="Q&A bot"]').click();
  await page.reload();
  assert.equal(param(page, 'project'), 'Q&A bot');
  assert.equal(await page.locator('#notes-filter [aria-pressed="true"]').getAttribute('data-project'), 'Q&A bot');
  const topics = await page.locator('.post-row').evaluateAll(xs => [...new Set(xs.map(x => x.dataset.project))]);
  assert.deepEqual(topics, ['Q&A bot']);
  await page.locator('#notes-filter button').first().click();
  assert.equal(await page.locator('.post-row').count(), allPosts, 'posts lost after filtering');

  // Search: full width letters, URL, no results, topics.
  await open(`${prefix}/search/`);
  assert(await page.locator('#search-recent').isVisible());
  await page.locator('#blog-search-input').fill('ｐｏｓｔｇｒｅｓｑｌ');
  await page.locator('#search-posts .post-row').first().waitFor();
  assert(await page.locator('#search-repos .repo-row:visible').count() > 0);
  assert(!(await page.locator('#search-recent').isVisible()));
  await page.reload();
  await page.locator('#search-posts .post-row').first().waitFor();
  await page.locator('#blog-search-input').fill('no-such-thing-987654');
  assert(await page.locator('#search-none').isVisible());
  await page.locator('#search-topics [data-q="MCP"]').click();
  assert.equal(param(page, 'q'), 'MCP');
  await page.locator('#search-posts .post-row').first().waitFor();
  assert(await page.locator('#search-posts mark').count() > 0);

  // Contact cards line up and copy.
  await open(`${prefix}/about/#contact`);
  const left = await page.locator('.contact').evaluateAll(xs => xs.map(x => Math.round(x.querySelector('.contact-name').getBoundingClientRect().left - x.getBoundingClientRect().left)));
  assert.equal(left.length, 4);
  assert.equal(new Set(left).size, 1, `contact text not aligned: ${left}`);
  await page.locator('.copy').first().click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'wensx0926@gmail.com');

  // Posts: contents, widths, code copy, progress.
  for (const path of POSTS.slice(0, 2).map(postPath)) {
    await open(path);
    const post = await page.evaluate(() => {
      const prose = document.querySelector('article.prose');
      const width = prose.getBoundingClientRect().width;
      return {
        headings: [...prose.querySelectorAll('h2[id]')].map(h => h.textContent.trim()),
        contents: [...document.querySelectorAll('.toc ol a')].map(a => a.textContent.trim()),
        wideTables: [...document.querySelectorAll('.table-wrap')].filter(t => t.scrollWidth > t.clientWidth + 1).length,
        uneven: [...document.querySelectorAll('article.prose > p, article.prose > h2, .post-related, .post-nav')].filter(e => Math.abs(e.getBoundingClientRect().width - width) > 2).length,
        gap: document.querySelector('.toc').getBoundingClientRect().left - prose.getBoundingClientRect().right,
      };
    });
    assert.deepEqual(post.contents, post.headings, `contents ${path}`);
    assert.equal(post.wideTables, 0, `table wider than the text ${path}`);
    assert.equal(post.uneven, 0, `text width ${path}`);
    assert(post.gap >= 24, `contents too close ${path}`);
    assert.equal(await page.locator('header .nav a[aria-current]').getAttribute('href'), `${prefix}/notes/`);
    await page.evaluate(() => scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
    await page.waitForFunction(() => document.querySelector('.progress').style.transform === 'scaleX(1)');
  }

  await open(postPath('/2026/12/13/frameworkless-multi-site-static-navigation'));
  const code = page.locator('.prose div.highlighter-rouge').first();
  await code.locator('.code-copy').click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(copied, (await code.locator('pre').textContent()).replace(/\n$/, ''), 'code copy');

  // Phones, tablets and dark mode.
  for (const width of [768, 390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ colorScheme: width === 390 ? 'dark' : 'light' });
    const paths = ['/', '/projects/', '/projects/qa-bot/', '/notes/', '/about/', '/search/?q=RAG'].map(p => prefix + p);
    for (const path of [...paths, ...POSTS.map(postPath)]) {
      await open(path);
      assert.equal(await page.locator('header .nav a:visible').count(), 4, `menu ${width} ${path}`);
      assert(await page.locator('.brand span').isVisible(), `name hidden ${width} ${path}`);
      assert(await fits(page), `overflow ${width} ${path}`);
    }
  }
  assert.deepEqual(errors, []);
  await context.close();

  // Without JavaScript the lists are complete and no dead controls show.
  const plain = await browser.newContext({ javaScriptEnabled: false });
  const still = await plain.newPage();
  await still.goto(`${baseURL}${prefix}/notes/`);
  assert.equal(await still.locator('.post-row').count(), allPosts);
  assert(!(await still.locator('#notes-filter').isVisible()));
  await still.goto(`${baseURL}${prefix}/projects/`);
  assert.equal(await still.locator('.repo-row:visible').count(), allRepos);
  await plain.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) });
  try {
    await Promise.all(['', '/zh'].map(prefix => checkLanguage(browser, prefix)));
    console.log('Passed: home, projects, filters, search, contact, posts, phone widths, dark mode and no JavaScript, in both languages');
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
