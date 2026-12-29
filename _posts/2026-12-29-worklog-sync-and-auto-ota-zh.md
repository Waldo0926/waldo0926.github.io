---
layout: post
date: 2026-12-29 23:30:00 +0800
project: Web & Showcase
description: "在网页端交完当天的工作日志，手机 App 首页的卡片还是显示未写。顺着这个本地缓存键查完前后端几处状态不同步的问题，也给自建 Expo 热更新补上了合入 main 后自动发布。"
ref: worklog-sync-and-auto-ota
lang: zh-Hans
source_checked: 2026-12-29
title: "工作日志首页状态不同步，以及把热更新改成合入自动发"
tags: [React Native, Expo, FastAPI, GitHub Actions, OTA]
image: /assets/og/worklog-sync-and-auto-ota-zh.png
---

> **脱敏说明**：本文已隐去实习公司名称、人员姓名、服务器地址、内部路径与私有仓库信息，代码与示意图均改写为通用示例。

晚上十点多，我交完当天的工作日志，切回配套的 Expo 手机 App 首页一看，工作日志那张卡片还是粉红色的“未写”。点进列表页，今天刚交的那条日报其实已经躺在最上面了。

## 首页只认手机里的一条本地记录

翻了一下首页代码，卡片压根没问后端，只读了 AsyncStorage 里的本地键 `worklog:sent`：

```tsx
const [logSentDay, setLogSentDay] = useState<string | null>(null);
useFocusEffect(
  useCallback(() => {
    readJson<string>('worklog:sent').then(setLogSentDay).catch(() => {});
  }, []),
);
const wroteLogToday = Boolean(attendance?.today && logSentDay === attendance.today);
```

整个 App 里只有原生编辑页提交日报时会写 `worklog:sent`。当天如果是在电脑网页版交的、带富文本跳进 WebView 交的，或者交完在手机上退登过一次（退出登录会删掉 `worklog:sent`），首页就会一直显示“未写”。点进列表页看得到，是因为列表页直接拉 `/work-logs?scope=mine`，但拉完没有把结果写回本地。

我搜了一遍前端里的 `worklog:sent`，发现每天下班前的本地写日志提醒也在读它。哪怕人已经交完日志，手机到点照样会弹提醒。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/worklog-sync-and-auto-ota/worklog-state-sync-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/worklog-sync-and-auto-ota/worklog-state-sync-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="改前与改后对比图：改前首页卡片和本地提醒只读手机本地键 worklog:sent，网页提交或重登后状态失准；改后改为从 /workspace/todos 读取当天的 wrote_worklog_today，本地键只做即时更新和离线兜底。">
    </picture>
  </div>
  <figcaption>上：只认本地标记时，网页提交或重登会让首页和本地提醒一起失准。下：以接口返回为准，旧版后端自动回退查列表。</figcaption>
</figure>

后端原本每 45 秒和切回前台都会刷一次 `GET /api/v1/workspace/todos`。我在返回结果的顶层补了 `today`（UTC+8 日期）和 `wrote_worklog_today` 两个字段，没塞进 `counts` 里，免得把 `counts.total` 算多一条。`/work-logs/summary` 也补了 `today` 和 `mine_submitted_today`。

App 端把判断收进 `DataProvider`，写了一个 `resolveWroteWorkLogToday()` 给首页卡片和本地提醒共用：

```ts
export function resolveWroteWorkLogToday({ today, todos, localSentDay, isFinance }) {
  if (isFinance || !today) return false;
  if (typeof todos?.wrote_worklog_today === 'boolean' && (!todos.today || todos.today === today)) {
    return todos.wrote_worklog_today;
  }
  return localSentDay === today;
}
```

这里多核了一句 `todos.today === today`。App 启动时会先把上次存下来的 `cache:todos` 画出来，不比日期的话，第二天早上刚打开 App，昨天缓存的 `true` 会短暂把今天标成“已交”。连上还没发版的旧后端时，接口里没有 `wrote_worklog_today`，`DataProvider` 会多查一次 `/work-logs?scope=mine&date_from=<today>` 再写回本地，这样后端和 App 谁先上线都能用。

服务端的未交提醒红点也一起改了。到了提醒时间，后端会给没交日志的员工发一条 `worklog_reminder` 通知，以前补交完这条红点还挂在消息铃铛里。现在提交日志（以及 `/workspace/todos` 的通知清理）会自动把本人当天的 `wl_remind:{today}:{user_id}` 标成已读，只消本人那条，不动发给主管和终审人的团队汇总。

## 顺着本地缓存翻出来的几处同类问题

首页因为本地状态和后端脱节出过一次错，我就把 App 里所有 `readJson`、`writeJson`、`removeKey` 和日期函数过了一遍，翻出几处类似的毛病。

退出登录时，`session.tsx` 清了 `cache:todos`、`cache:attendance` 和 `worklog:sent`，漏了 `cache:announcements` 和 `cache:hours`。同一台测试机切账号，新账号一进去会短暂看到上一个人缓存的未读公告数和发布按钮。现在把这几个用户缓存归到 `clearUserCaches()` 里，退出和重新登录前都清一遍。

有几个二级页面改完数据后没有让全局 `DataProvider` 刷新。团队聊天最明显，点进群聊把消息都读完了，退回首页顶栏的聊天未读角标还挂着，要等最多 45 秒的下一次定时刷新才消。请假申请和问题反馈提交后也一样。我在聊天拉消息、WebSocket 标已读、请假提交、反馈提交和回复里都补了 `refresh()`，另外给首页、待办和应用三个标签页加了带 15 秒间隔的 `refreshIfStale()`，切回标签时如果数据已经旧了就后台拉一次。

日期口径有一处没对齐。考勤、日志列表和请假都按 UTC+8 算“今天”，新建培训页里却直接写了 `new Date()` 取手机本地日期。手机在别的时区跨午夜时，默认培训日期会错一天。我把 UTC+8 取日期抽成一个共用函数，三个页面都换掉。日志详情页底部以前只显示终审人看没看，列表页却把主管和终审人都列出来了，这次也一起补齐。

## 全天请假和半天请假

看后端日志汇总时，发现 `missing_today_staff`（今日未交日报名单）和考勤里的今日未打卡名单都没有排除请假的人。定时提醒脚本 `reminders_service.py` 倒是排除了已批准请假，但只查了 `start_date <= today <= end_date`，没看半天假。请了半天假、另外半天正常上班的同事不该从名单里漏掉，请了整天年假或病假的同事也不该继续挂在未打卡和未交日报名单里。

我把判断抽成 `full_day_leave_user_ids(db, day)`，单日请假只排除 `start_session` 和 `end_session` 都是 `full` 的记录，跨多天请假则分别检查首尾两天是不是全天。日志汇总、考勤汇总和未交提醒三处改成调同一个函数。

## 测试在本地全过，上了 CI 才撞库

本地改完后端，我跑了新写的 `test_worklog_sync.py` 加上 `test_workspace.py`、`test_attendance.py` 等 50 项测试，全部通过。推上 PR 后，GitHub Actions 跑全量 231 项测试，`test_worklog_sync.py` 里的三个用例全挂了：

```text
FAILED tests/test_worklog_sync.py::test_workspace_todos_and_worklog_summary_track_today_submission_status - assert True is False
FAILED tests/test_worklog_sync.py::test_submitting_worklog_auto_closes_personal_missing_reminder_only - assert 0 == 1
FAILED tests/test_worklog_sync.py::test_missing_today_staff_excludes_approved_full_day_leave_only - assert 10 in {3, 4, 5, 7, 11, 12, ...}
```

全套测试共用同一个临时 SQLite 文件，pytest 按文件名字母序执行，`test_worklog_sync.py` 排在很后面。前面 `test_attendance.py` 和全角色模拟测试已经用内置演示账号交过今天的日报了，轮到我测“提交前应为 `False`”时，库里早就有了记录。改成每个用例临时建随机用户、在 `finally` 里删掉关联数据，全量 231 项测试就一次过了。

手机 App 的 PR 在 CI 上也拦下了一个 lint 报错。请假页里原本把 `const today = getOfficeToday()` 直接写在组件顶层，再放进 `useCallback` 的依赖数组里，React Compiler 的 `preserve-manual-memoization` 规则直接报 error。改成 `const [today] = useState(() => getOfficeToday())` 固定初始值，再补上聊天 WebSocket `useEffect` 里漏掉的 `refresh` 依赖，lint 和 57 项单测就全绿了。

## 合进 main 后把热更新改成自动发

两个 PR 合并后，后端靠[之前搭好的独立部署 runner]({% post_url 2026-12-28-self-hosted-ci-runners-after-quota-exhausted-zh %}) 自动上线了，手机 App 却还得手动 SSH 到服务器跑 `deploy/publish-ota.sh`。每次改完几行页面代码都要手动发一遍，很容易忘了，手机上拿到的就还是旧包。

跑 App 检查的容器没有挂载宿主机的 RSA 私钥，也不能写静态上传目录。我照着后端的做法，在宿主机上给 App 仓库单独注册了一个常驻 systemd user 服务跑部署 runner，再往 `.github/workflows/ci.yml` 里补了 `deploy_ota` 任务。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/worklog-sync-and-auto-ota/auto-ota-pipeline-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/worklog-sync-and-auto-ota/auto-ota-pipeline-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="自建热更新双 runner 流程图：PR 阶段只跑隔离测试容器做类型检查、lint、单测、原生指纹和打包预演；仅在合入 main 后由宿主机部署 runner 比对运行时版本，一致时签名并原子替换热更新清单，运行时升高时自动跳过等待新 APK。">
    </picture>
  </div>
  <figcaption>测试继续留在无私钥的隔离容器里，宿主机部署 runner 只在合入 main 后按运行时版本决定是否发 OTA。</figcaption>
</figure>

发布前加了七行版本比对：

```bash
RUNTIME="$(sed -n 's/.*"runtime": "\([0-9]*\)".*/\1/p' native.json)"
INSTALLED="$(sed -n 's/.*"runtime": "\([0-9]*\)".*/\1/p' "$UPLOADS/version.json" 2>/dev/null || true)"
if [ "$RUNTIME" != "$INSTALLED" ]; then
  echo "Published APK runtime is ${INSTALLED:-none}, code requires $RUNTIME. Skipping auto-OTA until a new APK is released."
  exit 0
fi
bash deploy/publish-ota.sh
```

合进 `main` 并且 `CI / check` 通过后，`deploy_ota` 先核对 `native.json` 和线上 `version.json` 的运行时版本。一致就导出双平台 bundle，用宿主机私钥签名并原子替换清单文件；如果这次改动升了原生运行时（比如加了原生模块或权限），就跳过热更新正常退出，不把主干标红，等新 APK 发布后再恢复自动推送。部署任务设了 `cancel-in-progress: false`，防止连续合两个 PR 时同时写同一份清单。

这次修复的热更新是我先在服务器上手动发出去的，用 `curl` 带 `expo-platform: android` 和 `expo-runtime-version: 4` 请求线上更新接口，拿到的已经是新版本号。加上 `deploy_ota` 的那个 PR 也过了 `CI / check`，并且在 PR 阶段按预期跳过了部署，等合并到 `main` 后再看第一次自动发布的实际执行情况。

## 还没自动化的部分

- 涉及原生插件、权限或 SDK 升级的改动，仍然需要在服务器上手动构建和发布新的 APK，自动任务只处理纯 JS 和资源的 OTA。
- 如果手机一直停在首页不切标签、不切后台也不下拉刷新，另一台设备刚交的日志还是要等最多 45 秒的下一次轮询才会更新卡片。
