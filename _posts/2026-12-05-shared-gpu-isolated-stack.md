---
layout: post
date: 2026-12-05 17:30:00 +0800
project: Infra & GPU Ops
description: "Isolating a second user-level Ollama instance, keeping VRAM headroom for 4K rendering, building a nologin reverse SSH tunnel, and verifying pull-based off-site backups on a shared 20 GB GPU workstation."
ref: shared-gpu-isolated-stack
lang: en
source_checked: 2026-12-05
title: "Isolating a private LLM, a reverse tunnel and off-site backups on a shared 20 GB GPU host"
tags: [Linux, SSH, Ollama, Backup, Docker]
image: /assets/og/shared-gpu-isolated-stack.png
---

I recently got access to a 20-core, 62 GB RAM Linux workstation with a 20 GB GPU. The machine also runs 4K rendering and video processing. I wanted to move some heavy jobs from my VPS (Monash Hub and the WeChat Q&A bot) onto it without interfering with what is already running there.

As in my [home-server SSH note]({% post_url 2026-11-19-ssh-home-servers %}), real addresses, ports, usernames and internal paths are omitted. The sanitized templates and scripts are in [isolated-local-ai-gateway](https://github.com/Waldo0926/isolated-local-ai-gateway) and [personal-infra-dr-suite](https://github.com/Waldo0926/personal-infra-dr-suite).

## Checking whether a reboot would lock me out

Two things came up right after logging in. The kernel NVIDIA module and userspace NVML versions did not match, so `nvidia-smi` and new `--gpus all` containers failed. `ps aux` also showed a desktop Firefox process stuck since last month, using 141% CPU.

My first thought was to reboot and align the driver, but I was not sure if the login screen on the physical monitor would block remote access afterwards. Before touching `reboot`, I checked the basics: `lsblk` showed plain `ext4` partitions with no LUKS encryption; `ssh.socket`, WireGuard, Docker and the wired network's `autoconnect` were all enabled; and the user had `Linger=yes`. The password prompt on the screen was only the desktop greeter, so background services would come back on their own.

I skipped the reboot anyway. A 4K video batch was already running on the GPU, and testing `OLLAMA_HOST=127.0.0.1:11435` showed a host user-level Ollama process still detected the full 20 GB card through CUDA. Killing the stuck Firefox was enough for now.

## Keeping a separate stack and leaving VRAM headroom

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/shared-gpu-isolated-stack/architecture-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/shared-gpu-isolated-stack/architecture-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Architecture diagram separating the Cloud VPS (hardened SSH with nologin tunnel user) from the shared 20 GB GPU workstation's loopback-only personal stack and untouched co-located 4K render jobs">
    </picture>
  </div>
  <figcaption>Network, loopback, and VRAM boundaries between the public VPS, the isolated personal stack (<code>127.0.0.1</code> only), and co-located host jobs.</figcaption>
</figure>

The host already had a system Ollama and Open WebUI. Putting my own models and knowledge base in the same instance would mix model lists and chat history together.

I put everything personal under one directory and bound every port to `127.0.0.1` so nothing is reachable from the LAN:

- A user-level `systemd` unit runs a second Ollama on `127.0.0.1:11435` with its own `OLLAMA_MODELS` directory.
- A separate Open WebUI container listens on `127.0.0.1:3012` pointed only at `11435`, and a SQLite-backed Uptime Kuma listens on `127.0.0.1:3011`. One `ssh -N -L` command from my laptop opens all three.
- A script exports the synced WeChat bot SQLite database (115 taught Q&As and over 11,000 official-guide chunks) into Markdown files capped at 1.8 MB each so Open WebUI can index them cleanly.

I avoided filling the entire 20 GB card. A 30B MoE model like `qwen3:30b-a3b` takes roughly 18.5 GB and works alone, but a 4K Cycles render on the same host uses 5 to 9 GB and would immediately hit `CUDA OOM`. I went with `qwen3:14b` (~9.3 GB) as the main model and `qwen2.5:7b` (~4.7 GB) as a smaller backup, with `OLLAMA_KEEP_ALIVE=5m` and `OLLAMA_MAX_LOADED_MODELS=1`. After five idle minutes VRAM usage drops to zero, and even during overlap there is about 10 GB left for rendering.

## A reverse tunnel without changing global SSH rules

The VPS needed to reach local port `11435` and a local SearXNG instance without opening inbound ports on the workstation, so I set up a reverse SSH tunnel from the workstation to the VPS.

The first run failed with `remote port forwarding failed`. The VPS had `AllowTcpForwarding no` set globally under `/etc/ssh/sshd_config.d/`.

Instead of loosening the global rule, I added a `/usr/sbin/nologin` user on the VPS and enabled remote forwarding only for that account in its own drop-in file:

```sshdconfig
Match User tunnel-svc
    AllowTcpForwarding remote
    GatewayPorts no
    PermitListen 127.0.0.1:11435 127.0.0.1:18888
    X11Forwarding no
    PermitTTY no
```

The key in `authorized_keys` carries the same restriction (`restrict,port-forwarding,permitlisten="127.0.0.1:11435",permitlisten="127.0.0.1:18888"`). The account has no shell, and a typo in either place cannot open extra ports.

## Why I did not route live traffic to it yet

Once the tunnel came up, I ran a test from the VPS. SearXNG answered in milliseconds, while a cold `qwen2.5:7b` request took 34 seconds at `11.4 tokens/s`. On an idle GPU the same host runs over `95 tokens/s`.

The background 4K diffusion job was saturating the card at the time. WeChat official account replies time out after 5 seconds, so sending live traffic over without checking GPU load first would time out whenever a heavy job runs. For now, the tunnel is only for offline evals, nightly translation and fallback when free cloud APIs return 429.

## Pull-based off-site backups and integrity checks

Monash Hub's PostgreSQL dumps and the WeChat bot's `kb.sqlite` backups used to sit only on the VPS disk.

A 5 am cron job on the workstation now pulls them over SSH with a dedicated key, so the public VPS holds no credentials that can write to the off-site backup disk. For SQLite, copying the live WAL-mode file directly can produce a broken snapshot, so the script runs Python's `sqlite3.Connection.backup()` on the VPS first and syncs the snapshot instead.

Right after each pull, a verification script streams every `.sql.gz` file through `gzip` to check its CRC and runs `PRAGMA integrity_check` on every `.sqlite` file. On the first run, the 113 MB PostgreSQL archive (~608 MB uncompressed) and three SQLite files all passed. Since the workstation has no host `git` binary installed, a weekly Sunday cron uses the `alpine/git` container to keep bare mirrors (`git clone --mirror`) of all 37 public repositories in my GitHub account, taking 84 MB in total.

Everything has only been running since today. Once the current 4K video batch finishes, I will run an idle-GPU latency check for `qwen3:14b` with thinking disabled, and reboot during a quiet window to align the kernel driver and NVML versions.
