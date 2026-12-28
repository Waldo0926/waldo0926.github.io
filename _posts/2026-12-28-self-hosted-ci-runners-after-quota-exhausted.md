---
layout: post
date: 2026-12-28 07:10:00 +0800
project: Infra & GPU Ops
description: "Moving four private repositories' GitHub Actions checks onto isolated self-hosted containers after exhausting the monthly free quota: fixing cache loss on failed iOS tests, capping CPU and memory, cutting off LAN access via internal macvlan plus a Squid egress proxy, and catching Node's NODE_USE_ENV_PROXY quirk."
ref: self-hosted-ci-runners-after-quota-exhausted
lang: en
source_checked: 2026-12-28
title: "Moving Private CI to Self-Hosted Isolated Containers After Running Out of GitHub Actions Quota"
tags: [GitHub Actions, Docker, CI, Linux, Security, Squid]
image: /assets/og/self-hosted-ci-runners-after-quota-exhausted.png
---

> **Anonymization note**: This note describes moving private-repository CI onto a self-hosted machine during my internship. Company names, server aliases, repository names, internal paths, and private PR numbers have been removed, and container or file names are rewritten as generic examples.

On 26 December, the monthly GitHub Actions free allowance for private repositories ran out and every private pull request check stopped starting.

Looking back at the logs showed two avoidable drains. First, on 24 December a mobile iOS check ran nine times and failed eight times in the test step. Because `actions/cache` only saves when the entire job passes, each roughly 6-minute build was discarded, and macOS minutes count at 10x against the free quota (burning 80 to 140 Linux-equivalent minutes per run). Second, one web repository triggered on both `push` and `pull_request`, running every test suite twice per commit.

I plugged both leaks first, then moved checks for four private repositories onto isolated containers on a Linux host I manage.

## 1. Stopping the quota leaks first

Even on your own hardware, redundant runs waste time. I made three workflow adjustments right away:

- Split `actions/cache` in the iOS workflow into separate `restore` and `save` steps, saving the built app right after compilation before simulator tests begin. The cache key stayed identical, so real code changes still rebuild while failed test reruns skip compilation.
- Removed duplicate `push` plus `pull_request` triggers on feature branches so checks run once per PR and once after merging to `main`.
- Added `concurrency` with `cancel-in-progress: true` so a new push to a PR cancels any older in-flight run.

## 2. One container per repository with hard CPU, memory, and privilege caps

A personal GitHub account cannot share one self-hosted runner across repositories, so I created four containers (one per private repo) listening on a shared label `runs-on: self-ci`, each running one job at a time.

The host has 20 CPU cores and runs live internal services, so CI cannot starve production or touch host data. The Compose anchor locks down resources and privileges:

```yaml
x-runner: &runner
  image: self-ci-runner
  restart: unless-stopped
  init: true
  cpuset: "12-19"
  cpu_shares: 128
  pids_limit: 3000
  shm_size: 1gb
  cap_drop: [ALL]
  security_opt: ["no-new-privileges:true"]
  networks: [inside]
  depends_on: [proxy]
```

Four layers keep jobs contained:

- CPU and memory fences: all four runners share only cores `12` to `19`, leaving 12 cores untouched for live services, and `cpu_shares: 128` yields CPU whenever the host is busy. Memory and swap (`mem_limit` and `memswap_limit`) are capped per repo at 3 GB for the backend system, 4 GB for the web build and Playwright suite, 3 GB for the mobile repo, and 2 GB for a smaller prototype repo.
- Non-root with zero host mounts: containers run as user `runner` with `cap_drop: [ALL]`, `no-new-privileges`, no Docker socket, and no host bind-mounts. Since jobs cannot run `apt-get`, system packages such as `libgl1` (for OCR tests) and Chromium/Playwright shared libraries and fonts are baked into the runner image ahead of time.
- Clean workspace after every job: setting `ACTIONS_RUNNER_HOOK_JOB_COMPLETED=/opt/ci/clean.sh` deletes `$GITHUB_WORKSPACE` contents and any `/tmp` files owned by `runner` after each run.
- Persistent registration only: each container mounts a dedicated `/state` volume where a one-time, one-hour registration token stores `.runner` and credential files so restarts reconnect automatically.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/self-hosted-ci-runners-after-quota-exhausted/ci-runner-network-isolation-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/self-hosted-ci-runners-after-quota-exhausted/ci-runner-network-isolation-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Self-hosted CI isolation architecture: four non-root runners pinned to cores 12 to 19 inside a parentless internal macvlan network, reaching the internet only through a 256 MB Squid proxy blocking all private CIDRs and non-HTTP(S) ports.">
    </picture>
  </div>
  <figcaption>Runners sit on an internal macvlan network with no parent interface and reach only public ports 80 and 443 through a strict Squid proxy.</figcaption>
</figure>

## 3. Cutting off the LAN with `internal macvlan` and Squid

Putting CI containers on Docker's default bridge network leaves the host gateway, internal web apps, NAS, and office router reachable from inside any job. Even in private repositories, a dependency's `postinstall` script should never be able to probe the office LAN.

I split networking into `inside` and `outside`:

- `inside` uses `driver: macvlan` with `internal: true` and no parent interface. The four runners attach only to `inside`, so they can reach the proxy container and nothing on the host or LAN.
- One tiny Alpine Squid container (`ci-proxy`, 256 MB RAM limit, `cap_drop: [ALL]`) bridges `inside` and `outside`.

`squid.conf` denies every private, loopback, link-local, CGNAT, multicast, and IPv6 local range and permits only ports 80 and 443:

```text
http_port 3128
cache deny all
access_log none

acl inside dst 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 \
               169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 \
               224.0.0.0/3 ::1/128 fc00::/7 fe80::/10
acl web port 80 443

http_access deny inside
http_access deny !web
http_access allow all
```

One Node.js snag showed up right away: setting `http_proxy` and `https_proxy` made `curl`, `git`, `npm`, and Python route through Squid cleanly, while Node's built-in `fetch` ignored proxy environment variables completely. Adding `NODE_USE_ENV_PROXY=1` to the runner environment fixed it.

Once all four containers came up, I exec'd into a runner to verify that the live internal web app, NAS, and office router were unreachable both directly and via the proxy. All four runners showed online on GitHub and ran real PR checks cleanly.

<figure class="shot">
  <div class="shot-frame">
    <picture>
      <source srcset="{{ '/assets/posts/self-hosted-ci-runners-after-quota-exhausted/quota-burn-and-lifecycle-en.webp' | relative_url }}" type="image/webp">
      <img src="{{ '/assets/posts/self-hosted-ci-runners-after-quota-exhausted/quota-burn-and-lifecycle-en.png' | relative_url }}" width="1200" height="680" loading="lazy" alt="Left: the three quota drains fixed before migration. Right: the runner container lifecycle from one-hour token registration to post-job workspace cleanup.">
    </picture>
  </div>
  <figcaption>Left: fixing the three quota drains. Right: one-time registration and automatic post-job workspace cleanup.</figcaption>
</figure>

## 4. Two rules that stay non-negotiable, and what to watch next

- Never attach a public repository to these runners. Anyone can open a pull request on a public repo and run arbitrary code on the host. Before bringing up the private runners, I deregistered and removed three idle legacy runners on the same host that had been linked to public repositories.
- Keep deployment separate from CI. These four containers only run tests and builds; deployment stays on its own dedicated deploy runner.

Two items remain to observe over the coming weeks: the split-cache fix in the iOS workflow still needs its next real macOS run to confirm a test failure skips recompiling, and the 4 GB cap on the Playwright runner is worth watching as browser test suites grow.
