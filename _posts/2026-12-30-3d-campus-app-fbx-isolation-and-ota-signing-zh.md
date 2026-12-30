---
layout: post
date: 2026-12-30 01:40:00 +0800
project: Web & Showcase
description: "给一套只有桌面网页后台的校园 3D 雷达安防系统写 Expo 配套手机 App，记录从二次编码 404、locationType 枚举写反、Three.js 分房隔离到自托管 Expo 签名热更新证书排查的过程。"
ref: 3d-campus-app-fbx-isolation-and-ota-signing
lang: zh-Hans
source_checked: 2026-12-30
title: "给校园 3D 雷达安防系统写手机 App：从 404 蓝方块、枚举写反到分房隔离和自建 OTA"
tags: [React Native, Expo, Three.js, WebSocket, OTA]
image: /assets/og/3d-campus-app-fbx-isolation-and-ota-signing-zh.png
---

> **脱敏说明**：本文已隐去实习公司名称、学校名称、服务器域名、内网 IP 与设备编号，代码示例与渲染图均已做通用脱敏处理。

公司有一套部署在学校宿舍的隐私区防霸凌安防系统，卫生间、熨衣房、行李房这些不能装摄像头的位置，装的是 60GHz 毫米波雷达和带烟雾、语音关键词识别的环境拾音器。原有系统只有一套桌面 Web 大屏，值班舍监用手机看警报时得来回缩放页面，连登录验证码都很不好点。

我照着公司现有内部 App 的 Expo 架构写了一套配套手机端，把警报处置、触发后 30 秒现场 WAV 录音播放、烟雾实测数值、关键词词库管理、PDF 报表导出、3D 楼栋模型和自托管签名热更新接了进来。代码在离线演示模式下跑通之后，一连上真实学校服务器，真机上立刻冒出了一堆接口和渲染对不上的问题。

## 先扔掉 WebView 套壳，把 3D 模型搬进原生页

第一版图省事，直接拿 WebView 打开桌面网页端的 3D 总览、轨迹回放和规则管理页，以为在页面加载前注入 token 就能跳过登录。装到真机一试就不行：老网页端在前端路由初始化时会重新核对自己的登录态，点进二级页面还是会跳回带图形验证码的登录框。

与其去绕老前端的路由守卫，不如直接照着后端接口重写成原生页面。拆完之后一共做了楼栋与房间总览、雷达实时画面、轨迹回放、报警规则与语音关键词、用户与角色目录五个页面，登录之后不再套 WebView 打开网页端。

3D 模型这块在 React Native 里留了一个只加载本地 HTML 的轻量 WebView 跑 Three.js（`FBXLoader` 加 `OrbitControls`），只负责拉取学校静态目录下的 `.fbx` 模型文件并接收原生端发来的消息，不碰网页端登录逻辑。

## 蓝方块、枚举写反和 0 被当成空值

真机第一次打开 3D 页，画面里只出现了一个蓝色方块。看了一眼服务器 Nginx 访问日志就知道原因了：学校真实的 3D 模型文件只有 841 KB，文件名里带中文括号，后端接口返回的 `modelUrl` 已经是百分号编码后的路径，客户端的 `resolveModelUrl` 又对着它调了一次 `encodeURI()`，把 `%E9` 编成了 `%25E9`。Nginx 直接返回 404，我之前在加载失败分支里随手画了个蓝色占位方块，顺手把 404 吞掉了。

修法很直接，先 `decodeURI()` 解一层再 `encodeURI()`，同时删掉实网模式下的占位方块回退，模型拉不到就在加载层把真实报错显示出来。

模型出来以后，四个房间并排漂在深蓝背景里。但点具体楼层或者单个房间时，画面里的四个房间纹丝不动，根本不会切过去。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/3d-campus-app-fbx-isolation-and-ota-signing/3d-isolation-enum-fix-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/3d-campus-app-fbx-isolation-and-ota-signing/3d-isolation-enum-fix-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="改前与改后对比图：改前因为二次 URL 编码 404、locationType 枚举写反且忽略 0、缺少场景树节点隐藏隔离，点击房间始终同时显示全部四个房间；改后对齐真实枚举 0 楼层、1 房间、4 全部，调用 showOnlySelectedModel 隐藏无关节点并复位 rotationY，再叠加 3D 设备图标与世界坐标人员点位。">
    </picture>
  </div>
  <figcaption>对比 Nginx 日志和桌面 Web 端源码后定位出的几处原因：二次编码、枚举写反和未隔离 FBX 子树。</figcaption>
</figure>

把手机 App 和 Chrome 网页端在同一台服务器上的访问日志并排放在一起，差异一眼就能看出来：

```text
手机 App：  GET /api/location/get/location-shot?locationId=218&locationType=3  -> 200  68 bytes (data: null)
桌面网页端：GET /api/location/get/location-shot?locationId=218&locationType=0  -> 200 318 bytes (完整相机与偏移)
桌面网页端：GET /api/sys/device/loc?locationType=0&locationId=218              -> 200 430 bytes (3D 设备坐标)
```

这套系统的 `locationType` 不是按树层级从 1 递增到 4。翻开打包后的桌面端 JS，实际枚举是反着排的：

- `0` 是楼层（Floor）
- `1` 是房间（Room）
- `2` 是楼栋（Building）
- `3` 是区域（District）
- `4` 是全部区域（All Areas）

另外我在 `fetchRadarTrailPoints` 里顺手写了 `if (params.locationType)`。在 JavaScript 里 `0` 会被当成 false，就算把楼层枚举改成 `0`，这句判断还是会把 `locationType=0` 吞掉。把所有判断改成 `!== undefined && !== null` 之后，视角接口、3D 设备坐标、轨迹回放和全校统计四组接口才全部返回正常数据。统计页以前默认传了 `locationType=1`，全校总数一直对不上，改成默认 `locationType=4` 并加上全部区域、楼层、房间筛选标签后，数值就和网页端一致了。

## 用 Three.js 复刻网页端的分房隔离与 3D 设备点位

只挪相机位置还不够。读完桌面端代码才知道，四个房间全拼在同一份 FBX 场景树里：

- 选全部区域时，`mainModel.rotation.y` 用的是数据库 `map_model` 表里的 `-0.8`，整栋模型斜着摆出四个房间。
- 选具体楼层或房间时，网页端先调 `showOnlySelectedModel(mainModel, nodeName)`，把整个模型树全部设成 `visible = false`，再按原始节点名找到目标节点，把它的子树和所有父节点重新设成 `visible = true`。
- 接着把 `mainModel.rotation.y` 改回当前视角的 `shot.rotationY`（测试校里各个楼层和房间都是 `0`），再把相机移到 `(cameraX, cameraY, cameraZ)`、目标点对准 `(centerX, centerY, centerZ)`。

界面上我对房间名做了中英马三语显示，所以把原始 FBX 节点名拆成单独的 `modelNodeName` 传给 Three.js，避免翻译后的中文名在场景树里匹配不到节点。

设备图标和实时人员坐标也照着网页端的算法改了一遍。`/api/sys/device/loc` 返回 `radarList` 和 `sensorList`，每台设备自带 `(mapX, mapY, mapZ)` 和雷达朝向角 `horizontalAngle`，切进房间时直接把拾音器圆盘和带扫描扇区的雷达画在对应位置。雷达推送与历史 `trail_point` 表里的 `(posX, posY, posZ)` 本身就是世界坐标，直接加上当前视角的 `(trailOffsetX, trailOffsetY, trailOffsetZ)` 就能落在房间墙体内，不需要额外缩放。

发包之前我用 Playwright 起了无头 Chromium，直接把 `Model3DViewer.tsx` 拼出来的同一份 HTML 模板灌进去，加载真实的 841 KB FBX 模型，依次切换全部区域、底层、一楼双房和单个房间并截图检查。第一遍跑 Playwright 就拦下了一个正则转义报错：模板字符串里的 `\\-` 放错位置触发了 `Range out of order in character class`。没跑这一步的话，发到真机上整个 3D 页面就会白屏。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/3d-campus-app-fbx-isolation-and-ota-signing/3d-fbx-room-isolation-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/3d-campus-app-fbx-isolation-and-ota-signing/3d-fbx-room-isolation-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="四宫格真模型渲染实测图：左上为全部区域四房间并排，右上为底层隔离视图含传感器圆盘、雷达扇区与红色人员目标，左下为一楼双房隔离视图，右下为单房间隔离聚焦与实时走动点位。">
    </picture>
  </div>
  <figcaption>Playwright 直接渲染组件模板的四组切换结果：节点隔离、旋转角复位、3D 设备图标和世界坐标目标都对上了位置。</figcaption>
</figure>

## 顺手查出来的几处接口和通知问题

通读完网页端源码后，又翻出几处离线演示模式测不出来的问题。

后端的 `/web-target-pos-addr`、`/web-alarm-msg-addr` 和 `/web-sensor-env-data-addr` 返回的都不是纯 URL 字符串，而是 `{ host, port, path }` 对象，要按当前 HTTPS 门户重写协议与域名并在路径末尾拼上 `userId`，连上后再发 `{ deviceSnList }` 且每 30 秒发一次 `"ping"`。把 `web-sensor-env-data-addr` 接进 `DataProvider` 后，设备页里的每一台拾音器都能实时显示 `PM2.5`、`PM10`、`TVOC`、`CO2`、甲醛和温湿度，不再只显示在线或离线。

报警规则页之前显示 0 条，是因为规则分散在复合规则、原子规则、雷达绑定、传感器绑定和规则组 5 个接口里，之前只调了其中错误的旧路径。轨迹回放页显示没有近期雷达警报，则是因为 `alarm_msg` 表压根没有 `device_type` 列，前端按 `deviceType === 'radar'` 过滤把历史雷达警报全滤空了。改成根据标题关键词、描述和雷达 SN 联合归类后，历史警报就能正常列出来并一键回放。

真实雷达点位是类似 `(-15.28, -33.96)` 的世界坐标，原来的 2D 网格把范围写死在 `-3m` 到 `+3m`，真机切到 2D 视图会把人点全挤在边框角落里。给 2D 视图补了按实际点位自动居中缩放，警报中心底部也补了分页加载更多，不再卡死在 60 条。

本地通知测试时手机只进状态栏、没有弹窗和声音，查下来是最初建通知通道时漏写了 `sound: 'default'`，触发本地通知也没指定 `channelId`。Android 通知通道建好之后没法原地改声音属性，必须换一个新的通道 ID（`skks_urgent_alarm_v2`）并显式设 `MAX` 优先级与默认提示音，横幅和响铃才会生效。

## 自建 Expo 热更新的证书和路径问题

这套 App 走的是公司 Linux 服务器自托管 Expo Updates，不走 EAS。原生指纹不变时，改完 JS 和资源只要发一份签名 manifest，手机几秒就能热更新。发版时撞上了两个构建期不报错、只在真机拉更新时才暴露的毛病。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/3d-campus-app-fbx-isolation-and-ota-signing/ota-cert-and-manifest-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/3d-campus-app-fbx-isolation-and-ota-signing/ota-cert-and-manifest-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="自托管 Expo OTA 两个隐蔽故障与防护流程图：一是默认 openssl 自签证书缺少 Digital Signature 与 Code Signing 扩展导致 Android 客户端静默拒收，二是 OTA_BASE_URL 多拼路径前缀导致 launchAsset.url 返回 404；防护手段为单测检查证书扩展以及上线后同时校验 manifest 和真实 .hbc 下载地址。">
    </picture>
  </div>
  <figcaption>证书扩展缺失会在手机端静默拒收，路径前缀拼重则会导致 manifest 返回 200 但包体 404。</figcaption>
</figure>

第一版 APK 装到真机后，点检查热更新没有任何提示。翻了 `expo-updates` 的 `CertificateChain.kt`，客户端强制要求签名证书同时带有两项 X.509v3 关键扩展：

- `Key Usage: critical, Digital Signature`
- `Extended Key Usage: critical, Code Signing`（OID `1.3.6.1.5.5.7.3.3`）

直接跑 `openssl req -x509` 签出来的普通证书不带这两项。服务端能正常签名，`curl` 看 `expo-signature` 也在，但 Android 端验链时直接拒收。重新签发合规证书并升一次原生运行时重打 APK 之后，我把证书字段检查写进了 `tests/otaCert.test.ts`，以后每次 PR 都会校验这两项扩展。

发 `v1.3.0` 热更新时又遇到一次路径拼重。`scripts/ota.mjs` 生成 manifest 时会自动把资源路径拼成 `/uploads/.../ota/files/<hash>.hbc`，传环境变量 `OTA_BASE_URL` 时我顺手把 `/uploads/.../ota` 也带了进去，结果 `launchAsset.url` 里多出一截重复路径。如果只核对 `GET /update` 返回 200 就结束，手机下载 `.hbc` 时会直接 404。把 `OTA_BASE_URL` 改回纯域名重新签名发布，再抽出 manifest 里的 `launchAsset.url` 做 `HEAD` 确认返回 `HTTP/2 200` 和 4.97 MB 包体，手机端才顺利拿到更新。

## 离线推送和录音的现状

负责熄屏强推（FCM）的轻量 Python sidecar 已经在公司测试环境跑通，生产校端要等现场确认后再接 Nginx 反代，同时还需要在 Firebase 建项目补上 `google-services.json` 和服务端凭据。音频回放目前拿的是警报触发后 30 秒的现场录音，触发前的滚动缓冲录音要等硬件侧和后端接口一起开放。
