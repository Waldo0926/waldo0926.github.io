---
layout: page
title: 关于
lang: zh-Hans
permalink: /zh/about/
alt: /about/
---

我是温硕勋（Shuoxun Wen），在 Monash University 读计算机科学（Algorithms and Software 方向）

除了给 Monash 同学做工具，我还写过算法、机器学习和网络程序，也经常折腾 Linux 服务器

公开的网站跑在自己的 VPS 上，有 Docker、自动部署和[运行状态监控](https://waldo0926.github.io/uptime/)

这里写开发过程，也写遇到问题以后怎么解决

## 项目

- [Monash Hub](https://monashhub.secureview.tech)：课程和专业信息、选课规划、WAM 计算器、马来西亚学费、重要日期和官方学生指南，中英双语，（[代码](https://github.com/Waldo0926/monash-hub)）
- [SecureView](https://secureview.tech)：文件在浏览器里加密的文件分享平台，我们的毕业设计，我参与测试、部署与文档工作，（[代码](https://github.com/jsonrar/fyp-secure-file-platform)）
- [Monash Study Kit](https://github.com/Waldo0926/monash-study-kit)：1.19.1 已发布到 [PyPI](https://pypi.org/project/monash-study-kit/)，把 Moodle、Ed 和 OnTrack/Doubtfire 接入 7 款 AI 客户端（含 `monash connect hermes`），支持整课资料导出 PDF / Markdown、多账号隔离和 `monash semester` 周视图与 `.ics` 导出，另外提供可选的邮箱与考勤功能，详见 [Study Kit 指南](https://docs.secureview.tech/zh-cn/study-kit/)
- [马莫百科问答机器人](https://github.com/Waldo0926/wechat-bot)：在微信、公众号和 Monash Hub 网页上回答同学和家长的问题，含投机检索、远程 GPU 重排和只摘原文核验，核对摘句的代码单独做成了一个包 [quotegate](https://github.com/Waldo0926/quotegate)
- [独立本地大模型网关](https://github.com/Waldo0926/isolated-local-ai-gateway) 与 [个人跨机房灾备套件](https://github.com/Waldo0926/personal-infra-dr-suite)：用户级隔离 Ollama、20 GB 显存 11 模型实测、空闲自动释放的 `bge-m3`/重排 GPU 微服务、无 Shell 反向 SSH 隧道，以及拉取式 3-2-1 异地备份与完整性校验
- [Monash 内容流水线](https://github.com/Waldo0926/monash-content-pipeline)：官方页面归一化变更检测、带出处的本地大模型摘要、Gotenberg PDF 新生手册构建和 Flux + Pillow 封面生成
- [签到助手](https://github.com/Waldo0926/monash-attendance-reminder)：Chrome 扩展，帮你找签到码，只提交你确认上过的课，已上架 [Chrome 应用商店](https://chromewebstore.google.com/detail/monash-attendance-helper/mnbkcmgkjmfngcifndchaidndhdfafcd?hl=zh-CN)
- [Ed Web](https://github.com/Waldo0926/ed-web)：在浏览器里抓取和搜索 Ed 论坛，没有后端

学生工具的安装和使用说明在[Docs](https://docs.secureview.tech/zh-cn/)；更多算法、数据、网络和旧课程项目见[完整项目归档](/zh/projects/)

## 联系我

邮箱 [wensx0926@gmail.com](mailto:wensx0926@gmail.com)，或者 [LinkedIn](https://www.linkedin.com/in/shuoxun-wen/)，问 Monash 的事情用微信或者 WhatsApp 更快

{% include contact.html %}
