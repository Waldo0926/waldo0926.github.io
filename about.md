---
layout: page
title: About
permalink: /about/
alt: /zh/about/
---

<div class="about-intro">
  <div class="about-bio">
    <p>I'm Shuoxun Wen (温硕勋), a Computer Science undergraduate (Algorithms and Software) at Monash University Malaysia. Most of what I build starts from real problems around student life and stays online as tools I maintain myself.</p>
    <p>Most of my recent work is about whether AI answers can be trusted. My WeChat Q&amp;A bot may only quote official pages, and code checks every quote before it is sent. While testing it on 1,177 questions I found that the test itself needs checking: different judge models disagree, some generated questions are wrong, and a gain on one set of questions does not always carry over to new ones. I also work on human-reviewed knowledge base updates and staleness checks for live Q&amp;A agents. I want to work on grounded question answering, knowing when to refuse, and how reliable LLM judges and benchmark labels are. I am open to research collaboration and RA work.</p>
    <p>Alongside that I build full stack web services (FastAPI, Nuxt, Next.js, PostgreSQL, SQLite) and run my own Linux servers with automated deploys, a public <a href="https://waldo0926.github.io/uptime/" target="_blank" rel="noopener external">status page</a> and off site backups. This blog records the decisions, production bugs and measured results behind them, in English and Chinese.</p>
    <div class="actions">
      <a class="btn" href="https://github.com/Waldo0926">{% include icon-github.html %}GitHub</a>
      <a class="btn" href="https://www.linkedin.com/in/shuoxun-wen/">LinkedIn</a>
      <a class="btn" href="/projects/">See projects</a>
    </div>
  </div>
  <dl class="about-meta">
    <div class="about-meta-row">
      <dt>Study</dt>
      <dd>BCompSci (Algorithms and Software), Monash University Malaysia</dd>
    </div>
    <div class="about-meta-row">
      <dt>Research interests</dt>
      <dd>Grounded QA · LLM evaluation · Abstention</dd>
    </div>
    <div class="about-meta-row">
      <dt>Current</dt>
      <dd>Software engineering intern in Malaysia<br>S1 2027 exchange at National Taiwan University</dd>
    </div>
    <div class="about-meta-row">
      <dt>Stack</dt>
      <dd>Python, TypeScript, FastAPI, Nuxt / Next.js, PostgreSQL / SQLite, Docker, Linux</dd>
    </div>
    <div class="about-meta-row">
      <dt>Docs and archive</dt>
      <dd><a href="/projects/">Complete project archive</a> · <a href="https://docs.sxwen.com" target="_blank" rel="noopener external">Tool guides</a> · <a href="https://waldo0926.github.io/uptime/" target="_blank" rel="noopener external">Status</a></dd>
    </div>
    <div class="about-meta-row">
      <dt>Elsewhere</dt>
      <dd><a href="https://github.com/Waldo0926" target="_blank" rel="noopener external">GitHub</a> · <a href="https://www.linkedin.com/in/shuoxun-wen/" target="_blank" rel="noopener external">LinkedIn</a> · <a href="mailto:wensx0926@gmail.com">Email</a></dd>
    </div>
  </dl>
</div>

<section id="contact">
  <div class="section-head">
    <h2>Contact</h2>
  </div>
  <p class="about-contact-lead">Email <a href="mailto:wensx0926@gmail.com">wensx0926@gmail.com</a> or find me on <a href="https://www.linkedin.com/in/shuoxun-wen/" target="_blank" rel="noopener external">LinkedIn</a>. For anything about Monash, WhatsApp and WeChat get an answer faster.</p>
  {% include contact.html %}
</section>

<section>
  <div class="section-head">
    <h2>Projects</h2>
    <a href="/projects/">Full project archive</a>
  </div>

  <ul class="about-projects">
    <li>
      <div class="about-project-head">
        <a class="about-project-name" href="https://monashhub.secureview.tech" target="_blank" rel="noopener external">Monash Hub</a>
        <span class="about-project-links"><a href="https://github.com/Waldo0926/monash-hub" target="_blank" rel="noopener external">Code</a></span>
      </div>
      <p>Unit and degree information, a course map, a WAM calculator, Malaysia tuition fees, key dates and official student guides in English and Chinese.</p>
    </li>
    <li>
      <div class="about-project-head">
        <a class="about-project-name" href="https://secureview.tech" target="_blank" rel="noopener external">SecureView</a>
        <span class="about-project-links"><a href="https://github.com/jsonrar/fyp-secure-file-platform" target="_blank" rel="noopener external">Code</a></span>
      </div>
      <p>A secure file sharing platform where the browser encrypts every file. Our final year project, with work on testing, deployment and documentation.</p>
    </li>
    <li>
      <div class="about-project-head">
        <a class="about-project-name" href="https://github.com/Waldo0926/monash-study-kit" target="_blank" rel="noopener external">Monash Study Kit</a>
        <span class="about-project-links"><a href="https://pypi.org/project/monash-study-kit/" target="_blank" rel="noopener external">PyPI 1.23</a><a href="https://docs.sxwen.com/study-kit/" target="_blank" rel="noopener external">Guide</a></span>
      </div>
      <p>Connects Moodle, Ed and OnTrack/Doubtfire to 7 AI clients (including <code>monash connect hermes</code>), exports complete course packages in PDF or Markdown, keeps Moodle sessions alive in the background, and supports optional mail and attendance integrations.</p>
    </li>
    <li>
      <div class="about-project-head">
        <a class="about-project-name" href="https://github.com/Waldo0926/wechat-bot" target="_blank" rel="noopener external">MUMGuide Q&amp;A Bot</a>
        <span class="about-project-links"><a href="https://github.com/Waldo0926/quotegate" target="_blank" rel="noopener external">quotegate</a></span>
      </div>
      <p>Answers students and parents on WeChat and Monash Hub from rules, with speculative retrieval, remote GPU reranking and a model that may only quote verbatim.</p>
    </li>
    <li>
      <div class="about-project-head">
        <a class="about-project-name" href="https://github.com/Waldo0926/isolated-local-ai-gateway" target="_blank" rel="noopener external">Isolated Local AI Gateway &amp; DR Suite</a>
        <span class="about-project-links"><a href="https://github.com/Waldo0926/personal-infra-dr-suite" target="_blank" rel="noopener external">DR Suite</a></span>
      </div>
      <p>User-level Ollama isolation, 11-model 20 GB VRAM benchmarks, a lazy-loaded <code>bge-m3</code>/reranker GPU microservice, a <code>nologin</code> reverse SSH tunnel, and pull-based 3-2-1 off-site backups.</p>
    </li>
    <li>
      <div class="about-project-head">
        <a class="about-project-name" href="https://github.com/Waldo0926/monash-content-pipeline" target="_blank" rel="noopener external">Monash Content Pipeline</a>
      </div>
      <p>Normalized official-page change detection, source-grounded local LLM briefs, Gotenberg PDF handbook builds and Flux + Pillow cover generation.</p>
    </li>
    <li>
      <div class="about-project-head">
        <a class="about-project-name" href="https://github.com/Waldo0926/monash-attendance-reminder" target="_blank" rel="noopener external">Attendance Helper</a>
        <span class="about-project-links"><a href="https://chromewebstore.google.com/detail/monash-attendance-helper/mnbkcmgkjmfngcifndchaidndhdfafcd" target="_blank" rel="noopener external">Chrome Web Store</a></span>
      </div>
      <p>A Chrome extension that finds attendance codes across Gmail, Ed and Moodle and submits only the classes you confirm.</p>
    </li>
    <li>
      <div class="about-project-head">
        <a class="about-project-name" href="https://github.com/Waldo0926/ed-web" target="_blank" rel="noopener external">Ed Web</a>
        <span class="about-project-links"><a href="https://docs.sxwen.com/ed-web/" target="_blank" rel="noopener external">Guide</a></span>
      </div>
      <p>Reads, summarizes and searches an Ed forum right in the browser with no backend, plus one-click course material zip export.</p>
    </li>
  </ul>

  <p class="about-footnote">Guides for student tools live at <a href="https://docs.sxwen.com" target="_blank" rel="noopener external">docs.sxwen.com</a>. Older coursework and experiments are in the <a href="/projects/">project archive</a>; their READMEs explain what was rebuilt and what is no longer deployed.</p>
</section>
