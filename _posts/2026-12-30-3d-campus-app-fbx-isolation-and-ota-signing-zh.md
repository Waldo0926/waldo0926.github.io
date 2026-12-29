---
layout: post
date: 2026-12-30 01:40:00 +0800
project: Web & Showcase
description: "给一套只有桌面网页后台的校园 3D 雷达安防系统写 Expo 配套手机 App，记录从二次编码 404 蓝方块、locationType 枚举写反、Three.js 分房隔离到自托管 Expo 签名 OTA 证书排查的完整过程。"
ref: 3d-campus-app-fbx-isolation-and-ota-signing
lang: zh-Hans
source_checked: 2026-12-30
title: "给校园 3D 雷达安防系统写手机 App：从 404 蓝方块、枚举写反到分房隔离和自建 OTA"
tags: [React Native, Expo, Three.js, WebSocket, OTA]
image: /assets/og/3d-campus-app-fbx-isolation-and-ota-signing-zh.png
---

> **脱敏说明**：本文已隐去实习公司名称、学校名称、服务器域名、内网 IP 与设备编号，代码示例与渲染图均已做通用脱敏处理。

公司有一套部署在学校宿舍的隐私区防霸凌安防系统：卫生间、熨衣房、行李房这些不能装摄像头的地方，装了 60GHz 毫米波雷达和带烟雾、关键词识别的环境拾音器。原有系统只有一套桌面 Web 大屏，值班舍监在手机上要么缩放看大屏，要么连登录验证码都点不开。

我照着公司现有内部 App 的 Expo 架构和 UI 规范，从零写了一套配套手机端，支持警报处置、触发后 30 秒现场 WAV 录音播放、烟雾实测数值、关键词词库管理、PDF 报表导出、实时 3D 楼栋模型和自托管签名热更新。功能跑通以后，连着几轮真机实测反而把最藏得深的几个坑全撞了出来。

## 先扔掉 WebView 套壳，再把 3D 模型搬进原生页

第一版为了快，把 3D 楼栋总览、轨迹回放和规则管理塞进了 WebView 直接打开网页端，以为注入 token 就能免登录。真机一测就露馅了：网页端把登录态和权限路由揉在前端初始化里，WebView 进二级路由照样弹回带图形验证码的登录框。

与其去和老前端的路由守卫死磕，不如直接把后端 REST 接口和 WebSocket 扒干净，全部重写成原生页面。拆完之后一共接通了楼栋与房间总览、雷达实时画面、轨迹回放、报警规则与语音关键词、用户与角色目录五个页面，彻底删掉了登录后的 WebView 依赖。

3D 模型这块在 React Native 里用了一个只渲染纯本地 HTML 的轻量 WebView 跑 Three.js（`FBXLoader` + `OrbitControls`），只拉取学校静态资源路径下的 `.fbx` 模型文件，不碰网页端登录逻辑。

结果真机一打开 3D 页，画面里出现了一个光秃秃的蓝色方块。

## 三个连环低级坑：二次编码、枚举写反和丢弃 0

翻了一下服务器 Nginx 访问日志，半分钟就破案了。学校真实的 3D 模型文件只有 841 KB，路径里带中文括号。后端接口返回的 `modelUrl` 已经是百分号编码后的路径，客户端的 `resolveModelUrl` 又对着它调了一次 `encodeURI()`，把 `%E9` 编成了 `%25E9`，服务器直接回 404，而组件里我随手写了个失败时回退画蓝色占位方块的兜底，把 404 静默吞掉了。

修法很直白：先 `decodeURI()` 解一层再做一次 `encodeURI()`，并且删掉真实服务器模式下的占位方块回退，模型拉不到就直接把真实错误原因打在加载层上。

模型终于出来了，四个房间并排漂在深蓝背景里。但马上又撞上第二个问题：点具体楼层或者单个房间，画面里的四个房间纹丝不动，根本不会单独切过去。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/3d-campus-app-fbx-isolation-and-ota-signing/3d-isolation-enum-fix-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/3d-campus-app-fbx-isolation-and-ota-signing/3d-isolation-enum-fix-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="改前与改后对比图：改前因为二次 URL 编码 404、locationType 枚举写反且忽略 0、缺少场景树节点隐藏隔离，点击房间始终同时显示全部四个房间；改后对齐真实枚举 0 楼层、1 房间、4 全部，调用 showOnlySelectedModel 隐藏无关节点并复位 rotationY，再叠加 3D 设备图标与世界坐标人员点位。">
    </picture>
  </div>
  <figcaption>对比 Nginx 日志和桌面 Web 端源码后定位出的三条主因：二次编码、枚举写反与未隔离 FBX 子树。</figcaption>
</figure>

把手机 App 发出的请求和 Chrome 网页端在同一台服务器上的访问日志并排一比，差异立刻跳了出来：

```text
手机 App：  GET /api/location/get/location-shot?locationId=218&locationType=3  -> 200  68 bytes (data: null)
桌面网页端：GET /api/location/get/location-shot?locationId=218&locationType=0  -> 200 318 bytes (完整相机与偏移)
桌面网页端：GET /api/sys/device/loc?locationType=0&locationId=218              -> 200 430 bytes (3D 设备坐标)
```

原来这套系统的 `locationType` 并不是按树的层级从 1 递增到 4。翻开打包后的桌面端 JS，真实枚举是反着排的：

- `0` 是楼层（Floor）
- `1` 是房间（Room）
- `2` 是楼栋（Building）
- `3` 是区域（District）
- `4` 是全部区域（All Areas）

更糟的是，我在 `fetchRadarTrailPoints` 里顺手写了 `if (params.locationType)`。在 JavaScript 里 `0` 是 falsy，就算把楼层枚举改成 `0`，这句判断也会把 `locationType=0` 直接吞掉。改成 `!== undefined && !== null` 之后，视角接口、3D 设备坐标、轨迹回放和全校统计四组接口一次全通。统计页以前传了 `locationType=1`，难怪总觉得全校总数对不上，改成默认 `locationType=4` 后，再补上一排按全部区域、楼层、房间切换的筛选芯片，数据就完全对齐了。

## 用 Three.js 复刻网页端的分房隔离与 3D 设备点位

单靠相机飞镜还不够。看网页端代码才发现，这套模型文件是把四个房间拼在同一个 FBX 场景树里的：

- 全区总览时，`mainModel.rotation.y` 设为数据库 `map_model` 表里的 `-0.8`，整栋模型斜着展示四个房间。
- 切到具体楼层或房间时，网页端先调 `showOnlySelectedModel(mainModel, nodeName)`，把整个模型树全部设成 `visible = false`，再按原始节点名找到对应楼层或房间节点，把它的子树和所有父节点重新设成 `visible = true`。
- 接着把 `mainModel.rotation.y` 改回当前视角的 `shot.rotationY`（在测试校里各个楼层和房间都是 `0`），再把相机移动到 `(cameraX, cameraY, cameraZ)`、目标点对准 `(centerX, centerY, centerZ)`。

前端显示层我给房间名做了中英马三语翻译，所以特意把原始 FBX 节点名拆成一个独立的 `modelNodeName` 字段传给 Three.js，防止翻译后的中文名在场景树里找不到节点。

设备图标和实时人员坐标也按网页端的真实公式对齐了。`/api/sys/device/loc` 返回的是 `radarList` 和 `sensorList`，每台设备自带 `(mapX, mapY, mapZ)` 和雷达朝向角 `horizontalAngle`，切进房间时直接把白色拾音器圆盘和带扫描扇区的雷达模型摆进对应位置。雷达实时坐标与历史 `trail_point` 表里的 `(posX, posY, posZ)` 本身就是世界坐标，直接加上当前视角里的 `(trailOffsetX, trailOffsetY, trailOffsetZ)` 就能精准落在房间墙体内，不再做多余缩放。

为了避免再次改完直接盲发，我用 Playwright 起了个无头浏览器，直接把 `Model3DViewer.tsx` 里拼出来的同一份 HTML 模板喂进 Chromium，加载真实的 841 KB FBX 模型，依次切换全部区域、底层、一楼双房和单个房间并截图检查。第一遍跑 Playwright 就当场拦下一个正则转义报错：模板字符串里的 `\\-` 在字符类里写错位置触发了 `Range out of order in character class`。如果不跑这一步，发到真机上整个 3D 视图就会直接白屏。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/3d-campus-app-fbx-isolation-and-ota-signing/3d-fbx-room-isolation-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/3d-campus-app-fbx-isolation-and-ota-signing/3d-fbx-room-isolation-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="四宫格真模型渲染实测图：左上为全部区域四房间并排，右上为底层隔离视图含传感器圆盘、雷达扇区与红色人员目标，左下为一楼双房隔离视图，右下为单房间隔离聚焦与实时走动点位。">
    </picture>
  </div>
  <figcaption>Playwright 直接渲染组件模板的四组切换结果：节点隔离、旋转角复位、3D 设备图标与世界坐标目标全部对位。</figcaption>
</figure>

## 顺手补齐的几条实时链路与交互细节

在把网页端 chunk 源码通读一遍之后，还顺手抓出几处之前漏掉的体验问题：

1. **WebSocket 地址与环境传感器实时数值**：后端的 `/web-target-pos-addr`、`/web-alarm-msg-addr` 和 `/web-sensor-env-data-addr` 返回的都不是裸字符串，而是 `{ host, port, path }` 对象，需要按当前 HTTPS 门户重写协议与域名、在路径末尾拼上 `userId`，连上后再发 `{ deviceSnList }` 并每 30 秒发一次 `"ping"`。补上 `web-sensor-env-data-addr` 之后，设备页的每一台环境拾音器都能实时跳动 `PM2.5`、`PM10`、`TVOC`、`CO2`、甲醛和温湿度，不再只显示在线或离线两个字。
2. **规则列表与历史警报缺字段**：报警规则分布在 5 个接口里（复合规则、原子规则、雷达绑定、传感器绑定、规则组），全接齐后才不再显示 0 条；另外 `alarm_msg` 表里压根没有 `device_type` 列，之前按 `deviceType === 'radar'` 过滤把历史雷达警报全滤空了，改成按标题关键词、描述和设备 SN 联合归类后，历史警报一键定位轨迹回放立刻恢复正常。
3. **2D 兜底坐标居中与列表分页**：既然真实雷达点位是类似 `(-15.28, -33.96)` 这样的全局世界坐标，原来的 2D 网格把范围写死在 `-3m` 到 `+3m`，真机切到 2D 模式会把人点全压在边框角落里。给 2D 视图加了世界坐标自动居中缩放，并给警报中心补了底部加载更多分页。
4. **Android 弹窗声音通道**：最初建本地通知通道时漏写了 `sound: 'default'`，发测试通知也没绑 `channelId`，导致手机只静默进状态栏。Android 通知通道创建后不能原地改声音配置，必须换一个新通道 ID（`skks_urgent_alarm_v2`）并显式设 `MAX` 优先级与默认提示音，才能正常响铃弹横幅。

## 自建 Expo 签名 OTA 踩到的两个坑

整套 App 走的是公司 Linux 服务器自托管 Expo Updates 协议，不走 EAS 云端。原生指纹不变的情况下，改完 JS 和资源只要发布签名 manifest，手机 2 秒就能热更新到位。这个环节踩了两个打包期完全不报错、只在真机拉更新时炸掉的坑。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/3d-campus-app-fbx-isolation-and-ota-signing/ota-cert-and-manifest-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/3d-campus-app-fbx-isolation-and-ota-signing/ota-cert-and-manifest-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="自托管 Expo OTA 两个隐蔽故障与防护流程图：一是默认 openssl 自签证书缺少 Digital Signature 与 Code Signing 扩展导致 Android 客户端静默拒收，二是 OTA_BASE_URL 多拼路径前缀导致 launchAsset.url 返回 404；防护手段为单测检查证书扩展以及上线后同时校验 manifest 和真实 .hbc 下载地址。">
    </picture>
  </div>
  <figcaption>证书扩展缺失会静默失败，资源前缀拼重则会让 manifest 200 但包体 404，两项都要靠自动化校验守住。</figcaption>
</figure>

第一个坑在证书上。第一版 APK 装到真机上，手动点检查热更新怎么都没反应。把 `expo-updates` 的 `CertificateChain.kt` 翻出来对照，才发现客户端强制要求签名证书同时带有两项 X.509v3 关键扩展：

- `Key Usage: critical, Digital Signature`
- `Extended Key Usage: critical, Code Signing`（OID `1.3.6.1.5.5.7.3.3`）

平时随手跑 `openssl req -x509` 生成的默认自签证书不带这两项，服务端签名能跑通，`curl` 看 `expo-signature` 头也在，但手机端验链直接拒收。重签证书、升一次原生运行时重打 APK 后，顺手把证书解析写进了 `tests/otaCert.test.ts`，以后每次 PR 都会自动核对这两项扩展。

第二个坑出现在发 `v1.3.0` 热更新的最后一步。发布脚本里 `scripts/ota.mjs` 已经会自动把资源相对路径拼成 `/uploads/.../ota/files/<hash>.hbc`，我传 `OTA_BASE_URL` 时顺手带了路径前缀，发完用 `curl` 看了一眼 manifest 里的 `launchAsset.url`，一眼就抓到里面多拼了一段重复目录。如果只看 `GET /update` 返回 200 就收工，手机点更新时下载 `.hbc` 会直接 404。把 `OTA_BASE_URL` 改回纯域名重新签名发布，再从 manifest JSON 里抽出 `launchAsset.url` 做一次 `HEAD` 确认返回 `HTTP/2 200` 和 4.97 MB 包体，才算真正放行。

## 还有两件事留到后面

- 后台离线熄屏强推（FCM）的轻量 Python sidecar 已经在公司测试环境跑通，生产校端需要现场确认后再接 Nginx 反代，并且还要在 Firebase 建项目补上 `google-services.json` 和服务端凭据。
- 目前录音回放拿的是警报触发后 30 秒的现场音频，触发前滚动缓存还需要等硬件侧和后端接口一起打开。
