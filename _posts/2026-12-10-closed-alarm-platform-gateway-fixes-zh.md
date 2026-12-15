---
layout: post
date: 2026-12-10 17:40:00 +0800
project: Infra & GPU Ops
description: "后端是加密过的 jar，没有源码，只能在 Nginx 和前端静态文件上动手：修好一直 0:00 的报警录音，用 auth_request 给只读账号拦住写操作，App 后台推送不工作就自己搭 WhatsApp 推送，再在前端加一层三语显示"
ref: closed-alarm-platform-gateway-fixes
lang: zh-Hans
title: "没有后端源码的告警平台：补录音播放、只读账号和 WhatsApp 推送"
tags: [Nginx, Docker, Python, MySQL, JavaScript]
image: /assets/og/closed-alarm-platform-gateway-fixes-zh.png
---

> **脱敏说明**：本文中的主机地址、服务端口、数据表名与接口路径均已做泛化脱敏处理，不涉及真实厂商、站点或专有源码。

还是[上一篇加固](/2026/12/09/ubuntu-docker-server-hardening-zh/)的那台服务器

上面跑的告警平台后端是厂商给的 `app.jar`，用字节码加密保护器加过密，反编译不出来，前端也只有打包好的 `dist`。能改的只有 Nginx 配置、数据库里的数据和前端静态文件

12-09 下午到 12-10 上午这段时间，现场陆续报上来几个问题，下面四个都是在这个限制下绕过去的

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/closed-alarm-platform-gateway-fixes/gateway-bypass-arch-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/closed-alarm-platform-gateway-fixes/gateway-bypass-arch-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="闭源告警平台旁路修补架构图：不动加密后端 app.jar，仅靠 Nginx 改写、auth_request 只读鉴权网关、前端 ui-v2.js 三语层与 MySQL 旁路 WhatsApp 推送修复四项问题">
    </picture>
  </div>
  <figcaption>不动加密厂商后端 <code>app.jar</code>，在 Nginx 网关、静态前端与数据库旁路容器完成全部四项修补。</figcaption>
</figure>

## 1. 报警录音一直显示 0:00

报警管理页点开录音，播放器显示 `0:00 / 0:00`，点了没反应。查下来是四个问题叠在一起：

1. 前端先调 `/api/v1/audio/file-url` 拿录音地址，返回的是 `{"host":"10.10.0.10","port":"9010","path":""}`。上一篇用 `sub_filter` 改写了 `9005` 的内网地址，`9010` 这个端口漏了，所以从公网 HTTPS 打开时，页面和 App 拼出来的录音地址都是内网的
2. `/audio/` 这个 location 里写了 `add_header Content-Type audio/x-wav;`。`add_header` 不会替换已有的头，响应里于是有两个 `Content-Type`：`application/octet-stream` 和 `audio/x-wav`，再加上 `X-Content-Type-Options: nosniff`，浏览器就不播了。同时也没给 `Range` 暴露 CORS 头
3. 前端拼录音 URL 时没去掉默认的 `:443`，弹窗关了也不会暂停 `<audio>`
4. 另外有 6 条历史报警的 `alarm_audio_url` 本来就是 `NULL`，是后端异步存录音时失败了，这几条修不回来。剩下的 127 条都是完整的 16 kHz 单声道 WAV

Nginx 这边，`/api/` 和 `/open/api/` 的 `sub_filter` 补上了 `"port":"9010"` 的改写，公网访问时换成 `443`。`/audio/` 去掉了 `add_header Content-Type`，改成：

```nginx
types { audio/wav wav; audio/mpeg mp3; audio/ogg ogg; }
default_type audio/wav;
```

`Content-Type` 交给 `types` 和 `default_type` 决定，不再用 `add_header` 去加。另外补上 CORS 头和 `Access-Control-Expose-Headers`，让前端能拿到 `Range` 相关的响应头

前端的 chunk 文件补了 `:443` 的处理，弹窗宽度改成 440px，关闭时暂停播放器。改完用公网域名请求录音，返回 `200` 和 `206`，类型是 `audio/wav`。现场在手机 App 上点开带录音的报警也试听过，能正常播放

## 2. 只读账号可以改规则

现场要给老师开一个只看不改的账号 `user1`。数据库里它绑的角色叫 `User (View Only)`（`role_id=3`，`role_str=user`），`sys_role_perm` 里也只给了几个页面的 `:view` 权限

但这套系统的权限只管页面路由，规则编辑、设备修改、关键词开关、处理报警这些写接口都没有单独的权限标识，后端也不按角色拦 `POST`、`PUT`、`DELETE`。结果 `user1` 登录后编辑按钮都在，点了接口也真的写进了数据库

后端改不了，就在网关拦。做法是加一个很小的 Python 守卫容器 `readonly_guard`，接在 Docker 内网 `app_net` 上，监听 `8099`。它拿请求里的 Bearer Token 去调后端自己的 `GET /api/v1/auth/session-info`，得到当前用户，再查 `sys_user_role_relation` 和 `sys_role`，判断这个人是不是只读角色。管理员账号和 App 用的舍监账号都不受影响

然后在 Nginx 的 `/api/` 和 `/open/api/` 上挂 `auth_request`，结构简化后大概是这样：

```nginx
location /api/ {
    auth_request /_readonly_guard;
    error_page 403 = @readonly_denied;
    # 原来的 proxy_pass 和 sub_filter 不变
}

location @readonly_denied {
    default_type application/json;
    return 200 '{"code":405,"msg":"..."}';
}
```

守卫的规则：

- `GET`（包括 WebSocket）、`HEAD`、`OPTIONS` 放行
- 登录、查询、统计这类 10 个 `POST` 路径在白名单里，放行
- 其余 `PUT`、`DELETE`、`PATCH`、`POST` 一律拦
- 有些 `GET` 也会改状态，比如 `/reboot`、启动点云采集、切换摄像头，这几个单独拦

被拦的请求不返回 HTTP 403，而是返回 `200`，body 里业务码 `code=405`，带中英文提示

原因是前端 Axios 拦截器看到 403 会当成登录失效，直接把人踢回登录页。返回 200 加业务码，前端会按普通错误弹一个提示，人还留在页面上

前端也配合改了一下：新增了一个 `GET /api/readonly-flag`，登录后前端调一次，是只读账号就在顶栏显示三语的只读标记，把新增、编辑、删除、保存、重启、绑定、上传这些按钮藏掉，禁用开关和上传组件。查看轨迹、录音、详情、搜索、分页这些照常能用

前端隐藏只是体验上的，真正挡住写操作的是网关，就算绕过页面直接调写接口，拿到的也是 `只读账号无修改权限`。现场用 `user1` 和 `admin` 各登录了一次验收，只读账号改不了东西，管理员的操作都正常

## 3. App 后台收不到推送，改走 WhatsApp

现场反馈手机 App 开着的时候能看到报警，切到后台或者锁屏就没有任何提示

App 在前台时是通过 WebSocket（`app-alarm-msg-42`）拉报警列表，后台提醒要靠后端调 UniPush。查下来：

- `uni_push` 表里存了 6 个设备的 CID，`application-const.yml` 里 UniPush 的凭据也配了，服务器访问 `https://restapi.getui.com/` 返回 `200`
- 但翻了 12-01 到 12-09 连续 9 天的 `sys-info.log` 和 `sys-error.log`，只有 `/api/v1/push/register-device` 保存 CID 的记录，一次 `uniAppPush` 都没执行过，连获取推送 Token 失败的日志都没有。后端报警回调里根本没接推送
- 就算后端会推，马来西亚的安卓手机没有国内厂商的推送通道，App 没集成 FCM 的话，进程被杀以后照样收不到

`jar` 改不了，App 也重新打包不了，就绕开它

候选方案有三个：CallMeBot 免费但只能给单人发；Meta Cloud API；或者自建 whatsmeow 这类 WhatsApp Web 桥，能发群，需要一个号扫码。现场确认后选了自建桥，再加一个轮询数据库的推送容器：

```text
whatsapp_bridge    go-whatsapp-web-multidevice，只绑 127.0.0.1:3005
                   Basic Auth，--base-path=/wa-admin，Nginx 反代出去扫码
whatsapp_notifier  python:3.11-alpine + pymysql
                   每 3 秒重读 config.json，增量查 alarm_event
```

推送容器的逻辑很简单：

- 用 `alarm_event_id > last_alarm_id` 做增量轮询，游标存在 `state.json`
- 第一次启动时把游标直接设成当前最大 ID，不然会把历史报警全部重发一遍
- 新报警出来后最多等 8 秒，等后端把录音路径写进去，再把中英文详情和公网录音链接一起发出去
- `config.json` 里没配 `targets` 时直接跳过，并且不推进游标，等配好群以后不会漏掉这段时间的报警

这条路走的是非官方的 WhatsApp Web 协议，有被封号的可能，扫码用的是一个平时不用的备用号。`/wa-admin` 没授权时返回 `401`，等群配好以后也可以把这个公网入口关掉

12-10 又补了一个小问题

前一天晚上数据库里设备的 `location_desc` 被改成了更短的写法，推送容器里按完整名字查的英文地点字典就对不上，WhatsApp 里的英文地点直接显示成马来文。字典里把 4 个缩短后的写法和完整写法都加上，重建容器就好了

## 4. 三语显示只做在前端

后台的规则名、原子规则参数、默认报警音、楼栋楼层房间和设备名，在 MySQL 里全是马来文。马来方的老师看着没问题，国内同事切到中文或英文界面以后，配规则时看不懂

数据库不能改成中文，马来方的老师和手机 App 都直接读这些字段。所以在前端加了一个不改原数据的翻译层 `ui-v2.js`：

- 按 `localStorage.getItem("language")` 判断当前语言（`zh-CN`、`en-US` 或马来语）
- 只改页面上显示的文字：5 条复杂规则、5 条原子规则、18 个原子规则参数、5 种默认报警音、`<el-select>` 的选项，以及楼栋楼层房间的 `.el-cascader` 多级路径
- 可以编辑的 `<input>` 保留原值不动，在下面加一行 `.i18n-hint` 提示对应的中文或英文，保存回去的还是马来文原文
- 报警详情里的单位原来是乱码 `Mikrogram setiap meter padu??g/m?`，顺手改成 `μg/m³`

新版本靠 `index.html` 里的 `?v=` 版本号让浏览器重新拉文件

12-10 早上发现 `index.html` 在前一天 20:36:08 被人回滚过，不再引用 `ui-v2.js` 和 `ui-v2.css`，三语和布局修正一起没了，跟[另一篇](/2026/12/10/malay-asr-round-two-zh/)里 `server.py` 被覆盖是同一类问题。从备份目录恢复后，版本号改到 `?v=20261210a`，加只读模式时又改成 `?v=20261210b`

## 每一步都留了备份

这几处改动都在 `OPS_CHANGELOG.md` 里写了时间、备份路径和验证结果，Nginx 每次改完先 `nginx -t`，JS 每次改完先 `node --check`，再用 `curl` 看一遍公网返回。这台机器上不止我一个人在改，有了这些记录，出问题时至少知道哪个文件在什么时候变过，可以按备份退回去
