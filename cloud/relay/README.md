# Nagi MCP 中转

默认启动一个 Node.js 中转容器，后端只监听宿主机回环端口。云端保存管理员密码校验值、各设备的配对和暂停状态。账号、密码校验、授权、会话和写入回执都在生产机 Nagi。HTTPS 在入口终止，登录表单和令牌经中转传递，因此需要信任中转主机。同一个 IP 和端口可服务多台 Nagi。各台桌面主动连出，用户在 MCP 客户端填写目标设备的 MCP 地址，用该设备上的账号登录。生产机的本机主令牌继续只用于回环接口。

## 快速部署（公网 IP）

准备一台有固定公网 IPv4 的 Linux 服务器，安装 Docker Engine、Docker Compose v2 和 curl。以下命令在**云服务器**执行。先下载发行包，解压到准备长期保留的目录：

```sh
curl -fL -o nagi-relay.tar.gz https://github.com/YufeiSun5/Nagi/releases/download/v0.1.34/nagi-relay-0.1.34.tar.gz && tar -xzf nagi-relay.tar.gz
```

**新服务器**：在安全组放行入站 TCP **443**，确保本机 443 空闲。把示例 IP 换成自己的公网 IPv4，然后执行：

```sh
sh nagi-relay/setup.sh 203.0.113.10
```

脚本启动中转和 Caddy，申请公网 IP 证书，验证 HTTPS，然后在终端显示 MCP 地址和十分钟有效的配对码。此模式用 TCP 443 验证证书，签发机构和续期时均须能够从公网访问。

**自定义 HTTPS 端口**：把端口作为第二个参数，例如 `sh nagi-relay/setup.sh 203.0.113.10 9443`。安全组放行入站 TCP **9443** 供客户端使用，并开放 TCP **80** 供证书验证和续期。独立部署时，这两个端口都需要空闲。生产机填写同一端口，MCP 地址是 `https://203.0.113.10:9443/mcp`。请选择 1–65535 内的空闲端口，80 留给 HTTP 验证，客户端浏览器也需允许访问所选端口。

**已有 Nginx 占用 443**：在使用 systemd 的 Linux 上，保持入站 TCP **80** 对公网开放，并放行 **8443** 给生产机与客户端。下例中的目录应换成该 IP 的 HTTP 站点实际静态根目录，需要能对外提供 `/.well-known/acme-challenge/` 文件：

```sh
sudo sh nagi-relay/setup.sh --nginx 203.0.113.10 /usr/share/nginx/html 8443
```

脚本会先验证静态目录，再申请证书、添加独立的 Nginx 监听，并启用每六小时检查一次的续期任务。中转容器常驻，Certbot 只在签发和续期时运行。Nginx 需已加载 `/etc/nginx/conf.d/*.conf`。如果已有自定义中转配置，请沿用原部署目录和维护方式。

最后一个参数可替换为其他可用 HTTPS 端口，例如 `9443`。此时安全组、Nagi 设置和 MCP 地址都使用该端口。

**配对与验证**：在生产机打开 Nagi 的「设置 → MCP 用户管理」，填写公网 IP、端口和终端显示的配对码，然后添加用户。在用户电脑的浏览器打开 `https://公网IP:端口/health`，应看到 `{"status":"ready"}`。最后在 MCP 客户端添加 `https://公网IP:端口/mcp` 并登录。443 可以省略端口号。

配对码过期时，在部署目录运行 `docker compose -p nagi-relay exec -T relay node server.mjs pair-code`。HTTPS 验证超时时，检查安全组和本机防火墙，再看 `docker compose -p nagi-relay logs --tail 30`。Nginx 模式可用 `systemctl list-timers nagi-relay-cert-renew.timer` 查看续期计划。

## 将已有中转升级到 v0.1.34

### 数据连接器与云端登录

连接器工具随 Nagi 桌面 MCP 提供，中转服务器复用现有的 OAuth 登录和已配对设备隧道。客户端在对应实例的 MCP 地址登录后调用 `list_connector_connections` 或 `run_connector_operation`，参数与本机一致。局域网 HTTP 的开关、端口和连接身份码只用于内网软件直连。数据库密码保存在运行 Nagi 的设备上。v0.1.24 中转程序已经支持这种透传，升级桌面即可使用本版接口。

在现有中转的 Compose 目录执行以下命令。下例使用项目名 `nagi-relay` 和服务名 `relay`，可先用 `docker compose ls` 核对。升级默认设备时会沿用已有的地址、证书和配对登记。新增设备应使用 v0.1.24 或更新的桌面版。

```sh
set -eu
umask 077
backup=$(mktemp -d "$PWD/.relay-backup-XXXXXX")
stage=$(mktemp -d)
cid=$(docker compose -p nagi-relay ps -q relay)
test -n "$cid"
docker inspect --format '{{.Image}}' "$cid" > "$backup/image-id"
docker exec "$cid" node --input-type=module -e 'import {DatabaseSync} from "node:sqlite"; import {join} from "node:path"; import {randomUUID} from "node:crypto"; const db=new DatabaseSync(join(process.env.NAGI_STATE_DIR||"/data","relay.sqlite")); const dest="/tmp/nagi-"+randomUUID()+".sqlite"; db.prepare("VACUUM INTO ?").run(dest); db.close(); console.log(dest)' > "$backup/snapshot-path"
snapshot=$(cat "$backup/snapshot-path")
docker cp "$cid:$snapshot" "$backup/relay.sqlite"
docker exec "$cid" rm -f "$snapshot"
tar -czf "$backup/service.tar.gz" Dockerfile .dockerignore package*.json ./*.mjs
curl -fL -o "$stage/relay.tar.gz" https://github.com/YufeiSun5/Nagi/releases/download/v0.1.34/nagi-relay-0.1.34.tar.gz
tar -xzf "$stage/relay.tar.gz" -C "$stage"
cp "$stage"/nagi-relay/*.mjs "$stage/nagi-relay/Dockerfile" "$stage/nagi-relay/.dockerignore" "$stage"/nagi-relay/package*.json .
docker compose -p nagi-relay up -d --build --no-deps relay
docker compose -p nagi-relay exec -T relay node server.mjs admin-init
```

首次初始化时保存终端显示的管理员密码。浏览器打开现有 HTTPS 地址的 `/health` 应返回 `{"status":"ready"}`，再打开 `/admin` 登录，确认原设备已重新连接。已有管理员的密码会继续生效。上述操作只更新中转服务，现有 Nginx、Caddy、证书续期任务和自选端口均可沿用。

若需要回退，先停止中转，在原目录恢复备份的服务文件，并在中转停止期间用同一份 `relay.sqlite` 快照恢复原数据卷、保持原文件属主，随后用原 Compose 项目重建启动。v0.1.23 的数据库结构与新版不同，回退需要同时恢复程序和快照。妥善保管仅供维护者读取的备份。

## 手动部署与域名接入

在运行 Docker Compose 的 Linux 主机上，把本目录放在专用目录中。在首次启动前创建仅部署用户可读的配置。把示例主机名改为自己的域名。

```sh
umask 077
test ! -e .env || exit 1
(
  echo 'NAGI_PUBLIC_ORIGIN=https://nagi.example.com'
  echo 'NAGI_TLS_HOST=nagi.example.com'
  echo 'NAGI_HTTPS_PORT=443'
) > .env
docker compose -p nagi-relay up -d --build
docker compose -p nagi-relay ps
```

已有 Nginx 或其他 HTTPS 入口时，将一个专用虚拟主机的全部请求转发至 `127.0.0.1:17846`，并支持 WebSocket Upgrade。该后端端口无需对公网开放。独立部署可运行 `docker compose -p nagi-relay --profile standalone up -d --build` 同时启动 Caddy。以公网 IPv4 直接接入时，把 `NAGI_PUBLIC_ORIGIN` 设为 `https://公网IP`，`NAGI_TLS_HOST` 设为该 IP，再增加 `NAGI_CADDYFILE=./Caddyfile.ip`。此配置让 Caddy 在公网 TCP 443 执行 TLS-ALPN-01 验证并续订短期 IP 证书。证书签发机构必须能够访问 TCP 443。已有应用占用 443 时，需要在已有 HTTPS 入口配置转发或另配入口地址。公网只需发布代理的 HTTPS 端口。设备协议后端仅绑定本机回环。

### 同一公网 IP 的 443 已被占用

现有 Nginx 可以在另一个端口（例如 TCP 8443）终止 TLS，再转发到 `127.0.0.1:17846`。把 `NAGI_PUBLIC_ORIGIN` 配成 `https://公网IP:8443`，客户端添加 `https://公网IP:8443/mcp`。在该端口配置包含目标 IP 地址的证书，并转发 WebSocket Upgrade。Nginx 的读取超时应超过中转的 120 秒请求超时。

签发和续期可以复用现有 80 端口的 `/.well-known/acme-challenge/` 静态目录。Certbot 5.4 或更新版本支持 `certonly --webroot --webroot-path <站点根目录> --ip-address <公网IP> --required-profile shortlived`。设置定时续期并在证书变化后重新加载 Nginx。客户端与生产机需要能访问 TCP 8443，签发机构需要能访问公网 TCP 80。[Let’s Encrypt IP 证书说明](https://letsencrypt.org/2026/03/11/shorter-certs-certbot)

### 云端管理与多台 Nagi

浏览器打开 `https://公网IP:端口/admin`。新安装时，安装脚本会在云服务器终端一次性显示管理员账号和随机生成的 43 字符密码，请保存到密码管理器。已有部署更新容器后，可在部署目录初始化管理员，也可指定账号名：

```sh
docker compose -p nagi-relay exec -T relay node server.mjs admin-init
```

默认管理员名为 `admin`，自定义名称作为最后一个参数。忘记密码时，由有服务器权限的维护者执行 `docker compose -p nagi-relay exec -T relay node server.mjs admin-reset admin`。此命令生成新密码，原管理会话随即失效。管理员仅管理转发，生产机账号由各台 Nagi 管理。

- 第一台可沿用默认设备及原有 `/mcp` 地址。增加生产机时，在管理页点「添加 Nagi」，输入便于识别的名称。每台设备有独立的 MCP 地址和一次性配对码。
- 已有设备在对应行点「获取配对码」。新码取代该设备尚未使用的旧码，十分钟内有效。到目标 Nagi 展开「设置 → MCP 用户管理 → 云端连接」完成配对。重新配对已有设备会替换它原先的连接。
- 「暂停转发」立即断开该设备并阻止重连。其他设备继续服务。「暂停全部转发」适用于整个中转，包括之后添加的设备。恢复全局转发后，之前单独暂停的设备仍需单独恢复。已派发的写操作请在生产机核对回执。
- 在桌面添加的用户保存在该生产机。首次登录修改临时密码，之后可重复登录。管理会话空闲 30 分钟或登录满 8 小时后需要重新验证。

### 获取默认设备配对码

取得仅使用一次、十分钟有效的配对码：

```sh
docker compose -p nagi-relay exec -T relay node server.mjs pair-code
```

## 接入与登录

1. 在生产 Nagi「设置 → MCP 用户管理」填写主机、端口和配对码。Windows 与 Linux 使用同一接入流程。Linux 需在运行 Chromium 的图形会话中启动。无人值守首配可设置 `NAGI_RELAY_ORIGIN` 和 `NAGI_PAIR_CODE_FILE`，后者指向只有运行账号能读取的纯文本配对码文件。成功后即可移除首配文件和这两个环境变量。
2. 在线后添加用户，分别交付临时密码。用户首次登录时更新密码。云端运行账号、SSH 密码和 Nagi 用户彼此独立。
3. 复制 MCP 地址。客户端须支持 Streamable HTTP、浏览器 OAuth 授权码与 PKCE，预注册的 OAuth 公共客户端 ID 为 `nagi-mcp`，无需客户端密钥，使用本机回环回调。支持动态注册的客户端会自动注册回环回调。
4. 登录用户共享已开放的业务工具。设置页或 `manage_mcp_users` 可查看、停用成员和撤销会话。停用或撤销后重新鉴权，先前已派发的保存仍需核对回执。
5. 远程编辑前调用 `claim_production_task`。能力备注使用 `note:<工具名>`。已接入的 WOS 编辑使用 `browser`，沿用本机 WOS 业务授权。当前浏览器编辑占用整套环境。不同能力备注可以并发写入。每次写入传入 `task_id`、新的 `operation_id` 和原始工具参数 `input`。重连后用原操作号查回执，保持相同参数重试可取回已完成的结果。
6. 结束调用 `release_production_task`。交给另一个已登录会话时调用 `handover_production_task`。业务保存结果未知时，在生产机核实后用本机主令牌调用 `confirm_production_reconciliation`。本机 MCP 继续监听 `127.0.0.1` 并校验原主令牌。

## 维护

升级前备份 Compose 配置、设备配对登记卷和独立 TLS 入口的证书卷。生产机数据目录中的 production-members.sqlite、production-tasks.sqlite 及 production-relay.json 分别保存账号与会话、任务回执和设备凭据。请限制备份访问权限。在两端正常停止后备份数据库。更换云端容器时保留卷，更换设备时重新配对。
