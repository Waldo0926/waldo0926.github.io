---
layout: post
date: 2026-12-05 17:30:00 +0800
project: Infra & GPU Ops
description: "一台 20GB 显存的共享 Linux 主机上，用用户级 systemd 隔离第二套 Ollama、为 4K 渲染留显存、无 Shell 反向 SSH 隧道，以及拉取式异地备份和完整性校验"
ref: shared-gpu-isolated-stack
lang: zh-Hans
source_checked: 2026-12-05
title: "在一台共享的 20GB 显存主机上，把个人大模型、隧道和异地备份隔离开"
tags: [Linux, SSH, Ollama, Backup, Docker]
image: /assets/og/shared-gpu-isolated-stack-zh.png
---

最近手头多了一台 20 核、62 GB 内存、带一张 20 GB 显存显卡的 Linux 工作站。这台机器平时还要跑 4K 渲染和视频处理，我打算把 VPS 上 Monash Hub 和微信问答机器人里几项吃算力或容易被官网拦的活挪过来，前提是不能把机器上原本的东西搞乱。

和写[家里服务器 SSH]({% post_url 2026-11-19-ssh-home-servers-zh %}) 那篇一样，真实地址、端口、账号名和内部路径都不写。脱敏后的脚本和配置模板放在 [isolated-local-ai-gateway](https://github.com/Waldo0926/isolated-local-ai-gateway) 和 [personal-infra-dr-suite](https://github.com/Waldo0926/personal-infra-dr-suite)。

## 先确认重启会不会失联

刚连上去就看到两个问题：内核显卡驱动和用户态 NVML 版本不一致，`nvidia-smi` 和新建 `--gpus all` 的容器都会报错；`ps aux` 里还挂着一个上个月留下来的桌面 Firefox，一直占着 141% CPU。

本来想重启一次顺手把驱动对齐，又怕主机重启后停在显示器的密码界面，远程进不去。动手前先挨个查了：`lsblk` 显示两块盘都是普通 `ext4`，没有 LUKS 磁盘加密；`ssh.socket`、WireGuard、Docker 和有线网卡的 `autoconnect` 都是启用的；当前用户也开了 `Linger=yes`。屏幕上的密码框只是桌面登录界面，后台服务开机自己就会起来。

最后也没立刻重启。后台当时正在跑 4K 视频批处理，不想打断；用 `OLLAMA_HOST=127.0.0.1:11435` 试了一下，宿主机上的用户级 Ollama 直接走 CUDA 运行库就能认出整张 20 GB 显卡。先把那个挂死的 Firefox 杀掉，剩下的活就可以继续干。

## 单独隔一套出来，顺便给 4K 渲染留显存

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/shared-gpu-isolated-stack/architecture-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/shared-gpu-isolated-stack/architecture-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="共享 20 GB GPU 工作站隔离架构图：左侧公网 Cloud VPS 与 nologin 隧道账号，右侧工作站内仅监听 127.0.0.1 的个人栈与互不干扰的系统模型及 4K 渲染任务">
    </picture>
  </div>
  <figcaption>公网 VPS、工作站个人隔离栈（仅绑 <code>127.0.0.1</code>）以及同机原有任务之间的网络与显存边界。</figcaption>
</figure>

机器上原来就有一套系统级 Ollama 和 Open WebUI。如果直接把我的模型和知识库放进去，模型列表和聊天记录全会混在一起。

我把个人用的东西全放进单独的目录，端口都只绑在 `127.0.0.1`，局域网里扫不到：

- 用用户级 `systemd` 单独起第二套 Ollama，监听 `127.0.0.1:11435`，`OLLAMA_MODELS` 指到自己的目录。
- 单独起一个 Open WebUI 容器监听 `127.0.0.1:3012`，只连 `11435`；另起一个用 SQLite 的 Uptime Kuma 监听 `127.0.0.1:3011`。在笔记本上跑一条 `ssh -N -L` 端口转发就能全部打开。
- 从 VPS 同步过来的问答机器人 SQLite 知识库里有 115 条人工问答和 11,000 多条官方指南分段，写了个脚本按来源导出成十几份不超过 1.8 MB 的 Markdown，直接导进个人知识库。

模型没往 20 GB 顶格选。这档显存虽然能塞进 18.5 GB 的 `qwen3:30b-a3b`，但同机跑一次 4K Cycles 渲染一般要占 5 到 9 GB，撞上就会 `CUDA OOM`。最后主力选了约 9.3 GB 的 `qwen3:14b`，留一个 4.7 GB 的 `qwen2.5:7b` 备用，同时设了 `OLLAMA_KEEP_ALIVE=5m` 和 `OLLAMA_MAX_LOADED_MODELS=1`。五分钟没请求显存就释放掉，就算刚好碰到渲染也还能留出约 10 GB。

## 不动全局 SSH 配置的反向隧道

VPS 上的脚本和机器人要调本地的 `11435` 模型接口和现成的 SearXNG 搜索，但工作站这边不想开公网入站端口，所以从工作站主动往 VPS 建一条反向 SSH 隧道。

刚启起来就报 `remote port forwarding failed`。查了 VPS 的 `/etc/ssh/sshd_config.d/`，以前加固时全局写死了 `AllowTcpForwarding no`。

不想为了这条隧道放开全局设置，就在 VPS 上单建了一个 `/usr/sbin/nologin` 账号，只在单独的 `sshd_config.d` 文件里给这一个用户开远程转发：

```sshdconfig
Match User tunnel-svc
    AllowTcpForwarding remote
    GatewayPorts no
    PermitListen 127.0.0.1:11435 127.0.0.1:18888
    X11Forwarding no
    PermitTTY no
```

公钥前面也加上 `restrict,port-forwarding,permitlisten="127.0.0.1:11435",permitlisten="127.0.0.1:18888"`。这个账号进不了 Shell，两边有一边改错了也不会多放开别的端口。

## 跑了一次实测，没敢切线上主路由

隧道通了之后，我在 VPS 上直接调 `11435` 和 `18888` 测了一轮。SearXNG 搜索是毫秒级返回，`qwen2.5:7b` 第一次冷启动却花了 34 秒，生成速度只有 `11.4 tokens/s`。同一台机器在显卡空闲时跑本地模型是 `95 tokens/s` 以上。

当时后台的 4K 视频扩散模型正把卡吃满。微信公众号被动回复有 5 秒超时，不先检查显卡空不空闲就把线上主流量切过去，肯定经常超时。现在这条通道只用来跑离线评测、夜间翻译，以及云端免费接口报 429 时的备用。

## 异地拉取备份和完整性校验

以前 Monash Hub 的 PostgreSQL 备份和微信机器人的 `kb.sqlite` 备份都存在 VPS 自己盘里，盘坏了就一起没了。

这次改成工作站每天凌晨五点用单独的密钥去 VPS 上拉，VPS 这边不存任何连回工作站的凭据。拉 `kb.sqlite` 时也没有直接拷贝正在写入的文件，而是先在 VPS 端调 Python 自带的 `sqlite3.Connection.backup()` 导出一份在线快照再同步，避免 WAL 模式下拷出残缺数据。

拉完紧跟着跑校验脚本：`.sql.gz` 走一遍完整 `gzip` 解压检查 CRC，`.sqlite` 逐个跑 `PRAGMA integrity_check`。第一次拉下来的 113 MB PostgreSQL 备份（解压约 608 MB）和三份 SQLite 全部过了校验。另外宿主机没装 `git`，就用 `alpine/git` 容器顺手把 GitHub 账号下 37 个公开仓库做了裸镜像（`git clone --mirror`），一共占 84 MB，排在每周日凌晨自动更新。

这套配置今天刚跑通。等后台这批 4K 视频跑完，我会单独测一次显卡空闲时 `qwen3:14b` 关掉思考模式的响应时间；找个空闲窗口再重启一次主机，把内核驱动和 NVML 版本对上。
