---
layout: post
date: 2026-12-22 18:00:00 +0800
project: Infra & GPU Ops
description: "记录我把 21 个自托管 Web 服务收口到单一域名并做分级 Access 邮箱 OTP 保护、给 Samba NAS 上线公网网页版，以及用双区域 DNS-01 双 SAN 证书实现 VPN 零停机迁移的完整过程与踩坑。"
ref: zero-downtime-domain-migration-access-and-dual-san-vpn
lang: zh-Hans
title: "多域名统一迁移、Cloudflare Access 保护、网页版 NAS 与双 SAN VPN 零停机实践"
tags: [Cloudflare, Zero-Trust, VPN, Docker, Linux, Self-Hosting]
image: /assets/og/zero-downtime-domain-migration-access-and-dual-san-vpn-zh.png
---

> **脱敏说明**：本文中的域名、网段、目录名、账号名与隧道编号均已替换为文档占位符（`corp.example`、`legacy.example`、`192.0.2.x`、`10.x.0.1`），不包含任何真实机构信息、口令或私钥。

一台自托管服务器跑了几个月之后，访问入口很容易变得零散：部分服务挂在旧的个人域名下，部分换了正式域名，还有一半只能靠内网 IP 加端口打开，外出同事的 VPN 配置也仍指向旧域名。

这次我把单台 Linux 主机上的 21 个 Web 服务、Samba NAS 和双协议 VPN 统一收口到 `corp.example` 名下。硬约束很明确：既不能把无登录校验的内部工具直接暴露到公网，也不能让正在海外出差使用旧 VPN 的同事断线。

## 一、先拆清隧道归属，再“先建 Access、后加路由”

盘点时先躲过一个大坑。服务器上有一个旧的 `cloudflared` 用户服务仍挂载着两条待迁移的业务域名，第一反应很容易想直接停掉它。翻看现网隧道配置后发现，同一条旧隧道还同时承载着另外 4 个完全无关的独立项目（`*.legacy.example`）。所以我保留了旧隧道进程不动，只在旧 Cloudflare 后台清理已迁走的两条子域名。

在正式的主隧道（`corp.example`）上，我按源站自身有没有登录校验，把 21 个 Web 服务分成两层：

* **16 条直连 HTTPS 路由**：官网、导航门户、公开展示站，以及本身带有账号体系的系统（ERP、CRM、AI 助手、PDF 工具箱、密码库、视频库、产品后台、画图工具、自动化编排、状态页与演示平台）。
* **5 条 Cloudflare Access 邮箱 OTP 路由**：没有原生登录或权限很高的内部工具（`nas`、`nas-pw`、`search`、`studio` 与 `pa.corp.example`）。这 5 条我严格遵循**先建 Zero Trust 自托管应用并绑定域名邮箱策略（One-Time PIN，24 小时会话），再添加公网 Tunnel 路由**的顺序。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/zero-downtime-domain-migration-access-and-dual-san-vpn/access-topology-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/zero-downtime-domain-migration-access-and-dual-san-vpn/access-topology-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="脱敏访问拓扑图：16 条直连 HTTPS 路由、5 条 Cloudflare Access 邮箱 OTP 路由、保持隔离的旧隧道，以及单台 Linux 主机上的网页版 NAS 与仅内网 SMB 445。">
    </picture>
  </div>
  <figcaption>收口后的脱敏访问拓扑：16 条直连 HTTPS、5 条 Access 邮箱 OTP、旧隧道独立运行，SMB 445 继续保留在内网与 WireGuard 内。</figcaption>
</figure>

路由生效后，我逐一用无 Cookie 的 `curl` 实测这 5 个子域名，确认全部返回 HTTP `302` 跳转至 `cloudflareaccess.com`，没有出现哪怕几秒钟的裸露窗口。

## 二、让 Samba NAS 安全走上公网网页端

原生的 SMB（445 端口）穿不过 Cloudflare 的 HTTP 隧道，同事在外面只为下载一份 PDF 也得先拨 VPN。为了兼顾免 VPN 浏览器访问（`nas.corp.example`）和办公室原生盘符挂载，我在 Samba 旁边加了一个轻量级 FileBrowser 容器。

实际部署里有几处细节比 Compose 模板本身更关键：

* **备份目录绝不挂载**：容器里只挂入 7 个业务目录，`Backups` 与 `lost+found` 完全不进容器。
* **用 Docker `:ro` 做内核级只读兜底**：4 个公共资料库（已核准产品资料、3D 归档、媒体素材、装机软件）全部只读挂载。即使网页端误操作或出现应用层 Bug，写入和删除也会直接被内核拦截为 `Read-only file system`。上线前我直接在容器内做了一次 `touch` 实测确认拦截生效。
* **可写目录按人做正则隔离**：3 个可写业务目录（个人空间、部门目录、项目目录）以 `:rw` 挂载，关闭公开注册以及非管理员的 `execute` 和 `share` 权限，再按账号逐一配置正则拒绝规则，隔离其他人的个人目录、未授权部门和 `.RecycleBin`。
* **用 20 MB 分片上传绕过 100 MB 代理上限**：把 FileBrowser 的 TUS 分片大小设为 20 MB，大文件视频或方案包也能顺利通过 Cloudflare 代理上传。
* **留意 CLI 的十进制与八进制陷阱**：运行 `filebrowser config set --dir-mode 2770` 时，CLI 把 `2770` 当成了十进制，实际写成了八进制 `0o5322`。核对输出摘要时立刻发现了这个问题，停容器修正为 `--dirMode 0770` 与 `--fileMode 0660`。
* **盯住上游归档状态**：容器启动日志提示原版 FileBrowser 项目已于 2026 年 9 月归档，不再发布安全补丁。好在前面已经挡了一层 Cloudflare Access 邮箱 OTP，公网未认证请求碰不到登录页，我也把后续迁移至活跃维护分支记进了待办清单。

至于 NAS 账号自助改密门户（`nas-pw.corp.example`），它本身只绑定 `127.0.0.1`、局域网与 WireGuard VPN 网段。把隧道回源指向 `127.0.0.1` 并在前面加上 Cloudflare Access，既不用改源站白名单代码，也不用在路由器开新端口。

## 三、用双 SAN 证书做 VPN 零停机迁移

整个迁移里风险最高的是把 VPN 域名从 `vpn.legacy.example` 切到 `vpn.corp.example`，因为还有同事在海外依赖旧配置连网。

把各协议拆开看后，方案其实很清晰：

* **WireGuard（UDP 51820）** 和 **VLESS+Reality（TCP 443）** 在服务端本身不校验自己的域名，只要两条 DDNS 记录都指向同一公网 IP，新旧域名就能直接并存。
* **Hysteria2（UDP 443）** 会严格校验证书 SAN 与客户端发来的 TLS SNI。如果直接把 sing-box 内联 ACME 里的域名换成 `vpn.corp.example`，还在发送 `sni=vpn.legacy.example` 的旧客户端会立刻握手失败断线。更麻烦的是，新旧域名分别在**两个不同的 Cloudflare 账号**下，内联 ACME 写法难以同时维护两套 API Token，而且该旧写法本身也将在后续版本移除。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/zero-downtime-domain-migration-access-and-dual-san-vpn/dual-san-vpn-migration-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/zero-downtime-domain-migration-access-and-dual-san-vpn/dual-san-vpn-migration-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="对比图：左侧直接替换内联 ACME 会导致旧 Hysteria2 客户端立刻断线；右侧通过 Certbot 双区域 DNS-01 Hook 签发同时包含新旧域名的双 SAN 证书实现零停机切换。">
    </picture>
  </div>
  <figcaption>左：直接替换内联 ACME 会让存量 Hysteria2 客户端断线；右：一张双 SAN 证书同时兼容新旧域名，新设备默认使用正式域名。</figcaption>
</figure>

最终我写了一个双区域 Certbot DNS-01 Hook，按 `CERTBOT_DOMAIN` 自动选用两份独立 `chmod 600` 环境文件中的 Token：

1. 自动在 Zone A（`corp.example`）和 Zone B（`legacy.example`）创建 `_acme-challenge` TXT 记录并等待 25 秒传播。
2. 签发一张同时包含 `DNS:vpn.corp.example` 和 `DNS:vpn.legacy.example` 的 Let's Encrypt 双 SAN 证书。
3. 通过 deploy hook 把续期证书拷贝到 sing-box 证书目录（`root:sing-box 640`）并热重载；配置文件移除内联 ACME，改为引用静态证书路径，所有存量用户 UUID 与密码原封不动保留。
4. 把默认 `endpoint` 与 `meta.env` 中的 `HOST` 改为 `vpn.corp.example`，确保之后新发放的客户端配置全部走正式域名。
5. **保留旧 DDNS 定时器**：排查 unit drop-in 时发现旧 DDNS 服务还通过 `ExecStartPost` 联动刷新 `nftables` 的动态公网 IP 集合，贸然禁用会把防火墙同步一起弄断。

整套脚本都内置了时间戳备份和 `ERR` 自动回滚，校验完 `bash -n` 语法后留到下班维护窗口执行。

## 四、留给下次迁移的检查清单

1. 停用任何旧隧道或 DDNS 定时器前，先检查里面是否还挂着无关站点或防火墙 `ExecStartPost` 联动脚本。
2. 对没有原生登录校验的内部工具，务必**先建 Cloudflare Access 策略，再加公网 Tunnel 路由**，并用无 Cookie 的 `curl` 逐条核验 `302` 跳转。
3. 把共享 NAS 暴露到网页端时，用容器级 `:ro` 挂载配合按人 ACL 规则双层兜底，且实测一次写入拒绝。
4. 跨 DNS 账号迁移带 TLS 校验的 VPN 域名时，先签双 SAN 证书实现并存，等存量设备逐步切完再下线旧域名。
5. 迁移结束后补一份简明的中英双语访问指南（PDF 和 DOCX），让非技术同事一眼分清哪些入口直连、哪些需要 6 位邮箱验证码、哪些场景才需要开 WireGuard。
