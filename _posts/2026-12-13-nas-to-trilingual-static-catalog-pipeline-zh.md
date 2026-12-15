---
layout: post
date: 2026-12-13 23:10:00 +0800
project: Web & Showcase
description: "以只读挂载的方式把公司 NAS 产品目录自动构建成 55 个三语静态资料页、Gotenberg 一页规格书 PDF 与二维码卡片，记录数值防幻觉校验以及上线后遇到的四个真实数据踩坑。"
ref: nas-to-trilingual-static-catalog-pipeline
lang: zh-Hans
title: "把共享 NAS 目录自动建成三语静态资料站：LLM 防幻觉与四个真实踩坑"
tags: [Python, LLM, Gotenberg, Docker, Automation]
image: /assets/og/nas-to-trilingual-static-catalog-pipeline-zh.png
---

> **脱敏说明**：本文中的主机地址、域名、目录名、产品型号与场景名称均已做泛化脱敏处理，不涉及具体企业、客户或内部业务数据。

团队日常把宣传册、Word 规格表、PPT 和演示视频按目录存放在 Samba NAS 上。内网找文件很方便，但销售在外面用手机给客户发资料时，需要的是能直接点开的网页、干净脱敏的 PDF、中英马三语规格页，以及可以印在彩页上的二维码。

为了避免人工维护两套资料，我用 Docker 里的 Python 脚本搭了一条夜间自动构建流水线：只读挂载 NAS 的已核准产品目录，自动生成整套静态产品资料中心。

## 1. 三段式流水线与数值防幻觉门禁

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/nas-to-trilingual-static-catalog-pipeline/nas-catalog-pipeline-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/nas-to-trilingual-static-catalog-pipeline/nas-catalog-pipeline-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="只读 Samba NAS 目录经价格拦截、本地 gemma4:12b 抽取加数字回源校验、输出 55 个三语静态页与 Gotenberg PDF 和二维码卡片的四阶段流程图">
    </picture>
  </div>
  <figcaption>从只读 Samba NAS 挂载到报价单隔离、<code>verified()</code> 数字回源核验以及 Gotenberg 单页 PDF 产出的完整流水线。</figcaption>
</figure>

整套脚本每天凌晨定时跑一遍，分成三步：

1. **`catalog.py`（扫描与敏感文件过滤）**：调用 `PyMuPDF`、`python-docx`、`python-pptx`、`openpyxl` 抽取文档文本，按目录层级划分优先级（根目录优先于补充资料，历史版本归档不对外公开），并用正则扫描 `RM`、`MYR`、`USD`、单价、报价、成本价等关键词。命中价格规则的文件写入 `review.txt`，绝不复制到网页输出目录。
2. **`specs.py`（本地模型抽取与数值防幻觉）**：把最多 30 KB 的文本喂给本机 Ollama（`gemma4:12b`），用 JSON Schema 强制输出英文摘要、亮点与最多 18 行核心规格，再翻译成简体中文和马来西亚马来语，数值列原样保留不进翻译。落地前每条规格都要过一遍确定性校验：

```python
def verified(value: str, source_norm: str) -> bool:
    nums = re.findall(r"\d+(?:\.\d+)?", value)
    if nums:
        return all(n in source_norm for n in nums)
    words = [w for w in re.findall(r"[a-z]{4,}", value.lower())]
    return not words or any(w in source_norm for w in words)
```

只要规格值里的数字没有在归一化原文里出现，整行直接丢弃进 `"dropped"`，宁可少写一行也不让模型编参数。

3. **`build_site.py`（站点、Gotenberg 排版与二维码）**：拷贝公开 PDF 与 400 MB 以内的演示视频，从 PDF 首页抽封面图，调本机 Gotenberg 容器把三语 HTML 渲染成 A4 一页规格书 PDF，输出 55 个产品静态页面与 300 DPI 二维码卡片回写到销售模板目录。

## 2. 真实文件目录里踩出的四个坑

这套流水线跑在 55 个真实人工维护的文件夹上，立刻暴露出四个纯测试样例看不出来的问题：

### 坑一：一份 Word 里塞了两款产品，数字对但张冠李戴
某款产品目录里放了一份 `.docx`，里面第一张参数表写的是另一款型号（模型 B），第二张表才是当前型号（模型 A）。本地模型把第一张表的 14 个数字原封不动抽了出来，数字校验 100% 通过，结果生成出来的标题和简介把产品 A 写成了产品 B。数字核对只能证明「数据出自原文」，证明不了「目录里放对了文件」。最后人工核对修正描述 JSON，保留对应规格。

### 坑二：提示词要求简体中文，仍然偶发混出繁体
虽然在系统提示词里明确要求 Simplified Chinese，但在全量巡检 `work/specs/*.json` 的 `zh` 字段时，依然有两份规格书里夹杂了 `開發`、`邏輯`、`編程`、`軟體`、`硬體` 等纯繁体字。后来加了一遍严格繁体字符集扫描脚本，定位并统一转回规范简体。

### 坑三：几百 MB 的印刷原档与 0 页损坏 PDF
把「综合目录与方案总览」纳入构建后，扫描发现根目录混着 154 MB 到 685 MB 不等的未压扁印刷原档 PDF，甚至还有一个 248 MB 的文件在 `PyMuPDF` 下读出 `len(doc) == 0` 页。如果不加限制，不仅网页拷贝膨胀、客户手机端根本下载不动，封面截图还会抛越界异常。最终在 `build_site.py` 里对总册分类加上 `100 MB` 上限过滤（跳过项写进 `review.txt` 提示在 NAS 原目录查阅），同时在 `thumb_from_pdf()` 里补上 `len(d) == 0` 保护。

### 坑四：纯视频演示条目与定时任务的 Ollama 依赖
有两款演示产品只有 `.mp4` 视频、没有任何 PDF 或 Word 文档，在站点里卡片没有封面图也没有介绍。这里没有去编造参数表，而是用容器里的 `ffmpeg` 截取视频第 15 秒关键帧作 `cover.jpg`，并在 `build_site.py` 里增加 `"video_only"` 和 `"overview"` 两种状态，只渲染三语概述与视频播放器，跳过规格表和规格书 PDF 生成。同时修改 `rebuild.sh`，仅当存在尚未生成 JSON 的新目录时才触发 `specs.py`，防止公司端 Ollama 未加载模型时把整晚的网页重建脚本拖垮。
