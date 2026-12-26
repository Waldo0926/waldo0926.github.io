---
layout: post
date: 2026-12-15 01:05:00 +0800
project: Infra & GPU Ops
description: "零构建把预编译静态站接上 Cloudflare Pages、切 DNS 前读一遍 Nginx 配置避开私有子路径误切，以及顺手解决的 cron D-Bus 假报警与 fstab 旧 UUID 磁盘告警。"
ref: cloudflare-pages-static-offload-and-linux-hygiene
lang: zh-Hans
title: "把静态站迁上 Cloudflare Pages，以及切 DNS 前拦下的一次运维踩坑"
tags: [Cloudflare Pages, Nginx, Linux, systemd, DevOps]
image: /assets/og/cloudflare-pages-static-offload-and-linux-hygiene-zh.png
---

> **域名迁移说明（2026-12-20）**：本博客与工具文档站现已分别由 `blog.secureview.tech`、`docs.secureview.tech` 迁移至 [sxwen.com](https://sxwen.com) 与 [docs.sxwen.com](https://docs.sxwen.com)（旧子域名已做 301 跳转）；下文记录的 Cloudflare Pages 静态分支托管架构保持不变。

> **脱敏说明**：本文中的主机名、具体公网地址与账号标识均已做泛化处理，公开仓库与域名结构与实际工程配置一致。

把完全没有后端的纯静态 HTML 站点留在应用 VPS 上，不仅白白消耗硬盘同步和 Nginx 流量，还得一直维护 Certbot 续期和定时拉取脚本。最近整理四台服务器的分工时，趁机把静态站点和冗余配置顺手收了一遍。

原本以为只是几分钟改个 DNS 记录的事，动手前多看了一眼 Nginx 配置却拦下了一次险些把私有站点一起切走的失误；顺着检查其余机器时，还挖出两个默默跑了很久的 Linux 经典小毛病。

## 1. 直接接入预编译产物分支（`gh-pages` 与 `site`），零二次构建

工具文档站（`docs.secureview.tech`）和本博客（`blog.secureview.tech`）之前在 GitHub Actions 里都已经做好了完整的构建链路：

- `monash-tools-docs` 会把 Astro Starlight 编译产物推到 `gh-pages` 分支，并且构建过程里会顺带拉取 Chrome 扩展仓库打好 `downloads/monash-attendance-helper.zip`。
- `waldo0926.github.io` 会用 Jekyll 把静态站点生成到独立的 `site` 分支，用来把自定义域名和原 `waldo0926.github.io` 主页分开。

如果在 Cloudflare Pages 里直接连 `main` 分支重跑构建命令，既拿不到文档流水线里跨仓库打包好的扩展压缩包，又容易跟已有配置打架。最稳妥的做法是让 Cloudflare Pages **直接挂到编译完成分支**（文档选 `gh-pages`，博客选 `site`），构建命令留空、输出目录写 `/`，相当于直接由 Cloudflare 全球节点接管 CI 已经验证过的静态产物。

切换前先分别用 `dig @1.1.1.1` 查权威解析，并用 `curl --resolve` 直接压测 Cloudflare 边缘 IP。确认安装脚本 `install.sh`（带 `application/x-sh`）、`.zip` 下载包以及博客首页全部稳定吐出 `HTTP/2 200` 且响应头出现 `server: cloudflare` 之后（哪怕本机路由器本地 DNS 缓存还停在旧 TTL 上也不影响验证），才上 VPS 去掉 `/opt/blog/sync.sh` 的定时任务并下线两个 Nginx 虚拟主机。值得一提的是，文档站源码目录 `repo/` 的 10 分钟定时 `git pull` 被刻意保留了下来，因为 `wechat-bot` 依然靠它每 6 小时把最新公开中文文档增量灌进 RAG 检索库。

## 2. 切域名前翻看 Nginx，及时拦下私有子路径误切

本来还打算顺手把纯前端工具 `ed-web` 所在的域名 `monashed.secureview.tech` 一起迁出 VPS。好在动手前先完整读了一遍 `/etc/nginx/sites-available/monashed`，立刻发现这个域名其实是个混合配置：

- **根路径 `/`**：托管的是每小时自动更新的私有学习汇总页，前面挡着 `auth_basic` 账号密码认证、`noindex` 禁止收录头和限流规则；
- **子路径 `location ^~ /app/`**：只有这一层专门写了 `auth_basic off;`，放行完全运行在用户浏览器端、零后端依赖的 `ed-web`。

如果当时图省事直接把整条域名的 A 记录改成 Cloudflare Pages CNAME，私有汇总站会当场失效，连带 `/app/` 路径也会 404。最后的方案是保留 `monashed.secureview.tech` 继续待在 VPS 上保护根路径，同时给 `ed-web` 单独加上 `.github/workflows/pages.yml` 并开启 `GitHub Actions` 发布源，先免费多出 `waldo0926.github.io/ed-web/` 作为不依赖 VPS 的公开镜像入口。

## 3. 巡检顺带治好的两个典型 Linux 隐患

做完站点切换后对几台主机过了一遍状态检查，又抓出两个之前被忽略的问题：

1. **cron 每 15 分钟报一次假故障**：多节点巡检脚本在手工 SSH 终端下全绿，一进 cron 就稳定报两项用户级 systemd 服务 `[FAIL]`，错误都是 `Failed to connect to bus: No medium found`。原因很典型：cron 启动时的精简环境变量里缺少 `XDG_RUNTIME_DIR` 和 `DBUS_SESSION_BUS_ADDRESS`，导致 `systemctl --user is-active` 根本连不上用户总线。在脚本检测函数里显式补全 `/run/user/<uid>` 与 `unix:path=/run/user/<uid>/bus` 之后，模拟 `env -i` 空环境立刻恢复全绿。
2. **128 GB 固态闲置未挂，根目录却涨到 85%**：另一台只有 3.7 GB 内存的备用小主机根目录只剩 4.1 GB 可用空间，但 `lsblk` 一看，机箱里其实挂着一块 119.2 GB 的 ext4 分区 `/dev/sdb1`。查看 `/etc/fstab` 才发现，里面的 `/data` 挂载项还写着换盘前淘汰掉的旧硬盘 UUID，导致新盘一直没自动挂上。

先把 `/etc/fstab` 备份并替换成 `/dev/sdb1` 真实的 UUID，执行 `systemctl daemon-reload && mount /data` 后立刻释放出可用空间（117 GB 总容量，剩余 55 GB）；接着用 `journalctl --vacuum-size=150M` 清理掉 1 GB 过期系统日志与 `apt`/`pip`/`uv` 缓存，并把根目录下一份不再运行的 4.9 GB 旧备份目录**无损迁移**到 `/data` 下归档。一番整理后，没有删任何原有数据，系统盘占用率直接从 **85%（剩 4.1 GB）降回 60%（剩 11 GB）**。
