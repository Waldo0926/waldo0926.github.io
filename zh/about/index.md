---
layout: page
title: 关于
lang: zh-Hans
permalink: /zh/about/
alt: /about/
---

<div class="about-intro">
  <div class="about-bio">
    <p>我是温硕勋（Shuoxun Wen），在 Monash University Malaysia 读计算机科学（Algorithms and Software 方向）。我做的项目大多来自同学和日常工程里的实际需求，上线后会自己长期维护。</p>
    <p>近期的工程重心在三条线：全栈 Web 与跨区域数据同步（FastAPI、Nuxt / Next.js、PostgreSQL / SQLite）；只摘原文核验的 RAG 与本地 GPU 推理评测（Ollama、bge-m3 重排、1,208 题离线基准）；以及 Linux / Docker 自托管运维、反向 SSH 隧道、自动化巡检与 3-2-1 异地灾备。</p>
    <p>公开的网站跑在自己的 VPS 上，配了自动部署和<a href="https://waldo0926.github.io/uptime/" target="_blank" rel="noopener external">运行状态监控</a>。这个博客只记录真实项目里的架构取舍、线上排障和实测数据，中英双语同步更新。</p>
  </div>
  <dl class="about-meta">
    <div class="about-meta-row">
      <dt>就读</dt>
      <dd>Monash University Malaysia · 计算机科学（Algorithms and Software）</dd>
    </div>
    <div class="about-meta-row">
      <dt>近期</dt>
      <dd>马来西亚软件工程实习中 · 2027 S1 赴国立台湾大学交换</dd>
    </div>
    <div class="about-meta-row">
      <dt>常用技术</dt>
      <dd>Python、TypeScript、FastAPI、Nuxt / Next.js、PostgreSQL / SQLite、Docker、Linux</dd>
    </div>
    <div class="about-meta-row">
      <dt>文档与归档</dt>
      <dd><a href="/zh/projects/">完整项目归档</a> · <a href="https://docs.secureview.tech/zh-cn/" target="_blank" rel="noopener external">工具使用文档</a> · <a href="https://waldo0926.github.io/uptime/" target="_blank" rel="noopener external">运行状态监控</a></dd>
    </div>
    <div class="about-meta-row">
      <dt>其他链接</dt>
      <dd><a href="https://github.com/Waldo0926" target="_blank" rel="noopener external">GitHub</a> · <a href="https://www.linkedin.com/in/shuoxun-wen/" target="_blank" rel="noopener external">LinkedIn</a> · <a href="mailto:wensx0926@gmail.com">邮箱</a></dd>
    </div>
  </dl>
</div>

<section class="about-section">
  <div class="about-section-head">
    <h2>项目</h2>
    <a class="about-section-more" href="/zh/projects/">查看完整项目归档 →</a>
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
        <span class="about-project-links"><a href="https://pypi.org/project/monash-study-kit/" target="_blank" rel="noopener external">PyPI 1.23</a><a href="https://docs.secureview.tech/zh-cn/study-kit/" target="_blank" rel="noopener external">指南</a></span>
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
        <span class="about-project-links"><a href="https://docs.secureview.tech/zh-cn/ed-web/" target="_blank" rel="noopener external">指南</a></span>
      </div>
      <p>在浏览器里抓取、概括和搜索 Ed 论坛，没有后端，并支持一键打包下载整门课资料。</p>
    </li>
  </ul>

  <p class="about-footnote">学生工具的安装和使用说明在 <a href="https://docs.secureview.tech/zh-cn/" target="_blank" rel="noopener external">docs.secureview.tech</a>；更多算法、数据、网络和旧课程项目见 <a href="/zh/projects/">完整项目归档</a>。</p>
</section>

<section class="about-section">
  <div class="about-section-head">
    <h2>联系我</h2>
  </div>
  <p class="about-contact-lead">邮箱 <a href="mailto:wensx0926@gmail.com">wensx0926@gmail.com</a>，或者 <a href="https://www.linkedin.com/in/shuoxun-wen/" target="_blank" rel="noopener external">LinkedIn</a>，问 Monash 的事情用微信或者 WhatsApp 更快。</p>
  {% include contact.html %}
</section>
