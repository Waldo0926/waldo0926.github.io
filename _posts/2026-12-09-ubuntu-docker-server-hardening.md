---
layout: post
date: 2026-12-09 11:30:00 +0800
project: Infra & GPU Ops
description: "Notes from turning a flaky local Ubuntu Docker server into a predictable host: packet captures for LAN faults, static IP with manual DNS, Nginx sub_filter for HTTPS and WSS, silencing Druid idle errors, and enabling UFW without breaking container traffic."
ref: ubuntu-docker-server-hardening
lang: en
title: "Hardening a Local Ubuntu Docker Server: Static IP, Nginx sub_filter, Druid, and UFW"
tags: [Linux, Docker, Nginx, UFW, MySQL]
image: /assets/og/ubuntu-docker-server-hardening.png
---

> **Anonymization note**: Host addresses, service ports, table names, and endpoint paths in this write-up are anonymized; no vendor, site, or proprietary source code is disclosed.

I spent two days cleaning up a local Ubuntu server running a Docker Compose stack (`nginx`, `mysql`, `redis`, an MQTT broker, object storage, and a Spring Boot backend) on a site router behind a Cloudflare Tunnel.

Everything worked on the bench, then broke as soon as the router rebooted or someone opened the web UI through the public HTTPS domain. Here are the faults I traced and the fixes that held across full reboots.

## 1. LAN packet captures, static IP, and power recovery

The first outage happened when the site router rebooted. `NetworkManager` sent three DHCP requests, hit `state changed no lease`, and dropped `10.10.0.10` for eleven minutes while every device on the LAN kept trying to connect.

Switching the interface to a static address (`10.10.0.10/24`, gateway `10.10.0.1`) and shrinking the router DHCP pool to `.120` through `.249` kept the server and fixed devices reachable even if DHCP stalled. Right after that switch, `getent hosts` stopped resolving domains because manual IP mode had no DNS configured. Adding `8.8.8.8` and `1.1.1.1` with `ignore-auto-dns=yes` via `nmcli` fixed outbound lookups and survived reboots.

Three device faults also looked like server bugs until I checked `tcpdump` and broker logs on the LAN interface:

- One device answered `ping` normally but stayed offline in the UI. Capturing packets on the NIC showed it never sent a single packet to port `1005` and rebooted its watchdog every 12 seconds. Its web config had an extra digit in the target URL.
- Another device kept broadcasting ARP requests for an old test subnet gateway (`who-has`), so we updated its static IP on site and flushed the stale `FAILED` ARP cache on Ubuntu.
- On the MQTT side, an online/offline webhook failed with HTTP `404` because the broker rule missed one path segment in the URL, and another terminal stayed offline because its MQTT ClientID had the wrong prefix.

On the Dell mini desktop itself, I turned on AC power recovery in sysfs so it boots automatically after a power cut, and masked the sleep targets so it never suspends while idle:

```bash
echo On | sudo tee /sys/class/firmware-attributes/dell-wmi-sysman/attributes/AcPwrRcvry/current_value
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
```

## 2. Fixing HTTPS mixed content and WSS without rebuilding the app

Over LAN (`http://10.10.0.10:9005`), the web UI loaded its 3D scene models and live WebSocket stream cleanly. Over `https://demo.example.com` through Cloudflare Tunnel, the browser blocked both because backend JSON still returned hardcoded `http://10.10.0.10:9005` URLs and frontend JS opened `ws://` connections.

Without the backend source tree to recompile the JAR, I fixed both in Nginx plus a small protocol check in the static frontend JS (`wss://` when `location.protocol === 'https:'`). Two `map` blocks inspect `X-Forwarded-Proto` and `Host` so LAN users still get `http://` on port `9005`, while HTTPS tunnel users get `https://` and port `443`:

```nginx
map $http_x_forwarded_proto $client_proto {
    default $scheme;
    https   https;
}

map "$http_x_forwarded_proto:$http_host" $client_ws_port {
    default           9005;
    ~^https:          443;
    ~^http:[^:]+$     80;
    ~^:[^:]+$         80;
}
```

Inside the `/api/` proxy location, clearing `Accept-Encoding` lets `sub_filter` rewrite the upstream JSON before sending it out, and adding `proxy_http_version 1.1` with a `3600s` read/send timeout stopped WebSocket sessions from dropping every minute:

```nginx
proxy_set_header Accept-Encoding "";
sub_filter_types application/json text/plain;
sub_filter_once off;
sub_filter 'http://10.10.0.10:9005' '$client_proto://$http_host';
sub_filter '"host":"10.10.0.10","port":"9005"' '"host":"$host","port":"$client_ws_port"';
```

I also moved a leftover manual WAV backup file out of the public `/audio/` directory into an archive folder, and created an empty recording directory that a nightly cleanup job expected so it stopped logging missing-directory errors.

## 3. Locking down exposed endpoints and Docker Compose traps

An audit of `ss -tulnp`, `docker-compose.yml`, and HTTP routes turned up several exposures and silent bugs:

- **Public Druid and Swagger**: `/api/druid/index.html`, `/api/swagger-ui.html`, and `/api/v2/api-docs` all returned HTTP `200` through `9005` with empty login credentials. I blocked those paths with `403` in Nginx and disabled both in Spring YAML as a second layer.
- **Directory listing and stale proxy ports**: `9010` had `autoindex on` while serving static firmware files, and five old proxy ports (`9006` to `9012`) either timed out or reset connections. I turned `autoindex` off, deleted the stale server blocks, added `server_tokens off`, set `no-cache` on `/index.html`, put 7 day caching on `/static/` and `/mapmodel/`, and removed `Access-Control-Allow-Credentials: true` wherever `Access-Control-Allow-Origin: *` was set.
- **Timezone typos**: four volume lines mounted `locamtime` or `/ect/localtime` instead of `/etc/localtime:ro`, shifting container timestamps.
- **Selective port binding**: blindly binding every service to `127.0.0.1` would break object storage uploads because the backend config connects via the host IP on port `9000` and Nginx `sub_filter` matches that exact string. So I bound `3348`, `6389`, `8281`, `18083`, and the object storage console `9001` to `127.0.0.1`, kept `9000` reachable from the Docker bridge, and stripped an unnecessary `privileged: true` from `redis`.
- **Stopping containers for good**: stopping an old reverse-tunnel container manually was not enough because `docker-compose.yml` still had `restart: always`. Any `docker compose up -d` would bring it back. Removing the unused service blocks and running `docker compose up -d --remove-orphans` also dropped two idle video containers (~900 MB RAM). One media container hung on a zombie child process (`Exited 137` after timing out on `SIGTERM`), so removing it with `docker rm -f` cleared the recreate.

## 4. Druid idle errors, JWT rotation, holiday tables, and log caps

Even with zero users logged in, the Spring Boot error log grew by 8 MB to 9 MB a day because Druid printed `discard long time none received connection` every 60 seconds. Adding `keepAlive: true` in `application-druid.yml` and setting `JAVA_TOOL_OPTIONS` in Compose fixed the idle check without overwriting the container's encrypted agent `ENTRYPOINT`:

```yaml
environment:
  - JAVA_TOOL_OPTIONS=-Xms512m -Xmx2048m -Ddruid.mysql.usePingMethod=false
```

Two small surprises showed up while verifying the backend configs. Rotating the default weak `token.secret` immediately triggered `SignatureException` every 30 seconds in logs from an already open browser tab until that tab logged in again, which confirmed the new key was active. Also, the app's built-in holiday schedule table pulls Chinese public holidays, so running it outside China requires keeping every alarm rule on an "every day" schedule instead of workday/holiday filters.

To keep a 256 GB NVMe drive from filling up over months of uptime, I stacked four log caps across the host:

1. `journald` capped at `SystemMaxUse=500M`.
2. Daily `logrotate` (`copytruncate`, 14 days, compressed) on mounted Nginx logs.
3. Global `/etc/docker/daemon.json` `json-file` limits (`50m` by `3` files) matching the Compose service limits.
4. `logback.xml` updated to `.log.gz` rotation with `totalSizeCap` (`1GB` for info/error, `200MB` for user logs), plus disabling `spring.devtools.restart`.

## 5. UFW rules for containers, host cleanup, and rolling backups

Ubuntu shipped with `ufw` off. Before enabling it, one rule is critical whenever containers on a custom bridge (`172.20.0.0/24`) talk to host services (like a local ASR server on `172.20.0.1:10097` or object storage on the host IP):

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp
sudo ufw allow in on tailscale0
sudo ufw allow from 172.20.0.0/24
sudo ufw allow 1003:1005/tcp
sudo ufw allow 1883/tcp
sudo ufw allow 9005/tcp
sudo ufw allow 9010/tcp
sudo ufw --force enable
```

Without `allow from 172.20.0.0/24`, UFW drops container-to-host packets. I also disabled `cups`, `cups-browsed`, and `ModemManager`, added the ops user to the `docker` group, removed old unused container tarballs and retired model directories, and scheduled a `03:15` cron job that runs `mysqldump --single-transaction`, packs the Compose/Nginx/YAML configs, and prunes backups older than 14 days:

```bash
find "$BACKUP_DIR" -maxdepth 1 -type f \
  \( -name "db-*.sql.gz" -o -name "configs-*.tar.gz" \) \
  -mtime +14 -delete
```

## Before and after on the live box

| Metric or check | Before | After |
| --- | --- | --- |
| Root NVMe usage (233 GB) | 41 GB used (19%, 181 GB free) | 34 GB used (15%, 188 GB free) |
| Running containers | 9 (including idle video & tunnel) | 6 core services only |
| Druid idle errors in log | 8 to 9 MB/day | 0 after restart |
| Public `/api/druid/` and Swagger | HTTP `200` (no auth) | HTTP `403` |
| Host firewall (`ufw`) | Disabled | Enabled with bridge allow rule |
| Daily backup test run | None | `200 KB` SQL + `32 KB` config `.tar.gz` |
