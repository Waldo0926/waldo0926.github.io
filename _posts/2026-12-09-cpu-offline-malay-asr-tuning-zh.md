---
layout: post
date: 2026-12-09 12:00:00 +0800
project: Server Ops
description: "在没有独立显卡的 12 核主机上，用离线马来语 Conformer 模型替换掉错配的中文 ASR 容器，记录线程配额、100 Hz 高通滤波、5 秒滑动窗口和降误报调优"
ref: cpu-offline-malay-asr-tuning
lang: zh-Hans
title: "纯 CPU 跑离线马来语实时语音识别：滤波、滑动窗口和降误报"
tags: [Python, ASR, PyTorch, WebSocket, Linux]
image: /assets/og/cpu-offline-malay-asr-tuning-zh.png
---

原来跑在本地主机上的语音识别容器一直识别不出马来语关键词，查日志才发现底层默认拉起来的是中文 `paraformer-large` 模型，现场说话全被转成了中文谐音。

主机只有 12 核 CPU、没有独立显卡。最后把原容器下线，换成宿主机上跑的 Python WebSocket 服务，底层用 `mesolitica/conformer-medium` 离线模型，协议保持和原流式 JSON 加 16 kHz PCM 握手兼容，上游 Java 后端一行代码都不用改。

## 确保断网也能离线拉起

原容器启动时会联网检查模型仓库，在学校或现场隔离内网里容易卡住。我把模型权重（`model.pt`、`malay-stt.model`、`malay-stats.json`）固化到本地目录后，在启动脚本里显式加上离线环境变量：

```bash
export HF_HUB_OFFLINE=1
export TRANSFORMERS_OFFLINE=1
exec python3 server.py
```

这个服务通过 systemd 运行，监听在 Docker 网桥地址（`172.20.0.1:10097`）上。冷启动时 systemd 偶尔比 Docker 建网桥更快一步，所以在启动 Python 之前加了最多 15 秒的 `ip -4 addr show` 轮询，等网桥 IP 出现再 bind 端口。顺手把原脚本里每次启动都用 `sed -i` 改写自身的逻辑改成“检测到 CRLF 才处理”，避免每次开机刷一次文件修改时间。

## CPU 线程配额和帧对齐

现场有 6 路 16 kHz 单声道 PCM 音频同时推流。如果不限制线程数，PyTorch 默认吃满核心会让多路推理互相抢锁，延迟抖动很大。把单路推理限制在 4 线程，配合 6 个 worker 的 `ThreadPoolExecutor`，6 路并发下的 CPU 占用和响应比较稳。

`malaya-speech` 的 Conformer 模型下采样参数是 `hop=160`、`time_reduction=4`，输入样本数必须是 `640`（40 ms）的整数倍，所以切片和步进都按 640 对齐：

```python
FRAME_ALIGN_SAMPLES = 160 * 4
ONLINE_CHUNK_SAMPLES = max(
    FRAME_ALIGN_SAMPLES,
    int(SAMPLE_RATE * ONLINE_SEGMENT_SEC) // FRAME_ALIGN_SAMPLES * FRAME_ALIGN_SAMPLES,
)
```

同时给每路流加了 30 秒的 `MAX_SEGMENT_BYTES` 环形截断保护，避免长时间连续环境噪声把缓存越撑越大。

## 从固定切片改成 5 秒滑动窗口

一开始按 0.8 秒固定切片送推理，词经常被切在半截，CPU 下准确率掉得很明显。后来改成 5.0 秒滚动上下文窗口、每 0.5 秒步进一次（缓冲满 0.8 秒就开始首轮识别），既能给模型足够上下文，也不用干等 5 秒才出第一个字。

真正让准确率稳定下来的主要是三步信号处理：

- **100 Hz 巴特沃斯高通滤波**：用 `scipy.signal.sosfiltfilt` 滤掉空调低频嗡嗡声、风扇底噪和房间回声。
- **尾部静音跳过**：新进来的 0.5 秒帧能量低于静音门限就直接跳过这一步推理，省下大量空算力。
- **同句去重**：0.5 秒滑动窗口经常连续吐出同一句文本，返回前和上一帧去重，只把变化后的新结果推给后端。

## 真实房间里的降误报取舍

为了弥补口音和底噪影响，我在解码里加了 N-best 候选关键词提权，但实测发现一些单音节或日常高频短词在正常聊天时很容易误触发。

最后做了两处收敛：一是把容易误报的短词从词库里清掉，收紧匹配阈值，并把后端告警防重间隔设成 10 秒；二是把报警提示音 WAV 开头和结尾共 3.682 秒的死静音裁掉（总长从 11.744 秒缩到 8.062 秒），缩短播报占用通道的时间。

调整完重启后，6 路音频通道正常握手在线，整个 Python 语音服务内存占用稳定在 1 GB 左右，不需要独立显卡就能扛住日常识别。
