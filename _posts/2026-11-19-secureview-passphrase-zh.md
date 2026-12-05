---
layout: post
date: 2026-11-19 11:30:00 +0800
project: SecureView
description: "服务器看不到 passphrase，所以检查放到了浏览器里，我们测了 Argon2id 的耗时，并改了 10 个字符的规则"
ref: secureview-passphrase
lang: zh-Hans
source_repo: jsonrar/fyp-secure-file-platform
source_checked: 2026-11-19
title: "SecureView 的密码检查"
tags: [Security, Argon2id, Web Crypto, Threat modelling]
image: /assets/og/secureview-passphrase-zh.png
---

[SecureView](https://secureview.tech) 是我们的毕业设计，每个账号有两个密码

登录密码和普通网站一样由服务器检查，加密用的 passphrase 则从来不离开浏览器，它经过 Argon2id 打开账号密钥，账号密钥再打开每个文件的密钥，密钥设计我[之前写过一篇]({% post_url 2026-10-24-secureview-keys-zh %})

服务器拿不到 passphrase，也就没法拒绝太弱的，有一段时间唯一的规则是浏览器里检查“至少 10 个字符”，`aaaaaaaaaa` 和 `password12` 都能通过

## 两边都量一下

动手改之前，我们想先拿到数字，而不是凭感觉说“有 Argon2id 应该没事”

**对用户有多慢**：网站上有一个公开页面 `/benchmark/argon2`，跑的就是解锁对话框用的那段密钥派生代码，库和参数完全一样（Argon2id，64 MiB，3 轮）

在 Apple Silicon Mac 的 Chrome 和 Safari，还有 iPhone 上，都在 100 到 151 毫秒之间，对话框里写着“故意做得慢”，其实也就十分之一秒

**对攻击者有多慢**：用原生 C 实现、同样的参数跑了一个脚本，再用已知答案的测试向量确认浏览器算出来的密钥一个字节都不差，所以这些数字可以直接套到真被偷走的密钥信封上

一台 10 核笔记本，每个账号每秒大约能试 53 到 58 次，十个核只比一个核快 5.3 倍，因为每猜一次都要占 64 MiB 内存，先跑满的是内存带宽

按每秒 60 次（往攻击者有利的方向取整），威胁模型里一台笔记本的表是这样：

| passphrase | 全部试完要多久 |
|---|---|
| 在常见猜测列表的前 10,000 个里 | 2.8 分钟 |
| 在一千万条的泄露密码列表里 | 1.9 天 |
| 10 个随机小写字母 | 74,600 年 |
| 4 个随机 Diceware 单词 | 190 万年 |

就算一百万台笔记本一起跑，四个随机单词也要大约 1.9 年

结论很清楚：密钥派生的成本没问题，弱的是 passphrase 的规则

## 现在浏览器检查什么

注册、修改 passphrase 和用密钥文件重置这三个地方，现在会拒绝这些 passphrase：

- 在常见列表里（服务器登录密码黑名单里 10 个字符以上的，加上常见的 passphrase 默认值）
- 重复或者连续的字符
- 大部分是你的用户名或邮箱

然后建议用四个或更多随机单词，一个正常的句子里刚好带了自己名字，还是可以通过

需要说明的是，这只是浏览器里的检查，改过的客户端可以跳过，所以威胁模型里这一条写的是“已缓解”，后面附着这句话，而不是“已修复”

## 两个相关的改动

**修改 passphrase**：以前想换新的 passphrase，只能用私钥文件，而那个文件本来应该锁好放着

现在设置页有一张卡片，输入当前的 passphrase，在浏览器里打开存着的密钥，用新的 passphrase 重新封装，再读回来确认能打开，两个 passphrase 都不离开浏览器，光偷到登录状态也改不了

**每次都问**：以前第一次解锁后，账号密钥会在这个标签页里开着，15 分钟没操作才锁上

有队友提出，偷到登录状态的人就能直接用主人已经解锁过的标签页，所以现在每次解密下载、每次分享都要输入 passphrase，这一个操作一结束就把密钥丢掉，不管成功还是失败

密钥本来就只是页面内存里一个不可导出的 `CryptoKey`，从来没放进 sessionStorage 或 IndexedDB，所以丢掉就是真的清掉了

## 还没测的

没有测 Android 手机、Firefox 和低端设备，而且 Safari 在 128 MiB 时莫名比 256 MiB 慢六倍

数字显示还有空间把每次猜测的成本提高到四倍，同时解锁仍在 0.6 秒以内，但在测过便宜的 Android 手机之前我们没有调，这些都写在威胁模型里，原始结果也放在旁边
