<div align="center">

<img src="docs/assets/nagi-mascot.svg" alt="Nagi 静航小船长" width="168" />

# Nagi · 静航浏览器

**让 AI 乖乖在后台开小船冲浪，不抢鼠标、不弹窗口；需要你时，一键原地坐进同一个活页面 ⛵✨**

*The cozy local Chromium workspace for Codex & MCP agents — quiet background sailing, zero-reload human-AI co-piloting.*

<p>
  <a href="https://yufeisun5.github.io/Nagi/zh.html"><b>🌐 中文官网</b></a> ·
  <a href="https://yufeisun5.github.io/Nagi/"><b>English</b></a> ·
  <a href="https://yufeisun5.github.io/Nagi/ja.html"><b>日本語</b></a> ·
  <a href="https://github.com/YufeiSun5/Nagi/releases/latest"><b>📦 下载最新版</b></a>
</p>

![Version](https://img.shields.io/badge/release-v0.1.40-E0563C?style=flat-square)
![Windows](https://img.shields.io/badge/Windows-x64-0EA5E9?style=flat-square&logo=windows&logoColor=white)
![Linux](https://img.shields.io/badge/Linux-x64-374151?style=flat-square&logo=linux)
![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon-1F2937?style=flat-square&logo=apple&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-Streamable%20HTTP%20%26%20stdio-6366F1?style=flat-square)
![Languages](https://img.shields.io/badge/UI-中文%20%7C%20EN%20%7C%20日本語-10B981?style=flat-square)

</div>

---

## ⛵ 这玩意到底是干嘛的？

说人话：**Nagi（静航）是专门给 AI Agent（Codex、Claude 等 MCP 客户端）准备的本机桌面浏览器。**

平时让 AI 帮你操作网页，基本只有两种折磨：

1. **让 AI 控你的日常 Chrome**：它啪一下弹出窗口、抢走你的鼠标和焦点，你正打着字呢光标飞了，而且一不小心还会串号污染你的 Cookie。
2. **让 AI 跑纯无头 Playwright**：表面很安静，但黑盒一样看不到进度；一旦遇到**扫码登录、滑块验证码、二次验证、或者某个怪异弹窗**，脚本直接当场躺平，重开手动浏览器又丢光了填到一半的表单。

**静航的做法很简单、也很讲武德：**

- 🫧 **后台静航，绝不打扰**：AI 的每个任务都住在自己独立的后台 Chromium **席位（Seat）** 里，有独立账号与存储，在幕后安安静静干活，绝不抢你前台焦点。
- 👀 **随时围观**：单窗分栏左侧能看到所有席位的实时缩略图与状态（待命 / AI 操作中 / 协同操作），点一下 **「查看」** 就能无打扰围观实时画面。
- 🤝 **原地接管，零刷新**：遇到验证码、扫码或者想自己微调两下？点一下 **「接管」**，静航会把**同一个活着的页面（`WebContentsView`）**原封不动挪到你面前——**不刷新、不丢草稿、不丢滚动条、不丢登录态**，甚至你和 AI 还能在同一个页面里协同操作！
- 🎈 **用完交还**：点一下 **「交还」**，页面丝滑退回后台，AI 接着干完剩下的活。

> **核心信条（拒绝 AI 糊弄学）**：不靠瞎截图乱点，也不靠“盲等 3 秒祈祷成功”。所有页面操作都走结构化索引、写锁序列化与真实网络/DOM 回执，**做没做成，拿证据说话。**

---

## 🥊 为什么不用普通浏览器 / 裸 Playwright？

| 你遇到的抓狂瞬间 | 传统方案 | 静航 Nagi 怎么治它 |
| --- | --- | --- |
| **抢焦点、乱弹窗** | 有头浏览器疯狂抢前台，无头浏览器完全黑盒 | **后台静默席位 + 单窗分栏工作区**：AI 在幕后干活，你在主界面随时围观、丝毫不抢键盘鼠标 |
| **验证码 / 扫码卡死** | 脚本卡住，手动打开新浏览器等于重来 | **同页零刷新接管**：把活页直接端到眼前，扫完码点「交还」，表单草稿和滚动位置纹丝不动 |
| **多任务串号污染** | 共用一套 profile，Cookie/标签互相打架 | **一席一隔离 + 子代理租约（Slot Lease）**：每个席位独立分区，主代理可给子代理下发单席位限时令牌 |
| **截图太费 Token、按钮老点错** | 每步截大图烧 Token，表格里 10 个「编辑」按钮分不清 | **同源页面状态索引 + 行/围栏精确定位**：Token 直降 **68%**（`2,593 → 816`），实测 **72/72 零误点** |
| **点完不知道有没有存进去** | `click()` 完 `sleep(3)` 全靠玄学 | **WriteGate + 网络回执 + Toolset 权限护栏**：动作和当轮 HTTP 回执、UI 终态绑定校验，MCP 严守 `127.0.0.1` |
| **工具包难分享、扩展不通用** | 换台电脑重新配半天，日常上网还要切 Chrome | **个人浏览模式 + 一键导 Chrome 扩展 + 3 种分享方式**：本地文件、局域网 4 位码、公网 1 对 1 P2P 直传 |

---

## ✨ 小静航的拿手好戏

- 🖥️ **单窗分栏 & 多窗口随心切换**：默认精致单窗分栏（左栏席位总览 + 右侧实时工作区），顶栏一键也能切回经典多窗口；深色（Quiet Obsidian）与浅色（Warm Alabaster）双主题，支持 **中 / 英 / 日三语**。
- 🤝 **同页人机协同接管**：零重载迁移真实 Chromium 页面，地址栏默认防误触只读，右键即可解锁编辑，支持完整原生快捷键与多标签拖拽重排。
- 🎬 **内置 4 模式 MP4 录制 & 一键截图**：支持录制整个 Nagi 窗口、总览画布、独立席位窗或纯后台网页，自动保存 MP4 并支持在设置「截图与录制」中直接回放管理。
- 🧩 **MCP Tools & Toolset（`.nagi-pack`）生态**：内置 `Core` 基础工具集，支持按产品导入/导出/热重载扩展 Toolset、SHA-256 完整性校验与失败自动回滚、按平台精细控制工具开关，还能给工具写中文备注名。
- 📡 **三种免折腾分享途径**：
  - **局域网 4 位验证码**：同网段自动发现、端到端加密传输，一步安装。
  - **公网 1 对 1 直连（P2P）**：免中间服务器、平时关闭；小包压缩为**一步口令秒传**，大包自动走 **WebRTC 点对点直连**。
  - **本地归档文件**：导出 `.nagi-pack` / `.nagi-product` 随时离线携带。
- 🌍 **日常个人浏览器 + Chrome 扩展**：自带个人浏览席位，一键扫描导入本机 Chrome 扩展或 `.crx`/`.zip`，支持固定到工具栏与自定义新标签页（如 iTab）。
- ☁️ **云端 MCP 中转 & 自动更新**：支持一台 Linux 服务器用 Docker Compose 轻松架设多设备 MCP 远程中转；Windows / macOS 双轨自动检查更新并校验 SHA-256。

---

## 🧪 不靠吹，看实测回执（Receipts, Not Vibes）

在打包版 Nagi 上针对真实复杂表格（**jsGrid** 与 **Tabulator**，覆盖首屏、排序、翻页）交叉实跑 4 种策略共 **72 轮**（校验真实写入值、取消回读与可信事件目标）：

| 执行策略 | 通过率 | MCP 调用次数 | 中位 Token 负载 (`o200k_base`) | 客户端延迟（中位 / P95） |
| --- | ---: | ---: | ---: | ---: |
| 整表逐步交互 | 18 / 18 | 7 | 2,593 | 30.15 / 133.55 ms |
| 定向区域逐步交互 | 18 / 18 | 7 | 1,808 | 27.59 / 120.81 ms |
| 定向合并验收 | 18 / 18 | 3 | 1,219 | 19.38 / 130.49 ms |
| **确定性流程 (`run_page_flow`)** | **18 / 18** | **1** | **816（↓ 68%）** | **15.02 / 116.81 ms** |

- 全程 **0 次点错目标**、**0 次被迫退回纯视觉盲点**、**0 次抢占前台焦点**。
- 浏览器内动作中位延迟 **5.61–6.60 ms**；页面首次索引 **~1.30 ms**；增量刷新 **0.33–0.43 ms**。

---

## 🚀 三步开船（Quick Start）

### 1️⃣ 安装静航

- **Windows x64（开箱即用）**：前往 [GitHub Releases](https://github.com/YufeiSun5/Nagi/releases/latest) 下载 `Nagi-Setup-<version>-x64.exe` 直接安装。最小化后常驻系统托盘，启动自动检查新版更新。
- **从源码运行 / 打包（Windows）**：
  ```sh
  npm ci
  npm run dev          # 开发热重载版（独立数据目录 %APPDATA%\Nagi Dev，MCP 默认端口 15239）
  npm run package:win  # 打包正式安装包至 dist/Nagi-Setup-<version>-x64.exe（MCP 默认端口 15238）
  ```
- **macOS（Apple Silicon `arm64`）**：在 [GitHub Releases](https://github.com/YufeiSun5/Nagi/releases) 下载 `Nagi-<version>-arm64-mac.zip`。ZIP 使用 ad-hoc 签名，未经 Apple 公证。
- **从源码运行 / 打包（macOS，需要 Node.js 26）**：
  ```sh
  npm ci
  npm run package:mac
  open dist/mac-arm64/Nagi.app
  npm run package:mac:release  # 生成 GitHub 发行 ZIP 和 macOS 更新清单
  ```
  > 签名发行版运行 `npm run package:mac:signed`（需钥匙串中的 `Developer ID Application` 证书，多团队可设 `NAGI_SIGN_TEAM_ID`）。

### 2️⃣ 接入 Codex / 任意 MCP 客户端

打开静航右上角 **设置 → MCP 本机接入**，一键复制 **JSON** 或 **TOML** 配置（会自动带上本机随机生成的 Bearer Token，仅监听 `127.0.0.1`）：

```toml
[mcp_servers.nagi]
url = "http://127.0.0.1:15238/mcp"
http_headers = { Authorization = "Bearer <从静航设置复制的本机令牌>" }
```

自 v0.1.43 起，Windows、Linux 和 macOS 使用相同的本机 MCP 端口规则。

| 版本 | 首选端口 | 备用端口 |
| --- | ---: | ---: |
| 正式版 | 15238 | 26238 |
| 开发版 | 15239 | 26239 |

若两个端口都不可用，Nagi 会让系统分配可用端口。每次启动都会重新尝试首选端口。实际地址见 **设置 → MCP 本机接入**，也可读取应用数据目录下的 `nagi-ready.json`。升级后，仍指向 47136 或 47137 的客户端需要重新复制配置。显式指定 `NAGI_MCP_PORT` 时不自动切换，macOS 仅允许显式指定对应版本的首选端口。

### 3️⃣ 第一次让 AI 出海

在新的 Codex / AI 对话里直接说，或按顺序调用：
1. `list_slots` —— 确认连通并查看当前席位；
2. `start_slot`（传入 `profile_id`、`url`，可选 `platform` / `viewport`）—— 启动一个干净独立的席位；
3. 用返回的 `slot_id` 与 `page_id` 开始自由操作，你随时可以在静航界面里点 **「查看」** 或 **「接管」**！

---

## 外部数据连接器

在「设置 → 连接器」选择「从 GitHub 获取」，安装与本机匹配的版本，再创建连接。也可从发行页下载签名的 `.nagi-connector` 文件，在离线设备上选择「导入插件包」。[官方连接器仓库](https://github.com/YufeiSun5/nagi-connectors.git) · [插件发行版](https://github.com/YufeiSun5/nagi-connectors/releases)

| 平台 | 桌面文件 | 插件文件名中的平台 |
| --- | --- | --- |
| Windows x64 | Setup 安装程序 | win32-x64 |
| Linux x64 | tar.gz 归档 | linux-x64 |
| macOS Apple Silicon | 测试 ZIP，未经 Apple 公证 | darwin-arm64 |

MySQL 和 PostgreSQL 连接器使用各自的数据库驱动。ODBC 连接器使用 Nagi 所在机器上与架构匹配的系统驱动和 DSN。Linux 和 macOS 需要 unixODBC。每条连接固定一个插件版本，可在编辑连接时切换。

展开连接并创建身份码，然后在「HTTP 接入」设置监听地址与端口并启用。从连接详情复制请求路径。请求中的参数占位符在 MySQL、ODBC 中为 `?`，在 PostgreSQL 中为 `$1`。以下示例中的身份码从调用方的环境变量读取。

```sh
curl -X POST "http://$NAGI_LAN_IP:8765/v1/connections/$CONNECTION_ID/run" \
  -H "Authorization: Bearer $NAGI_CONNECTION_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"operation":"query","statement":"SELECT ? AS n","params":[42]}'
```

`ping` 检查连通性，`query` 返回列名、行与截断标记，`execute` 执行写入并返回影响行数。单次查询最多返回 1,000 行、约 2 MiB 行数据。每次请求独立执行。身份码仅在创建时显示，可跨 IP 使用，撤销后该码的后续请求立即被拒。局域网模式监听所有 IPv4 网卡；跨不受信任网络传输时应使用 HTTPS 反向代理。

连接器是 Nagi 内置 MCP 的一部分。本机和云端 MCP 使用相同的 `list_connector_connections` 和 `run_connector_operation` 工具与参数。云端客户使用已配对实例的 MCP 地址登录；认证后的请求直接转发给 Nagi，即使局域网 HTTP 关闭、连接没有身份码也可使用。局域网软件则从连接详情复制包含真实网卡 IP 的 HTTP 地址，随请求携带该连接的身份码。

本机 MCP 可以通过 `list_connector_plugins` 查询已安装版本，设置 `include_catalog: true` 同时获取官方目录。调用 `install_connector_plugin` 安装签名版本，再用 `configure_connector_connection` 提交 `name`、`plugin`、`version` 和 `dsn`。静航在连接测试成功后加密保存，并返回连接 ID。原参数重试会返回同一 ID。由此工具创建的连接只在本机 MCP 的列表和操作中可见，桌面也可以管理该连接。

### 用本机 MCP 配置静航

| 设置页 | MCP 入口 |
| --- | --- |
| 浏览器扩展、个人浏览和工作区 | `get_nagi_settings`、`set_nagi_preferences`、`list_slots`、`list_chrome_extensions`、`install_browser_extension`、`update_browser_extension`、`remove_browser_extension`、`list_seat_browser_extensions` |
| 界面 | `get_nagi_settings`、`set_nagi_preferences`，支持主题、语言和默认窗口布局 |
| 截图与录制 | `list_nagi_media_files`、`manage_nagi_media_file` |
| MCP Tools | `list_capability_packs`、`reload_capability_packs`、`manage_nagi_toolsets`、`read_capability_tool_notes`、`set_capability_tool_note`、`list_workflow_tools`、`open_nagi_settings_directory` |
| Toolset 分享 | `get_nagi_lan_share`、`manage_nagi_lan_share`、`manage_nagi_direct_share` |
| MCP 本机接入 | `get_nagi_settings`、`copy_nagi_mcp_configuration` |
| MCP 用户与云端中转 | `get_production_relay`、`pair_production_relay`、`manage_mcp_users`、`list_production_tasks`、`release_production_task` |
| 数据连接 | `get_connector_settings`、`manage_connector_settings`、`list_connector_plugins`、`install_connector_plugin`、`configure_connector_connection`、`list_connector_connections`、`run_connector_operation` |
| 关于与软件更新 | `get_nagi_update_status`、`manage_nagi_update` |

导入和导出本机文件时，MCP 会打开系统文件对话框。连接身份码和含令牌的本机 MCP 配置可写入桌面剪贴板。设置管理入口使用本机主令牌。

## 🗺️ 系统架构与同页交接

Nagi 用清晰的进程边界把通用 Chromium 驱动、席位写锁、MCP 治理与站点适配彻底解耦：

<p align="center">
  <img src="docs/diagrams/architecture.svg" alt="Nagi 系统架构图" width="100%" />
</p>

点击「接管」与「交还」时，底层的同一个 `WebContentsView` 在单席位 `WriteGate` 保护下平滑迁移，页面状态零丢失：

<p align="center">
  <img src="docs/diagrams/handover-flow.svg" alt="同页人机交接生命周期" width="100%" />
</p>

更完整的模块边界与验收契约见 [架构、功能地图与验证契约](.ai/docs/architecture.md)。

---

## 📚 进阶指南与完整命令参考

<details>
<summary><b>☁️ 云端远程 MCP 中转部署（Docker Compose 一键搭建）</b></summary>

在装有 Docker Compose v2 且具备公网 IPv4 的 Linux 服务器上放行 TCP 443，执行：

```sh
curl -fL -o nagi-relay.tar.gz https://github.com/YufeiSun5/Nagi/releases/download/v0.1.34/nagi-relay-0.1.34.tar.gz && tar -xzf nagi-relay.tar.gz
sh nagi-relay/setup.sh 203.0.113.10
```

可传自定义 HTTPS 端口（如 `sh nagi-relay/setup.sh 203.0.113.10 9443`）。然后在静航 **设置 → MCP 用户管理** 中配对云端中转与管理用户。详细部署、Nginx 复用与升级说明见 [云中转快速部署指南](cloud/relay/README.md)。

</details>

<details>
<summary><b>🤖 macOS Codex 本地插件、stdio 桥接与后台无人值守启动</b></summary>

#### 方式一：本地 Codex 插件（macOS 推荐）
```sh
npm run build:codex-plugin
codex plugin marketplace add "$PWD/dist/nagi-codex-marketplace"
codex plugin add nagi@nagi-local
```
仅热更新工作流插件：`npm run build:codex-plugin -- --workflows-only`。验证命令：`npm run test:codex-plugin` / `npm run test:codex-plugin -- --installed`。

#### 方式二：Workspace stdio 桥接
```toml
[mcp_servers.nagi]
command = "node"
args = ["/path/to/Nagi/scripts/nagi-mcp-stdio.mjs"]
startup_timeout_sec = 10
tool_timeout_sec = 90
```
验证端到端连通性：`npm run test:codex`。

#### 后台无人值守启动（macOS）
```sh
./dist/mac-arm64/Nagi.app/Contents/MacOS/Nagi --background
```
- `--background` 静默驻留后台；`--show-inactive` 显示总览但不抢焦点。
- 就绪回执写入 `~/Library/Application Support/Nagi/nagi-ready.json`，本机令牌存放在 `0600` 权限的 `mcp.token` 中。

</details>

<details>
<summary><b>🧰 核心 MCP Tools 速查（页面状态、租约、Toolset 与诊断）</b></summary>

- **席位与设置**：`list_slots`、`start_slot`、`stop_slot`、`recover_page`、`get_nagi_settings`、`set_nagi_preferences`
- **浏览器扩展**：`list_chrome_extensions`、`install_browser_extension`、`update_browser_extension`、`remove_browser_extension`、`list_seat_browser_extensions`
- **页面状态与精准操作**：`query_page_state`、`act_on_page_state`、`observe_page_action`、`run_page_flow`、`page_state_metrics`、`click_and_observe`（支持 `within` 表格行/围栏限定与 `require_input` 前置校验）
- **多席位观测与诊断**：`observe_pages`、`read_diagnostics`、`read_request`、`read_response`、`read_dialog`、`resolve_dialog`
- **截图与录制**：`screenshot`（支持 `region_ref` 区域裁剪）、`hit_test_page`、`start_recording`、`stop_recording`、`list_recordings`

本机主 MCP 可用 `list_nagi_windows` 查看当前布局、主窗口和已打开的席位窗口。单独调用 `set_nagi_window_layout` 可切换 `split`（分栏）和 `multi`（多窗口）。`set_nagi_window_size` 接受 `target`、`width`、`height`，调整席位窗口时还要传 `slot_id`。尺寸单位是窗口内容区的逻辑像素，回执给出操作系统实际应用的尺寸。

| `start_recording.target` | 录制内容 | 开录时默认布局 |
| --- | --- | --- |
| `nagi_window` | 整个 Nagi 主窗口 | 分栏 |
| `overview` | 总览画布 | 多窗口 |
| `seat_window` | 指定席位的独立窗口，含页签和火焰 | 多窗口 |
| `page` | 指定席位的后台网页 | 当前布局 |

录制可以同时传 `layout_mode` 和 `window_size`，例如 `{"target":"nagi_window","window_size":{"width":1280,"height":720},"name":"交接演示"}`。后台网页使用自身视口。窗口和布局的调整在停止录制后保留，启动布局偏好保持原值。

截图和录制均支持 `name`。例如 `交接演示` 保存为 `交接演示.png` 或 `交接演示.mp4`，也可以带对应扩展名。省略名字会生成默认名。重名时依次追加 ` (1)`、` (2)`。读取截图、开始录制和停止录制的回执均包含实际的 `filename` 和 `path`。席位令牌可以截取所属席位的页面，窗口管理和录像由本机主 MCP 提供。
- **子代理租约（Slot Lease）**：`issue_slot_lease`（支持 `capability_pack_ids` 最小权限下发）、`handover_slot_lease`、`revoke_slot_lease`、`list_slot_leases`
- **Toolset 与工具注释**：`list_capability_packs`、`reload_capability_packs`、`read_capability_tool_notes`、`set_capability_tool_note`
- **热重载工作流插件**：`list_workflow_tools`、`list_nagi_workflow_plugins`、`run_nagi_operation`、`get_nagi_operation`

</details>

<details>
<summary><b>🏭 企业级受控站点实践：WOS 4.5 自动化与验证命令</b></summary>

Nagi 在 **WOS 4.5 (WellinOS / WellinFusion)** 工业工程场景中经过真实多席位并行验收：
- 专用工作流插件：`NAGI-003` 前端组态（[.ai/docs/wos-frontend-editor.md](.ai/docs/wos-frontend-editor.md)）与 `NAGI-004` 后端代码编辑（[.ai/docs/wos-backend-editor.md](.ai/docs/wos-backend-editor.md)）。
- 后台登录诊断：
  ```sh
  npm run --silent diagnose:wos-login -- "$HOME/.config/nagi/wos-login.json"
  npm run --silent diagnose:wos-login -- "$HOME/.config/nagi/wos-login.json" --keep-slot
  ```
- 常规开发校验与基准测试：
  ```sh
  npm run typecheck
  npm run test:unit
  npm run build
  ```
  完整架构与近期决策见 [AI_BOARD.md](AI_BOARD.md) 与 [MEMORY.md](MEMORY.md)。

</details>

---

<div align="center">

<sub>Made with ☕ & ⛵ — 愿你的每个 AI 任务都风平浪静、零误点靠岸。</sub>

</div>
