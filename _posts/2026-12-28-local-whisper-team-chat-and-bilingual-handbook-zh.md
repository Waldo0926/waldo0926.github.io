---
layout: post
date: 2026-12-28 07:40:00 +0800
project: Web & Showcase
description: "记录我如何在单卡 Linux 主机上用 CPU int8 Whisper 和本地 Ollama 做出三语会议翻译助手，在 FastAPI 内部系统与 Expo 手机端补齐成员鉴权聊天和按账号隔离的客户名单（包括堵住导入查重探测），并用 Playwright 自动生成 40 页纯中文与纯英文操作指南截图。"
ref: local-whisper-team-chat-and-bilingual-handbook
lang: zh-Hans
source_checked: 2026-12-28
title: "本地 Whisper 会议翻译、团队聊天与纯英文指南截图流水线"
tags: [FastAPI, Expo, Whisper, Ollama, WebSocket, Playwright]
image: /assets/og/local-whisper-team-chat-and-bilingual-handbook-zh.png
---

> **脱敏说明**：本文已隐去实习公司名称、产品名、人员姓名、服务器地址、内部端口、真实路径与私有仓库信息，角色和示例数据均已泛化处理。

实习期间我维护一套 FastAPI 加 Vue 3 的内部管理系统和配套的 Expo React Native 手机 App。团队培训结束后，四个需求同时落了下来：做一个支持中文、英文、马来语自动检测实时翻译的会议助手，开会时能手打待办并在散会后生成 AI 纪要；加一套内置团队聊天，让工作图片和文档不用发在私人聊天软件里；把客户通讯录改成按账号隔离，打消同事担心客户被别人翻走的顾虑；把原本中英混排的培训指南拆成独立的纯中文版和纯英文版，截图也要换成对应语言。

这些功能都不能引入额外的付费云 API，而且服务器只有一张 20 GB 显存的显卡，平时还要跑本地 Ollama（`qwen3.5:9b`）和视频渲染。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/local-whisper-team-chat-and-bilingual-handbook/local-ai-meeting-pipeline-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/local-whisper-team-chat-and-bilingual-handbook/local-ai-meeting-pipeline-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="本地会议助手流水线图：浏览器 5 秒分段与手机端 6 秒原生录音经回环 CPU int8 Whisper 转写，再送入 GPU Ollama 做三语翻译并与手打笔记合并生成纪要；下方列出 PyAV 报错、静态 ffmpeg 权限和缺少 CUDA 库三个部署问题。">
    </picture>
  </div>
  <figcaption>网页与手机端音频先走 CPU int8 转写，再交回 GPU 跑翻译与纪要，避免两个模型抢 20 GB 显存。</figcaption>
</figure>

## 1. 把 Whisper 放到 CPU int8，显存留给 Ollama

一开始我也想把 `faster-whisper-medium` 塞进显卡里和 Ollama 一起跑，结果十分钟内连续撞了三个问题：

1. PyAV 19.1.0 和 `faster-whisper==1.2.1` 不兼容。发一段 1 秒测试 WAV 过去直接报 `open() got an unexpected keyword argument 'metadata_errors'`。我没有去回退旧版 PyAV，直接绕开它，改用子进程调 `ffmpeg` 把上传音频解成 16 kHz 单声道 float32 numpy 数组再喂给模型。
2. 借用宿主机别处的静态 `ffmpeg` 遇到 `Permission denied`，另一个目录里的二进制没有执行权限。最后直接在语音服务的独立虚拟环境里装了 `imageio-ffmpeg`，不再依赖宿主机环境。
3. 虚拟环境里缺 CUDA 12 的 `libcublas.so.12`，而且就算补齐动态库，多常驻一个语音模型也会和 Ollama 及视频任务争抢 20 GB 显存。改成 `WHISPER_DEVICE=cpu` 加 `WHISPER_COMPUTE_TYPE=int8`，配合 Silero VAD 静音过滤和 5 分钟空闲自动卸载线程后，显存占用变成 0，每 5 到 6 秒分段识别速度够用，不开会时内存也会自己释放。

语音微服务只监听本机回环地址，不对外暴露端口。网页端用 `MediaRecorder` 每 5 秒把分段发到 `POST /api/v1/meetings/{id}/chunk`，同时在内存里保留整场录音，点停止后再归档。手机端装了官方 `expo-audio`（把 `native.json` 从运行时 1 升到 2 并加上 `RECORD_AUDIO` 权限），支持 6 秒滚动实时三语翻译和整场无间断录制两种模式，开会中途可以切到笔记区随时写带时间戳的待办。散会点生成 AI 纪要时，后端会把转写稿和手打笔记一起交给本地 Ollama 整理，自己记下来的重点不会漏掉。

## 2. 守住聊天附件与客户通讯录两条权限边界

聊天和客户管理一上线，只要漏掉一个间接接口，隔离就会失效。

内部系统原本就有一份 `PRIVATE_UPLOADS` 清单，清单里的目录直接访问 `/uploads/<folder>/` 一律返回 404。把 `chat`（以及 `feedback`、`meetings`）加进去后，聊天里的图片、视频和 PDF 全部走 `GET /api/v1/chat/files/{stored_name}` 下载，后端逐条核验调用者是不是系统管理员、上传者本人，或者包含该附件且未撤回消息的群成员。实时消息靠 FastAPI 进程内 WebSocket 连接池分发，握手时检查 JWT 和 `token_version`，手机端保留 15 秒断线降级轮询，切 Wi-Fi 或 4G 时不丢消息。

客户通讯录这边，业务同事不愿把联系人录进系统，主要担心别的同事翻看或导出。我给 `Customer` 表补上 `owner_user_id`，在启动迁移里按「创建审计日志优先，其次最早报价单与跟进记录」回填历史归属，再由 `can_view_all_customers` 统一判断全量可见权限：只有终审人、部门主管、财务、仓管（发货需要）和系统管理员能看全部客户，其余账号只能看自己名下的记录。

这里有一个很容易漏掉的侧信道：批量导入查重。如果只过滤了 `GET /api/v1/customers`，同事 B 把某个机构名或手机号贴进导入解析框，接口只要返回「与现有记录重复」，就等于间接告诉 B 这个客户已经在同事 A 名下了。把 `_annotate_duplicates` 和 `/import/commit` 的查重范围一起限制在当前账号可见列表内，同时过滤客户概览、详情、编辑、跟进、漏斗和全局搜索，才算真正堵住。

写迁移时，仓库里一条老单测 `test_alter_specs_have_no_duplicate_tables` 还顺手救了我一次。我往 `main.py` 的 `ALTER_SPECS` 字典末尾追加了一个 `"customers"` 键，没注意到上面已经有一个同名的 `"customers"`，Python 字典会静默覆盖前者。这条基于 AST 的测试在 CI 里立刻报红，把 `owner_user_id` 并回原来的键之后，216 项后端测试全部通过。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/local-whisper-team-chat-and-bilingual-handbook/privacy-chat-and-handbook-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/local-whisper-team-chat-and-bilingual-handbook/privacy-chat-and-handbook-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="上方对比聊天附件鉴权与客户名单隔离在列表、搜索、批量导入查重上的权限矩阵；下方展示用一次性测试库、Playwright 拦截 JSON 汉转英和 Expo Web 导出自动生成 40 页双语指南截图的三步流水线。">
    </picture>
  </div>
  <figcaption>上：聊天附件与客户名单在列表、搜索和导入查重上的权限边界；下：不碰生产数据的 40 页双语截图流水线。</figcaption>
</figure>

## 3. 把中英混排指南拆成纯中文与纯英文独立版

最早为了开会投屏省事，团队指南站每一页都把中英文叠在一起，截图清一色是中文界面。拿来当日常手册以后，只看英文的同事对照中文按钮非常吃力。

把静态页（`index.html`、`app.js`、`styles.css`、`slides.js`）改成顶栏切换语言、支持 `?lang=zh` 和 `?lang=en` 直链并记在 `localStorage` 里很快，真正花精力的是把 40 页对应的纯英文截图拍干净：

第一是不碰生产库。我把最新代码打进服务器的临时目录，用一次性 SQLite 库在本地临时端口拉起隔离实例，灌入虚构机构、会议字幕、聊天和单据，经 SSH 隧道用 Playwright 拍完 19 张英文页面图和 6 张更新后的中文图，拍完直接停进程删目录。

第二是处理英文界面里混进中文示范数据的问题。学校原型演示站切到英文后，按钮和标题全变英文了，但库里的班级名和虚构学生名原本存的是中文。一开始我在页面渲染完去改 DOM 文本，经常撞上 Vue 响应式重绘，还会漏掉长词。后来改在 Playwright 里用 `page.route('**/api/**', ...)` 拦截接口 JSON，在数据进前端前把中文示范字段直接映射成英文，截出来的图才彻底干净。

第三是手机端截图不拉模拟器。用 `npx expo export --platform web` 导出静态包，拿一段 30 行 Node 代理脚本挂上现有的 `e2e/fixtures.json` 模拟数据，在手机视口下点底部导航栏切换页面，15 秒就把全部英文 App 截图拍齐了。

## 4. 还没测完或还没做的事

- 手机端接入 `expo-audio` 后运行时从 1 升到了 2，需要重新打 APK 安装包，目前只通过了类型检查、lint 和 48 项单元测试，还没在真手机上实测长时间录音和 6 秒实时翻译。
- CPU int8 跑 Whisper 在单场会议 1 秒测试音频上返回正常，但多间会议室同时开实时翻译时的 CPU 排队延迟还没有压测。
- 双语指南目前靠手工触发脚本重拍，以后再加新模块时需要记得一起更新灌库脚本里的虚构数据。
