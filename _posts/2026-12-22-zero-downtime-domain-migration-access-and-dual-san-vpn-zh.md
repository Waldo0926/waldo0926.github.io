---
layout: post
date: 2026-12-22 18:00:00 +0800
project: Infra & GPU Ops
description: "记录我把 21 个自托管 Web 服务迁到同一个域名下、给 5 个无原生登录的内部工具加上 Cloudflare Access 邮箱 OTP、在 Samba 旁加网页版 NAS，以及准备双 SAN 证书平滑迁移 VPN 域名的过程。"
ref: zero-downtime-domain-migration-access-and-dual-san-vpn
lang: zh-Hans
title: "多域名统一迁移、Cloudflare Access 保护、网页版 NAS 与双 SAN VPN 零停机实践"
tags: [Cloudflare, Zero-Trust, VPN, Docker, Linux, Self-Hosting]
image: /assets/og/zero-downtime-domain-migration-access-and-dual-san-vpn-zh.png
---

> **脱敏说明**：本文中的域名、网段、目录名、账号名与隧道编号均已替换为文档占位符（`corp.example`、`legacy.example`、`192.0.2.x`、`10.x.0.1`），不包含任何真实机构信息、口令或私钥。

一台 Linux 服务器跑了几个月，访问地址就散得到处都是。有的挂在旧的个人域名下，有的已经换成了公司域名，还有一半只能靠 `192.0.2.x:<端口>` 打开，外出同事的 VPN 配置也还连着旧域名。

今天我把剩下的网页服务都迁到了 `corp.example` 下面，给 Samba NAS 配了一个网页端，同时把 VPN 域名的平滑切换脚本也准备好了，避免影响正在国外出差的同事。

## 1. 动旧隧道前先看一眼里面还挂着什么

服务器上有一个旧的 `cloudflared` 用户服务，里面还留着两条已经迁走的业务域名。我差点顺手把它停了，还好先查了 `journalctl` 里的隧道配置，发现同一条隧道还承载着 4 个完全无关的独立站点（`*.legacy.example`）。所以我没有停掉这个服务，只标出后面在旧 Cloudflare 后台删掉那两条已经迁走的域名就行。

正式的 `corp.example` 隧道现在一共 21 条路由。其中 16 条要么是公开静态页，要么本身就有账号密码登录（官网、导航门户、展示站、ERP、CRM、AI 助手、PDF 工具、密码库、视频库、产品后台、画图、自动化、状态页和演示平台），直接走 HTTPS。另外 5 个工具（`nas`、`nas-pw`、`search`、`studio` 和 `pa.corp.example`）没有登录页面或者权限较高，我先在 Cloudflare Access 里建好自托管应用，绑上域名邮箱的一次性验证码策略（24 小时免重登），然后才添加对应的 Tunnel 公网路由。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/zero-downtime-domain-migration-access-and-dual-san-vpn/access-topology-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/zero-downtime-domain-migration-access-and-dual-san-vpn/access-topology-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="脱敏访问拓扑图：16 条直连 HTTPS 路由、5 条 Cloudflare Access 邮箱 OTP 路由、保持隔离的旧隧道，以及单台 Linux 主机上的网页版 NAS 与仅内网 SMB 445。">
    </picture>
  </div>
  <figcaption>迁移后的访问布局：16 条直连 HTTPS、5 条 Access 邮箱 OTP、独立保留的旧隧道，以及仅限内网与 WireGuard 的 SMB 445。</figcaption>
</figure>

每条加完我都用不带 Cookie 的 `curl` 测了一遍，确认全部返回 HTTP `302` 跳转到 `cloudflareaccess.com`。刚加完 `nas.corp.example` 时本机一度返回 `000`，其实只是几分钟前查过一次还没建好的域名，本地缓存了 NXDOMAIN。直接指定 `1.1.1.1` 测一下就通了：

```text
$ dig +short @1.1.1.1 nas.corp.example
198.51.100.10
$ curl -s -o /dev/null -w "%{http_code} %{redirect_url}\n" \
  --resolve nas.corp.example:443:198.51.100.10 https://nas.corp.example
302 https://example.cloudflareaccess.com/cdn-cgi/access/login/nas.corp.example...
```

## 2. 在 Samba 旁边加一个网页版 NAS

原生的 SMB（445 端口）过不了 Cloudflare 的 HTTP 隧道，同事在外面只下个 PDF 也得先开 WireGuard。我在 Samba 旁边起了一个 FileBrowser 容器挂到 `nas.corp.example`，外网直接用浏览器访问，办公室和开着 WireGuard 的电脑照旧挂载 SMB 盘符。

容器里只挂了 7 个业务目录，`Backups` 和 `lost+found` 没挂进去。4 个公共资料库（产品资料、3D 归档、媒体素材、装机软件）用 `:ro` 只读挂载，就算网页端误操作或者程序有 Bug，写入也会被文件系统直接拒绝：

```text
$ docker exec web-nas touch /srv/Products/.ro_test
touch: /srv/Products/.ro_test: Read-only file system
```

剩下 3 个可写目录（个人空间、部门目录、项目目录）用 `:rw` 挂载。我关掉了公开注册和普通账号的 `execute`、`share` 权限，再按人写正则拒绝规则，挡住别人的个人目录、没授权的部门目录和 `.RecycleBin`。TUS 分片大小调到 20 MB，这样大文件也能绕开 Cloudflare 的 100 MB 单请求限制。

跑起来以后在终端输出里抓到两个小问题。一是 `filebrowser config set --dir-mode 2770` 把 `2770` 当成了十进制，实际写成了 `0o5322`：

```text
Directory Creation Mode: 0o5322
```

停掉容器改成 `--dirMode 0770 --fileMode 0660`，确认输出变成 `0o770` 才重新启动。二是启动日志里提示原版项目已经归档：

```text
NOTICE: File Browser is being wound down.
NOTICE: The project is archived on 2026-09-01, after which there will be no
NOTICE: further releases and no security fixes.
```

前面已经挡了 Cloudflare Access 邮箱验证，目前先这样用着，后面再抽空换一个还在维护的分支。

NAS 自助改密门户（`nas-pw.corp.example`）本来只监听 `127.0.0.1`、内网和 WireGuard。把隧道回源指向 `127.0.0.1` 并套上 Access 之后，不用改原有代码里的 IP 白名单，也不用动路由器端口转发。

## 3. 用双 SAN 证书平滑迁移 VPN 域名

把 VPN 域名从 `vpn.legacy.example` 迁到 `vpn.corp.example` 最麻烦，因为有同事人在外面还靠旧配置上网。

分开看其实简单一点。WireGuard（UDP 51820）和 VLESS+Reality（TCP 443）在服务端不校验自己的域名，只要两条 DDNS 记录指向同一个公网 IP，新旧地址就能同时连。Hysteria2（UDP 443）会校验 TLS SNI 和证书域名，如果直接改掉 sing-box 内联 ACME 里的域名，发着 `sni=vpn.legacy.example` 的存量客户端会立刻握手失败。而且两个域名分属两个不同的 Cloudflare 账号，内联 ACME 本来也快被新版本移除了。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/zero-downtime-domain-migration-access-and-dual-san-vpn/dual-san-vpn-migration-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/zero-downtime-domain-migration-access-and-dual-san-vpn/dual-san-vpn-migration-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="对比图：左侧直接替换内联 ACME 会导致旧 Hysteria2 客户端立刻断线；右侧通过 Certbot 双区域 DNS-01 Hook 签发同时包含新旧域名的双 SAN 证书实现零停机切换。">
    </picture>
  </div>
  <figcaption>左：直接改内联 ACME 会让存量 Hysteria2 客户端断线；右：一张双 SAN 证书同时兼容新旧域名，新设备默认走 corp.example。</figcaption>
</figure>

我写了一个小的 Certbot DNS-01 Hook，按 `CERTBOT_DOMAIN` 分别读取两份权限 `600` 的 Token 文件，在两个 Cloudflare 账号里自动加 `_acme-challenge` TXT 记录，等 25 秒验证签出同时含 `DNS:vpn.corp.example` 和 `DNS:vpn.legacy.example` 的 Let's Encrypt 证书，再删掉 TXT 记录。续期后的 deploy hook 会把证书复制到 sing-box 目录（`root:sing-box 640`）并热重载。

脚本切换时只把 `hy2-in.tls` 从内联 ACME 改成静态 `certificate_path` 和 `key_path`，不动任何用户的 UUID 和密码，同时把 `/etc/wireguard/endpoint` 和 `meta.env` 改到 `vpn.corp.example`，保证以后新发的配置默认走新域名。顺便检查旧 DDNS 定时器的 drop-in 时，看到里面还挂着一行防火墙同步脚本：

```ini
[Service]
ExecStartPost=-/usr/local/sbin/proxy-guard-sync.sh
```

它顺带负责刷新 `nftables` 的动态公网 IP 集合，所以旧定时器暂时也不能停。

## 还没做完的事

双域名切换脚本已经加上了时间戳备份和 `ERR` 自动回滚，跑过 `bash -n` 语法检查，留着下班后再执行。跑完以后还要去旧 Cloudflare 账号里删掉那两条已经迁走的业务域名，等海外同事方便时慢慢换成新 VPN 配置，另外后续找时间把归档的 FileBrowser 换掉。

给同事用的访问指南我也重新生成了一版 3 页 A4 的中英双语 PDF 和 Word 文档，写清楚哪些网址点开就能用、哪些会跳邮箱验证码，以及什么时候才需要开 WireGuard 挂盘符。
