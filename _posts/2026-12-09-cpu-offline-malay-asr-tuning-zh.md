---
layout: post
date: 2026-12-09 12:00:00 +0800
project: AI & Data
description: "在没有独立显卡的 12 核主机上，用离线 mesolitica/conformer-medium 替换错配的中文 ASR 容器，记录模型 A/B 对比、双门限静音门控、5 秒滑动窗口、N-best 关键词提权和零驱动词表同步"
ref: cpu-offline-malay-asr-tuning
lang: zh-Hans
title: "纯 CPU 跑离线马来语实时语音识别：滤波、滑动窗口和降误报"
tags: [Python, ASR, PyTorch, WebSocket, Linux]
image: /assets/og/cpu-offline-malay-asr-tuning-zh.png
---

> **脱敏说明**：本文中的主机地址、服务端口、数据表名与接口路径均已做泛化脱敏处理，不涉及真实厂商、站点或专有源码。

原来跑在本地主机上的语音识别容器一直识别不出马来语关键词，查日志才发现底层默认拉起来的是中文 `paraformer-large` 模型，现场说话全被转成了中文谐音。

主机只有 12 核 CPU、没有独立显卡。最后把原容器下线，换成宿主机上跑的 Python WebSocket 服务，底层用 `mesolitica/conformer-medium` 离线模型，协议保持和原流式 JSON 加 16 kHz PCM 握手兼容，上游 Java 后端一行代码都不用改。

## 1. 双模型 A/B 对比和纯离线拉起

选模型前在真机音频上对比了 `mesolitica/conformer-medium` 和 `mesolitica/conformer-medium-mixed`。实测单语原版 `conformer-medium` 在当前场景里目标词转写更干净，于是保留原版，把混合模型目录从磁盘删掉。

原容器启动时会联网查模型仓库，在隔离内网里容易卡住。把 `model.pt`、`malay-stt.model` 和 `malay-stats.json` 固化到本地目录后，在启动脚本里显式加上离线变量：

```bash
export HF_HUB_OFFLINE=1
export TRANSFORMERS_OFFLINE=1
exec python3 server.py
```

这个服务通过 systemd 监听在 Docker 网桥地址（`172.20.0.1:10097`）上。冷启动时 systemd 偶尔比 Docker 建网桥快一两秒，所以在启动 Python 前加了最多 15 秒的 `ip -4 addr show` 轮询，等网桥 IP 出现再 bind 端口，同时把脚本开头的 CRLF 检查改成检测到 `\r` 才用 `sed -i` 改写自身。

## 2. 线程配额、帧对齐重试和老开关联动坑

现场 6 路 16 kHz 单声道 PCM 同时推流。如果不限线程，PyTorch 默认吃满 12 核会让多路互相抢锁。最后把单路推理锁在 4 线程、线程池设 6 个 worker，并给每路加上 30 秒的 `MAX_SEGMENT_BYTES` 环形截断保护。

`malaya-speech` 的 Conformer 下采样是 `hop=160`、`time_reduction=4`，样本数必须是 `640`（40 ms）的整数倍。但实测即使先做过对齐，边界帧偶尔还是会触发模型内部的 `key_padded_mask` 或 shape 断言。因此在 `transcribe_pcm` 里捕获这类异常，每次按 `HOP_LENGTH`（160 样本）截掉一小段最多重试 4 次，避免单个异常音频把服务打挂：

```python
FRAME_ALIGN_SAMPLES = 160 * 4
for _ in range(TIME_REDUCTION):
    if len(audio) <= FRAME_ALIGN_SAMPLES:
        break
    audio = audio[:-HOP_LENGTH]
    try:
        return _decode_audio(audio, beam_width, keywords)
    except (AssertionError, RuntimeError):
        continue
```

切引擎时还踩到一个配置坑：即使后端已经切到了新的 ASR 引擎，配置文件里旧 ASR 的 `isUse` 开关也必须保持 `true`。之前试过把它改成 `false`，结果后端的录音收尾和 7 秒分段逻辑跟着一起停掉了。

## 3. 预处理和双门限静音门控

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/cpu-offline-malay-asr-tuning/asr-pipeline-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/cpu-offline-malay-asr-tuning/asr-pipeline-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="12 核 CPU 上 6 路马来语离线流式 ASR 信号流水线：100 Hz 高通滤波、双门限静音拦截、5 秒滚动窗口、Conformer 离线解码以及原始 TCP 关键词热更新">
    </picture>
  </div>
  <figcaption>无独显 CPU 上 6 路 16 kHz 音频流走 <code>mesolitica/conformer-medium</code> 的完整信号处理链路。</figcaption>
</figure>

收到 PCM 字节后，先转成 `float32` 并减均值去掉直流偏置，再用 4 阶 100 Hz 零相位巴特沃斯高通滤波（`scipy.signal.sosfiltfilt`）滤掉空调低频嗡嗡声和风扇底噪。

接着过一道双门限静音门控（`peak < 0.025`，或者 `rms < 0.026 且 peak < 0.09`）。用两个指标的原因是现场底噪 RMS 和 peak 都低，但突发的一声短促喊叫往往整段 RMS 依然不高、只有 peak 冲得很高。每次先只检查最新进来的尾部帧，安静时就能直接跳过整段 5 秒神经网络推理：

```python
def preprocess_audio(pcm_bytes: bytes):
    audio = np.frombuffer(pcm_bytes, dtype=np.int16).astype(np.float32) / 32768.0
    if audio.size == 0:
        return audio, 0.0, 0.0
    audio = audio - float(np.mean(audio))
    audio = sosfiltfilt(_HPF_SOS, audio).astype(np.float32)
    rms = float(np.sqrt(np.mean(audio * audio)))
    peak = float(np.max(np.abs(audio)))
    return audio, rms, peak
```

## 4. 5 秒滑动窗口、N-best 关键词提权和合并

早期按 0.8 秒固定切片送推理，词经常被切在半截。后来改成 5.0 秒滚动上下文窗口、每 0.5 秒步进一次（满 0.8 秒就开始首轮输出，段间保留 0.8 秒 `carry` 重叠），既给了足够上下文，也不用干等 5 秒才出字。

在线步进用 `beam_width=5`，段末收尾的离线复核用 `beam_width=8`。在 `select_best_hypothesis` 里加了静音幻觉拦截和 N-best 关键词提权：

```python
empty_prob = max((p for t, p in parsed if not t), default=0.0)
best_text, best_prob = max(nonempty, key=lambda x: x[1])
if empty_prob >= 0.55 and best_prob < 0.15:
    return ""

min_prob = max(best_prob * 0.25, 0.0015)
viable_kw = [(t, p) for t, p in nonempty if p >= min_prob and any(kw in t for kw in keywords)]
if viable_kw:
    return max(viable_kw, key=lambda x: x[1])[0]
```

连续相同的 0.5 秒中间结果会被去重不重复推送；段落结束时 `merge_segment_texts` 会把离线 `beam_width=8` 的主句和在线流式里出现过的新词按序合并，防止段尾或边界词漏掉。

## 5. 零驱动词表热刷新和降误报汇总

为了不在 Python 环境里额外引入第三方 MySQL 驱动，也不在改词库时重启 ASR 服务，我在服务端写了一个轻量原生 TCP socket 客户端，每 30 秒从 `127.0.0.1:3348` 热刷新一次活跃关键词列表。

最后在真实房间里做了两项降误报收口：一是把日常高发、极易误触的单音节短词从词库里清掉，配合后端 10 秒防重冷却；二是把报警提示音 WAV 开头和结尾共 3.682 秒的死静音裁掉（总长从 11.744 秒缩到 8.062 秒），减少通道占用。

| 参数或指标 | 线上实测配置 | 作用说明 |
| --- | --- | --- |
| 模型与设备 | `mesolitica/conformer-medium`（CPU） | A/B 对比优于 `-mixed`，纯离线拉起 |
| 并发配额 | `torch_threads=4`，`workers=6` | 12 核主机稳定扛住 6 路 16 kHz 流 |
| 滑动窗口 | `5.0 s` 窗口、`0.5 s` 步进、`0.8 s` 起算与重叠 | 兼顾完整上下文与首字响应延迟 |
| 高通与静音门限 | `100 Hz` 4 阶滤波；`peak 0.025 / rms 0.026 / gate 0.09` | 压空调底噪同时不漏突发短喊 |
| 解码与内存 | 在线 beam `5`、离线 `8`、`30 s` 封顶（约 1 GB 内存） | 6 路全天稳定握手，无需独立显卡 |

后来又改了几轮，窗口、门限和上表已经不一样了，后续写在[《离线马来语关键词报警第二轮》](/2026/12/10/malay-asr-round-two-zh/)
