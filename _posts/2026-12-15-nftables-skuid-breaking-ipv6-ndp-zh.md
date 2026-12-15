---
layout: post
date: 2026-12-15 17:45:00 +0800
project: Infra & GPU Ops
description: "记录一次 Linux 服务器 IPv6 每隔几十秒就 100% 丢包的排查过程：通过 tcpdump 与 nstat 锁定 nftables 中 meta skuid != 规则误杀内核 NDP 报文，并用正向跳转链和动态 /56 集合彻底修复。"
ref: nftables-skuid-breaking-ipv6-ndp
lang: zh-Hans
title: "一条 nftables meta skuid 规则，如何悄悄弄断了 Linux 服务器的 IPv6"
tags: [Linux, IPv6, nftables, sing-box, Networking]
image: /assets/og/nftables-skuid-breaking-ipv6-ndp-zh.png
---

> **脱敏说明**：本文中的主机名、网卡名、公网与内网地址、MAC 地址及域名均已泛化或替换为文档示例地址（`2001:db8::/32`、`192.0.2.0/24`），不涉及具体企业或敏感网络配置。

之前我在一台 Linux 工作站（`eth0`）上关过一次 IPv6，当时表现是 IPv4 一切正常，唯独 IPv6 频繁超时。今天重新排查链路时，把 IPv6 打开又观察到同一个怪现象：刚拿到 SLAAC 地址的前十秒能正常上网，紧接着突然 100% 丢包几十秒，过一会又短暂恢复，然后继续断流。

同一根网线的 IPv4 全程零丢包，连着同一台路由器 Wi-Fi 的笔记本电脑 IPv6 也稳定在 9 ms。最后顺着抓包一路追下去，发现锅既不在运营商和路由器，也不在 Intel 网卡硬件，而是出在我自己给 `sing-box` 写的一条 `nftables` 出站隔离规则上。

## 1. 排除两个诊断误区，抓包抓到「有问无答」

真正抓到原因之前，有两个很具迷惑性的现象差点把我带偏：

1. **12 秒被动抓包的假阴性**：最初在 `eth0` 还处于禁用 IPv6 的状态时，我跑了一次 12 秒被动 `tcpdump icmp6`，结果 `0` 个包。当时差点误判成中间的 2.5G 交换机拦了 IPv6，甚至考虑把服务器改插回 1G 路由器口。翻了路由器后台才确认 IPv6 RA 通告周期设成了 `60` 到 `180` 秒，不主动发 RS 请求的短时被动抓包根本证明不了链路不通。放开 `accept_ra` 等来通告后，经原交换机立刻就拿到了全局地址。
2. **单次 `curl -6` 通的假阳性**：刚靠 SLAAC 拿到地址时，虽然一次 Cloudflare 请求 5 秒超时、首包 `ping6` 网关延迟超过 `1000 ms`，但紧接着单次 `curl -6` 测另一个目标站却返回了 `HTTP 200`，一度以为已经好了。结果隔了半分钟再测，又立刻掉回 100% 丢包。

先看了 `ethtool -S eth0`，`rx_errors`、`tx_errors`、`rx_crc_errors` 和 `rx_missed_errors` 全是 `0`，EEE 节能也没激活，先把网线接触不良和节能降频排除了。

接着在 `eth0` 上做两组对比抓包，一边 `ping6 2606:4700:4700::1111` 一边看 ICMPv6 报文（先带 `-p` 关闭混杂模式，再开默认混杂模式排除硬件组播过滤）：

```text
# 路由器持续向主机发组播和单播邻居请求（NS）
fe80::1 > ff02::1:ff00:14d0: ICMP6, neighbor solicitation, who has 2001:db8:abcd:1200::14d0
# Echo Request 从 eth0 发了出去，收不到任何回包，也看不到主机发回任何 NA
```

哪怕是在刚恢复连通的窗口期，路由器把单播 Neighbor Solicitation 直接发到了服务器 MAC 上，`eth0` 完好收到了每一条请求，却一条 Neighbor Advertisement（NA）都没有回。几秒钟后路由器上的邻居缓存过期，回程流量就被直接丢掉了。

看一眼 `nstat -az`，数字直接把问题摆在台面上：

```text
Icmp6InNeighborSolicits         712
Icmp6OutNeighborAdvertisements  0
```

从开机到现在，内核一共收到了 712 次邻居查询，发出去的邻居通告数量是 `0`。

## 2. 为什么 `meta skuid != "sing-box"` 会漏杀内核包

为了防止代理服务被客户端用来探测内网，我给 `sing-box`（以独立系统用户 `sing-box` 运行）配了一张出站隔离表 `guard.nft`。原先的写法是这样的：

```nft
table inet proxy_guard {
    chain output {
        type filter hook output priority 0; policy accept;
        meta skuid != "sing-box" accept
        ct direction reply accept
        ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 } reject
        ip6 daddr { ::1, fc00::/7, fe80::/10, 2001:db8:old:100::/56 } reject
    }
}
```

直觉上写 `meta skuid != "sing-box" accept`，好像除了 `sing-box` 以外的流量都会在第一行直接放行。但 Linux `nftables` 对内核自己发出的包并不是这么算的。

内核协议栈通过 `ndisc_send_na` 构造 Neighbor Advertisement 时，用的是内核内部的 `ndisc_sk` socket，它没有关联任何用户态 UID。当这种无 UID 的包走到 `meta skuid != "sing-box"` 时，`meta skuid` 会返回 `NFT_BREAK` 而不是一个数字，于是这条反向判断**根本不会命中**。报文继续往下穿透，直接撞上 `ip6 daddr { ..., fe80::/10, ... } reject`，结果所有发往路由器链路本地地址 `fe80::1` 的邻居应答全被本机亲手拦掉了。

回头翻历史记录才对上号：11 月中旬最初之所以在装完代理服务不久就被迫关闭 IPv6，根因也是同一条规则。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/nftables-skuid-breaking-ipv6-ndp/skuid-ndp-flow-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/nftables-skuid-breaking-ipv6-ndp/skuid-ndp-flow-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="三泳道报文流向对比图：修复前无用户态 UID 的内核 ndisc_sk 邻居通告在 meta skuid != 判断返回 NFT_BREAK 后穿透命中 fe80::/10 reject 导致断流；修复后改为正向 meta skuid sing-box jump sing_box_out，内核 NDP 正常发出且代理进程继续受动态 /56 与 ipv6_in_guard 隔离">
    </picture>
  </div>
  <figcaption>修复前后报文路径对比：把反向 <code>meta skuid !=</code> 改为正向跳转子链后，内核邻居通告正常放行，代理进程继续受动态 <code>/56</code> 规则隔离。</figcaption>
</figure>

## 3. 改成正向跳转，顺手补齐动态 `/56` 与入站防护

修法很直接，不要在 `output` 链里用 `!=` 排除其他用户，而是改成只把命中 `sing-box` UID 的包跳进子链拦截：

```nft
table inet proxy_guard {
    set dynamic_lan6 {
        type ipv6_addr
        flags interval
    }

    set dynamic_wan4 {
        type ipv4_addr
    }

    chain output {
        type filter hook output priority 0; policy accept;
        meta skuid "sing-box" jump sing_box_out
    }

    chain sing_box_out {
        ct direction reply accept
        ip daddr { 127.0.0.53, 127.0.0.54 } meta l4proto { tcp, udp } th dport 53 accept
        ip daddr { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/4 } reject
        ip daddr @dynamic_wan4 reject
        ip6 daddr { ::1, fc00::/7, fe80::/10, ff00::/8 } reject
        ip6 daddr @dynamic_lan6 reject
    }
}
```

只有真正属于 `sing-box` 进程的报文会进 `sing_box_out`；没有 UID 的内核 NDP/MLD 报文在 `output` 链不匹配跳转条件，直接按 `policy accept` 正常发出。

借着这次重开 IPv6，我顺带把另外三个配套隐患也一并修掉：

1. **用动态集合替换写死的公网与内网前缀**：宽带每次重拨都会下发新的 `/56` 前缀，以前写死在规则里的旧前缀早已失效。我写了一个同步脚本在服务启动后、NetworkManager 网卡事件以及两分钟定时任务里跑一次，用 Python 的 `ipaddress.collapse_addresses` 合并 `eth0` 上全局地址对应的 `/64` 与 `/56` 网段（避免 `nftables` 区间集合报重叠冲突），再通过单次 `nft -f -` 事务原子刷新 `dynamic_lan6` 和 `dynamic_wan4`。
2. **用 NetworkManager `ignore` 配合内核 SLAAC**：实测发现对 `eth0` 执行 `nmcli device reapply` 且设为 `ipv6.method auto` 时，NetworkManager 会把内核 `accept_ra` 置回 `0`，而自身用户态 NDISC 又收不到路由通告。改为在 NetworkManager 里把 IPv6 设为 `ignore`（同时避免吸入路由器下发的不可用 IPv6 DNS），把 `disable_ipv6 = 0`、`accept_ra = 2`、`autoconf = 1` 写入 `/etc/sysctl.d/` 交给内核管理 SLAAC 后，几秒内即可稳定拿到地址和默认路由。
3. **先上宿主机 IPv6 入站防护再开公网地址**：这台机器上多个内部容器监听在 `[::]:PORT`，不能直接把全端口暴露到公网 IPv6 上。于是先启了一个独立的 `ipv6_in_guard` 服务，在 `eth0` 入站链上放行 `ct state established,related`、`fe80::/10` 以及 `meta l4proto ipv6-icmp`（这里刻意用 `meta l4proto` 而不用 `ip6 nexthdr`，因为 MLDv2 报文带 Hop-by-Hop 扩展头，直接写 `ip6 nexthdr` 会漏判），其余主动入站连接全部丢弃。

## 4. 修复后验证

调整完加载顺序并把 `sing-box` 路由切回 `prefer_ipv4` 双栈后，等待几分钟跨过多轮路由器 NDP 检测复测：

- `Icmp6OutNeighborAdvertisements` 立刻从 `0` 正常增长到 `2` 和 `5`，与收到的查询包一一对应，`ip -6 neigh show dev eth0` 稳定保持在 `REACHABLE`。
- `ping -6 -c 5 2606:4700:4700::1111` 五包全收、0% 丢包（平均延迟 `4.18 ms`），`curl -6 https://www.google.com/` 在 `88 ms` 内返回 HTTP 200。
- 切到 `sing-box` 用户执行 `curl -6 https://www.google.com/` 返回 HTTP 200，同时访问内网 `192.168.x.1` 依然被立即拒绝，双栈出站和内网隔离都已正常生效。
