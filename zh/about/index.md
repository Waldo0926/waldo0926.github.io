---
layout: page
title: 关于
lang: zh-Hans
permalink: /zh/about/
alt: /about/
---

<div class="about-intro">
  <div class="about-bio">
    <p>我是温硕勋（Shuoxun Wen），在 Monash University Malaysia 读计算机科学（Algorithms and Software 方向）。我做的项目大多来自同学和日常工程里的实际需求，上线后自己长期维护。</p>
    <p>最近我主要在琢磨一件事：AI 的回答什么时候能信。我做的微信问答机器人只能摘抄官方页面的原句，每句发出前都由代码逐字核对。用 1,177 道题测它的时候我发现，测试本身也要检查：不同的裁判模型结论不一样，自动生成的题有些本身就有问题，在一批题上调出来的提升，换一批新题不一定还在。同时也在做人工审核把关下的问答知识库自动更新与答案过期检测。我想做的方向是有依据的问答、该拒答时拒答，以及 LLM 裁判和评测标签到底有多可靠。欢迎研究合作和 RA 机会。</p>
    <p>另一条线是工程：全栈 Web 服务（FastAPI、Nuxt / Next.js、PostgreSQL / SQLite），以及我自己维护的 Linux 服务器，有自动部署、公开的<a href="https://waldo0926.github.io/uptime/" target="_blank" rel="noopener external">运行状态监控</a>和异地备份。这个博客记录这些项目背后的取舍、线上排障和实测数据，中英双语同步更新。</p>
    <div class="actions">
      <a class="btn" href="https://github.com/Waldo0926">{% include icon-github.html %}GitHub</a>
      <a class="btn" href="https://www.linkedin.com/in/shuoxun-wen/">LinkedIn</a>
      <a class="btn" href="/zh/projects/">看项目</a>
    </div>
  </div>
  <dl class="about-meta">
    <div class="about-meta-row">
      <dt>就读</dt>
      <dd>Monash University Malaysia<br>计算机科学（Algorithms and Software）</dd>
    </div>
    <div class="about-meta-row">
      <dt>研究兴趣</dt>
      <dd>有依据的问答 · LLM 评测可靠性 · 拒答</dd>
    </div>
    <div class="about-meta-row">
      <dt>近期</dt>
      <dd>马来西亚软件工程实习中<br>2027 S1 赴国立台湾大学交换</dd>
    </div>
    <div class="about-meta-row">
      <dt>常用技术</dt>
      <dd>Python、TypeScript、FastAPI、Nuxt / Next.js、PostgreSQL / SQLite、Docker、Linux</dd>
    </div>
    <div class="about-meta-row">
      <dt>文档与归档</dt>
      <dd><a href="/zh/projects/">完整项目归档</a> · <a href="https://docs.sxwen.com/zh-cn/" target="_blank" rel="noopener external">工具使用文档</a> · <a href="https://waldo0926.github.io/uptime/" target="_blank" rel="noopener external">运行状态监控</a></dd>
    </div>
    <div class="about-meta-row">
      <dt>其他链接</dt>
      <dd><a href="https://github.com/Waldo0926" target="_blank" rel="noopener external">GitHub</a> · <a href="https://www.linkedin.com/in/shuoxun-wen/" target="_blank" rel="noopener external">LinkedIn</a> · <a href="mailto:wensx0926@gmail.com">邮箱</a></dd>
    </div>
  </dl>
</div>

<section id="contact">
  <div class="section-head">
    <h2>联系我</h2>
  </div>
  <p class="about-contact-lead">邮箱 <a href="mailto:wensx0926@gmail.com">wensx0926@gmail.com</a>，或者 <a href="https://www.linkedin.com/in/shuoxun-wen/" target="_blank" rel="noopener external">LinkedIn</a>，问 Monash 的事情用微信或者 WhatsApp 更快。</p>
  {% include contact.html %}
</section>

<section>
  <div class="section-head">
    <h2>项目</h2>
    <a href="/zh/projects/">查看完整项目归档</a>
  </div>

  <ul class="about-projects">
    <li>
      <div class="about-project-head">
        <a class="about-project-name" href="https://monashhub.secureview.tech" target="_blank" rel="noopener external">Monash Hub</a>
        <span class="about-project-links"><a href="https://github.com/Waldo0926/monash-hub" target="_blank" rel="noopener external">代码</a></span>
      </div>
      <p>课程和专业信息、选课规划、WAM 计算器、马来西亚学费、重要日期和官方学生指南，中英双语。</p>
    </li>
    <li>
      <div class="about-project-head">
        <a class="about-project-name" href="https://secureview.tech" target="_blank" rel="noopener external">SecureView</a>
        <span class="about-project-links"><a href="https://github.com/jsonrar/fyp-secure-file-platform" target="_blank" rel="noopener external">代码</a></span>
      </div>
      <p>文件在浏览器里加密的文件分享平台，我们的毕业设计，我参与测试、部署与文档工作。</p>
    </li>
    <li>
      <div class="about-project-head">
        <a class="about-project-name" href="https://github.com/Waldo0926/monash-study-kit" target="_blank" rel="noopener external">Monash Study Kit</a>
        <span class="about-project-links"><a href="https://pypi.org/project/monash-study-kit/" target="_blank" rel="noopener external">PyPI 1.23</a><a href="https://docs.sxwen.com/zh-cn/study-kit/" target="_blank" rel="noopener external">指南</a></span>
      </div>
      <p>把 Moodle、Ed 和 OnTrack/Doubtfire 接入 7 款 AI 客户端（含 <code>monash connect hermes</code>），支持整课资料导出 PDF / Markdown、后台登录续期，以及可选的邮箱与考勤功能。</p>
    </li>
    <li>
      <div class="about-project-head">
        <a class="about-project-name" href="https://github.com/Waldo0926/wechat-bot" target="_blank" rel="noopener external">马莫百科问答机器人</a>
        <span class="about-project-links"><a href="https://github.com/Waldo0926/quotegate" target="_blank" rel="noopener external">quotegate</a></span>
      </div>
      <p>在微信、公众号和 Monash Hub 网页上回答同学和家长的问题，含投机检索、远程 GPU 重排和只摘原文核验。</p>
    </li>
    <li>
      <div class="about-project-head">
        <a class="about-project-name" href="https://github.com/Waldo0926/isolated-local-ai-gateway" target="_blank" rel="noopener external">独立本地大模型网关与灾备套件</a>
        <span class="about-project-links"><a href="https://github.com/Waldo0926/personal-infra-dr-suite" target="_blank" rel="noopener external">灾备套件</a></span>
      </div>
      <p>用户级隔离 Ollama、20 GB 显存 11 模型实测、空闲自动释放的 <code>bge-m3</code>/重排 GPU 微服务、无 Shell 反向 SSH 隧道，以及拉取式 3-2-1 异地备份。</p>
    </li>
    <li>
      <div class="about-project-head">
        <a class="about-project-name" href="https://github.com/Waldo0926/monash-content-pipeline" target="_blank" rel="noopener external">Monash 内容流水线</a>
      </div>
      <p>官方页面归一化变更检测、带出处的本地大模型摘要、Gotenberg PDF 新生手册构建和 Flux + Pillow 封面生成。</p>
    </li>
    <li>
      <div class="about-project-head">
        <a class="about-project-name" href="https://github.com/Waldo0926/monash-attendance-reminder" target="_blank" rel="noopener external">签到助手</a>
        <span class="about-project-links"><a href="https://chromewebstore.google.com/detail/monash-attendance-helper/mnbkcmgkjmfngcifndchaidndhdfafcd?hl=zh-CN" target="_blank" rel="noopener external">Chrome 商店</a></span>
      </div>
      <p>Chrome 扩展，从 Gmail、Ed 和 Moodle 找签到码，只提交你本人确认上过的课。</p>
    </li>
    <li>
      <div class="about-project-head">
        <a class="about-project-name" href="https://github.com/Waldo0926/ed-web" target="_blank" rel="noopener external">Ed Web</a>
        <span class="about-project-links"><a href="https://docs.sxwen.com/zh-cn/ed-web/" target="_blank" rel="noopener external">指南</a></span>
      </div>
      <p>在浏览器里抓取、概括和搜索 Ed 论坛，没有后端，并支持一键打包下载整门课资料。</p>
    </li>
  </ul>

  <p class="about-footnote">学生工具的安装和使用说明在 <a href="https://docs.sxwen.com/zh-cn/" target="_blank" rel="noopener external">docs.sxwen.com</a>；更多算法、数据、网络和旧课程项目见 <a href="/zh/projects/">完整项目归档</a>。</p>
</section>
