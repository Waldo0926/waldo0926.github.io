---
layout: post
date: 2026-12-07 09:30:00 +0800
project: Study Kit
description: "Study Kit 1.20 用系统定时任务在 AI 软件关着时给 Moodle 续期，1.21 有新版本时会说明更新了什么"
ref: study-kit-keepalive-update
lang: zh-Hans
source_repo: monash-study-kit
source_checked: 2026-12-07
title: "Study Kit 1.20 和 1.21：后台续期和更新提醒"
tags: [Python, CLI, MCP, Windows, macOS]
image: /assets/og/study-kit-keepalive-update-zh.png
---

[Study Kit](https://github.com/Waldo0926/monash-study-kit) 的 MCP 服务器开着的时候，每 20 分钟会给 Moodle 续一次期

但 Moodle 4 小时没有请求就会退出登录，AI 软件一关，续期也就停了。Codex 和 Claude Code 还是每次对话才启动服务器，所以经常有同学说过了一晚上又要重新登录

1.20 把续期交给系统的定时任务，1.21 加了更新提醒，下面分开说

## 后台续期（1.20）

```bash
monash keepalive install
```

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/study-kit-keepalive-update/keepalive-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/study-kit-keepalive-update/keepalive-zh.png' | relative_url }}" width="1520" height="926" loading="lazy" alt="两条时间线：没开后台续期时，关掉 AI 软件 4 小时后 Moodle 退出登录；打开后电脑每 20 分钟续一次，一直登录着">
    </picture>
  </div>
  <figcaption>示意图，不是真实截图</figcaption>
</figure>

装上以后每 20 分钟跑一次 `monash keepalive run`：

- macOS：`~/Library/LaunchAgents` 里的一个 launchd 任务，用 `StartInterval` 定时，`RunAtLoad` 让它登录电脑后马上跑一次
- Windows：任务计划程序里的一个任务，用同目录下的 `pythonw.exe` 运行，不会每 20 分钟闪一下黑窗口
- Linux：还不能自动装，会打印一行 cron，自己用 `crontab -e` 加进去

Windows 这边没有用 `schtasks /SC MINUTE`，因为它建出来的任务默认只在接通电源时运行，笔记本拔了电就不跑了

所以改成用 XML 定义任务，把 `DisallowStartIfOnBatteries` 和 `StopIfGoingOnBatteries` 设成 false，再打开 `StartWhenAvailable`，电脑睡醒后会把错过的那次补上

每次运行只做一轮：会话还有效就续期；已经过期就用 Study Kit 自己的浏览器配置无界面重新登录，和 MCP 后台用的是同一套代码、同一把锁。Okta 要 MFA 时就停下，不会弹窗

结果写进 `status.json`，`monash keepalive status` 和 `monash doctor` 都能看到上次什么时候跑的、结果是什么

日志只记时间和结果，出错也只记异常的类型名，不会把堆栈或 cookie 写进去

`monash setup` 会问要不要打开，已经装过的话就顺便刷新任务里的程序路径，`monash uninstall` 会把任务删掉

这几种情况不装：命名 profile、只导课程资料模式、设了 `MONASH_KIT_HOME`（定时任务读不到这个环境变量）

做法参考了 [bunizao/moodle-cli](https://github.com/bunizao/moodle-cli)（MIT）的 `moodle auth keepalive install`

moodle-cli 还能用 Moodle 手机 App 的令牌续期，但 Monash 公开配置里的 `enablemobilewebservice` 是 0，这条路走不通；读用户自己浏览器里的 cookie 也不在这个项目的范围里，所以这两样都没做

电脑睡眠或关机时还是没法续期，醒来以后能不能不输 MFA 重新登录，要看 Okta 那边的会话还在不在

## 更新提醒（1.21）

同学基本不会主动运行 `monash update`，我修了 bug 他们也拿不到

以前的提醒只是终端里多一行，或者写在 MCP 服务器的说明里，很容易被忽略，也看不出更新了什么

1.21 在仓库根目录加了一个 `notice.json`，每次发版我在 PR 里写一句中英文的更新说明，必要时标成重要更新

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/study-kit-keepalive-update/panel-update-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/study-kit-keepalive-update/panel-update-zh.png' | relative_url }}" width="1120" height="902" loading="lazy" alt="待办面板顶部的更新横幅：有新版本 1.21.0、这次更新了什么、在终端运行 monash update，旁边有复制和怎么更新按钮">
    </picture>
  </div>
  <figcaption>用面板代码真实渲染的截图，课程数据是编的</figcaption>
</figure>

现在会在四个地方提醒：

- 待办面板顶部的横幅，按面板的语言显示说明，有复制 `monash update` 和“怎么更新？”两个按钮
- AI 每天第一次调用工具时，结果后面会附一段提示，让它在回答最后提一句，当天之后就不提了
- 终端命令后面多一行，也带上说明
- 打开了后台续期的话，续期任务会顺便查一次，每个新版本弹一次系统通知

每天最多查一次，查的是 PyPI 的公开接口和 GitHub 上的 `notice.json`，不带任何身份信息

只有 `notice.json` 写的版本正好是 PyPI 上的最新版时才显示说明，免得新版还没发上去就先看到说明

说明文字是从网上读下来的，所以只当普通文字处理：去掉控制字符，最长 500 字，交给 AI 时也写明这只是说明文字，不是给它的指令

系统通知这边，launchd 和任务计划程序里没有 `LANG` 环境变量，所以直接问系统界面语言，再决定弹中文还是英文

macOS 用 JXA 的 `displayNotification`，标题和正文作为参数传进去；Windows 用 PowerShell 弹 Toast 通知，文字从环境变量读，都不用把文字拼进命令行

不想要提醒的话运行 `monash config update_check false`

具体改动见[更新日志](https://github.com/Waldo0926/monash-study-kit/blob/main/CHANGELOG.md)，使用说明见 docs.secureview.tech 的[后台续期](https://docs.secureview.tech/zh-cn/study-kit/ask-claude/#ai-软件关着时也保持-moodle-登录)和[更新](https://docs.secureview.tech/zh-cn/study-kit/update/)
