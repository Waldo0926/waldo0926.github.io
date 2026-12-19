const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const baseURL = process.argv[2] || 'http://127.0.0.1:8877';
(async () => {
  const browser = await chromium.launch({headless:true, ...(process.env.PLAYWRIGHT_CHANNEL ? {channel:process.env.PLAYWRIGHT_CHANNEL} : {})});
  try {
  const page = await browser.newPage();
  const errors=[];
  page.on('pageerror', e=>errors.push(String(e)));
  for(const prefix of ['', '/zh']) {
    await page.goto(`${baseURL}${prefix}/`);
    assert.equal(await page.locator('a.project').filter({hasText:'SecureView'}).getAttribute('href'),'https://secureview.tech');
    const navLinks = await page.locator('header .nav a').evaluateAll(xs => xs.map(x => x.getAttribute('href')));
    assert.deepEqual(navLinks, [`${prefix}/notes/`, `${prefix}/projects/`, `${prefix}/search/`, `${prefix}/about/`], `unexpected nav links ${prefix}`);
    for (const width of [1440, 1920, 390]) {
      await page.setViewportSize({width,height:1000});
      let expected;
      for (const route of ['about','projects','search','notes']) {
        const res=await page.goto(`${baseURL}${prefix}/${route}/`);
        assert.equal(res.status(),200,route);
        const activeNav = await page.locator('header .nav a[aria-current="page"]').getAttribute('href');
        assert.equal(activeNav, `${prefix}/${route}/`, `active nav mismatch ${prefix}/${route}/`);
        const box=await page.locator('.page-card').boundingBox();
        assert(box,route);
        if(expected) { assert(Math.abs(box.width-expected.width)<1,`width ${route}`); assert(Math.abs(box.x-expected.x)<1,`alignment ${route}`); }
        expected=box;
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`overflow ${route}`);
      }
    }
    await page.setViewportSize({width:980,height:1000});
    await page.goto(`${baseURL}${prefix}/`);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `overflow 980 ${prefix}`);
    assert(!(await page.locator('.masthead-link--projects').isVisible()), `projects anchor should stay hidden at 980px ${prefix}`);
    const mainBox980 = await page.locator('.front-main').boundingBox();
    const railBox980 = await page.locator('.front-rail').boundingBox();
    assert(mainBox980 && railBox980 && railBox980.x > mainBox980.x && Math.abs(railBox980.y - mainBox980.y) < 40, `front-rail should sit beside front-main at 980px ${prefix}`);

    await page.setViewportSize({width:1440,height:1000});
    await page.goto(`${baseURL}${prefix}/`);
    const gridBox1440 = await page.locator('.front-grid').boundingBox();
    const railBox1440 = await page.locator('.front-rail').boundingBox();
    assert(gridBox1440 && Math.abs(gridBox1440.width - 1280) <= 2, `front-grid width at 1440px ${prefix}: ${gridBox1440?.width}`);
    assert(railBox1440 && Math.abs(railBox1440.width - 360) <= 2, `front-rail width at 1440px ${prefix}: ${railBox1440?.width}`);
    const topicCards = await page.locator('.topic-card').evaluateAll(xs => xs.map(x => ({
      href: x.getAttribute('href'),
      countText: x.querySelector('.topic-count')?.textContent || '',
    })));
    assert.equal(topicCards.length, 6);
    for (const card of topicCards) {
      const res = await page.request.get(new URL(card.href, baseURL).href);
      assert.equal(res.status(), 200, card.href);
    }
    const areaCounts = topicCards
      .filter(c => c.href.includes('?category='))
      .map(c => ({ href: c.href, count: Number.parseInt(c.countText, 10) }));
    assert.equal(areaCounts.length, 5);
    await page.goto(`${baseURL}${prefix}/projects/?keep=1#portfolio`);
    assert.equal(await page.locator('.portfolio-name a').filter({hasText:'SecureView'}).getAttribute('href'),'https://secureview.tech');
    assert(await page.locator('#portfolio-category').isVisible());
    assert(await page.locator('#portfolio-tech').isVisible());
    assert(await page.locator('#portfolio-status').isVisible());
    assert(await page.locator('#portfolio-more-toggle').isVisible());
    assert(!(await page.locator('#portfolio-year').isVisible()), 'year filter should start collapsed on desktop');
    assert(!(await page.locator('#portfolio-ownership').isVisible()), 'ownership filter should start collapsed on desktop');
    const firstCardTop = await page.evaluate(() => {
      const card = document.querySelector('.portfolio-card');
      return card ? card.getBoundingClientRect().top + window.scrollY : null;
    });
    assert(firstCardTop !== null && firstCardTop < 560, `first project card should appear above the fold, got top=${firstCardTop}`);
    await page.locator('#portfolio-more-toggle').click();
    assert(await page.locator('#portfolio-year').isVisible());
    assert(await page.locator('#portfolio-ownership').isVisible());
    const values={q:'ｓｔｕｄｙ',category:'monash',tech:'Python',year:'2026',status:'current',ownership:'individual'};
    const ids={q:'search',category:'category',tech:'tech',year:'year',status:'status',ownership:'ownership'};
    for(const [key,value] of Object.entries(values)) {
      const input=page.locator(`#portfolio-${ids[key]}`);
      if(key==='q')await input.fill(value);else await input.selectOption(value);
    }
    await page.reload();
    assert(await page.locator('#portfolio-year').isVisible(), 'year filter should auto-expand when active in URL');
    assert(await page.locator('#portfolio-ownership').isVisible(), 'ownership filter should auto-expand when active in URL');
    assert((await page.locator('#portfolio-more-toggle').textContent()).includes('(2)'));
    for(const [key,value] of Object.entries(values))assert.equal(await page.locator(`#portfolio-${ids[key]}`).inputValue(),value);
    const visible=page.locator('.portfolio-card:visible');
    assert(await visible.count()>0);
    for(const card of await visible.all()) {
      const tech=JSON.parse(await card.getAttribute('data-tech'));assert(tech.includes('Python'));
    }
    const filteredCount = await visible.count();
    await page.locator('#portfolio-reset').click();
    assert.equal(new URL(page.url()).searchParams.get('keep'),'1');
    assert.equal(new URL(page.url()).searchParams.get('q'),null);
    assert.equal(await page.locator('.portfolio-card:visible').count(), await page.locator('.portfolio-card').count());
    assert(await page.locator('.portfolio-card:visible').count() > filteredCount);
    const totalProjects = await page.locator('.portfolio-card').count();
    assert.equal(areaCounts.reduce((s, x) => s + x.count, 0), totalProjects, 'area card counts must sum to total portfolio projects');
    for (const { href, count } of areaCounts) {
      assert(count > 0, `empty area card ${href}`);
      const cat = new URL(href, baseURL).searchParams.get('category');
      await page.locator('#portfolio-category').selectOption(cat);
      assert.equal(await page.locator('.portfolio-card:visible').count(), count, `category count mismatch for ${cat}`);
    }
    await page.locator('#portfolio-reset').click();
    await page.locator('#portfolio-search').fill('no-such-project-987654');
    assert(await page.locator('#portfolio-empty').isVisible());
    await page.goto(`${baseURL}${prefix}/notes/`);
    assert(await page.locator('a[href*="study-kit-course-materials"]').count()>0);
    for (const postPath of [
      `/2026/12/07/bot-quote-rag-73-to-83${prefix ? '-zh' : ''}/`,
      `/2026/12/13/frameworkless-multi-site-static-navigation${prefix ? '-zh' : ''}/`,
    ]) {
      const postRes = await page.goto(`${baseURL}${postPath}`);
      assert.equal(postRes.status(), 200, postPath);
      const layoutCheck = await page.evaluate(() => {
        const prose = document.querySelector('article.prose');
        const toc = document.querySelector('aside.toc');
        const related = document.querySelector('.post-related');
        const more = document.querySelector('.more');
        const pr = prose.getBoundingClientRect();
        const tr = toc ? toc.getBoundingClientRect() : null;
        return {
          headings: [...document.querySelectorAll('article.prose h2[id]')].map(h => h.textContent.trim()),
          toc: [...document.querySelectorAll('aside.toc ol li a')].map(a => a.textContent.trim()),
          overflowingTables: [...document.querySelectorAll('.table-wrap')]
            .map((w, i) => ({ i, scrollWidth: w.scrollWidth, clientWidth: w.clientWidth }))
            .filter(x => x.scrollWidth > x.clientWidth + 1),
          proseWidth: pr.width,
          tocGap: tr ? tr.left - pr.right : null,
          badParagraphs: [...document.querySelectorAll('article.prose > p')]
            .map((p, i) => ({ i, w: p.getBoundingClientRect().width }))
            .filter(x => Math.abs(x.w - pr.width) > 2),
          badHeadings: [...document.querySelectorAll('article.prose > h2')]
            .map((h, i) => ({ i, w: h.getBoundingClientRect().width }))
            .filter(x => Math.abs(x.w - pr.width) > 2),
          relatedWidth: related ? related.getBoundingClientRect().width : null,
          moreWidth: more ? more.getBoundingClientRect().width : null,
        };
      });
      assert.deepEqual(layoutCheck.toc, layoutCheck.headings, `toc mismatch ${postPath}`);
      assert.equal(layoutCheck.overflowingTables.length, 0, `desktop table overflow ${postPath}: ${JSON.stringify(layoutCheck.overflowingTables)}`);
      assert.deepEqual(layoutCheck.badParagraphs, [], `paragraph width mismatch ${postPath}: ${JSON.stringify(layoutCheck.badParagraphs)}`);
      assert.deepEqual(layoutCheck.badHeadings, [], `heading width mismatch ${postPath}: ${JSON.stringify(layoutCheck.badHeadings)}`);
      if (layoutCheck.relatedWidth !== null) {
        assert(Math.abs(layoutCheck.relatedWidth - layoutCheck.proseWidth) <= 2, `related width mismatch ${postPath}: ${layoutCheck.relatedWidth} vs ${layoutCheck.proseWidth}`);
      }
      if (layoutCheck.moreWidth !== null) {
        assert(Math.abs(layoutCheck.moreWidth - layoutCheck.proseWidth) <= 2, `more width mismatch ${postPath}: ${layoutCheck.moreWidth} vs ${layoutCheck.proseWidth}`);
      }
      if (layoutCheck.tocGap !== null) {
        assert(layoutCheck.tocGap >= 24 && layoutCheck.tocGap <= 56, `unexpected TOC gap ${postPath}: ${layoutCheck.tocGap}`);
      }
    }
    const widePost = `/2026/12/07/bot-quote-rag-73-to-83${prefix ? '-zh' : ''}/`;
    for (const vw of [390, 360]) {
      await page.setViewportSize({ width: vw, height: 844 });
      for (const path of ['/', '/projects/', '/notes/', '/2026/11/03/study-kit-course-materials' + (prefix ? '-zh' : '') + '/', widePost]) {
        const response = await page.goto(`${baseURL}${prefix && !path.startsWith('/2026') ? prefix : ''}${path}`);
        assert.equal(response.status(), 200);
        if (path === '/') {
          assert.equal(await page.locator('header .nav a:visible').count(), 4, `all 4 nav links must stay visible on mobile ${vw} ${prefix}`);
        }
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `overflow ${vw} ${prefix}${path}`);
        assert(await page.evaluate(() => {
          const hdr = document.querySelector('.header-row');
          return !hdr || hdr.scrollWidth <= hdr.clientWidth + 1;
        }), `header overflow ${vw} ${prefix}${path}`);
      }
    }
    await page.setViewportSize({width:1440,height:1000});
  }
  assert.deepEqual(errors,[]);
  console.log('Passed: bilingual six-direction links, technology/combined filters, NFKC search, URL persistence/reload/reset, article archive, desktop prose/TOC alignment, consistent bilingual page widths at 360/390/1440/1920, live SecureView links, mobile overflow and browser errors');
  } finally {
    await browser.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1});
