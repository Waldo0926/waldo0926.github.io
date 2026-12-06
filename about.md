---
layout: page
title: About
permalink: /about/
alt: /zh/about/
---

I'm Shuoxun Wen (温硕勋), studying Computer Science (Algorithms and Software) at Monash University.

A lot of what I build is for Monash students, but I also work on algorithms, data and Linux/network infrastructure. For the [complete public project archive](/projects/), see the separate projects page. I run my public sites myself: a VPS with Docker, nginx, automated deploys and a public [status page](https://waldo0926.github.io/uptime/). This blog is where I write down how those projects work and what went wrong along the way.

## Projects

- [Monash Hub](https://monashhub.secureview.tech): unit and degree information, a course map, a WAM calculator, Malaysia tuition fees, key dates and the official student guides, in English and Chinese. ([code](https://github.com/Waldo0926/monash-hub))
- [SecureView](https://secureview.tech): a secure file sharing platform where the browser encrypts every file. Our final year project, with work on testing, deployment and documentation. ([code](https://github.com/jsonrar/fyp-secure-file-platform))
- [Monash Study Kit](https://github.com/Waldo0926/monash-study-kit): [1.19.1 is on PyPI](https://pypi.org/project/monash-study-kit/). Connects Moodle, Ed and OnTrack/Doubtfire to 7 AI clients (including `monash connect hermes`), exports complete course packages in PDF or Markdown with isolated profiles, prints a private `monash semester` week view and `.ics` file, and supports optional mail and attendance integrations. See the [Study Kit guide](https://docs.secureview.tech/study-kit/).
- [MUMGuide Q&A Bot](https://github.com/Waldo0926/wechat-bot): answers students and parents on WeChat and Monash Hub from rules, with speculative retrieval, remote GPU reranking and a model that may only quote. The checking code is its own package, [quotegate](https://github.com/Waldo0926/quotegate).
- [Isolated Local AI Gateway](https://github.com/Waldo0926/isolated-local-ai-gateway) and [Personal Infra DR Suite](https://github.com/Waldo0926/personal-infra-dr-suite): user-level Ollama isolation, 11-model 20 GB VRAM benchmarks, a lazy-loaded `bge-m3`/reranker GPU microservice, a `nologin` reverse SSH tunnel, and pull-based 3-2-1 off-site backups with integrity verification.
- [Monash Content Pipeline](https://github.com/Waldo0926/monash-content-pipeline): normalized official-page change detection, source-grounded local LLM briefs, Gotenberg PDF handbook builds and Flux + Pillow cover generation.
- [Attendance Helper](https://github.com/Waldo0926/monash-attendance-reminder): a Chrome extension that finds attendance codes and submits only the classes you confirm. On the [Chrome Web Store](https://chromewebstore.google.com/detail/monash-attendance-helper/mnbkcmgkjmfngcifndchaidndhdfafcd).
- [Ed Web](https://github.com/Waldo0926/ed-web): reads and searches an Ed forum in the browser, with no backend.

Guides for student tools are at [docs.secureview.tech](https://docs.secureview.tech). Older coursework and experiments are in the [project archive](/projects/); their READMEs explain what was rebuilt and what is no longer deployed.

## Contact

Email [wensx0926@gmail.com](mailto:wensx0926@gmail.com) or find me on [LinkedIn](https://www.linkedin.com/in/shuoxun-wen/). For anything about Monash, WhatsApp and WeChat get an answer faster.

{% include contact.html %}
