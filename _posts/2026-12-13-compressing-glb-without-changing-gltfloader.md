---
layout: post
date: 2026-12-13 23:05:00 +0800
project: Web & Showcase
description: "Shrinking two legacy Three.js GLB scenes from 40.43 MiB to 14.13 MiB and 12.24 MiB to 5.50 MiB via gltf-transform without introducing Draco or Meshopt decoders, plus a binary GLB header guard."
ref: compressing-glb-without-changing-gltfloader
lang: en
title: "Compressing 40 MB Three.js GLB Scenes to 14 MB Without Touching the Loader"
tags: [Three.js, WebGL, GLB, Docker, Python]
image: /assets/og/compressing-glb-without-changing-gltfloader.png
---

> **Anonymization note**: Hostnames, internal addresses, directory names, product models, and scene labels in this post are anonymized; no specific organization, client, or proprietary asset is disclosed.

Across ten browser-based 3D showcase scenes served behind one static Nginx gateway, eight newer scenes already shipped at 7.8 MB to 13.5 MB using `KHR_draco_mesh_compression` and `EXT_texture_webp`. Two older scenes stayed uncompressed: **Scene A** weighed `40.43 MiB` (43 JPEGs and 4 PNGs inside the GLB), and **Scene B** weighed `12.24 MiB` (14 JPEGs).

On mobile connections, downloading a 40 MB model stalled the initial 3D tab. Both legacy pages used plain Three.js `GLTFLoader` with zero decoder setup (`setDRACOLoader` and `setMeshoptDecoder` were never wired), so enabling Draco or Meshopt without editing and re-testing the frontend bundle would break loading immediately.

## 1. Choosing a plain-loader compression pipeline

Inspecting the vendored `GLTFLoader.js` confirmed that `WebP` (`EXT_texture_webp`) and quantized vertex attributes (`KHR_mesh_quantization`) work out of the box through `createImageBitmap` and standard glTF 2.0 accessors, whereas `KHR_draco_mesh_compression`, `EXT_meshopt_compression`, and `KHR_texture_basisu` throw immediately when no extra decoder is registered.

Instead of touching two older frontend bundles, I ran a five-step `gltf-transform` pipeline that keeps standard `GLTFLoader` compatibility:

1. `dedup` to merge duplicate buffers, accessors, and materials.
2. `prune` to drop unreferenced textures and accessors.
3. `resize --width 2048 --height 2048` to cap oversized texture maps.
4. `webp --quality 82` to convert embedded JPEGs and PNGs into WebP.
5. `quantize` to store normalized vertex attributes in smaller integer types.

## 2. Running `gltf-transform` in a throwaway container

Node.js was not installed on the workstation host, and installing global npm packages on a shared server leaves clutter behind. Using the existing `node:22-slim` image kept everything isolated in a temporary directory:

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

One permission detail caught me right away: files written by `node:22-slim` come out owned by `root:root`. When moved directly into a bind-mounted directory served by a non-root Nginx container (`user: "101:101"`), `chmod` from the unprivileged host account failed with `Operation not permitted`. Copying the output as the host user (`cp`, remove old, `mv`, `chmod 644`) ensured Nginx worker `101:101` could read the new binary cleanly, and running `rm -rf` inside a short `node:22-slim` mount cleaned up root-owned temporary `node_modules`.

## 3. Binary GLB header validation before replacing assets

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/compressing-glb-without-changing-gltfloader/glb-compression-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/compressing-glb-without-changing-gltfloader/glb-compression-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Bar chart and pipeline showing Scene A shrinking from 40.43 MiB to 14.13 MiB (-65.0%) and Scene B from 12.24 MiB to 5.50 MiB (-55.1%) using WebP textures, quantized geometry, and a Python GLB header check">
    </picture>
  </div>
  <figcaption>Before-and-after GLB sizes for Scene A and Scene B alongside the <code>node:22-slim</code> pipeline and 20-byte header guard.</figcaption>
</figure>

Before overwriting production assets, a short Python script reads the 20-byte GLB header and JSON chunk directly to confirm valid glTF 2.0 structure, non-empty meshes/nodes, and zero disallowed extensions:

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
    assert not (exts & FORBIDDEN), f"Unsupported extensions: {exts & FORBIDDEN}"
    assert len(meta.get("meshes", [])) > 0 and len(meta.get("nodes", [])) > 0
    return os.path.getsize(path), sorted(exts)
```

Measured output sizes and savings:

| Scene | Original size | Compressed size | Reduction | Meshes / Nodes | Added extensions |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Scene A | `40.43 MiB` | `14.13 MiB` | `65.0%` | 216 / 582 | `EXT_texture_webp`, `KHR_mesh_quantization` |
| Scene B | `12.24 MiB` | `5.50 MiB` | `55.1%` | 98 / 148 | `EXT_texture_webp`, `KHR_mesh_quantization` |

Finally, bumping `ASSET_VER` in each viewer's `app.js` (`?v=71` to `?v=72`, `?v=18` to `?v=19`) plus updating the catalog index thumbnails forced browsers and edge caches to fetch the smaller `.glb` immediately instead of serving cached `40 MiB` blobs. Both original files stay archived outside the web root with SHA-256 checksums for instant rollback.
