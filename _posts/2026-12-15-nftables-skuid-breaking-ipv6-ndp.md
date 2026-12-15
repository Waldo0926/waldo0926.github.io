---
layout: post
date: 2026-12-15 17:45:00 +0800
project: Infra & GPU Ops
description: "How an nftables meta skuid != rule silently dropped kernel-generated IPv6 Neighbor Advertisements, causing 100% packet loss every few seconds, and how I fixed it with a positive jump rule and dynamic prefix sets."
ref: nftables-skuid-breaking-ipv6-ndp
lang: en
title: "How One nftables meta skuid Rule Broke IPv6 NDP on My Linux Server"
tags: [Linux, IPv6, nftables, sing-box, Networking]
image: /assets/og/nftables-skuid-breaking-ipv6-ndp.png
---

> **Anonymization note**: Hostnames, interface names, public/internal addresses, MAC addresses, and domains in this post are anonymized or replaced with documentation examples (`2001:db8::/32`, `192.0.2.0/24`); no specific organization or infrastructure secret is disclosed.

Earlier I disabled IPv6 on a Linux workstation (`eth0`) because outbound IPv6 kept timing out while IPv4 stayed completely solid. Today I needed to verify whether the upstream fiber link actually worked over IPv6, so I re-enabled it and watched a strange symptom: IPv6 worked for about ten seconds right after getting a SLAAC address, dropped 100% of packets for half a minute, recovered briefly, and dropped again.

IPv4 on the exact same cable had zero packet loss, and a laptop on the same router's Wi-Fi held a steady 9 ms IPv6 ping. The culprit turned out not to be the ISP, the router, or the Intel NIC, but one line in my own `nftables` egress guard for `sing-box`.

## 1. Ruling out hardware and catching two early diagnostic traps

Before blaming the kernel firewall, two misleading signals nearly sent me down the wrong path:

1. **A 12-second passive capture false negative**: While IPv6 was still disabled on `eth0`, a 12-second passive `tcpdump icmp6` capture saw zero packets. That almost convinced me the 2.5G switch between the server and the router was dropping IPv6 multicasts, and I nearly moved the server back to a 1G router port. Checking the router's admin UI showed its IPv6 Router Advertisement (`RA`) interval was `60` to `180` seconds, so a short passive capture without sending a Router Solicitation (`RS`) cannot prove the switch blocks IPv6. Once I re-enabled `accept_ra` and waited for an RA, `eth0` obtained a global address right through the existing switch.
2. **A single `curl -6` false positive**: Moments after SLAAC configured the address, an external HTTPS test timed out after 5 seconds and the first gateway `ping6` took over `1000 ms`, yet a quick single `curl -6` check against another endpoint returned `HTTP 200`. It looked fixed for a few seconds, until re-testing half a minute later hit 100% packet loss again.

`ethtool -S eth0` showed zero `rx_errors`, `tx_errors`, `rx_crc_errors`, or `rx_missed_errors`, and Energy Efficient Ethernet (`EEE`) was inactive. That ruled out a bad cable or power-saving link flap.

Next I ran two short `tcpdump` captures on `eth0` while pinging `2606:4700:4700::1111` (first with `-p` to avoid promiscuous mode, then in default promiscuous mode so hardware multicast filtering would not hide Neighbor Discovery frames):

```text
# Router -> server (solicited-node multicast)
fe80::1 > ff02::1:ff00:14d0: ICMP6, neighbor solicitation, who has 2001:db8:abcd:1200::14d0
fe80::1 > ff02::1:ff00:14d0: ICMP6, neighbor solicitation, who has 2001:db8:abcd:1200::14d0
# Echo requests leave eth0, zero replies come back, and zero NA packets leave eth0
```

Even when the router sent unicast Neighbor Solicitations directly to the server's MAC address during a working window, `eth0` received every solicitation and never transmitted a single Neighbor Advertisement back. As soon as the router's neighbor cache entry expired a few seconds later, return traffic stopped cold.

`nstat -az` confirmed it in two lines:

```text
Icmp6InNeighborSolicits         712
Icmp6OutNeighborAdvertisements  0
```

Since boot, the kernel had received 712 Neighbor Solicitations and sent exactly zero Neighbor Advertisements.

## 2. Why `meta skuid != "sing-box"` leaked kernel packets

My `sing-box` service runs under a dedicated `sing-box` user and loads an `nftables` output guard so proxy clients cannot reach the LAN, Docker bridges, or link-local ranges. The original table looked like this:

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

At first glance, `meta skuid != "sing-box" accept` looks like it lets every non-`sing-box` packet pass immediately. In Linux `nftables`, that assumption breaks on kernel-originated packets.

When the kernel's IPv6 neighbor discovery code (`ndisc_send_na`) builds a Neighbor Advertisement, it sends the frame through a kernel-internal socket (`ndisc_sk`) that has no user-space `sk_uid`. Evaluating `meta skuid` on a packet with no socket UID returns `NFT_BREAK` rather than a numeric UID, so the `!= "sing-box"` rule does not match. The packet falls right through into the next rules and hits `ip6 daddr { ..., fe80::/10, ... } reject`, which silently drops every Neighbor Advertisement addressed to `fe80::1`.

The same bug had also broken SLAAC/NDP back when `sing-box` was first installed, which is why IPv6 appeared dead shortly after deployment.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/nftables-skuid-breaking-ipv6-ndp/skuid-ndp-flow-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/nftables-skuid-breaking-ipv6-ndp/skuid-ndp-flow-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Three-lane packet flow comparison showing how meta skuid != sing-box dropped UID-less kernel ndisc_sk Neighbor Advertisements on fe80::/10 before the fix, and how meta skuid sing-box jump sing_box_out lets kernel NDP pass while keeping dynamic /56 proxy isolation intact">
    </picture>
  </div>
  <figcaption>Before and after packet paths: reversing the negative <code>meta skuid !=</code> rule into a positive jump stops dropping kernel Neighbor Advertisements while keeping proxy isolation.</figcaption>
</figure>

## 3. Fixing the rule, dynamic `/56` isolation, and inbound filtering

Reversing the match logic into a positive jump solves the kernel-socket leak completely:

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

Only packets actually owned by the `sing-box` UID enter `sing_box_out`; kernel NDP/MLD frames never match `meta skuid "sing-box"` and pass untouched.

While re-enabling IPv6 cleanly, I fixed three companion issues on the same host:

1. **Dynamic prefix tracking instead of hardcoded residential CIDRs**: The ISP delegates a new `/56` prefix whenever PPPoE reconnects, so the old hardcoded `Guard` prefix was already stale. A lightweight sync script reads global addresses on `eth0`, collapses their `/64` and `/56` blocks in Python (`ipaddress.collapse_addresses` avoids `nftables` overlapping-interval errors), and atomically refreshes `dynamic_lan6` and `dynamic_wan4` via `nft -f -` on `sing-box` start, NetworkManager events, and the 2-minute DDNS timer.
2. **Kernel SLAAC with NetworkManager set to `ignore`**: Calling `nmcli device reapply eth0` with `ipv6.method auto` reset `accept_ra` to `0` and failed to receive RAs through NetworkManager's userspace client, whereas setting `ipv6.method ignore` and persisting `disable_ipv6 = 0`, `accept_ra = 2`, and `autoconf = 1` in `/etc/sysctl.d/` lets the Linux kernel manage SLAAC without importing unreachable IPv6 DNS servers from the router.
3. **Host IPv6 inbound guard before enabling global IPv6**: Because internal Docker containers listen on `[::]:PORT`, enabling global IPv6 without an inbound filter would expose them directly. A standalone `ip6 ipv6_in_guard` table loaded at boot allows `ct state established,related`, `meta l4proto ipv6-icmp` (important instead of `ip6 nexthdr icmpv6`, because MLDv2 packets carry a Hop-by-Hop extension header), and `fe80::/10`, and drops all other unsolicited inbound traffic on `eth0`.

## 4. Verification after the fix

After applying the new `proxy_guard` table, reloading `sing-box` with `prefer_ipv4` dual-stack routing, and waiting a few minutes past multiple router NDP cycles:

- `Icmp6OutNeighborAdvertisements` climbed immediately from `0` to `2` and then `5` in step with incoming solicitations, and `ip -6 neigh show dev eth0` stayed `REACHABLE`.
- `ping -6 -c 5 2606:4700:4700::1111` passed with 0% loss (`4.18 ms` average), and `curl -6 https://www.google.com/` returned HTTP 200 in `88 ms`.
- Running `curl -6 https://www.google.com/` as user `sing-box` returned HTTP 200 while `curl -4 http://192.168.x.1/` remained rejected, confirming both dual-stack proxy egress and LAN isolation worked together.
