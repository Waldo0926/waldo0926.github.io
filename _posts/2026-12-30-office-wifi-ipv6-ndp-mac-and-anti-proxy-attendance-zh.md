---
layout: post
date: 2026-12-30 12:00:00 +0800
project: Internal Tools
description: "给内部考勤系统补齐公司 Wi-Fi 强制校验、IPv6 NDP 硬件 MAC 解析、跨账号设备比对与纯实时相机外勤打卡，并记录一次排查“疑似代打卡”事件的完整日志还原。"
ref: office-wifi-ipv6-ndp-mac-and-anti-proxy-attendance
lang: zh-Hans
source_checked: 2026-12-30
title: "在 Cloudflare Tunnel 后面做防模拟 GPS 打卡：IPv6 NDP 反查 MAC、设备审计与移动端视图"
tags: [FastAPI, Networking, IPv6, React Native, Security]
image: /assets/og/office-wifi-ipv6-ndp-mac-and-anti-proxy-attendance-zh.png
---

> **脱敏说明**：本文已隐去公司名称、同事姓名、办公地点、私有仓库名、内网地址段细节与真实公网 IP/MAC，所有网络地址均替换为 RFC 3849 / RFC 5737 文档示例段。

早上有人反映考勤记录有点异常：两位同事几乎在同一分钟打了公司上班卡，但其中一位九点多才进办公室，看起来很像有人拿另一台手机替她提前打了卡。

我没有直接靠猜下结论，先去翻了服务器上的 SQLite 考勤表、设备心跳表和登录审计日志。把时间线拼出来以后，真实情况和一开始的怀疑完全不一样。

当天早上 `08:37:30`，那位迟到的同事从运营商公网 IP（示例 `198.51.100.42`）登录了系统；半秒后，她两天前首次安装的本人安卓手机上报了设备心跳，设备 ID 和另一位同事的手机完全不同。紧接着 `08:38:03`，她提交了公司上班打卡，GPS 坐标落在离办公室 7.6 公里外的居民区。当时之所以能打成功，是因为拦截异地打公司卡的新版本是在上午十点多才部署上线的，八点半线上还是只标异常不拦截的旧版本。她打完后在 25 秒内又点了一次下班签退，随后在 `08:56` 和 `09:16` 连续两次“撤回下班打卡”，把记录状态重新拉回在岗中，上班时间就一直停在了 `08:38`。另一位同事当时其实在 4.8 公里外的仓库先误点了公司卡，两分钟后又补了带现场照片的外勤卡，两人当时相距超过 4.6 公里。

查清事情之后，需要堵住的漏洞就很具体了：只靠 GPS 围栏挡不住定位模拟软件，公司上班打卡还得强制校验是否真的连在公司 Wi-Fi 上；外勤打卡必须强制现场拍照，不能留图库上传的口子；登录和打卡需要记录 IP、MAC、客户端类型和设备标识，有人换设备或用同事手机/网页代打时一眼就能看出来；另外财务、业务主管和管理层希望直接在手机 App 的打卡页面里看全公司考勤，不用每次切回网页端。

## 为什么不能让手机直接请求内网 HTTP

公司内部服务器就在办公室局域网里，公网访问统一走 Cloudflare Tunnel。最直观的想法是让手机在打卡前发一个请求到内网地址（比如 `http://192.168.1.50:16888`），能通就说明在公司 Wi-Fi 上，顺便查一下 IPv4 ARP 表就能拿到硬件 MAC。

我很快排除了这条路，原因有两个。第一，浏览器在 HTTPS 页面里请求 `http://192.168.x.x` 会直接被 Mixed Content 和私有网络访问策略拦掉。第二，手机端生产包在构建配置里关闭了 Android 的 `usesCleartextTraffic`，只发 JS 热更新没法修改原生清单，现有的安卓客户端同样发不出明文 HTTP 请求。

卡住的时候，我翻了一眼登录审计日志里的客户端 IP，发现一个很有用的现象：办公室所有连在公司 Wi-Fi 上的设备，经过 Cloudflare Tunnel 回到后端时，`CF-Connecting-IP` 里带的全是同一个 IPv6 `/64` 前缀（文档示例 `2001:db8:4b00::/64`），而跑在办公室机房里的那台 Linux 服务器自己网卡上拿到的全局 IPv6 地址，也在这个 `/64` 里。

这说明服务器和所有连在公司 Wi-Fi 上的手机、电脑处在同一块二层广播域。我登录服务器试了一段脚本，对着日志里某个同事的公网 IPv6 地址发了一个空的非阻塞 UDP 包到端口 9，停了 250 毫秒再查内核邻居表，直接返回了真实的硬件 MAC：

```text
$ ip -6 neigh show dev eth0
2001:db8:4b00::8120 lladdr aa:bb:cc:dd:ee:01 REACHABLE
```

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/office-wifi-ipv6-ndp-mac-and-anti-proxy-attendance/wifi-ndp-mac-flow-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/office-wifi-ipv6-ndp-mac-and-anti-proxy-attendance/wifi-ndp-mac-flow-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Cloudflare Tunnel 后端校验公司 Wi-Fi 与解析 IPv6 NDP 硬件 MAC 的流程图：连在公司 Wi-Fi 的手机经 HTTPS 隧道回源携带同网段 IPv6，后端匹配本机全局 /64 前缀并查询内核邻居表得到真实 MAC；外网流量与模拟 GPS 命中失败直接返回 HTTP 400 并引导转外勤；局域网直连和纯 IPv4 出口通过 ARP 与动态公网 IPv4 缓存兼容。">
    </picture>
  </div>
  <figcaption>全程保持 HTTPS 经隧道回源，不触碰浏览器 Mixed Content 限制，也不需要重新打手机原生安装包。</figcaption>
</figure>

这样一来，后端判断“当前请求是否来自公司 Wi-Fi”就可以完全在服务端完成，按顺序走三条规则：

第一条是局域网直连。如果请求没有 `X-Forwarded-For` 或 `CF-Connecting-IP` 代理头，且直接来源地址落在配置好的内网段里，直接认定在公司 Wi-Fi 上，并用 `ip -4 neigh show` 取出硬件 MAC。

第二条是同二层 IPv6 `/64` 匹配。后端每 60 秒读一次本机非容器网卡上的全局 IPv6 地址，自动算出当前有效的 `/64` 前缀（运营商拨号重连换前缀时也不用手工改配置）。只要客户端的 `CF-Connecting-IP` 落在这个前缀里，就认定在公司 Wi-Fi 上，紧接着发一次非阻塞 UDP 探测并读 `ip -6 neigh show`，拿到对应的真实硬件 MAC。

第三条是纯 IPv4 NAT 兜底。有些旧设备只走 IPv4 出口，后端每 5 分钟刷新一次服务器自身的公网 IPv4 出口地址（同时也支持在后台设置可选的公网 IP 或 CIDR 白名单）。命中公司出口 IPv4 时放行，如果该员工近期有已绑定的局域网 Wi-Fi 设备在线，顺带关联上那台设备的 MAC。

把公司上班打卡的围栏半径从 500 米放宽到 1 公里以后，提交前必须同时通过“GPS 距公司不超过 1 公里”和“已连接公司 Wi-Fi”两项检查。即使有人在家里开定位模拟软件把坐标钉在公司门口，公网出口 IP 过不了 Wi-Fi 核验，请求依然会被 HTTP 400 拦住并提示改用外勤打卡。后台公司设置里保留了开关，万一哪天办公室宽带或路由器故障，管理员可以临时关掉避免卡住全员考勤。

## 堵住外勤图库上传与跨账号代打

检查网页端外勤打卡组件时，我发现一个之前留下的兼容性隐患：为了照顾打不开 `getUserMedia` 的老浏览器或内置浏览器，组件下面放了一个“调用手机相机”按钮，背后是 `<input type="file" accept="image/*" capture="environment">`。在桌面浏览器和不少手机系统里，这个输入框依然会弹出相册和文件选择器，员工可以选一张以前的旧图传上来。

我在拍照组件里加了 `strictLiveOnly` 开关，外勤签到和外勤签退场景直接隐藏文件输入框，只保留网页实时相机；如果当前浏览器屏蔽了相机权限，就提示用户在浏览器开启权限或者改用原生 App 现场拍照。后端也同步加上校验，外勤模式只要 `photo_source` 不是 `live_camera` 就直接返回 400，防止旧缓存页面或手动构造请求绕过前端。

设备审计这块，我在考勤表上补了签到和签退的 IP、MAC、客户端类型、设备 ID、设备型号、Wi-Fi 核验状态和冲突说明字段，通过启动时的安全 `ALTER TABLE` 自动迁移，同时写进登录审计日志和考勤 Excel 导出表。

Web 端在 `localStorage` 里持久化一个随机浏览器设备 ID，结合 `User-Agent` 拼出可读的浏览器与系统名称；手机 App 直接复用本地生成的 `install_id` 和系统机型，通过 `X-Client-Type`、`X-Device-Id`、`X-Device-Name` 三个请求头随每次接口一起发到后端。

写回归测试时顺手踩了一个坑：我一开始在浏览器设备名里拼了一个中文间隔号 `·`，跑 `pytest` 时 `httpx` 直接抛了 `UnicodeEncodeError`，因为 HTTP 请求头值要求纯 ASCII / ISO-8859-1。还好测试当场拦住了，如果发到线上，某些带中文设备名的手机会直接请求失败。后来我把两端拼出来的 `X-Device-Name` 都改成纯 ASCII 格式并做了非 ASCII 字符过滤。

每次有人打卡，后端会做两项跨记录比对。如果当前设备 ID 或 MAC 在最近 30 天内出现在其他同事的 App 设备表、Wi-Fi 绑定表或考勤记录里，自动加上 `shared_device`（疑似代打/共用设备）标红提醒，并把冲突同事的名字写进说明字段。如果该员工自己以前有固定打卡设备，而这次换成了从未见过的设备 ID，则标黄 `new_device`（更换新设备）。网页端打的卡还会明确标出“网页端”徽标，方便区分是手机 App 还是借别人电脑网页登录。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/office-wifi-ipv6-ndp-mac-and-anti-proxy-attendance/anti-proxy-and-role-ui-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/office-wifi-ipv6-ndp-mac-and-anti-proxy-attendance/anti-proxy-and-role-ui-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="三层考勤防代打与移动端角色视图结构图：第一层为入口硬拦截，公司打卡要求公司 Wi-Fi 加 1 公里 GPS，外勤仅限实时相机并由服务端烧录水印；第二层为设备与跨账号审计，通过纯 ASCII 设备头与 IP/MAC 自动标记共用设备与新设备；第三层为按角色嵌入 App 打卡模块的视图，普通员工看个人打卡，财务与业务主管获首页及打卡页快捷入口，管理层默认进入全公司考勤。">
    </picture>
  </div>
  <figcaption>前端入口、后端防代打审计和移动端分角色视图共用同一套接口字段，App 端通过热更新直接下发。</figcaption>
</figure>

## 把全公司考勤直接嵌进 App 打卡模块

以前全公司考勤只有网页端能看，手机 App 的打卡页只拉 `scope=mine`，而且后端把全公司查看权限限制在了管理层和财务，漏掉了需要统筹团队考勤的业务主管。

我先在后端统一抽了 `can_view_all_attendance` 权限函数，并在 `/auth/me` 里下发布尔标志，然后直接在 App 的打卡标签页内部嵌入了全公司考勤视图，没有另起一个藏在二级菜单里的新入口。

界面按角色做了区分。普通员工打开打卡页，看到的依然是原来的个人打卡卡片、公司 Wi-Fi 实时状态标签和自己的历史记录，不会被多余的按钮干扰。财务和业务主管在首页和“我的打卡”顶部都能看到一张“全公司今日打卡”统计卡，写着今日已打卡人数、未打卡人数和异常条数，点一下或者切顶部分段条就能进全公司视图。最高管理层平时很少自己打卡，主要看全局出勤，所以进入打卡页时默认停在全公司视图，需要时也能一键切回个人打卡。

全公司视图里做了今天、近 7 天、本月三档时间切换，支持按公司/外勤、只看异常和指定同事筛选，顶部两张数字卡直接展示已打卡与未打卡人数，未打卡名单可以点击展开或收起。每条记录卡片里除了到达离开时间、地图链接和可全屏放大查看的水印照片，还会把客户端来源、设备型号、IP、MAC 和代打冲突提醒一起列出来。因为这次改动没有引入任何新的原生依赖，原生指纹保持不变，合并后直接走自托管 Expo OTA 热更新推到了大家的手机上。

## 目前还没彻底堵死的边界情况

这套方案上线后，日常用 4G/5G 在家打公司卡或者找同事拿同一台手机代打都已经能直接拦住或标红，但还有三个现实边界需要注意。第一，如果公司内网出口恰好切回纯 IPv4 且员工没有登记过局域网 Wi-Fi 设备，虽然仍能验证“走的是公司公网出口”，但拿不到单台设备的二层 MAC。第二，iPhone 和新版 Android 默认开启“随机 MAC”，只要员工把 Wi-Fi 设置改成该 SSID 下固定 MAC，邻居表记录才会稳定；如果开启轮替，MAC 跨天比对的作用会打折扣，这时主要还是靠稳定的 `install_id` 来抓同机代打。第三，如果有人在外地连上公司自建 VPN 再配合 GPS 模拟软件，IPv4 出口会落到公司公网 IP 上；后续如果真出现这类情况，可以把公司 VPN 出口和办公 Wi-Fi 拆成独立路由，或者要求纯 IPv4 客户端必须同时命中局域网 ARP 在线记录。
