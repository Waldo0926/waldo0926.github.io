---
layout: post
date: 2026-12-09 11:30:00 +0800
project: Server Ops
description: "记录一台跑 Docker Compose 本地服务的主机排障和加固过程：静态 IP 与手动 DNS、Nginx sub_filter 无源码适配 HTTPS 和 WSS、消除 Druid 报错，以及配 UFW 时别拦断容器通信"
ref: ubuntu-docker-server-hardening
lang: zh-Hans
title: "本地 Ubuntu Docker 服务器排障和加固：静态网段、Nginx 改写、Druid 和 UFW"
tags: [Linux, Docker, Nginx, UFW, MySQL]
image: /assets/og/ubuntu-docker-server-hardening-zh.png
---

这两天整理了一台跑在本地路由器后面的 本地 Ubuntu 服务器，上面用 Docker Compose 起了一套服务（`nginx`、`mysql`、`redis`、MQTT 代理、对象存储和 Spring Boot 后端），外网通过 Cloudflare Tunnel 访问。

在桌面环境测试时一切正常，一遇到路由器重启或者从外网 HTTPS 域名打开页面，问题就全暴露出来了。下面记一下实测可复现、重启后也能保持的几处改动。

## 静态 IP、手动 DNS 和来电自启

第一次掉线是路由器重启引起的。`NetworkManager` 连续发了三次 DHCP 请求都返回 `state changed no lease`，网卡直接丢了 `10.10.0.10` 整整 11 分钟，局域网里的终端全部离线。

把网卡改成静态 IP（`10.10.0.10/24`，网关 `10.10.0.1`），再把路由器 DHCP 地址池缩到 `.120` 到 `.249`，避开服务器和固定设备段之后，路由器再重启也不会影响局部闭环。

改完静态 IP 紧接着发现 `getent hosts` 解析不了域名，原因是手动模式下默认没有配 DNS。用 `nmcli` 补上 `8.8.8.8` 和 `1.1.1.1`，同时关掉自动 DNS 覆盖，重启之后解析正常。

主机是一台 Dell 小主机，为了防断电和系统自动休眠，在 sysfs 里打开了来电自动开机，并把四个休眠目标全部 mask 掉：

```bash
echo On | sudo tee /sys/class/firmware-attributes/dell-wmi-sysman/attributes/AcPwrRcvry/current_value
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
```

## 不改源码适配 HTTPS 混合内容和 WSS

内网访问 `http://10.10.0.10:9005` 时，3D 静态资源和实时 WebSocket 都正常。换成 Cloudflare Tunnel 的 `https://demo.example.com` 之后，页面直接白屏或报错，因为后端接口返回了写死的 `http://10.10.0.10:9005` 和 `ws://` 地址，被浏览器当成混合内容拦截了。

手头没有后端源码可以重新编译，只能在 Nginx 层用 `map` 配合 `sub_filter` 做动态改写。通过识别 `X-Forwarded-Proto` 和 `Host`，让内网请求继续拿到 `http://` 和 `9005`，公网 HTTPS 请求拿到 `https://` 和 `443`：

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

在 `/api/` 代理里把 `Accept-Encoding` 置空，Nginx 才能对上游返回的 JSON 做替换；同时把 WebSocket 代理补上 `proxy_http_version 1.1` 和 `3600s` 超时，避免长连接每分钟被断开：

```nginx
proxy_set_header Accept-Encoding "";
sub_filter_types application/json text/plain;
sub_filter_once off;
sub_filter 'http://10.10.0.10:9005' '$client_proto://$http_host';
sub_filter '"host":"10.10.0.10","port":"9005"' '"host":"$host","port":"$client_ws_port"';
```

## 收敛公网管理路径和多余端口

扫了一遍本机监听端口和 `9005` 入口，发现几处之前没收口的地方：

| 检查位置 | 发现的问题 | 处理方式 |
| --- | --- | --- |
| `9005` 下的 `/api/druid/` 和 Swagger | 无鉴权直接返回 `200` | Nginx 直接返回 `403`，后端配置同步关闭 |
| `9010` 文件站 | 开着 `autoindex on` 列目录 | 改为 `autoindex off`，保留固定 URL 直链 |
| 废弃反代端口（`9006` 到 `9012`） | 请求超时或直接重置连接 | 删除无用 `server` 块和 Compose 端口映射 |
| 数据库、缓存和管理后台 | 全监听在 `0.0.0.0` | 把 `3348`、`6389`、`8281`、`18083`、`9001` 绑到 `127.0.0.1` |

另外给 Nginx 加上了 `server_tokens off`，`/index.html` 设 `no-cache`，`/static/` 和模型目录加 7 天缓存，并去掉了和 `Access-Control-Allow-Origin: *` 冲突的 `Access-Control-Allow-Credentials: true`。

## 消掉 Druid 每分钟刷屏报错和限制 JVM 内存

后台没人操作的时候，Spring Boot 的 `sys-error.log` 每天也能涨到 8 MB 到 9 MB，打开看全是 Druid 每分钟整点刷出来的 `discard long time none received connection`。

在 `application-druid.yml` 里加上 `keepAlive: true`，把 `logback.xml` 改成 `.log.gz` 压缩归档加 `1GB` 容量上限，再在 `docker-compose.yml` 里用 `JAVA_TOOL_OPTIONS` 传入参数，这样不用覆盖镜像里带解密 agent 的 `ENTRYPOINT` 就能生效：

```yaml
environment:
  - JAVA_TOOL_OPTIONS=-Xms512m -Xmx2048m -Ddruid.mysql.usePingMethod=false
```

同时关掉用不上的视频模块开关，下线两个空跑的流媒体容器，释放了接近 900 MB 内存。重建容器时旧流媒体容器因为僵尸进程卡住 `SIGTERM` 超时，等它退出成 `Exited 137` 后用 `docker rm -f` 清掉再跑 `docker compose up -d --remove-orphans` 就顺了。

## 开 UFW 防火墙时别把容器网桥拦断

主机默认没开 `ufw`。如果宿主机上还跑着供容器调用的服务（比如绑定在 Docker 自定义网桥 `172.20.0.1:10097` 上的本地语音识别服务），在 `ufw --force enable` 之前一定要放行网桥子网：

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

如果不加 `allow from 172.20.0.0/24`，容器往宿主机网桥 IP 发出的请求会被默认拒绝策略拦下来。

## 256 GB 硬盘上的 14 天滚动备份

硬盘只有 256 GB，备份脚本不能只写不删。每天凌晨 `03:15` 跑一次 `mysqldump --single-transaction` 加配置目录打包，再用 `find` 自动清掉 14 天前的旧包：

```bash
find "$BACKUP_DIR" -maxdepth 1 -type f \
  \( -name "db-*.sql.gz" -o -name "configs-*.tar.gz" \) \
  -mtime +14 -delete
```

首轮试跑生成的数据库压缩包是 200 KB，配置压缩包 32 KB。加上清掉约 6 GB 不再使用的旧离线模型包，并把 `journald` 限制在 500 MB、Docker 容器日志限制在单文件 `50m` 最多 3 份，根分区占用从 41 GB 降到了 35 GB（剩余 187 GB）。
