# WebTeamSpeak

WebTeamSpeak 是一个完整的浏览器 TeamSpeak 客户端实现，包含 Web 账户鉴权、TeamSpeak 身份管理、服务器配置管理、真实 TeamSpeak 客户端连接、频道文本聊天和浏览器语音桥接。

它不再使用 ServerQuery 冒充客户端，而是通过 `@honeybbq/teamspeak-client` 在后端建立真实 TeamSpeak UDP 客户端连接，再通过 WebSocket 与浏览器同步状态、文本和 Opus 语音帧。

## 功能

- Web 账户系统
  - 注册 / 登录 / 登出
  - HttpOnly SameSite 会话 Cookie
  - scrypt 密码哈希
  - 第一个注册用户自动成为管理员
  - 管理员可查看、启用、禁用用户
- TeamSpeak 身份管理
  - 每个 Web 账户独立 TeamSpeak identity
  - 自动生成身份
  - 导出 / 导入身份
- 服务器配置管理
  - 保存多个 TeamSpeak 服务器配置
  - 支持 host、port、默认昵称、默认频道
  - 默认不保存服务器密码和频道密码
- TeamSpeak 客户端能力
  - 真实 TS3/TS5/TS6 兼容 UDP 客户端连接
  - 获取频道列表
  - 获取在线用户
  - 进入频道
  - 发送 / 接收文本消息
  - 接收 poke、用户进入、离开、移动事件
- 语音能力
  - 浏览器麦克风 PCM -> WebCodecs Opus -> WebSocket -> 后端 -> TeamSpeak `sendVoice`
  - TeamSpeak 语音包 -> 后端 -> WebSocket -> WebCodecs Opus decode -> 浏览器播放
  - 支持静音麦克风、静音扬声器、说话状态提示
- UI
  - 登录 / 注册落地页
  - 玻璃拟态布局
  - 左侧服务器和账户配置
  - 中间频道树 + 聊天
  - 右侧语音控制 + 在线用户 + 管理员面板

## 运行

需要 Node.js 20.19+。

```bash
npm install
npm start
```

打开：

```text
http://localhost:5173
```

可用环境变量：

```bash
PORT=8080 npm start
DB_PATH=/path/to/db.json npm start
SECURE_COOKIES=1 npm start
```

## Docker 镜像构建和启动

构建镜像：

```bash
docker build -t webteamspeak:latest .
```

本地启动：

```bash
docker run --rm \
  --name webteamspeak \
  -p 5173:5173 \
  -v webteamspeak-data:/app/data \
  webteamspeak:latest
```

打开：

```text
http://localhost:5173
```

指定端口和持久化目录：

```bash
docker run --rm \
  --name webteamspeak \
  -p 8080:8080 \
  -e PORT=8080 \
  -e DB_PATH=/app/data/db.json \
  -v /opt/webteamspeak/data:/app/data \
  webteamspeak:latest
```

后台运行：

```bash
docker run -d \
  --name webteamspeak \
  --restart unless-stopped \
  -p 5173:5173 \
  -v webteamspeak-data:/app/data \
  webteamspeak:latest
```

查看日志和停止：

```bash
docker logs -f webteamspeak
docker stop webteamspeak
```

部署到公网或非 localhost 域名时，语音麦克风权限通常需要 HTTPS。建议使用 Nginx/Caddy/Traefik 做 HTTPS 反向代理，并启用安全 Cookie：

```bash
docker run -d \
  --name webteamspeak \
  --restart unless-stopped \
  -p 127.0.0.1:5173:5173 \
  -e SECURE_COOKIES=1 \
  -v webteamspeak-data:/app/data \
  webteamspeak:latest
```

容器只需要暴露 Web 服务 TCP 端口。TeamSpeak 连接由容器主动向目标 TeamSpeak 服务器发起 UDP 出站连接；通常不需要额外映射 TeamSpeak UDP 端口，除非你的运行环境默认阻断容器出站 UDP。

## 同机部署优化

当 WebTeamSpeak 和 TeamSpeak Server 部署在同一台服务器上时，建议启用同机部署优化。它会默认或强制使用本机/宿主机地址连接 TeamSpeak，避免用户误填公网地址、NAT 回环和不必要的外网路径。

可用开关：

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `COLOCATED_TEAMSPEAK` | `0` | 启用同机部署优化。 |
| `COLOCATED_TEAMSPEAK_HOST` | `127.0.0.1` | 后端连接 TeamSpeak 的默认地址。Docker 访问宿主机时通常用 `host.docker.internal`。 |
| `COLOCATED_TEAMSPEAK_PORT` | `9987` | TeamSpeak UDP 服务器端口。 |
| `COLOCATED_FORCE_HOST` | `0` | 强制忽略前端传入的 host/port，始终连接同机地址。 |
| `COLOCATED_HIDE_HOST_FIELD` | `0` | 在前端隐藏地址和端口字段。通常配合 `COLOCATED_FORCE_HOST=1` 使用。 |
| `COLOCATED_DEFAULT_SERVER_NAME` | `Local TeamSpeak` | 保存服务器配置时的默认名称。 |

裸机同机运行：

```bash
COLOCATED_TEAMSPEAK=1 \
COLOCATED_TEAMSPEAK_HOST=127.0.0.1 \
COLOCATED_TEAMSPEAK_PORT=9987 \
npm start
```

锁定为本机 TeamSpeak，不允许用户修改地址：

```bash
COLOCATED_TEAMSPEAK=1 \
COLOCATED_FORCE_HOST=1 \
COLOCATED_HIDE_HOST_FIELD=1 \
npm start
```

Docker 容器访问宿主机上的 TeamSpeak Server：

```yaml
services:
  webteamspeak:
    extra_hosts:
      - "host.docker.internal:host-gateway"
    environment:
      COLOCATED_TEAMSPEAK: "1"
      COLOCATED_TEAMSPEAK_HOST: host.docker.internal
      COLOCATED_TEAMSPEAK_PORT: 9987
```

如果 TeamSpeak Server 也在同一个 Compose 网络里，直接使用 TeamSpeak 服务名：

```yaml
environment:
  COLOCATED_TEAMSPEAK: "1"
  COLOCATED_TEAMSPEAK_HOST: teamspeak
  COLOCATED_TEAMSPEAK_PORT: 9987
```

注意：容器仍需要能向 TeamSpeak Server 发起 UDP 出站连接。如果宿主机防火墙或 Docker 网络策略阻断 UDP，需要额外放行。

## 浏览器要求

文本、账户、频道功能只需要现代浏览器。

语音功能需要：

- Chromium 系浏览器新版 Chrome / Edge
- WebCodecs `AudioEncoder` / `AudioDecoder`
- Opus 编解码支持
- 麦克风权限
- HTTPS 或 `localhost`，否则浏览器通常不会开放麦克风

如果浏览器不支持 WebCodecs Opus，界面会禁用语音按钮，文本聊天仍可使用。

## 架构

```text
Browser
  ├─ Auth UI / Account UI
  ├─ Channel tree / chat UI
  ├─ WebSocket realtime transport
  └─ WebCodecs Opus encode/decode
       │
Node.js backend
  ├─ HTTP API
  ├─ WebSocket gateway
  ├─ JSON file database
  ├─ AuthService / ServerProfileService
  └─ TeamSpeakManager
       │
@honeybbq/teamspeak-client
  └─ Real TeamSpeak UDP client protocol
       │
TeamSpeak Server
```

## API 概览

### App

- `GET /api/app/config`

### Auth

- `POST /api/auth/register`
- `POST /api/auth/login`
- `POST /api/auth/logout`
- `GET /api/auth/me`

### Account

- `PATCH /api/account`
- `POST /api/account/password`
- `POST /api/account/identity/generate`
- `POST /api/account/identity/import`
- `GET /api/account/identity/export`

### Server Profiles

- `GET /api/servers`
- `POST /api/servers`
- `PATCH /api/servers/:id`
- `DELETE /api/servers/:id`

### TeamSpeak

- `GET /api/ts/state`
- `POST /api/ts/connect`
- `POST /api/ts/disconnect`
- `WS /ws`
  - `ts.connect`
  - `ts.disconnect`
  - `ts.refresh`
  - `ts.join`
  - `ts.text`
  - `voice.frame`

## 安全说明

- 数据库存储在 `data/db.json`，已被 `.gitignore` 忽略。
- 密码使用 Node.js `scrypt` 哈希，不明文保存。
- Web 登录会话使用随机 token，服务端只保存 SHA-256 token hash。
- TeamSpeak identity 可以导出，请像密码一样保存。
- 服务器密码和频道密码默认只用于当前连接，不写入数据库。
- 建议部署在 HTTPS 反向代理后，并设置 `SECURE_COOKIES=1`。

## 协议与项目依据

- `@honeybbq/teamspeak-client`：纯 TypeScript clean-room TeamSpeak 客户端协议库，支持 TS3/5/6、命令、事件、身份、Opus 语音包。
- TeamSpeak UDP 语音不是浏览器原生协议；本项目通过后端真实 TS 客户端 + 浏览器 WebCodecs/WebSocket 实现桥接。
- 官方 TeamSpeak Client SDK 不是用于让浏览器直接接入普通 TeamSpeak 服务器；完整 Web 客户端需要像本项目这样使用协议实现或后端桥接层。

## 已验证

- Node.js 语法检查：`npm run check`
- 本地服务启动
- Auth / Account / Server Profile API smoke test
- WebSocket 鉴权和初始状态推送 smoke test

真实语音通话需要连接实际 TeamSpeak 服务器进行端到端验证，因为握手、频道权限、服务器 codec 和网络条件取决于目标服务器。
