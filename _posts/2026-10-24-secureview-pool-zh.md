---
layout: post
date: 2026-10-24 18:20:00 +0800
project: SecureView
description: "预发布环境里，100 个用户同时上传，103 次只成功了 23 次。修好连接池问题后，同一档复测的 102 次上传全部成功。"
ref: secureview-pool
lang: zh-Hans
title: "SecureView 压测：100 人同时上传时的失败"
image: /assets/og/secureview-pool-zh.png
---

我们的毕业设计 [SecureView](https://github.com/jsonrar/fyp-secure-file-platform) 有一个压测工具，在 `loadtest/` 里

它同时登录很多用户，上传、下载、分享文件，并用 SHA-256 把每个下载回来的文件和原文件对比

50 个并发用户以内，服务器没有报错

到 100 个，65% 到 78% 的上传返回 HTTP 500

服务器 CPU 平均 3%，内存也没变化

所以服务器并不忙，它是卡在等什么东西

## 报错

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/secureview-pool/steps-before-fix.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/secureview-pool/steps-before-fix.png' | relative_url }}" width="1320" height="480" loading="lazy" alt="2026 年 10 月 3 日修复连接池前的阶梯压测图：100 并发用户时上传 p95 延迟飙升到近 10 万毫秒，每秒成功操作数骤降且报错率升至约 50%">
    </picture>
  </div>
  <figcaption>2026 年 10 月 3 日修复连接池前的阶梯压测实测图：100 并发时上传 p95 延迟飙升，每秒成功数跌落谷底。</figcaption>
</figure>

每次失败，日志里都是同一句：

```
QueuePool limit of size 5 overflow 10 reached, connection timed out, timeout 30.00
```

API 只跑了一个 uvicorn 进程，用的是 SQLAlchemy 默认连接池：5 个连接加 10 个溢出，同时最多 15 个数据库事务

请求等连接超过 30 秒就返回 500

但如果每个请求只占连接几毫秒，15 个连接给 100 个用户用绰绰有余

所以一定有东西占着连接很久

## 第一个猜测是错的

测试报告猜的是：文件传输期间一直占着数据库连接

听起来很合理，但我先验证再改

我一边盯着 MySQL，一边故意慢速下载了三次 30 MB 的文件

传输过程中**没有任何未提交的事务**

下载在开始传输前就提交了，连接已经还回去了

所以下载没问题

我在笔记本上复现了 100 人的失败（80% 上传失败，吞吐量掉到每秒 0.33 次操作），这样就不用占着共享的服务器排查了

日志显示，每次超时都发生在身份验证里

## 原因：两个池子互相等

上传接口是 `async` 的

一次上传是这样的：

1. 身份验证取出一个数据库连接，用完没有还
2. 上传在事件循环上执行数据库调用
3. 把上传的文件写到磁盘时，每写一块都要等一次线程池，而连接一直拿在手里

线程池有 40 个线程

100 个用户时，15 个上传占着全部 15 个连接，在等空闲线程；40 个线程全被别的请求占着，在等连接

两边互相等，谁也动不了，直到连接池 30 秒超时，请求失败

这就解释了 3% 的 CPU

没有任何东西在计算，所有东西都在等

## 第一次修复让情况更糟

最直接的改法是身份验证之后、写文件之前先把连接还掉

我只改了这一处，结果 **50 个用户**也变慢了：下载 p95 到了 30 秒

上传剩下的数据库调用还在事件循环上跑

现在它们是*在事件循环上*等连接，这会卡住整个进程里的所有请求，不只是上传

这个改法没有合并

## 最后的修复

把上传拆成三段，保证事件循环上没有数据库调用，等线程的时候也不拿着连接：

```python
async def upload(self, *, actor, metadata, ciphertext, context):
    # 1. 在线程池里检查：密钥、额度。检查完连接就释放。
    owner_key, recovery_key = await run_in_threadpool(self._check_upload, actor, metadata)

    # 2. 把加密文件写到暂存区。不占连接。
    staged = await self.storage.stage_upload(ciphertext, max_size_bytes=...)

    # 3. 回到线程池：写记录、审计事件、发布、提交。
    return await run_in_threadpool(
        self._record_upload, actor, metadata, context, staged, owner_key, recovery_key
    )
```

身份验证现在也会结束自己的只读事务，没有请求会把连接从身份验证一路带进接口

（上面省略了错误处理，第 2 步失败时仍然会回滚并删掉暂存文件）

## 结果

同一台笔记本、同一个工具、同一批账号，每档 30 秒，文件 1 MiB：

| 并发用户 | 修复前失败率 | 修复前 ops/s | 修复后失败率 | 修复后 ops/s |
| ---: | ---: | ---: | ---: | ---: |
| 20 | 0% | 53.6 | 0% | 58.4 |
| 50 | 0% | 54.5 | 0% | 56.1 |
| **100** | **80%** | **0.33** | **0%** | **56.1** |

修复后每一档吞吐量都稳定在每秒 56 次左右，延迟随排队增加，这才是机器本身的上限

笔记本上的数字是本地复现

在预发布服务器上，前一晚 100 个用户时 103 次上传只成功 23 次（78% 失败）；当天晚上重跑，102 次上传全部成功，每个下载文件的哈希都和原文件一致

## 守住修复的测试

- 一个单元测试检查暂存开始前连接已经释放
- 故障注入测试在写入文件记录的那次提交时杀掉数据库连接，并检查清理任务会删掉孤立的文件
- 改完后整套后端测试在 MySQL 上通过：633 个测试，覆盖率 85%

完整记录和原始数据在 [`docs/performance/pool-fix-2026-10-04/`](https://github.com/jsonrar/fyp-secure-file-platform/tree/main/docs/performance/pool-fix-2026-10-04)，代码在 [`file_service.py`](https://github.com/jsonrar/fyp-secure-file-platform/blob/main/backend/app/services/file_service.py)
