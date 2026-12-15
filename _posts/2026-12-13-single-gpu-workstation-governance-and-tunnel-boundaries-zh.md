---
layout: post
date: 2026-12-13 23:15:00 +0800
project: Infra & GPU Ops
description: "单卡 20 GB 显存工作站跑起十余个团队服务后的治理笔记：不打断在线推理安全调优显存释放、三层公网/内网/VPN 安全边界划分，以及 Nginx 子路径迁移时的 ^~ 优先级坑。"
ref: single-gpu-workstation-governance-and-tunnel-boundaries
lang: zh-Hans
title: "单卡 20 GB 显存工作站跑 15+ 团队服务：显存争抢、隧道边界与 Nginx 路由排坑"
tags: [Linux, Docker, GPU, Nginx, Cloudflare]
image: /assets/og/single-gpu-workstation-governance-and-tunnel-boundaries-zh.png
---

> **脱敏说明**：本文中的主机地址、域名、目录名、产品型号与场景名称均已做泛化脱敏处理，不涉及具体企业、客户或内部业务数据。

上一篇 [共享 20 GB 显存主机隔离记]({% post_url 2026-12-05-shared-gpu-isolated-stack-zh %}) 写过如何在同一台工作站上把个人大模型跑进独立端口。后来这台机器（内网 `192.168.x.x`，WireGuard VPN `10.x.0.1`）陆续叠了超过 15 个团队服务：报价 ERP、CRM、密码库、PDF 工具箱、NAS 全文搜索、宣传图工坊、媒体库、工作流引擎、3D 展示网关和 CAD 算量工具。

跑顺以后做了一次全机盘点，集中遇到三个很实际的运维问题：显存被占满、团队抱怨记不住端口和自签证书、以及 Nginx 迁路径时的路由优先级冲突。

## 1. 释放显存前先看 GPU 利用率，别强杀在跑的任务

宣传图工坊在调度 ComfyUI 出图前会检查 `nvidia-smi`，空闲显存低于 `8000 MiB` 就一直排队。盘点时发现显存占到了 `19,700 MiB / 20,475 MiB`，大头是个人隔离实例 `ollama-personal`（`127.0.0.1:11435`）里常驻的 26B 模型。

动手前先确认一眼实时负载，幸好没直接重启服务：

```bash
nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total --format=csv,noheader
# 92 %, 19700 MiB, 20475 MiB
```

GPU 算力利用率持续保持在 89% 到 98%，`/api/ps` 里的 `expires_at` 也在不断后推，说明个人后台正在跑离线批量推理。稳妥的做法是：

1. 先把用户级 systemd 单元里的 `OLLAMA_KEEP_ALIVE` 从 `5m` 改成 `2m`，只跑 `systemctl --user daemon-reload` 不重启进程，让当前推理跑完闲置两分钟后自动释放显存。
2. 夜间批处理脚本继续套 `flock /tmp/gpu_job.lock` 防止和渲染抢卡，同时清理掉历史遗留处于 `failed` 状态的瞬态单元（`systemctl --user reset-failed`），保持状态监控干净。

## 2. 三层访问边界：谁走公网隧道，谁死锁内网

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/single-gpu-workstation-governance-and-tunnel-boundaries/three-tier-boundaries-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/single-gpu-workstation-governance-and-tunnel-boundaries/three-tier-boundaries-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="单台 20 GB 显卡主机 15+ 服务的三层网络边界图：公网展示、强鉴权团队应用、纯内网与 VPN 隔离，以及显存释放与 Nginx ^~ 优先级修复">
    </picture>
  </div>
  <figcaption>15+ 服务按鉴权能力划分的三层访问边界，以及后台推理显存自动释放与 Nginx <code>^~</code> 路由修复。</figcaption>
</figure>

同事日常最头疼两件事：要记十几个端口号，以及在手机上用密码库之前还得先手工安装内网自签根证书。但如果为了省事把服务全挂到 Cloudflare Tunnel 上，那些本身不带登录鉴权的工具就相当于在公网裸奔。

按鉴权能力拆成三层最省心：

| 层级 | 访问通道 | 代表服务 | 原因 |
| :--- | :--- | :--- | :--- |
| 对外展示层 | Cloudflare Tunnel 公网直开 | 3D 展示大厅、产品资料中心、在线体验页 | 给客户看和印刷二维码，天然公开 |
| 团队强鉴权层 | Cloudflare Tunnel + 应用登录 | ERP、CRM、密码库等 | 自带账号密码验证，顺便直接用边缘正规 HTTPS 证书，彻底省掉自签根证书安装步骤 |
| 纯内网 / VPN 层 | 仅限 `192.168.x.x` 或 `10.x.0.1` | Samba NAS、NAS 改密门户、全文搜索、draw.io、生图工坊、CAD 算量、监控看板 | 无登录鉴权或偏大文件本地 IO，绝不暴露到公网 |

重构门户页面时还发现一个隐藏坑：原来的门户 HTML 直接拿 `location.hostname + ":" + port` 拼接所有卡片链接。这在内网 IP 访问时没问题，一旦门户本身换成 HTTPS 域名打开，内网卡片就会拼出错误的 `https://work.example.com:8097`。正确的写法是公网卡片写死子域名，纯内网卡片显式支持在内网 IP 和 VPN IP 之间一键切换。

## 3. 根路径迁往 `/p/.../` 时的 Nginx `^~` 优先级坑

展示网关最初把一套老 3D 场景（**场景 A**）直接挂在根路径 `/`，其余新场景用通用正则动态挂载：

```nginx
location ~ ^/p/([a-z0-9_-]+)$ { return 301 /p/$1/; }
location ~ ^/p/([a-z0-9_-]+)/$ { rewrite ^/p/([a-z0-9_-]+)/$ /p/$1/index.html last; }
location ~ ^/p/([a-z0-9_-]+)/assets/(.+)$ { alias /usr/share/nginx/projects/$1/site/assets/$2; }
location ~ ^/p/([a-z0-9_-]+)/(.+)$ { alias /usr/share/nginx/projects/$1/site/$2; }
```

这次把 `/` 让出来做统一展示总门户，要把 **场景 A** 迁到 `/p/scene-a/`。因为场景 A 的静态目录独立在项目根目录之外，如果只写普通的 `location /p/scene-a/`，Nginx 在匹配阶段会被后面的正则 `location ~ ^/p/([a-z0-9_-]+)/(.+)$` 截胡，去 `projects/scene-a/site/` 找文件结果返回 `404`。

在迁入路径前面加上 `^~` 阻止正则抢占就解决了：

```nginx
location = /p/scene-a { return 301 /p/scene-a/; }
location ^~ /p/scene-a/assets/ { alias /usr/share/nginx/scene_a/assets/; expires 7d; }
location ^~ /p/scene-a/ { alias /usr/share/nginx/scene_a/; index index.html; try_files $uri $uri/ =404; }
```

重启容器并重生成对应的单场景二维码后，`/` 总门户、`/p/scene-a/` 以及原有的通用 `/p/<slug>/` 动态目录全部互不干扰。
