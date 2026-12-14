---
layout: post
date: 2026-12-09 11:30:00 +0800
project: Infra & GPU Ops
description: "记录一台跑 Docker Compose 的本地 Ubuntu 服务器排障和加固过程：抓包定位局域网怪问题、静态 IP 与手动 DNS、Nginx sub_filter 无源码适配 HTTPS/WSS、消除 Druid 报错、Docker 端口边界，以及配 UFW 时放行容器网桥"
ref: ubuntu-docker-server-hardening
lang: zh-Hans
title: "本地 Ubuntu Docker 服务器排障和加固：静态网段、Nginx 改写、Druid 和 UFW"
tags: [Linux, Docker, Nginx, UFW, MySQL]
image: /assets/og/ubuntu-docker-server-hardening-zh.png
---

> **脱敏说明**：本文中的主机地址、服务端口、数据表名与接口路径均已做泛化脱敏处理，不涉及真实厂商、站点或专有源码。

这两天整理了一台跑在本地路由器后面的 Ubuntu 服务器，上面用 Docker Compose 起了一套服务（`nginx`、`mysql`、`redis`、MQTT 代理、对象存储和 Spring Boot 后端），外网通过 Cloudflare Tunnel 访问。

在桌面环境测试时一切正常，一遇到路由器重启或者从外网 HTTPS 域名打开页面，问题就全暴露出来了。下面记一下两天里查出的具体根因和重启后依然稳定的改动。

## 1. 局域网抓包排错、静态 IP 和来电自启

第一次整片掉线是路由器重启引起的。`NetworkManager` 连续发了三次 DHCP 请求都返回 `state changed no lease`，网卡丢了 `10.10.0.10` 整整 11 分钟，局域网里的终端全部离线。

把网卡改成静态 IP（`10.10.0.10/24`，网关 `10.10.0.1`），再把路由器 DHCP 地址池缩到 `.120` 到 `.249`，避开服务器和固定设备段之后，路由器再重启也不会影响局部闭环。改完紧接着发现 `getent hosts` 解析不了域名，因为手动模式默认没配 DNS，用 `nmcli` 补上 `8.8.8.8` 和 `1.1.1.1` 并关掉自动 DNS 覆盖后恢复正常。

接着在网卡上用 `tcpdump` 结合中间件日志，排掉了三个很像服务端故障的设备问题：

- 有一台设备能正常 `ping` 通，但在后台始终显示离线。抓包发现它从来没往 `1005` 端口发过包，每 12 秒看门狗重启一次，核对设备配网页面才发现目标 HTTP 地址多打了一位数字。
- 另一台设备一直在广播找旧测试网段网关的 ARP（`who-has`），现场重写静态 IP 并清掉主机上的 `FAILED` ARP 缓存后彻底消失。
- MQTT 这边，上下线回调全报 `404` 是因为中间件 Webhook URL 少了一级路径前缀；另一台设备无法上线，最后查出是设备端 ClientID 前缀填错了。

硬件是一台 Dell 小主机，为了防断电和系统自己睡死，在 sysfs 打开了来电自动开机，并把四个休眠目标全部 mask 掉：

```bash
echo On | sudo tee /sys/class/firmware-attributes/dell-wmi-sysman/attributes/AcPwrRcvry/current_value
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
```

## 2. 不改源码适配 HTTPS 混合内容和 WSS

内网访问 `http://10.10.0.10:9005` 时，3D 模型和实时 WebSocket 都正常。换成 Cloudflare Tunnel 的 `https://demo.example.com` 后页面直接报错，因为后端 JSON 返回了写死的 `http://10.10.0.10:9005`，前端代码也写死了 `ws://`。

手头没有后端源码可以重新编译，只能在静态前端 JS 里加上按 `location.protocol` 自适应 `wss://` 的小补丁，再在 Nginx 层用 `map` 配合 `sub_filter` 做动态改写。识别 `X-Forwarded-Proto` 和 `Host` 后，内网继续拿 `http://` 和 `9005`，公网 HTTPS 拿到 `https://` 和 `443`：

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

在 `/api/` 代理里把 `Accept-Encoding` 置空，Nginx 才能替换上游压缩前的 JSON；同时给 WebSocket 代理补上 `proxy_http_version 1.1` 和 `3600s` 超时，避免长连接每分钟被断开：

```nginx
proxy_set_header Accept-Encoding "";
sub_filter_types application/json text/plain;
sub_filter_once off;
sub_filter 'http://10.10.0.10:9005' '$client_proto://$http_host';
sub_filter '"host":"10.10.0.10","port":"9005"' '"host":"$host","port":"$client_ws_port"';
```

顺手还把公开 `/audio/` 目录下残留的一份手工备份 WAV 移进了归档目录，并补建了每晚清理任务找不到的缺失录音目录，消掉定时任务报错。

## 3. 收敛公网管理路径和 Docker 编排隐蔽坑

对照 `ss -tulnp`、`docker-compose.yml` 和接口路径查了一遍，修掉几处容易遗漏的问题：

- **公网暴露 Druid 和 Swagger**：`9005` 下的 `/api/druid/index.html`、`/api/swagger-ui.html` 和 `/api/v2/api-docs` 无鉴权直接返回 `200`。Nginx 层直接对这些前缀返回 `403`，后端配置文件同步关闭，做成双保险。
- **目录浏览和废弃端口**：`9010` 文件站开着 `autoindex on`，另外 `9006` 到 `9012` 有 5 个废弃反代端口一直超时或重置连接。关掉目录浏览、删掉废弃 `server` 块、加上 `server_tokens off`，同时给 `/index.html` 加 `no-cache`、`/static/` 和 `/mapmodel/` 加 7 天缓存，删掉和 `Access-Control-Allow-Origin: *` 冲突的 `Access-Control-Allow-Credentials: true`。
- **时区挂载拼写错误**：Compose 里有四处把 `/etc/localtime` 拼成了 `locamtime` 或 `/ect/localtime`，导致容器日志时间错位，改成 `/etc/localtime:ro` 并重建才统一回东八区。
- **端口收口边界**：不能把所有端口一刀切全绑 `127.0.0.1`。后端代码通过宿主机 IP 访问对象存储 `9000` 端口（且 Nginx `sub_filter` 也精确匹配这个地址），如果收口 `9000` 会导致上传和模型读取失败。最后只把 `3348`、`6389`、`8281`、`18083` 和对象存储控制台 `9001` 绑到 `127.0.0.1`，保留 `9000` 给内网和容器网桥，并去掉 `redis` 多余的 `privileged: true`。
- **防容器复活和僵尸进程清理**：之前手工停过一个废弃隧道容器，但 `docker-compose.yml` 里还写着 `restart: always`，只要跑一次 `docker compose up -d` 就会自动复活。把无用服务块从 Compose 删掉，并用 `--remove-orphans` 重建后，顺带下线两个闲置视频容器，省出约 900 MB 内存。其中旧流媒体容器遇到僵尸子进程卡住 `SIGTERM` 超时退出成 `Exited 137`，用 `docker rm -f` 清掉就顺利完成重建。

## 4. 消掉 Druid 报错、JWT 轮换现象和多层日志封顶

后台没人登录的时候，Spring Boot 的 `sys-error.log` 每天也能涨 8 MB 到 9 MB，全是 Druid 每分钟整点刷的 `discard long time none received connection`。在 `application-druid.yml` 加 `keepAlive: true`，并在 Compose 里加 `JAVA_TOOL_OPTIONS` 传堆上限和 ping 参数（不覆盖镜像自带加密 agent 的 `ENTRYPOINT`），重启后这类报错直接归零：

```yaml
environment:
  - JAVA_TOOL_OPTIONS=-Xms512m -Xmx2048m -Ddruid.mysql.usePingMethod=false
```

查配置时还遇到两个值得留意的点：一是把默认的弱 `token.secret` 换成强随机串后，没刷新的旧浏览器标签每 30 秒会触发一次预期的 `SignatureException`，重新登录一下就行；二是这套系统内置节假日表拉取的是中国法定节假日，在海外部署如果启用“仅工作日/节假日”排班会错位，规则策略必须固定选“每天”。

为了防止 256 GB 的 SSD 长期运行被日志写满，一共做了四层封顶：

1. `journald` 配置 `SystemMaxUse=500M`。
2. 挂载出来的 Nginx 日志配每日 `logrotate`（保留 14 天、压缩、`copytruncate`）。
3. 写入全局 `/etc/docker/daemon.json` 限制 `json-file`（`50m` × 3 份），和 Compose 保持一致。
4. 修改 `logback.xml` 开启 `.log.gz` 压缩并加 `totalSizeCap`（`1GB` / `200MB`），顺便关掉 `spring.devtools.restart`。

## 5. 开 UFW 时放行容器网桥和 14 天滚动备份

系统默认没开 `ufw`。宿主机上跑着监听在 Docker 自定义网桥 `172.20.0.1:10097` 上的本地服务时，开启防火墙前一定要先放行网桥子网：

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

不加 `allow from 172.20.0.0/24` 的话，容器往宿主机网桥 IP 发出的请求会被默认拒绝策略拦掉。最后停掉无用的 `cups`、`cups-browsed` 和 `ModemManager`，把运维账号加进 `docker` 组，清掉废弃镜像和模型包，再加一条每天凌晨 `03:15` 的定时备份（`mysqldump --single-transaction` 加核心配置打包）并用 `find` 保留最近 14 天：

```bash
find "$BACKUP_DIR" -maxdepth 1 -type f \
  \( -name "db-*.sql.gz" -o -name "configs-*.tar.gz" \) \
  -mtime +14 -delete
```

## 改动前后实测对比

| 指标或检查项 | 加固前 | 加固后 |
| --- | --- | --- |
| 根目录硬盘占用（233 GB） | 已用 41 GB（19%，余 181 GB） | 已用 34 GB（15%，余 188 GB） |
| 运行容器数量 | 9 个（含闲置视频与旧隧道） | 仅 6 个核心容器 |
| Druid 每日错误日志 | 每天 8 至 9 MB | 归零（0 条） |
| 公网 `/api/druid/` 与 Swagger | 无鉴权返回 `200` | 返回 `403` |
| 主机防火墙（`ufw`） | 未启用 | 已启用并放行容器网桥 |
| 每日备份试跑体积 | 无自动备份 | 数据库 `200 KB` + 配置 `32 KB` |
