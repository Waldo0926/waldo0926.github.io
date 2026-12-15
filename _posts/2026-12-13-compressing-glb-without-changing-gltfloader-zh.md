---
layout: post
date: 2026-12-13 23:05:00 +0800
project: Web & Showcase
description: "在不改动前端 Three.js GLTFLoader 的前提下，用 Docker 跑 gltf-transform 将两套老场景 GLB 分别从 40.43 MiB 压到 14.13 MiB、12.24 MiB 压到 5.50 MiB，并用 Python 解析 GLB 二进制头防踩坑。"
ref: compressing-glb-without-changing-gltfloader
lang: zh-Hans
title: "不改前端 Loader，把 40 MB 的 Three.js 场景 GLB 压到 14 MB"
tags: [Three.js, WebGL, GLB, Docker, Python]
image: /assets/og/compressing-glb-without-changing-gltfloader-zh.png
---

> **脱敏说明**：本文中的主机地址、域名、目录名、产品型号与场景名称均已做泛化脱敏处理，不涉及具体企业、客户或内部业务数据。

同一个展示网关下面挂了十套 Web 3D 场景。后来新建的八套已经用过 Draco 网格压缩加 WebP 贴图，单文件体积控制在 7.8 MB 到 13.5 MB 之间；但最早建好的两套老场景一直没压缩：**场景 A** 的 GLB 有 `40.43 MiB`（内嵌 43 张 JPEG 和 4 张 PNG），**场景 B** 有 `12.24 MiB`（14 张 JPEG）。

手机打开 40 MB 的模型经常在加载条卡住。偏偏这两套老页面用的都是原生 Three.js `GLTFLoader`，没有挂载 `DRACOLoader` 或 `MeshoptDecoder`。如果直接上 Draco，必须同时改前端代码并回归测试；如果不改前端，就需要走一条原生 `GLTFLoader` 开箱即用的压缩路线。

## 1. 选一条原生 `GLTFLoader` 兼容的压缩流水线

翻看项目里本地打包的 `GLTFLoader.js` 后确认：浏览器原生支持 `EXT_texture_webp`（走 `createImageBitmap` 解码）和 `KHR_mesh_quantization`（标准 glTF 2.0 顶点属性量化），不需要额外 JS 解码器；而 `KHR_draco_mesh_compression`、`EXT_meshopt_compression` 与 `KHR_texture_basisu` 在未注册对应解码器时会直接抛异常。

于是选定不引入外部解码器的五步 `gltf-transform` 管线：

1. `dedup`：合并重复的 buffer、accessor 与材质。
2. `prune`：清理未被引用的贴图和孤立数据。
3. `resize --width 2048 --height 2048`：把超过 2K 的贴图统一封顶到 2048 边长。
4. `webp --quality 82`：将内嵌 JPEG 与 PNG 贴图统一转码为 WebP。
5. `quantize`：把标准浮点顶点属性量化为更紧凑的整数类型。

## 2. 用临时 Docker 容器跑压缩，顺手绕开权限坑

工作站宿主机没有装 Node.js，也不想在公共服务器上污染全局环境。直接拿本地已有的 `node:22-slim` 镜像把 `@gltf-transform/cli` 和 `sharp` 装到临时目录执行：

```bash
docker run --rm \
  -v /tmp/gltf-tools:/tools \
  -v /path/to/backups:/in:ro \
  -v /tmp/glb-out:/out \
  node:22-slim sh -c "
    set -eu
    GT=/tools/node_modules/.bin/gltf-transform
    for name in scene_a scene_b; do
      \$GT dedup /in/\$name.glb /out/\$name.s1.glb
      \$GT prune /out/\$name.s1.glb /out/\$name.s2.glb
      \$GT resize --width 2048 --height 2048 /out/\$name.s2.glb /out/\$name.s3.glb
      \$GT webp --quality 82 /out/\$name.s3.glb /out/\$name.s4.glb
      \$GT quantize /out/\$name.s4.glb /out/\$name.opt.glb
      rm -f /out/\$name.s*.glb
    done
  "
```

这里踩了一个小坑：容器默认以 `root` 身份写出 `.opt.glb`，直接 `mv` 进静态站点目录后，文件属主仍然是 `root:root`，导致普通用户在后续 `chmod` 时报 `Operation not permitted`。由于前端静态服务以非特权用户 `101:101`（只读挂载）运行，必须保证所有静态文件有全局可读权限。解决办法是用宿主机普通用户 `cp` 复制一份再原子替换并 `chmod 644`，临时 `node_modules` 则再用一次 `node:22-slim` 容器 `rm -rf` 清理。

## 3. 替换前用 Python 解析 GLB 二进制头做门禁

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/compressing-glb-without-changing-gltfloader/glb-compression-zh.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/compressing-glb-without-changing-gltfloader/glb-compression-zh.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="场景 A 从 40.43 MiB 压缩至 14.13 MiB（减少 65.0%）、场景 B 从 12.24 MiB 压缩至 5.50 MiB（减少 55.1%）对比图与五步零解码器压缩流水线">
    </picture>
  </div>
  <figcaption>场景 A 与场景 B 压缩前后体积对比，以及保持普通 <code>GLTFLoader</code> 兼容的五步流水线和 20 字节头文件门禁。</figcaption>
</figure>

直接替换生产资产前，用二十几行 Python 读取 GLB 文件前 20 字节二进制头和紧随其后的 JSON chunk，确保结构完整且绝对没有混入前端不支持的扩展：

```python
import json, os, struct

FORBIDDEN = {
    "KHR_draco_mesh_compression",
    "EXT_meshopt_compression",
    "KHR_texture_basisu",
}

def check_glb(path: str):
    with open(path, "rb") as f:
        magic, ver, length, chunk_len, _ = struct.unpack("<4sIIII", f.read(20))
        meta = json.loads(f.read(chunk_len))
    assert magic == b"glTF" and ver == 2
    exts = set(meta.get("extensionsUsed", []))
    assert not (exts & FORBIDDEN), f"存在前端不支持的扩展: {exts & FORBIDDEN}"
    assert len(meta.get("meshes", [])) > 0 and len(meta.get("nodes", [])) > 0
    return os.path.getsize(path), sorted(exts)
```

实测结果如下：

| 场景 | 压缩前 | 压缩后 | 减少比例 | Mesh / Node 数 | 启用的关键扩展 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 场景 A | `40.43 MiB` | `14.13 MiB` | `65.0%` | 216 / 582 | `EXT_texture_webp`、`KHR_mesh_quantization` |
| 场景 B | `12.24 MiB` | `5.50 MiB` | `55.1%` | 98 / 148 | `EXT_texture_webp`、`KHR_mesh_quantization` |

最后一步是刷新浏览器与 CDN 缓存：把两个场景 `app.js` 里的 `ASSET_VER` 分别从 `?v=71` 升到 `?v=72`、从 `?v=18` 升到 `?v=19`，同步更新大厅清单里的缩略图版本，原文件带 SHA-256 校验留存在备份目录以备随时回滚。
