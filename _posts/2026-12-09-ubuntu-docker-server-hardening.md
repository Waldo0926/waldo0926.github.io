---
layout: post
date: 2026-12-09 11:30:00 +0800
project: Server Ops
description: "Notes from turning a flaky local Ubuntu Docker server into a predictable host: static IP with manual DNS, Nginx sub_filter for HTTPS and WSS without touching app code, silencing Druid idle errors, and enabling UFW without locking out containers."
ref: ubuntu-docker-server-hardening
lang: en
title: "Hardening a Local Ubuntu Docker Server: Static IP, Nginx sub_filter, Druid, and UFW"
tags: [Linux, Docker, Nginx, UFW, MySQL]
image: /assets/og/ubuntu-docker-server-hardening.png
---

I spent two days cleaning up an local Ubuntu server running a Docker Compose stack (`nginx`, `mysql`, `redis`, an MQTT broker, object storage, and a Spring Boot backend) on a local router behind a Cloudflare Tunnel.

The services worked on the bench, then broke as soon as the router rebooted or someone opened the web UI through the public HTTPS domain. Here are the concrete fixes that held up across full reboots.

## Static IP, manual DNS, and power recovery

The first outage happened when the site router rebooted. `NetworkManager` sent three DHCP requests, hit `state changed no lease`, and dropped `10.10.0.10` for eleven minutes while every device on the LAN kept trying to connect.

Switching the interface to a static address (`10.10.0.10/24`, gateway `10.10.0.1`) and shrinking the router DHCP pool to `.120` through `.249` kept the server and fixed devices reachable even when DHCP stalled.

Right after switching to manual IP, `getent hosts` stopped resolving domains because no DNS server was set on the connection profile. Adding explicit DNS servers (`8.8.8.8` and `1.1.1.1`) with `ignore-auto-dns=yes` in `nmcli` fixed outbound lookups and survived reboots.

On the hardware side (a Dell mini desktop), I enabled AC power recovery in sysfs so the box boots itself after a power cut, and masked the sleep targets so Ubuntu never suspends while idle:

```bash
echo On | sudo tee /sys/class/firmware-attributes/dell-wmi-sysman/attributes/AcPwrRcvry/current_value
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
```

## Fixing HTTPS mixed content and WSS without rebuilding the app

Over LAN (`http://10.10.0.10:9005`), the web UI loaded its 3D scene files and live WebSocket stream normally. Over `https://demo.example.com` through Cloudflare Tunnel, the browser blocked both because the backend JSON still returned hardcoded `http://10.10.0.10:9005` URLs and `ws://` endpoints.

Since I did not have the backend source tree to rebuild the JAR, I handled the rewrite in Nginx. Two `map` blocks inspect `X-Forwarded-Proto` and `Host` so LAN clients keep getting `http://` on port `9005`, while HTTPS tunnel traffic gets `https://` and port `443`:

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

Inside the `/api/` proxy location, clearing `Accept-Encoding` lets `sub_filter` rewrite the upstream JSON before sending it to the browser, and adding `proxy_http_version 1.1` with a `3600s` read/send timeout stopped WebSocket connections from dropping every minute:

```nginx
proxy_set_header Accept-Encoding "";
sub_filter_types application/json text/plain;
sub_filter_once off;
sub_filter 'http://10.10.0.10:9005' '$client_proto://$http_host';
sub_filter '"host":"10.10.0.10","port":"9005"' '"host":"$host","port":"$client_ws_port"';
```

## Locking down exposed management routes and dead ports

Checking the listening ports turned up a few easy wins that were wide open on `0.0.0.0` or exposed directly through the tunnel:

| Surface | What was wrong | Fix |
| --- | --- | --- |
| `/api/druid/` and Swagger on `9005` | Returned HTTP `200` with no auth | Return `403` in Nginx and disable both in Spring YAML |
| File server on `9010` | `autoindex on` exposed directory listings | Set `autoindex off` while keeping direct file URLs working |
| Unused proxy ports (`9006` to `9012`) | Timed out or reset connections | Removed stale `server` blocks and Compose port mappings |
| Internal DB, Redis, admin UIs | Bound to `0.0.0.0` | Bound `3348`, `6389`, `8281`, `18083`, `9001` to `127.0.0.1` |

I also added `server_tokens off`, `no-cache` on `/index.html`, and 7 day cache headers on `/static/` and `/mapmodel/`. Removing duplicate `Access-Control-Allow-Credentials: true` headers alongside `Access-Control-Allow-Origin: *` cleaned up the CORS responses too.

## Silencing Druid idle errors and capping Java memory

Even with zero users logged in, the Spring Boot error log grew by 8 MB to 9 MB a day because Druid printed `discard long time none received connection` every 60 seconds after MySQL idle checks.

Adding `keepAlive: true` in `application-druid.yml`, updating Logback to compress rotated files as `.log.gz` with a `totalSizeCap` of 1 GB, and setting `JAVA_TOOL_OPTIONS` in Compose fixed the log spam without overriding the container's encrypted agent `ENTRYPOINT`:

```yaml
environment:
  - JAVA_TOOL_OPTIONS=-Xms512m -Xmx2048m -Ddruid.mysql.usePingMethod=false
```

Turning off an unused camera integration flag in the app config also dropped memory usage by removing two idle media containers (`docker compose up -d --remove-orphans`). One old media container hung on a zombie process (`Exited 137` after timing out on `SIGTERM`), so removing it manually with `docker rm -f` cleared the way for a clean recreate.

## UFW rules that do not break Docker containers

Ubuntu shipped with `ufw` disabled. Before running `ufw --force enable`, there is one rule that is easy to miss when host services (like an ASR WebSocket server on `172.20.0.1:10097`) talk to containers on a custom bridge network:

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

Without `allow from 172.20.0.0/24`, UFW's default deny incoming policy drops packets from the backend container to services listening on the host bridge IP.

## Keeping backups from filling a 256 GB SSD

With a 256 GB NVMe drive, daily backups cannot grow forever. A small cron job at `03:15` dumps the database with `mysqldump --single-transaction`, packs the Compose, Nginx, and YAML configs with `tar`, and deletes snapshots older than 14 days:

```bash
find "$BACKUP_DIR" -maxdepth 1 -type f \
  \( -name "db-*.sql.gz" -o -name "configs-*.tar.gz" \) \
  -mtime +14 -delete
```

On the first test run, the compressed database dump came out to 200 KB and the config archive was 32 KB. Combined with cleaning up 6 GB of unused offline model tarballs and capping `journald` at 500 MB and Docker `json-file` logs at `50m` by 3 files, disk usage dropped from 41 GB to 35 GB with 187 GB free.
