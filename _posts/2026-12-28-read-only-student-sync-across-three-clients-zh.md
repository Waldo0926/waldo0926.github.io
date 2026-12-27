---
layout: post
date: 2026-12-28 06:40:00 +0800
project: Monash Hub
description: "记录我如何在不保存学校密码、不经过自建服务器的前提下，把 Allocate+ 课表、Moodle 作业、WES 成绩、考勤和 OnTrack 同步到浏览器扩展、Study Kit MCP 面板和安卓 App 三个端，以及跨年双 Allocate+ 网站和单点登录续期上的真实踩坑。"
ref: read-only-student-sync-across-three-clients
lang: zh-Hans
source_checked: 2026-12-28
title: "不存密码把课表和成绩搬进三个端：扩展、MCP 面板与跨年 Allocate+"
tags: [Chrome Extension, MCP, Python, React Native, Privacy]
image: /assets/og/read-only-student-sync-across-three-clients-zh.png
---

Monash University 的个人学习信息散在好几个系统里：每周课表在 Allocate+，作业和测验在 Moodle，正式成绩单和 WAM、GPA 在 WES，马来西亚校区还有独立的考勤页，部分 IT 课另外用 OnTrack。每学期我都得来回切四五个标签页，而且 WES 只给澳洲制 GPA，想看 CGPA 还得自己拿成绩单去算。

12 月 26 日到 27 日，我把这一套只读同步做进了三个地方：Monash Hub 网站的 `/school`（配一个 Chrome 浏览器扩展，#379、#380、#382、#387、#388）、`monash-study-kit` 的命令行与 MCP 面板（1.24.0 到 1.26.0，#89、#91、#92，文档同步在 `monash-tools-docs` #50、#51），以及安卓 App。三个端各自运行环境不同，但踩到的核心坑几乎一模一样。

## 1. 先画边界：哪些事情绝对不做

碰学校个人账号很容易越界，所以三个端动工前先定了几条硬边界，写进代码和隐私页：

- 绝不收集、保存或中转学校密码。学生永远在学校自己的页面完成登录，登录页本身不注入任何脚本；只有页面离开登录页、进入目标页后才执行只读抓取。
- 全部数据留在学生自己的设备里（网站存在浏览器 `localStorage`，Study Kit 存在本机仅限当前用户可读的 `data/campus/`，安卓 App 关掉系统云备份且备份文件里剔除个人成绩和日历链接），不传给我的服务器。国内站明确声明不存个人资料，直接不开 `/school`。
- 严格只读，不提交任何表单。WES 只读 `/wes/exam/results/`，绝不打开可以改选课或退课的 `/wes/enrolment_form/`；考勤只看学校算好的出勤率和缺码课次，不找签到码也不代填；OnTrack 不去读留言，因为一读就会帮学生标成已读；Study Kit 远程 MCP 服务器直接拒绝 `get_class_timetable`、`get_academic_record` 和 `get_my_monash`。
- Allocate+ 接口里会带出学校还没正式开放的分班方案，这些数据随时会变，三个端统一过滤掉，只显示已经分配好的课。
- 考勤和 OnTrack 并不是人人都用。在浏览器扩展 1.3.0 里，`attendance.monash.edu.my` 和 `ontrack.infotech.monash.edu` 设成可选权限，学生不点登录就不弹窗授权，也不计入「还差几个系统未连」。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/read-only-student-sync-across-three-clients/three-clients-privacy-boundary-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/read-only-student-sync-across-three-clients/three-clients-privacy-boundary-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="对比浏览器扩展、Study Kit CLI 与 MCP 面板、安卓 App WebView 三个端的本地只读架构与共用的五条红线。">
    </picture>
  </div>
  <figcaption>三个端的读取载体不同，但共用一套只读边界：登录页零注入、数据留本机、绝不碰选课表单。</figcaption>
</figure>

三个端里界面复用最省事的是 Study Kit（#91、#92）。以前 1.24.0 读回来的课表和成绩单在对话里只能吐一大段纯文字。我写了一份 `ui/panel.html` 渲染器，把哪几块数据喂给它就画哪几块：新工具 `get_my_monash` 喂全套，原来的五个工具各喂自己那一块，同时保留原有纯文本输出；如果用的 AI 客户端还不支持 MCP Apps 面板，运行 `monash my` 就在本机浏览器里打开同一页（仅限当前用户可读的本地文件，`forget` 一并删除）。

WES 成绩单没有 CGPA，三个端共用 Monash Hub 计算器同一张等级换算表在本地现算。如果拿每门课逐科算出来的 GPA 和 WES 官方给的 GPA 对不上，CGPA 前面就老老实实标上 `≈`。另外网站（#387）和 App 还共用了同一份 `examTarget.ts` 和 `ownExams.ts`：算期末要考多少分时只把课程代码发给接口查考核占比，分数留在本地；自己手填考试时间、考场和座位号后，Moodle 里同一门课三小时以内的测验自动合并，不重复显示。

## 2. 跨年 Allocate+ 的两个坑：两套老新网站和墨尔本时区

刚上线没多久，一位 2026 年 10 月入学的同学登录 Allocate+ 后，12 月 28 日到 1 月 3 日这一周的课全空了。

查了学校页面才明白 Allocate+ 是每年一个独立网站：2026 年的全部教学期（包括 10 月、11 月入学和暑期 A）留在旧版网站 `/even/student`，2027 年在新版 `/odd-student/`。原来的读取代码只打开了 2027 年，跨年这段时间的 2026 课程全漏掉了。

更麻烦的是两套网站的结构完全不同，旧版还有一个坑：

- 新版可以走常规接口读，旧版把已分配课表嵌在网页自身的变量里，必须单写一小段脚本去读。
- 旧版把马来西亚校区的课也标成了墨尔本时区，直接按字段解析，上课时间会差两三个小时。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/read-only-student-sync-across-three-clients/allocate-cross-year-and-sso-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/read-only-student-sync-across-three-clients/allocate-cross-year-and-sso-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="左图展示 10 月至次年 3 月跨年合并 2026 旧版与 2027 新版 Allocate+ 并修正马来西亚时区的流程；右图展示 App 后台静默续签单点登录与 30 秒过期判定的流程。">
    </picture>
  </div>
  <figcaption>左：10 月到 3 月跨年合并两版 Allocate+；右：App 内单点登录静默续签与串联队列。</figcaption>
</figure>

我在扩展（`monash-hub` #382）、Study Kit（#91）和 App 里统一改成了跨年双读：每年 10 月到次年 3 月，在同一个标签页或流程里先后读两年的数据再合并，两边都有的课去重只留一条；每一年分开存，如果其中一年临时没读到，就保留上次成功的副本并在页面写明缺了哪一年；旧版里马来西亚的课强制按马来西亚时间解析。到 2027 年 3 月以后，旧版那两段兼容脚本就可以删掉。

顺手还修了 Moodle 的误报：有些课老师暂时隐藏了分数，以前会把整门课算成读取失败。现在隐藏分数不再算错，真正打不开的页面重试两次，提示里写清楚是哪门课少了作业还是少了分数。

## 3. App 里为什么老要重新登录

在真机试完 1.2.3 版本后，我发现手机上比浏览器更容易频繁跳出「已过期，请重新登录」，查日志找到两个原因：

1. 考勤和 OnTrack 在后台读的时候，网页一跳转到学校单点登录页，代码立刻就把它判成了过期。其实单点登录如果还有效，网页等几秒就会自己跳回目标系统，根本不用输密码。
2. Moodle、Allocate+ 和 WES 之前从不主动后台访问，放几天会话自然就断了。

我在 `1.2.3` 和 `1.2.4` 里改了三处：打开 App 时在后台把登录过的系统按冷却间隔再读一次（考勤、OnTrack、Moodle 三小时一次，Allocate+ 半天，WES 一天），停在登录页超过 30 秒才算真的过期；利用已经装好的后台任务，App 在后台时大约每半小时访问一次已登录网站帮单点登录续命；只要任意一个系统读成功，就把其他过期或陈旧的系统自动排进后台队列接着读（WES 进门多了一页没有密码框的 `Current students` 按钮，后台替学生点一下再走同一个单点登录），手动读取超过 90 秒没进展就停下并提示，避免一直卡在加载态。

## 4. 还没用真实数据验全的部分

这一轮代码写得快，加上 12 月底学校正在放假，有几处边界还没等到真实学期数据：

- 2026 旧版 `/even/student` 拿一个有 2026 选课但当前没排班的真账号验过页面结构，带具体日期和教室的 2026 已分配课程目前只用编造数据测过。
- 放假期间学校考勤页没有当周课程，手上的 OnTrack 账号也没有待办任务，所以考勤课程行、已填标记和 OnTrack 真实任务列表都只跑过模拟页面。
- Study Kit 的 MCP 面板在 Chromium（1200、720、390px）和本地测试宿主里跑通了 915 项测试，但还没在真实 AI 桌面软件里打开过；`monash my` 已用真实账号跑通三个系统。
- 浏览器扩展 1.3.0 的系统级可选权限弹窗（自动化测试点不到）还没在真实浏览器里手点确认，扩展也还没上架 Chrome 商店。
- App 的后台半小时续签和 `1.2.4` 串联重读，还没在 OPPO 这类会管后台的真机上长时实测，登录能保持多久最终还是由学校单点登录策略决定。
