---
layout: post
date: 2026-12-28 07:00:00 +0800
project: Infra & GPU Ops
description: "一张 20 GB 显存的显卡，夜里给 Monash Hub 跑 gemma4:26b 批量翻译（占 17 到 19 GB），白天要让给 Blender 渲染和视频超分。记录 pace.py 的等待续跑、备份回灌 8,814 条译文，以及 gpu-video 的加锁让路、崩溃归还和两个踩坑。"
ref: shared-20gb-gpu-nightly-translation-and-video
lang: zh-Hans
source_checked: 2026-12-28
title: "一张 20 GB 显卡昼夜共用：夜间本地模型翻译与白天视频渲染让路"
tags: [GPU, Ollama, Linux, Systemd, Python, Bash]
image: /assets/og/shared-20gb-gpu-nightly-translation-and-video-zh.png
---

> **脱敏说明**：本文涉及我实习期间接触的一台 20 GB 显存公用工作站，已隐去公司名、服务器别名、内部域名、真实路径与私有仓库信息，脚本和服务名称改写为通用示例，仅保留可复用的工程做法。

手里有一张 20 GB 显存的工作站显卡，白天经常要跑 Blender 渲染或 AI 视频超分（超分脚本启动时会检查一次可用显存，需要至少 16 GB 空闲），同时常驻一个给日常问答用的本地 Ollama 实例（按需加载 5 到 9 GB 模型）。到了夜里，我想顺便让这张卡给 Monash Hub 跑 `gemma4:26b` 批量翻译课程手册和官方页面，这个模型一旦加载起来就要吃掉 17 到 19 GB 显存。

如果两边互不管，后果很直接：视频脚本一启动发现显存不够直接报错退出，或者反过来把 Ollama 停掉腾显存，结果翻译脚本满屏报连接拒绝，把整整一个小时的英文句子全记成「翻译失败」。

12 月 27 日，我在 `monash-hub`（#393）和显卡调度脚本两边分别补上了让路与恢复逻辑，让这两个任务可以和平共用同一张卡。

## 1. 翻译侧：把「连不上模型」当成等待，早上 7 点自动停

以前 Monash Hub 的翻译任务对接的是云端免费接口，连不上就重试几次，连失败几回直接终止整轮。换成自建显卡之后，逻辑必须反过来想：模型服务器下线大概率是白天有人在做视频，不是接口坏了。

我在 `monash-hub` 里新增了 `crawler/translate/pace.py`（通过 `TRANSLATE_LOCAL_GPU=1` 打开）和 `deployment/nightly-translate.sh`（systemd timer 每晚 `00:30` 启动）：

- 每次批量翻译前调 `pace.wait()`，向 Ollama 根地址的 `/api/ps` 发一个只读探测（不会触发加载模型），正常结果缓存 20 秒。
- 如果模型服务被停掉了，不把当前句子标成失败，而是每 5 分钟再探一次，等模型回来以后从断点继续，一句都不会漏。
- 定时脚本会读 `TRANSLATE_NIGHT_ENDS`（默认 `07:00`），算好剩余分钟数传给 `--max-minutes`。时间一到在两个目标之间抛出 `OutOfTime` 正常退出，已翻完的目标下次会自动跳过，第二天夜里接着翻。
- 一整晚没等到显卡不算事故，可能刚好在跑长渲染。脚本在本地记下连续没等到模型的天数 `nights-without-model`，只有连续三晚都连不上（`nights == 3`）才发提醒邮件。

写探测逻辑时撞到两个 Ollama 和模型的真实细节：

第一个是 Ollama 0.40 的 `/api/ps` 显存汇报不准。我本来想读返回体里的显存占比判断模型是不是真在卡上，结果实测 `gemma4:26b` 明明占了 18 GB 显存，`/api/ps` 却报 `0.95 of 1.28 GB`。最后干脆不用这个数字做判断，只看 `/api/ps` 能不能正常返回 JSON。

第二个是推理开关。通过 Ollama 的 OpenAI 兼容接口调 Gemma 4 时，模型默认会先思考再输出，速度慢还容易夹带思考过程。我在请求体里按模型名匹配 `gemma-?4` 自动带上 `reasoning_effort="none"`，同时保留正则清洗 `<think>...</think>` 块兜底。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/shared-20gb-gpu-nightly-translation-and-video/gpu-vram-time-sharing-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/shared-20gb-gpu-nightly-translation-and-video/gpu-vram-time-sharing-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="20 GB 显卡昼夜共享时序图：夜间 00:30 至 07:00 跑 gemma4:26b 翻译；视频任务启动时 gpu-video 停掉批量模型并卸载空闲模型，翻译进入 5 分钟轮询等待；视频结束或崩溃后由锁和每分钟定时器自动归还。">
    </picture>
  </div>
  <figcaption>20 GB 显卡的昼夜让路流程：视频开工前清出 16 GB 以上显存，翻译静默等待，视频结束后自动恢复。</figcaption>
</figure>

## 2. 顺手堵住旧坑：离线小模型不再盖掉大模型，并支持从备份回灌

做夜间重翻之前，先得修掉 12 月 17 日留下的一笔旧账：那天跑翻译命令忘了传 `--engine`，程序默认用了离线小模型，把全部课程页的 `translator` 字段盖成了离线模型，其实里面绝大多数句子还是以前大模型翻出来的。

这次在 `monash-hub` #393 里一起补了三处保护：

- 离线小模型永远不再覆盖对话大模型写过的行。
- `--upgrade` 会把行里确实来自其他引擎的句子哈希记进 `data["others"]`，只重翻这些句子，已经是大模型翻好的不再白算。
- 新增 `crawler.translate.restore`，可以从旧数据库导出的 JSONL 备份里把大模型译文写回来，只动机器翻译行，绝不碰人工改过的译文，缺的句子标进 `others` 留给下一轮 `--upgrade` 补齐。

我在一份数据库副本上试跑了回灌脚本，成功恢复了 `8,814` 行，人工译文一行未动。12 月 27 日也在真显卡上做了一次不写库的试跑：12 门课程和 3 个官方页面共 `562` 条文本，实际耗时约 `160` 秒。

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/shared-20gb-gpu-nightly-translation-and-video/translation-guard-and-restore-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/shared-20gb-gpu-nightly-translation-and-video/translation-guard-and-restore-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="左图展示 pace.py 如何区分临时让路和连续三晚离线；右图展示防止离线模型覆盖、记录 others 哈希增量升级以及从备份回灌 8,814 行的流程。">
    </picture>
  </div>
  <figcaption>左：翻译侧把单次离线视为等待，连断三晚才告警；右：防止小模型盖标与备份回灌。</figcaption>
</figure>

## 3. 视频侧：用 `gpu-video` 借走显卡、盯住崩溃再还回去

显卡工作站这边，我写了一个不依赖 root 权限的 Bash 包装脚本（下面用通用名 `gpu-video` 代称）配一个每分钟跑一次的用户级 systemd timer，专门负责把显卡借给视频任务再还回去：

```bash
gpu-video run blender -b scene.blend -a
gpu-video status
```

它做的事情有五步，每一步都放在同一把 `flock` 文件锁里防并发打架：

1. 登记任务：`ps -o lstart= -p $$` 把当前进程的启动时间写进状态目录。检查进程是否还活着时不只看 PID，还要核对启动时间，防止进程退出后系统把同一个 PID 分配给了别的程序。
2. 先留标记再停服务：先 `touch stopped-by-gpu-video`，再执行 `systemctl --user stop ollama-batch`。顺序不能反：如果刚好在停服务的瞬间被杀掉，下次巡检依然知道是脚本停的；反过来，如果是人手动停了翻译服务，没有这个标记文件，脚本绝不会自作主张把它拉起来。
3. 卸载空闲常驻模型：日常问答的 Ollama 服务本身不停，脚本调它的 `/api/ps` 查当前还留在显存里的空闲模型，逐个发 `keep_alive: 0` 卸掉，再循环最多 10 秒等 `/api/ps` 清空才启动视频任务。这样超分脚本一开局就能量到 16 GB 以上空闲显存。
4. 独立进程组转发信号：用 `set -m` 打开 job control，把子命令放进独立进程组，捕获 `TERM`、`INT`、`HUP` 后用 `kill -$signal -- -$child` 转发给整个子进程树，避免按 Ctrl+C 只杀掉父脚本却把渲染子进程留在后台占显存。
5. 兜底巡检：如果有人忘了套 `gpu-video run` 直接起 Blender 后台渲染或超分脚本，或者任务遇到 `kill -9` 没来得及走 `EXIT` trap，每分钟的 `gpu-video check` 会通过命令行特征发现正在跑的视频进程，或者在所有视频进程消失后自动把 `ollama-batch` 拉回来并删掉标记文件。

写进程检测时顺手避开了一个 Bash 经典坑：在 `set -o pipefail` 下，`ps -eo args= | grep -vE ... | grep -q ...` 很可能会假失败，因为 `grep -q` 命中第一行就立刻关闭管道，上游 `ps` 收到 `SIGPIPE` 退出非零，`pipefail` 就会把整条管道判成失败。把 `grep -q` 换成 `grep -E ... >/dev/null` 就能避开。

## 4. 已知边界和还没实测完的地方

这套方案追求轻量和免 root，有几个刻意的取舍也留在明面上：

- 日常问答用的轻量 Ollama 并没有停掉，只是开工前卸掉空闲模型。如果视频渲染中途正好有人发问，问答服务还是可能把一个 5 到 9 GB 的模型重新拉进显存。
- ComfyUI 这类全天常驻的容器无法通过「进程在不在」判断此刻有没有在生图或生视频，必须把提交任务的脚本包在 `gpu-video run` 里调用。
- 12 月 27 日晚间，海外服务器已正式启用模型网关和 `00:30` 至 `07:00` 的夜间翻译定时器（国内站同步了代码但定时任务只在海外开）；显卡工作站侧也已启用每分钟巡检的 `gpu-video` 定时器并接入视频超分脚本，且在真机上实际做过一次停启切换。不过「夜间大批量翻译跑到一半被视频任务中断、结束后再续跑」的完整串联，还要看接下来几晚的真实运行日志。
