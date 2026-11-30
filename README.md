# 静航浏览器 Nagi

> **静默后台航行，随时原页接管** —— 专为 AI Agent（Codex / MCP）打造、由人类低干扰监管与协同接管的 macOS 原生多席位浏览器。

静航（Nagi）基于 Electron Chromium 构建，面向真实复杂 Web 与企业级后台自动化场景。它将 AI 的多任务后台执行与人类的可视化监管、瞬时接管融为一体：每个账号运行在独立持久的隔离席位中，默认在后台静默工作而不抢占 macOS 前台焦点；当遇到登录、验证码、二次认证或需要人工决策时，一键将**同一个底层页面**无缝移入桌面窗口接管，处理完毕即刻交还，上下文零丢失。

---

## 目录

- [为什么做静航：解决的核心痛点](#为什么做静航解决的核心痛点)
- [核心特性一览](#核心特性一览)
- [系统架构概览](#系统架构概览)
- [快速开始](#快速开始)
- [无人值守与后台启动](#无人值守与后台启动)
- [Codex 接入指南](#codex-接入指南)
  - [方式一：本机 Codex 插件（推荐）](#方式一本机-codex-插件推荐)
  - [方式二：工作区 stdio 连接](#方式二工作区-stdio-连接)
- [核心能力与 MCP 工具](#核心能力与-mcp-工具)
  - [桌面管理与设置 MCP](#桌面管理与设置-mcp)
  - [席位租约与子代理热交接](#席位租约与子代理热交接)
  - [能力包与按平台工具策略](#能力包与按平台工具策略)
  - [页面状态感知、按需操作与截图](#页面状态感知按需操作与截图)
  - [列表行按钮与围栏定位](#列表行按钮与围栏定位)
  - [工作流工具热更新](#工作流工具热更新)
- [受管站点实践：WOS 4.5 深度适配](#受管站点实践wos-45-深度适配)
- [实测基准与质量验证](#实测基准与质量验证)

---

## 为什么做静航：解决的核心痛点

在使用 AI Agent 驱动浏览器完成真实工作时，传统方案（无头 Playwright、直接接管本机 Chrome、或纯视觉点击脚本）在日常高频使用中普遍存在以下痛点：

| 痛点场景 | 传统浏览器自动化方案的局限 | 静航（Nagi）的解决方案 |
| --- | --- | --- |
| **1. 抢占前台焦点，打断人类工作** | 有头浏览器窗口频繁弹出、抢夺鼠标与键盘焦点，AI 运行期间电脑几乎无法正常办公；纯无头模式又完全「黑盒」，出错难以观察。 | **后台静默运行 + 可视化低干扰总览**：AI 席位在后台独立合成表面与固定视口中运行，绝不抢占 macOS 前台应用；管理窗口以磨砂缩略图呈现实时状态，点击「查看」可只读旁观实时画面而不中断 AI。 |
| **2. 人机交接割裂，遇到验证码/登录即卡死** | 无头浏览器遇到扫码、图形验证码、短信 2FA 或复杂弹窗时往往直接失败；临时切出窗口往往意味着重载页面、丢失未保存表单与内存态。 | **同页零损耗接管（Same-Page Handover）**：点击「接管」经确认后，直接将后台原 `WebContentsView` 移入桌面窗口，完整保留未保存输入、弹窗、滚动位置与 JS 运行态；处理完点击「交还」或关闭窗口，自动解除人工控制并恢复后台尺度，AI 无缝续跑。 |
| **3. 多账号/多 Agent 并发串号与状态污染** | 多任务共享同一份浏览器配置时，Cookie、IndexedDB、LocalStorage 和活动标签页互相覆盖，容易张冠李戴。 | **严格席位隔离 + 席位租约机制**：每个席位使用独立的 Electron Session 分区（支持持久化资料按名恢复，也支持内存级临时分区）；支持为单个席位签发独立租约令牌（Slot Lease），让主控 Agent 与子代理按席位隔离操作、热交接与随时回收。 |
| **4. 复杂页面定位脆弱、Token 消耗高、响应慢** | 纯截图多轮识别慢且耗费大量 Token；普通 CSS 选择器在嵌套 iframe、虚拟滚动表格（jsGrid / Tabulator）、重复「编辑」按钮等企业后台中极易误点。 | **同源隔离状态索引 + 语义合并核验**：在同源隔离环境建立轻量页面状态索引（`query_page_state` / `act_on_page_state` / `run_page_flow`），配合列表行单元格唯一匹配、最小祖先围栏定位、区域截图与像素级 `hit_test_page`，实测单任务工具正文 Token 降低 **68%**（2593 → 816），耗时减半且 72/72 零误点。 |
| **5. 缺少可验证的业务闭环与安全护栏** | 点击按钮后只能靠「盲等几秒」猜结果；开放任意脚本执行和全局网络读取在企业系统里存在误操作、重复提交与凭据泄露风险。 | **写入门闩 + 网络回执关联 + 能力包策略**：点击动作支持直接关联同轮 HTTP 业务回执与 UI 终态；通过**能力包（Capability Packs）**按平台精细管控可用工具，受管平台启用凭据隔离、一次性票据消费与冷读核验；MCP 仅监听本地 `127.0.0.1` 并严格校验 Host、Origin 与 Bearer Token。 |
| **6. 业务脚本与日常浏览器割裂** | 每次更新自动化逻辑都要重装主程序；日常浏览器扩展、个人主页与 AI 工具分散在多套环境里。 | **工作流热更新 + 个人浏览融合**：内置工作流插件桥支持不重启主程序热加载业务模块；同时支持自适应原生视口的个人浏览窗口、一键导入本机 Chrome 扩展、离线 ZIP/CRX 扩展识别及新标签页扩展起始页。 |

---

## 核心特性一览

- **磨砂席位总览与独立窗口**：以单列磨砂缩略图展示所有运行席位，底部清晰标注平台、账号核验状态与当前控制者（待命 / AI 自动化 / 人工接管）；不同席位可同时打开独立查看或接管窗口。
- **安全的地址栏与原生网页体验**：查看/接管窗口地址栏默认只读展示并支持一键复制实际网址，右键选择「修改网址」可进入编辑（查看模式下先确认接管再导航）；接管页面完整支持 Chromium 原生网页右键菜单。
- **本地高安全 MCP 入口**：基于官方 MCP TypeScript SDK 实现 loopback Streamable HTTP 服务，并提供无令牌泄露风险的本机 Codex 插件与 stdio 桥接脚本。
- **批量只读观测与脱敏诊断**：`observe_pages` 支持跨多席位并发读取 DOM 摘要与指定网络请求回执，配合 `read_diagnostics`、`read_request`、`read_response` 与后台页面通知（`site_notice`），高效排障且保护私密认证数据。
- **可扩展的能力包系统**：内置 `Core` 基础能力包，支持以 `.nagi-pack` 归档形式安装、校验（SHA-256）、启用/停用、卸载和导出第三方或企业站点能力包，并可按平台自定义工具禁用规则。

---

## 系统架构概览

静航采用清晰的分层架构，通用浏览器能力与特定站点适配严格解耦：

- **展示与 IPC 层（`src/renderer/`、`src/preload/`）**：管理窗口、席位总览、独立查看/接管窗口、设置抽屉与能力包管理界面，仅通过校验后的 IPC 与主进程通信。
- **席位与写入控制层（`src/slots/`）**：管理席位生命周期、资料持久化、控制权交接与独立席位写入门闩（`WriteGate`），确保多席并发互不干扰。
- **传输、租约与能力包层（`src/mcp/`、`src/packs/`、`src/main/`）**：承载本机 MCP HTTP 服务、主控/席位级 Bearer Token 认证与租约管理、能力包注册与工具策略拦截。
- **浏览器基础层（`src/browser/`）**：封装 Electron `WebContentsView`、CDP 输入/截图/网络/控制台观测、同源隔离页面状态索引与 `browser-harness` 桥接。
- **站点适配层（`src/sites/`）**：封装可验证的列表行动作、页面状态编排以及面向 WOS 4.5 等企业平台的受管认证、原生编辑器与持久化事务。

详细边界、一致性保障与验证契约见 [架构、功能地图与验证契约](.ai/docs/architecture.md)。

---

## 快速开始

### 环境要求

- **操作系统**：macOS（Apple Silicon `arm64`）
- **运行时**：Node.js 26 与 npm

### 安装依赖与打包启动

安装锁定依赖并构建应用后，可从 Finder 或命令行打开 `dist/mac-arm64/Nagi.app`。同一 macOS 用户的正式包与开发入口共享同一个运行实例。

```sh
npm ci
npm run package:mac
open dist/mac-arm64/Nagi.app
```

- **开发模式**：`npm run dev`
- **工作流工具热更新构建**：`npm run build:codex-plugin -- --workflows-only`，构建完成后在「设置 → 工作流工具」点击刷新即可生效。
- **正式签名打包**：替换正式主程序时，使用钥匙串中已安装的 `Developer ID Application` 证书执行：
  ```sh
  npm run package:mac:signed
  ```
  若有多个签名团队，可通过 `NAGI_SIGN_TEAM_ID` 指定。产物位于 `dist/signed/mac-arm64/Nagi.app`，构建脚本会自动校验签名并核对与已有正式安装的代码身份兼容性（从临时签名首次切换到稳定签名时，系统可能再次请求授权）。

### 个人浏览与扩展起始页

安装并启用 iTab 一类的新标签页扩展后，可在「设置 → 常规与工作区 → 扩展起始页」选择该扩展。此后打开个人浏览器和新建标签页均会自动加载该扩展；停用扩展后自动回退至保留的起始网址与空白新标签页。个人浏览窗口使用 Chromium 原生自适应视口，AI 后台席位则维持各自配置的固定视口。

### 首次连接 Codex

打开静航后，从席位总览右上角打开「设置 → MCP 接入」，复制配置到 Codex 的 `config.toml`（或使用下方推荐的本机 Codex 插件）。在新的 Codex 会话中：

1. 调用 `list_slots` 检查连通性与当前席位；
2. 调用 `start_slot` 创建新资料（传入 `profile_id`、`url`，可选平台与 `viewport`）或按资料名恢复已保存的资料；
3. 使用返回的 `slot_id` 和 `page_id` 执行页面操作。账号标签在获得受支持的页面身份证据前会显示「尚未核实」。

---

## 无人值守与后台启动

```sh
./dist/mac-arm64/Nagi.app/Contents/MacOS/Nagi --background
```

后台入口复用与普通启动相同的持久资料、MCP 地址和配置：

- 重复运行 `--background` 会保持当前实例在后台运行；
- 使用 `--show-inactive` 展示管理窗口时，当前前台应用保持焦点；直接执行二进制则正常打开窗口；两者同时出现时 `--background` 优先；
- macOS 首次启动固定使用 `~/Library/Application Support/Nagi` 与 `127.0.0.1:47136`（带自定义目录、监听或夹具覆盖的首次冷启动会安全退出）；后台启动后点击 Dock 图标可随时唤出管理窗口；
- 外部脚本可读取同目录下的 `nagi-ready.json`，核对 PID 后使用本机 Bearer Token 发起 MCP `initialize` 或 `list_slots`（正常退出时自动清理就绪文件，异常退出可查阅私有 `nagi-errors.log`）；
- 同目录的 `mcp.token` 为本机连接密钥，建议通过私有环境变量注入 Codex 的 `bearer_token_env_var`，切勿写入代码仓库；HTTP 服务默认拒绝非 loopback Host 及浏览器 Origin；
- 本机 `browser-harness 0.1.13` 默认查找 `~/.local/bin/browser-harness`（可通过 `NAGI_BROWSER_HARNESS` 覆盖），启动席位后可通过 `harness_status` 查询连接状态。

---

## Codex 接入指南

### 方式一：本机 Codex 插件（推荐）

在静航仓库安装依赖后，生成本机 marketplace 并通过 Codex 安装插件。静航在后台运行时，新建 Codex 会话即可从「静航浏览器」插件发现 `nagi_browser`，用 `list_slots` 验证连接。

```sh
npm run build:codex-plugin
codex plugin marketplace add "$PWD/dist/nagi-codex-marketplace"
codex plugin add nagi@nagi-local
```

构建过程会将当前 Node 与打包桥的绝对路径写入本机插件配置，macOS 的桥和工作流工具发布到 `~/Library/Application Support/Nagi/codex-plugin/`，供设置页直接读取清单。更新构建或切换 Node 版本后，重新执行 `codex plugin add nagi@nagi-local` 即可刷新入口。令牌由桥从本机私有目录自动读取，无需在配置中明文暴露。

验证插件连通性：

```sh
npm run test:codex-plugin               # 隔离 Codex 安装并只读连接默认静航
npm run test:codex-plugin -- --installed # 复核本机已安装插件
```

> 已有工作区的 `nagi` MCP 配置可继续保留，插件使用独立的 `nagi_browser` 名称，互不冲突。

### 方式二：工作区 stdio 连接

在已信任工作区的 `.codex/config.toml` 中配置 stdio 入口（运行前需已启动打包版静航，且本仓库已按锁文件安装依赖）：

```toml
[mcp_servers.nagi]
command = "node"
args = ["/Users/admin/Documents/DEV/Nagi/scripts/nagi-mcp-stdio.mjs"]
startup_timeout_sec = 10
tool_timeout_sec = 90
```

入口脚本从默认静航资料目录读取当前用户持有的 `0600` 就绪与令牌文件，核对 loopback 监听、PID 与打包应用归属，并执行真实 MCP 握手。令牌仅进入本机 HTTP 请求头。可使用 `npm run test:codex` 驱动真实 Codex app-server 验证工具发现、调用、图片返回及错误处理。

在 WOS 工作区的 `args` 后附加 `"--wos-bound-observe", "/Users/admin/Documents/DEV/WOS4.5VSY"`，可将 `observe_pages` 限定在该项目官方锁表当前绑定的根页（调用时省略 `frame_id`），读取前后各执行一次只读 `wos4 lock Status` 核验归属、租约与代次一致性。

---

## 核心能力与 MCP 工具

### 桌面管理与设置 MCP

桌面设置抽屉与本机已认证 MCP 共用同一套保存、扩展管理与状态广播入口，修改后管理窗口实时同步。

| 工具 | 用途 |
| --- | --- |
| `get_nagi_settings` | 查看主题、个人起始页、已安装扩展及 MCP 本机地址。 |
| `set_nagi_preferences` | 按字段更新 `theme`、`startup_url` 或 `startup_extension_id`（传 `null` 清除）。 |
| `list_chrome_extensions`、`install_browser_extension` | 扫描本机 Chrome 已安装扩展并按 `chrome_id` 导入；省略编号时唤起 macOS 文件选择器。 |
| `update_browser_extension`、`remove_browser_extension` | 按 `extension_id` 启用、停用、固定、取消固定或移除扩展。 |
| `list_seat_browser_extensions` | 查看指定运行席位中实际已加载的扩展列表。 |
| `list_workflow_tools` | 刷新并查看已注册的工作流工具及所在目录。 |

### 席位租约与子代理热交接

当一个主控 Agent 需要将某个已登录、已打开上下文的浏览器席位安全移交给子代理（或交接给下一个工作阶段）时，无需共享全局主令牌，可通过席位租约机制实现最小权限隔离：

- `issue_slot_lease`：为指定 `slot_id` 签发独立的席位级 Bearer Token（支持指定 `holder` 和 `ttl_seconds`），持有该令牌的客户端仅能操作被授权的单个席位，无法越权访问其他席位或主控管理接口。
- `handover_slot_lease`：将席位租约原子交接给下一个 `next_holder`（旧令牌立即失效并递增代次 `generation`），或省略 `next_holder` 将控制权直接回收至主控端。
- `revoke_slot_lease` / `list_slot_leases`：随时吊销或查询当前活动租约。

### 能力包与按平台工具策略

静航将通用 Web 自动化与特定站点能力抽象为**能力包（Capability Packs）**，可在桌面「设置 → 能力包」集中管理：

- **预装基础能力包（Core）**：提供多席位隔离、语义状态读写、门禁交互、截图录屏、脱敏网络观测（含 `read_request` / `read_response`）与席位租约热交接。
- **站点能力包（`.nagi-pack`）**：支持从本地归档导入或导出，导入时强制校验 `manifest.json` 结构与全部文件的 SHA-256 完整性，支持多版本共存、故障自动回退至上一可用版本，以及启用/停用与卸载。
- **细粒度工具策略**：支持按工具配置 `allow`（允许）、`disable_all`（全局禁用）或 `disable_on_platforms`（仅在指定平台禁用，例如默认在 `wos` 平台禁用通用 `read_request`），避免高风险通用工具绕过特定平台的受管护栏。

### 页面状态感知、按需操作与截图

页面加载时，静航在同源文档的隔离环境中建立轻量本地索引（不写盘、随文档销毁，密码控件与编辑器正文自动排除并进行密文脱敏）。以下调用均需提供 `slot_id` 与 `page_id`（操作子框架另传 `frame_id`）：

| MCP 工具 | 典型参数与能力 |
| --- | --- |
| `query_page_state` | 按区域、记录、角色或字段精准查询，如 `query: {"region":"Inventory","record":"Record 02","role":"button","name":"Edit"}`；支持 `include_value: true` 读值及 `after` 版本对比。 |
| `act_on_page_state` | 传入当前短期 `ref` 与预期 `outcomes`（见下例），一次调用完成派发与多终态业务核验。 |
| `observe_page_action` | 对超时动作传入 `action_id` 续查结果，绝不触发第二次重复点击。 |
| `run_page_flow` | 按固定步骤顺序执行多个 `target + outcomes`，任一步未达预期即安全中止。 |
| `observe_pages` | 跨多席位/多页面批量并发只读观测 DOM 摘要与指定网络请求（支持 `text` 或白名单 `fields` 模式）。 |
| `screenshot` | 获取整页 PNG；传入 `region_ref` 获取局部区域 PNG 并返回短期 `screenshot_id` 与视口坐标。 |
| `hit_test_page` | 传入 `screenshot_id, x, y` 读取截图中该像素点对应的同源 DOM 语义上下文（frame、角色、类名、标题）。 |
| `page_state_metrics` | 返回首次索引及增量更新耗时与区域数，用于性能诊断。 |

多终态合并核验示例：

```json
{
  "ref": "<当前动作引用>",
  "outcomes": [
    {
      "id": "validation",
      "result": "business_rejected",
      "all": [{"query": {"region": "Edit inventory record", "role": "alert"}, "equals": "Qty must be positive"}]
    },
    {
      "id": "saved",
      "result": "success",
      "all": [
        {"query": {"record": "Record 02", "role": "button", "name": "Edit"}},
        {"query": {"record": "Record 02", "field": "Qty"}, "equals": "73"}
      ]
    }
  ]
}
```

> 注：无权限、对象变化或命中歧义时不派发；`not_found_in_range` 仅覆盖当前已渲染范围；封闭 Shadow DOM、跨源子框架与 Canvas 自绘目标可结合 `screenshot` 视觉核查；保存持久化证明仍应按站点契约重开冷读。

### 列表行按钮与围栏定位

针对后台表格中每行都有同名按钮（如「编辑」）的场景，可为 `click_and_observe` 的 `target` 指定 `within` 精确锁定唯一行：

```json
{
  "target": {
    "role": "button",
    "text": "编辑",
    "within": {
      "row_selector": "tr",
      "cell_selector": "td.model-name",
      "cell_text": "测试模型 01"
    }
  }
}
```

- 行、单元格和按钮在同一 frame 内匹配，单元格文字归一化空白后全等，且命中行与按钮必须各自唯一；滚动后行或按钮失效时返回 `target_not_interactable`。
- 同屏存在多个「进入」按钮时，可使用围栏锚点 `within: {"fence_selector":"#system-cards","anchor":{"selector":".system-title","text":"组态"}}` 寻找容纳标题与目标按钮的最小祖先。
- 需核对输入框当前值再点击时，在顶层传入 `require_input: { "selector": "#name", "value": "INagiEditorProbe" }`，不符时返回 `input_precondition_failed` 且不泄露实际输入值。

### 工作流工具热更新

静航桌面主进程提供页面、席位、CDP 与写入门禁，Codex 插件桥从本机目录动态加载业务工作流模块，支持在当前 MCP 连接内热更新（正在执行中的调用继续使用启动时加载的版本）：

- 使用 `list_nagi_workflow_plugins` 刷新清单并查看版本、状态与工具列表；工具增删时桥会主动推送 MCP `tools/list_changed` 通知。
- 受信任的本机模块放入桥所在目录的 `workflow-plugins/`（原子文件替换），桌面「设置 → 工作流工具」可查看中文名 `workflowName`、固定编号 `workflowNumber`（如 `NAGI-002`）、版本与加载状态。模块需导出 `workflowApiVersion = 1`、`workflowVersion`、`operationTools` 与 `operationHandler(directory, forward)`，工具名使用 `nagi_workflow_<文件名>_` 前缀。
- `run_nagi_operation` 接受调用方预生成的 UUID、目标与固定步骤（支持 `max_steps` 停在验收边界），记录持久化在资料目录的 `operations/`；更换 Codex 会话后可通过 `get_nagi_operation` 查回并用同 UUID 断点续跑。
- 回归验证：`node tests/e2e/workflow-plugin.mjs`（覆盖热安装、热替换、故障回退、工具通知与跨桥查回）。

---

## 受管站点实践：WOS 4.5 深度适配

静航在真实工业/企业平台 **WOS 4.5（WellinOS / WellinFusion）** 上完成了端到端受管自动化验证，涵盖多席隔离、受管登录、建模导航、前后端原生编辑器与业务持久化闭环。

### WOS 编辑器工作流工具

「WOS 前端组态」与「WOS 后端代码编辑器」支持独立构建和热升级，运行需依赖正式静航实例及 WOS 分配的任务租约与对象锁：

| 工具 | Codex 入口 | 详细文档 |
| --- | --- | --- |
| NAGI-003 前端组态 | `nagi_workflow_wos_frontend_editor_run` | [输入、操作和保存回执](.ai/docs/wos-frontend-editor.md) |
| NAGI-004 后端代码编辑器 | `nagi_workflow_wos_backend_editor_inspect`、`nagi_workflow_wos_backend_editor_run` | [源码校验、持久化和编译回执](.ai/docs/wos-backend-editor.md) |

单独更新命令：`npm run build:codex-plugin -- --workflows-only --module=wos_frontend_editor`（或替换为 `wos_backend_editor`）。新旧方式耗时对照见 [测试范围与新旧方式对照](test-results/wos-editor-speed/acceptance.md)。

### 登录入口诊断与受管认证

- **Chrome 是 WOS 默认入口**，详见 [WOS4.5VSY 项目运行指南](../WOS4.5VSY/AGENTS.md)；静航作为可选后台入口。
- **静航后台诊断**：准备位于工作区外的本机 JSON 配置（含 `wosRoot`、`taskPath`、`session`、`owner`、`contextId`、`leaseId`、`generation`、`entryUrl`，可选 `responsePath`），经 `wos4 preflight` 核验后在独立席位读取脱敏 DOM 与网络观测：
  ```sh
  npm run --silent diagnose:wos-login -- "$HOME/.config/nagi/wos-login.json"
  npm run --silent diagnose:wos-login -- "$HOME/.config/nagi/wos-login.json" --keep-slot
  ```
- **受管认证（`wos_login` / `wos_observe_login` / `wos_verify_identity`）**：
  - 从 `userData/wos-login.json`（要求当前用户持有且权限 `0600`）载入表单与验证配置（`receipt` 或 `terminal`）。
  - 在席位写入门闩内调用 `wos4 browser check-nagi-lease` 核验绑定，关闭「记住密码」，在受控顶层页面默认环境派发输入与单次提交，认证期间暂停公开画面、日志与正文读取。
  - WOS 席位首导航前应用直连；支持识别密码过期、锁定、停用、凭据错误与重复登录等业务终态并提前结束等待。
  - 人工接管登录后点击「交还」，管理卡自动冷读实际账号并在错号时标红阻断；桌面未暴露账号字段时可从「统一登录」业务角色行冷读核验。
- **建模导航与安全号池**：
  - `wos_navigate_modeling_group` 经官方导航回调核验 `Inspect` / `Operate` 权限，安全定位授权根组。
  - `wos_inspect_security_pool` 与独立获准的 `wos_sign_in_security_role` 支持在个人安全号池中精确筛选编号并返回脱敏状态；遇验证码或人工确认时通过管理窗口接管处理。

### 编辑器发现、撤销与专项持久化流程

- **编辑器发现与撤销往返（`wos_inspect_editor` / `wos_probe_editor_undo`）**：支持前端 Ace 与后端 `/worker-space/index.html` Monaco 原生模型发现，严格核对 `frame_id`、GUID、活动方法（`onCreate`）、`model_identity`、SHA-256 与 UTF-8 字节数；支持原生单次临时编辑与 Undo 恢复核验，不触发保存或编译。
- **受管属性桥（`wos_page_state`）**：按专项租约开放 `open-properties`、`inspect-properties`、`cancel-properties` 白名单操作。
- **后端保存与属性往返（`wos_worker_save` / `wos_calculation_property_roundtrip`）**：通过本机持久占用的 `operation_id` 与一次性 `ticket` 防止重复提交，以真正关闭重开后的独立冷读与 SHA-256 比对证明持久化。
- **页面布局、精灵图创建与页面装配（`wos_layout` / `wos_page_create` / `wos_page_assemble`）**：支持基于单次票据的原生列宽调整与预览截图、空白页面精灵图创建与重开冷读，以及从冻结任务素材装配布局、控件、变量、连接与表格数据。签名包布局夹具回归：`NAGI_TEST_EXECUTABLE=/path/to/Nagi.app/Contents/MacOS/Nagi node tests/e2e/wos-layout.mjs`。

---

## 实测基准与质量验证

### 常规开发检查

```sh
npm run typecheck
npm run test:unit
npm run build
```

### 页面状态四路径实测基准

在打包版应用中使用 jsGrid 与 Tabulator（覆盖初始、排序后、第二页），四种等价操作路径交错运行各 18 次（共 72 次），均核对编辑值、取消回读与可信事件命中：

| 路径 | 通过率 | MCP 调用数 | 工具正文 Token 中位数 (`o200k_base`) | MCP 客户端耗时中位数 / P95 |
| --- | ---: | ---: | ---: | ---: |
| 全表逐步 | 18/18 | 7 | 2593 | 30.15 / 133.55 ms |
| 按目标逐步 | 18/18 | 7 | 1808 | 27.59 / 120.81 ms |
| 按目标合并核验 | 18/18 | 3 | 1219 | 19.38 / 130.49 ms |
| **固定流程（`run_page_flow`）** | **18/18** | **1** | **816** | **15.02 / 116.81 ms** |

四种路径均为 **0 错误对象命中、0 视觉回退**；浏览器动作中位数 5.61–6.60 ms，首次索引约 1.30 ms，后续增量更新 0.33–0.43 ms。[逐轮数据](test-results/page-state-release/verified/page-state-benchmark.json) · [模型预检](test-results/page-state-release/model-preflight.json)

运行打包版页面状态与性能回归：

```sh
NAGI_TEST_EXECUTABLE="$PWD/dist/page-state-release/mac-arm64/Nagi.app/Contents/MacOS/Nagi" \
NAGI_TEST_EVIDENCE=test-results/page-state-release/state npm run test:app -- --page-state
```

附加 `NAGI_TEST_PAGE_STATE_MODEL=1` 可同步运行 Codex 模型对照试验。macOS 单实例安装验收使用 `tests/e2e/official-single-instance.mjs`（支持 `cold` 与 `running` 模式）。

### 实站与打包验收记录

- **WOS 登录入口实站首验**：静航 MCP 核验 WellinOS 登录入口、控件与 1920 × 1080（DPR=1）视口。[实站首验记录](test-results/wos-live/20261119012725277/checks.json)
- **前端 Ace 实站双席复验（2026-11-19）**：05 根组冷启动首验与 01/02 双席并发复验通过，原生 Undo 后重开读回 2645 UTF-8 字节与基线 SHA-256 一致，macOS 前台应用未变。
- **后端 Monaco 持久化实站**：02 对 `INagiEditorProbe.onCreate` 完成 248 字节保存、关窗重开冷读与反向清零恢复，同期 01 并发进入组态项目（重叠 8788 ms），前台应用无切换。
- **WOS 属性桥、名称往返与同源 iframe 补装**：完成无效名称拦截取消、同 GUID 改名恢复及业务回执复核；05 建模子框架同源补装 3 个区域索引，同版本续查返回 `unchanged`。[05 实站复验](test-results/page-state-release/wos-05-frame-regression.json)
- **首版打包验收（`Nagi.app` 0.1.0，Apple Silicon）**：通过 `codesign --verify --deep --strict`，覆盖[同页接管](test-results/vertical/checks.json)（3 项）、[打包应用离线回归](test-results/app/checks.json)（11 项）及[真实 Codex 与冷启动回归](test-results/codex/checks.json)（4 项）。

更多活跃进展与验收记录见 [活动看板](AI_BOARD.md) 与 [当前有效决定](MEMORY.md)。
