---
layout: post
date: 2026-12-28 07:10:00 +0800
project: Infra & GPU Ops
description: "12 月底私有仓库的 GitHub Actions 免费额度用完后，我把四个私有仓库的测试和构建迁到了自己的 Linux 服务器上。记录先堵住的两个额度黑洞（iOS 失败丢缓存和 push 加 PR 重复跑），以及隔离容器 runner 的 CPU 限流、无 root、macvlan 内网隔离和 Squid 出口代理。"
ref: self-hosted-ci-runners-after-quota-exhausted
lang: zh-Hans
source_checked: 2026-12-28
title: "GitHub Actions 私有额度用完后，把 CI 搬到自己的机器"
tags: [GitHub Actions, Docker, CI, Linux, Security, Squid]
image: /assets/og/self-hosted-ci-runners-after-quota-exhausted-zh.png
---

> **脱敏说明**：本文记录我在实习期间把私有仓库 CI 迁到自建服务器的过程，已隐去公司名称、服务器别名、仓库名、内部路径与私有 PR 编号，配置和容器名称均改写为通用示例。

12 月 26 日，账号下私有仓库的 GitHub Actions 月度免费额度彻底用完了，所有私有 PR 的检查直接卡住起不来。

回头看账单，额度耗得这么快主要有两个原因。第一是 12 月 24 日跑了 9 次移动端的 iOS 检查，前 8 次都挂在最后的测试步骤上；`actions/cache` 默认只有整条 job 成功时才保存缓存，结果每次大约 6 分钟编译出来的产物都被白白扔掉，而且 macOS runner 的分钟数按 10 倍扣免费额度，单次运行就要扣掉相当于 80 到 140 分钟的 Linux 额度。第二是有个仓库同时监听了 `push` 和 `pull_request`，改一次代码同一套测试会跑两遍。

我先把这两个浪费堵住，再把四个私有仓库的测试和构建迁到了自己管理的 Linux 机器上。

## 1. 搬家前先止血：拆缓存、去重和取消旧运行

就算换到自己的机器，重复跑和白编译也是浪费时间。我先改了三处 workflow：

- 把 iOS 检查里的 `actions/cache` 拆成 `restore` 和 `save` 两步，编译一结束就立刻把缓存存下来，不等后面的模拟器测试。缓存 key 不变，代码有改动照常重编，只是测试挂了重跑时不用再等 6 分钟。
- 去掉 `push` 和 `pull_request` 在特性分支上的重复触发，改成每个 PR 跑一遍、合并回主分支后再跑一遍。
- 给 PR 工作流加上并发取消（`concurrency` + `cancel-in-progress: true`），同一个 PR 推新提交时自动停掉还没跑完的旧检查。

## 2. 一仓一容器，锁死 CPU、内存和文件系统权限

个人账号下的 GitHub 没法像组织账号那样给多个仓库共用同一个自托管 runner，所以我给四个私有仓库各开了一个容器，每个容器一次只接一个任务，工作流里统一改成 `runs-on: self-ci`。

这台 Linux 主机一共 20 核，白天还要跑正式的内部系统和配套服务，绝对不能让 CI 把机器拖死，也不能让构建脚本摸到宿主机上的业务数据。Compose 模板里把硬件和权限边界直接写死：

```yaml
x-runner: &runner
  image: self-ci-runner
  restart: unless-stopped
  init: true
  cpuset: "12-19"
  cpu_shares: 128
  pids_limit: 3000
  shm_size: 1gb
  cap_drop: [ALL]
  security_opt: ["no-new-privileges:true"]
  networks: [inside]
  depends_on: [proxy]
```

具体设了四道隔离：

- 算力让路：四个 runner 合计只能用 12 到 19 这 8 个核，前面 12 个核永远留给线上服务；`cpu_shares` 降到 128（默认 1024），机器忙的时候业务优先。内存按仓库实际构建开销分别限死：后端管理系统 3 GB、官网构建与浏览器测试 4 GB、移动端检查 3 GB、小型原型仓库 2 GB，同时把 `memswap_limit` 设成和内存一样，防止靠 swap 拖垮磁盘。
- 无 root 且无宿主机挂载：容器以普通用户 `runner` 启动，丢掉全部 Linux capabilities，开启 `no-new-privileges`，不挂载 Docker socket，也不挂宿主机任何目录。因为任务里不能跑 `apt-get install`，后端 OCR 需要的 `libgl1` 和 Playwright 需要的字体、Chromium 依赖库都在打包 runner 镜像时提前装进去了。
- 任务结束自动清空：镜像里配了 `ACTIONS_RUNNER_HOOK_JOB_COMPLETED=/opt/ci/clean.sh`，每跑完一个任务就清空 `$GITHUB_WORKSPACE` 和 `/tmp` 里属于 `runner` 的临时文件，避免上一次测试的残留影响下一次。
- 凭据只存卷里：每个容器挂一个独立状态卷 `/state`，用一小时有效期的 GitHub 注册令牌执行一次 `register` 把 `.runner` 和凭据写进去，以后容器重启直接复用。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/self-hosted-ci-runners-after-quota-exhausted/ci-runner-network-isolation-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/self-hosted-ci-runners-after-quota-exhausted/ci-runner-network-isolation-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="自托管 CI 网络与权限隔离架构图：四个无 root 容器绑定 12 至 19 号核心、接入无物理网卡的 internal macvlan 网络，仅能经由 256 MB Squid 代理访问公网 80 和 443 端口，彻底隔绝宿主机、NAS 与办公内网。">
    </picture>
  </div>
  <figcaption>四个 CI 容器全部关在无物理网卡的内部 macvlan 网络里，只允许经由限制私网网段的代理访问公网 80/443。</figcaption>
</figure>

## 3. 最关键的一步：用 `internal macvlan` 加 Squid 隔断内网

把 CI 容器直接放进 Docker 默认桥接网络有一个很大风险：容器能直接访问宿主机网关和办公室内网里的管理系统、NAS 和路由器。哪怕都是私有仓库，依赖包里的 `postinstall` 脚本也一样可能扫描内网。

我的做法是给网络拆成 `inside` 和 `outside` 两张：

- `inside` 使用 `driver: macvlan` 且 `internal: true`，不指定父网卡。四个 runner 容器只接这张网，它们互相之间和代理之间能通，但看不到宿主机本身，也没有默认公网路由。
- 唯一同时接 `inside` 和 `outside` 的是一个 256 MB 内存上限的 Alpine Squid 容器（`ci-proxy`），同样丢掉全部 capabilities。

`squid.conf` 里直接拒绝所有私网、回环、链路本地、CGNAT、组播和 IPv6 本地地址，并且只放行 80 和 443 端口：

```text
http_port 3128
cache deny all
access_log none

acl inside dst 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 \
               169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 \
               224.0.0.0/3 ::1/128 fc00::/7 fe80::/10
acl web port 80 443

http_access deny inside
http_access deny !web
http_access allow all
```

这里踩了一个 Node.js 的小坑：环境变量里配齐了 `http_proxy`、`https_proxy` 和大小写版本以后，`curl`、`git`、`npm` 和 Python 都正常走了代理，但 Node 内置的 `fetch` 默认会无视这些代理变量。必须额外在容器环境里补上一句 `NODE_USE_ENV_PROXY=1`，跑前端测试时调用外部接口才不会直接超时。

四个容器起起来以后，我专门进到一个 runner 容器里做过实测：无论直连还是通过代理，都连不上宿主机的业务服务、NAS 和办公室路由器；与此同时，四个私有仓库的 PR 检查在 GitHub 上全部上线并跑绿。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/self-hosted-ci-runners-after-quota-exhausted/quota-burn-and-lifecycle-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/self-hosted-ci-runners-after-quota-exhausted/quota-burn-and-lifecycle-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="左图拆解导致免费额度提前耗尽的三处原因与止血改动；右图展示容器 runner 从一次性令牌注册、接单执行到作业结束自动清理工作区的完整生命周期。">
    </picture>
  </div>
  <figcaption>左：先修掉白烧额度的三处配置；右：一次性注册、跑完即清的容器 runner 生命周期。</figcaption>
</figure>

## 4. 两条不能破的边界和剩下的事

这套方案能省下额度，但有两条硬边界必须守住：

- 绝对不能把公开仓库接进自托管 runner。任何人都可以给公开仓库提 PR，里面改一行测试脚本就能把任意代码跑进这台机器。这次搭建私有 CI 之前，我顺手把这台机器上以前挂着、但一直没跑过任务的 3 个公开仓库旧 runner 全部从 GitHub 注销并删掉了容器。
- 测试和自动部署分开。这四个容器只管跑测试和构建，原本的自动部署任务继续留在独立的部署 runner 上，不混在一起。

另外还有两件留待后续观察的事：第一，iOS 检查因为需要 macOS 模拟器，没法搬到 Linux 机器上，前面拆缓存的改动还没等到下一次真实触发来验证跳过编译的效果；第二，四个切换 PR 合并回各自 `main` 分支后的主干绿灯状态，需要在后续每次大改动时继续盯着容器内存上限（尤其是跑 Playwright 的 4 GB 那个容器）够不够用。
