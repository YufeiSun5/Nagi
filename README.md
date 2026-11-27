# 静航浏览器 Nagi

静航是供 Codex 在后台操作、由人监管和接管的 macOS 浏览器。每个账号使用独立持久资料。席位总览以磨砂缩略图展示页面，底部显示平台、账号和控制状态。「查看」在独立窗口显示实时画面，Codex 继续操作。「接管」经确认后把原页面移入席位窗口。不同席位可以同时打开。点击「交还」回到只读查看，关闭接管窗口也会解除人工控制。

查看和接管窗口的地址栏默认仅显示和复制网址。右键地址栏选择「修改网址」可以打开编辑框。从查看窗口选择修改时，先确认接管，再前往新地址。接管页面支持原生网页右键菜单。总览通过席位的「更多操作」确认停止，设置抽屉可查看各运行席位已加载的浏览器扩展。

## 启动

本机构建目标为 Apple Silicon。项目使用 Node.js 26 与 npm。安装锁定依赖并生成应用后，可从 Finder 打开 `dist/mac-arm64/Nagi.app`。同一 macOS 用户的构建包和开发入口共享一个运行实例。

```sh
npm ci
npm run package:mac
open dist/mac-arm64/Nagi.app
```

工作流工具更新使用 `npm run build:codex-plugin -- --workflows-only`，在「设置 → 工作流工具」刷新即可。需要替换主程序时，使用已在钥匙串安装的 Developer ID Application 证书执行 `npm run package:mac:signed`。若有多个签名团队，可用 `NAGI_SIGN_TEAM_ID` 指定团队。产物位于 `dist/signed/mac-arm64/Nagi.app`。此入口校验签名，并在已有正式安装时核对两个版本的代码身份兼容。从临时签名首次切换到稳定签名时，系统可能再次请求授权。

安装并启用 iTab 一类的新标签页扩展后，在「设置 → 常规与工作区 → 扩展起始页」选择它。打开个人浏览器和新建标签页时都会使用该扩展。扩展停用后，打开浏览器使用保留的起始网址，新标签页恢复空白。

已打开静航时，从席位总览右上角打开「设置」，在「MCP 接入」中复制配置到 Codex 的 `config.toml`。在新的 Codex 会话中调用 `list_slots`，再用 `start_slot` 创建资料或恢复已保存的资料。首次创建提供 `profile_id`、`url`，可选平台和视口。席位上的页面操作使用返回的 `slot_id` 和 `page_id`。恢复只传资料名称即可。账号标签在有受支持的页面身份证据前显示「尚未核实」。

## 无人值守启动

```sh
./dist/mac-arm64/Nagi.app/Contents/MacOS/Nagi --background
```

后台入口使用与普通启动相同的持久资料、MCP 地址和配置。重复运行带 `--background` 的入口会将当前实例留在后台。通过 `--show-inactive` 展示管理窗口时，当前前台应用保持焦点。直接执行该二进制可正常打开窗口。两个选项同时出现时，`--background` 优先。

- macOS 首次启动固定使用系统账户的 `~/Library/Application Support/Nagi` 和 `127.0.0.1:47136`。带自定义资料、目录参数、监听或夹具覆盖的首次启动会退出。已有实例运行时，这些启动请求仅转发显示模式。后台启动后，点 Dock 图标可随时打开管理窗口。
- 脚本可读取该目录下的 `nagi-ready.json`，核对 PID 后用配置中的 Bearer token 发出真实 MCP `initialize` 或 `list_slots`。文件中的就绪信息在正常退出时清理。进程启动失败时检查退出码和同目录私有的 `nagi-errors.log`。
- 目录中的 `mcp.token` 属于本机连接密钥。适合用私有环境变量提供给 Codex 的 `bearer_token_env_var`，避免将内容写入工作区。HTTP 入口拒绝其他主机和浏览器 Origin。
- `browser-harness 0.1.13` 使用本机安装。默认查找 `~/.local/bin/browser-harness`，也可用 `NAGI_BROWSER_HARNESS` 指向安装位置。启动席位后通过 `harness_status` 查询目标的连接状态。

## Codex 插件

在静航仓库安装依赖后，生成本机 marketplace 并用 Codex 安装插件。静航在后台运行时，新建 Codex 会话即可从「静航浏览器」插件发现 `nagi_browser`，用 `list_slots` 检查当前连接。

```sh
npm run build:codex-plugin
codex plugin marketplace add "$PWD/dist/nagi-codex-marketplace"
codex plugin add nagi@nagi-local
```

构建将当前 Node 的绝对路径和打包桥的绝对路径写入本机插件配置。macOS 的桥和工作流工具发布到 `~/Library/Application Support/Nagi/codex-plugin/`，设置页可以从该目录读取清单。旧版安装完成构建后，再执行一次 `codex plugin add nagi@nagi-local` 以更新已安装的入口。重新选择 Node 时重新构建并更新本机插件。默认连接本机正在运行的静航实例，令牌由桥从本机私有文件中读取。

`npm run test:codex-plugin` 用隔离 Codex 安装并只读连接当前默认静航。`npm run test:codex-plugin -- --installed` 复核本机已安装插件。已有工作区的 `nagi` MCP 可以保留，插件使用独立的 `nagi_browser` 名称。

### 通过 MCP 管理静航设置

| 工具 | 用途 |
| --- | --- |
| `get_nagi_settings` | 查看主题、个人起始页、已安装扩展及 MCP 本机地址。 |
| `set_nagi_preferences` | 用 `theme`、`startup_url` 或 `startup_extension_id` 更新指定设置。省略的字段保留，起始网址和扩展均可用 `null` 清除。扩展编号从 `get_nagi_settings` 读取。 |
| `list_chrome_extensions`、`install_browser_extension` | 查看本机 Chrome 已安装的扩展，按其 `chrome_id` 导入。省略编号时打开 macOS 文件选择器。 |
| `update_browser_extension`、`remove_browser_extension` | 用静航的 `extension_id` 启用、停用、固定、取消固定或移除扩展。 |
| `list_seat_browser_extensions` | 查看某个席位实际加载的扩展。 |
| `list_workflow_tools` | 刷新并查看工作流工具和工具目录。 |

桌面和 MCP 共用保存入口，修改后设置窗口会同步更新。MCP 地址查询只返回本机连接地址。视口属于单个席位，创建 AI 席位时可通过 `start_slot` 的 `viewport` 指定。

### WOS 编辑器工作流工具

「WOS 前端组态」与「WOS 后端代码编辑器」独立安装和升级。前端读取当前画布和组件，并调用宿主已登记的装配、保存与核对流程。后端读取当前方法与源码版本，并按原票保存、冷读和编译。两者都需要正式静航实例及 WOS 为具体任务分配的租约和对象锁。

| 工具 | Codex 入口 | 用法 |
| --- | --- | --- |
| NAGI-003 前端组态 | `nagi_workflow_wos_frontend_editor_run` | [输入、操作和保存回执](.ai/docs/wos-frontend-editor.md) |
| NAGI-004 后端代码编辑器 | `nagi_workflow_wos_backend_editor_inspect`、`nagi_workflow_wos_backend_editor_run` | [源码校验、持久化和编译回执](.ai/docs/wos-backend-editor.md) |

单独更新时，在项目目录运行 `npm run build:codex-plugin -- --workflows-only --module=wos_frontend_editor` 或将末尾模块名换为 `wos_backend_editor`。首次使用需要包含原生编辑器工具的 Nagi 版本。工作流发布后从当前 Codex 连接刷新清单。[测试范围与新旧方式对照](test-results/wos-editor-speed/acceptance.md)

### 工作流工具热更新

静航桌面进程提供页面、席位、CDP 和写入权限。Codex 的静航插件桥从本机目录加载业务模块。第一次升级到支持热更新的桥后，新的模块可以在当前 MCP 连接生效。正在运行的调用会继续使用开始时加载的版本。

- 用 `list_nagi_workflow_plugins` 刷新工作流工具清单，查看版本、加载状态和可调用的工具。新增或移除工具时，桥也会发送 MCP 工具列表变化通知。
- 内置操作记录模块可以通过 `npm run build:codex-plugin -- --workflows-only` 独立构建并发布。其他受信任的本机模块放入桥所在目录下的 `workflow-plugins/`，用同目录文件原子替换。桌面入口为「设置 → 工作流工具」，可查看中文名、固定编号、版本及加载状态，并打开工作流目录。新增模块导出中文名 `workflowName` 和唯一固定编号 `workflowNumber`（例如 `NAGI-002`），升级时保留原编号。旧模块沿用由文件名派生的编号。模块导出 `workflowApiVersion = 1`、`workflowVersion`、`operationTools` 和 `operationHandler(directory, forward)`。工具名使用 `nagi_workflow_<文件名>_` 前缀。模块通过 `forward` 复用现有 Nagi MCP 工具和席位授权。
- `run_nagi_operation` 接收调用方预先生成的 UUID、目标和固定步骤。步骤通过现有工具执行，确认结果后继续。有需要时用 `max_steps` 停在已验收的边界。换 Codex 会话后，先用 `get_nagi_operation` 查记录，再用相同 UUID 和参数续跑。原生业务结果未知时，建表和建页支持先用原票据观察。找不到可核实回执时保留待核状态。
- 操作记录存放在静航资料目录的 `operations/`，保留步骤、目标、参数摘要及验证结果。浏览器停止或更换会话后仍可读取。跨席位继续前需要重新核对业务对象和当前授权。
- 构建插件后用 `node tests/e2e/workflow-plugin.mjs` 验证热安装、热替换、故障回退、工具通知和跨桥查回。测试连接正在运行的静航。

## Codex 的工作区 stdio 连接

在已信任工作区的 `.codex/config.toml` 配置下面入口，Node 使用稳定的可执行路径，脚本使用 Nagi 仓库的绝对路径。运行前需要已启动打包版静航，且仓库已按锁文件安装依赖。

```toml
[mcp_servers.nagi]
command = "node"
args = ["/Users/admin/Documents/DEV/Nagi/scripts/nagi-mcp-stdio.mjs"]
startup_timeout_sec = 10
tool_timeout_sec = 90
```

入口从默认静航资料目录读取当前用户持有的 `0600` 就绪和令牌文件。它核对 loopback 监听、PID 和打包应用进程归属，并以真实 MCP 握手检查服务。令牌只进入本机 HTTP 请求头。macOS 的 MCP 服务配置应使用默认资料目录。MCP 的只读和破坏性标注描述工具行为，Codex 的审批仍由工作区权限决定。应用重启后重新连接。项目用 `npm run test:codex` 驱动真实 Codex app-server 验证工具发现、调用、返回图片及工具错误。

在 WOS 工作区的现有 `args` 后附加 `"--wos-bound-observe", "/Users/admin/Documents/DEV/WOS4.5VSY"`，可将 `observe_pages` 限定在该项目官方锁表当前绑定的根页。调用中省略 `frame_id`。静航读取前后各执行一次只读 `wos4 lock Status`。任一目标未绑定或绑定归属、租约、代次在读前读后不一致，整批返回错误。其他工具仍沿用工作区自己的审批配置。

## WOS 4.5 登录入口

- **Chrome 是 WOS 的默认入口。**既有任务租约、导航和浏览器命令在 WOS 项目目录内使用，详见 [WOS4.5VSY 的项目运行指南](../WOS4.5VSY/AGENTS.md)。静航作为可选入口。
- **静航后台诊断**在 Nagi 目录运行下列命令。启动静航后，准备一个工作区外的本机 JSON 配置，填入 `wosRoot`、`taskPath`、`session`、`owner`、`contextId`、`leaseId`、`generation` 和 `entryUrl`。`wosRoot` 指向本机 WOS4.5VSY 根目录，`generation` 为当前租约的整数代次，`entryUrl` 使用 WOS 本机配置中的入口地址。可选 `responsePath` 指定同源响应路径，省略时观察最终入口文档。

```sh
npm run --silent diagnose:wos-login -- "$HOME/.config/nagi/wos-login.json"
npm run --silent diagnose:wos-login -- "$HOME/.config/nagi/wos-login.json" --keep-slot
```

静航通过 WOS 自带的 `wos4 preflight` 核验同一任务和租约的导航 `Inspect` 与 `Operate`。两项通过后，命令打开独立 WOS 席位，并从该页面读取 DOM、视口、控制台、异常和网络观测。JSON 只输出识别结果、事件计数和响应类别与长度等摘要。默认关闭本次席位。`--keep-slot` 在诊断通过后保留当前席位，报告给出管理窗口卡片名称和席位号。失败会尝试关闭本轮席位，结果中的 `cleanup` 表示是否确认关闭。

支持临时资料的构建在内存中隔离浏览器状态。旧版正在运行时，`--keep-slot` 使用其常规建席接口。旧版无人值守诊断可附加 `--allow-saved-profile` 使用同一接口。关闭卡片后，旧版创建的本地浏览器资料仍可恢复。已开的 WOS 席位可在管理窗口继续使用。

### 受管认证

静航启动时从 `userData/wos-login.json` 载入本机私有配置。支持资料路径覆盖的非 macOS 环境可用 `NAGI_WOS_LOGIN_CONFIG` 指定绝对路径。文件必须为当前用户持有的普通文件，权限为 `0600`。缺失或校验失败时静航以普通 Web 模式启动。配置指定 `wos_root`、三项表单选择器 `username_selector`、`password_selector`、`submit_selector`，以及下面一种验证方式。

- 已知接口时配置 `receipt`，填写已核实的同源 POST 地址、方法和预期响应字段。
- 首轮联验可配置 `terminal`，填写精确 `hash`、可见卡片 `selector` 和预期 `text`。静航按同页本轮 POST 的脱敏计数和桌面终态返回 `desktop_observed` 或 `timeout_unknown`。可选 `identity_selector` 提供精确的实际身份布尔校验。

`wos_login` 接收席位、页面和 WOS 已绑定的任务租约。静航在写入门闩内使用 `wos4 browser check-nagi-lease` 核验绑定，从官方锁表选择账号并读取本机 INI。填值后再次核验当前租约与真实按钮命中，然后在受控顶层页面默认 JavaScript 环境调用当前输入框原型的 setter，依次派发 `input`、`change`、`blur`，并通过唯一按钮的 DOM `click()` 提交一次。可选 `sdk_origins` 列出用于归类跨源错误的精确 HTTP(S) origin。WebSocket（同源或许可来源）仅返回已握手、关闭及收发帧的计数，跨源 SDK 仅返回错误枚举。认证期间暂停公开画面、日志和响应正文的读取。出现未知结果时先观察当前页面，同一租约和页面的重复提交会被拒绝。

WOS 席位在首导航之前使用直连。受管登录在填入凭据前关闭「记住密码」，默认选择器为 `#desktop-login-remember-password`，可用 `remember_selector` 指定已核实的替代控件。桌面模式的回执将 WellinOS 角色登录接口与其他 POST 分开，返回安全 MIME、字节数、白名单字段形态和错误类别。可用同一组租约参数调用 `wos_observe_login`，检查当前提示、桌面与实际账号这三项独立证据。

平台确认的密码过期、锁定、停用、凭据校验失败和重复登录可提前结束等待。最近一次安全分类可在同一根页导航和租约下冷读。密码过期提示由持有人更新凭据。官方 WOS 适配器的接入要求见[认证席位联验](.ai/docs/architecture.md#认证席位联验)。

在已有官方绑定的席位上，先在卡片核对「分配账号」，再点「接管」。接管栏继续显示分配账号。手动登录后点击「交还」，管理卡会在原页读回实际账号。若出现「账号不匹配」，应在同席位交还的页面核对登录人；「尚未核实」表示当前缺少可验证的业务页面身份。已有原租约的 Codex 也可调用 `wos_verify_identity` 冷读状态，无需先调用 `wos_login`。 桌面没有暴露账号字段时，打开「统一登录」后可从已登录的业务角色行冷读核验。工具仍只返回核验状态。

`wos_navigate_modeling_group` 使用同一组租约参数，并附 `group: "孙宇飞"` 与 `intent: "Inspect"` 或 `"Operate"`。WOS 官方导航回调认证任务登记和请求意图。Inspect 只读。Operate 依次核对可见桌面入口、建模卡片或页签、同源建模分组树与目标根组选中态，定位会话与工作区范围内的导航终点。

对于 WOS 任务明确登记的个人安全号池，`wos_inspect_security_pool` 使用同一租约和一项 `suffix`（`01` 至 `05`）。`Inspect` 只读当前阶段，`Operate` 通过可见菜单进入普通用户并精确筛选指定编号。需要安全角色时会停在统一登录。仅独立获准的 `wos_sign_in_security_role` 才提交「安全」行。出现人工确认或验证码时，使用管理窗口接管并按页面提示处理。之后再以原租约继续只读查询。结果仅包含目标存在、密码状态和重置入口是否可用。 主账号已到可验证桌面且身份仍待核实时，工具返回 `business_identity_pending`。经过授权的 `directive: "reveal_unified_login"` 只显露统一登录面板一次，随后独立 `Inspect` 冷读业务行。身份仍待核实时，安全角色登录和安全管理入口保持停用。



### 编辑器发现与撤销

在原租约绑定的静航席位中，先打开 WOS 已批准画面的原生脚本弹窗。调用 `wos_inspect_editor`，传入与 `wos_verify_identity` 相同的租约字段，再附上 WOS 对象锁的 `editor_target`。Ace 的画面与脚本身份由 WOS 回执和当前原生页面核验。发现结果包含 `frame_id`、`model_identity`、`sha256` 和 `utf8_bytes`。

可在 `editor.frame_id` 指定已有证据的 frame。拒绝时 `code` 具体指向该 frame 的失败阶段，`details` 给出阶段、核对的 frame 数与通过身份核对的 frame 数。扫描多帧时，同样拒绝重复匹配，并汇总各阶段的失败数量。显式指定 frame 后，`details.facts` 还可同时看到祖先屏幕命中、Ace API、画面身份、连接和基线的布尔值或计数。发现成功时，同类数据在返回的 `facts` 中。先检查 `undo_supported` 再执行撤销试验。

后端 Monaco 专项读取原生 `/worker-space/index.html` 的唯一 `guid`，与授权回执的 `calculation_guid` 对照，并核验活动方法为 `onCreate`。首次 `Inspect` 可以由 WOS 回执授予空的基线字段（两个字段均为 `null`），用于冷读实测哈希和字节数。WOS 冻结这组数据后才能授予 `Operate`。零字节源码同样可作为冻结基线。模型 URI 由当前 Monaco 原生模型生成，重开后应重新发现。

经 WOS 批准执行 `wos_probe_editor_undo` 时，使用同一租约与 `editor_target`，并传入如下 JSON 字段，值取自上一轮发现。

```json
{
  "editor": { "frame_id": "<frame_id>", "model_identity": "<model_identity>" },
  "baseline_sha256": "<sha256>"
}
```

`status: "restored"` 表示观察到一次临时编辑，原生 Undo 后独立读回全文与基线相同。该动作不确认、保存或编译。Undo 后临时编辑仍可被 Redo，因此保持当前撤销状态。出现 `editor_probe_outcome_unknown` 或撤销验证失败时，先从当前弹窗核对源文本。

### 列表行按钮

列表每行都有「编辑」时，给 `click_and_observe` 的 `target` 加 `within`。以下示例按模型名单元格选行，并沿用 `click_and_observe` 的 `slot_id`、`page_id`、可选 `frame_id` 和 `ui` 或 `receipt`。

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

行、单元格和按钮在同一 frame 内匹配。单元格文字整理空白后全文相等，命中行和行内按钮必须各自唯一。滚动后行或按钮发生变化时，工具返回 `target_not_interactable`。

同一屏幕多处出现「进入」时，可用 `within: {"fence_selector":"#system-cards","anchor":{"selector":".system-title","text":"组态"}}` 限定标题所在的区域，静航寻找容纳该标题和目标按钮的最小祖先。围栏、标题、按钮均来自当前文档，歧义时找不到可派发目标。

需要核对表单值再点击时，在 `click_and_observe` 顶层传 `require_input: { "selector": "#name", "value": "INagiEditorProbe" }`。派发前在同一 frame 比较唯一可见且启用的普通文本输入框，按当前 `value` 精确比对。匹配失败返回 `input_precondition_failed`，回执省略输入值。

## 页面状态、动作与截图

页面加载时，静航在同源文档的隔离环境建立本地索引。每页和每个 frame 独立，页面正文按需读取。以下调用都须提供当前 `slot_id` 和 `page_id`，操作子框架时另传 `frame_id`。

| MCP 工具 | 典型参数和结果 |
| --- | --- |
| `query_page_state` | `query: {"region":"Inventory","record":"Record 02","role":"button","name":"Edit"}` 查一个记录操作。可传 `field` 与 `include_value:true` 读取指定字段，或用同一筛选加 `after` 比较版本。返回区域、动作引用、截断与当前范围状态。 |
| `act_on_page_state` | 传当前 `ref`，可用下例的 `outcomes` 表达不同终态。返回动作 ID、是否已派发、匹配结果与证据。 |
| `observe_page_action` | 传超时动作的 `action_id` 续查，期间无第二次点击。 |
| `run_page_flow` | `steps` 中每步用 `target` 查询唯一控件，并提供 `outcomes`。某步未通过即停止。 |
| `screenshot` | 原入口照常获取整页 PNG。加 `region_ref` 获取区域 PNG，说明该区域在页面视口的位置和尺寸，并返回短期 `screenshot_id`。 |
| `hit_test_page` | 传 `screenshot_id,x,y` 读取图中该点当前的同源 DOM 上下文，包括 frame、角色、类名与标题。坐标相对于截图本身，导航和过期会撤销引用。 |
| `page_state_metrics` | 返回首次索引及后续处理的耗时与区域数，供性能检查。 |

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

保存结果如需持久化证明，仍需按站点契约重开读回。无权限、对象变化或命中歧义时不派发。工具里的 `not_found_in_range` 只覆盖当前已渲染范围。封闭 Shadow DOM、跨源子框架和画布内自绘目标可用截图检查。

受管 WOS 的操作须经专项租约。可选 `wos_page_state` 接收原租约、`frame_id`、`page_state_target` 和 `action`。当前授权动作限定为 `open-properties`、`inspect-properties` 和 `cancel-properties`。`inspect-properties` 要求 `query: {"field":"<获准字段名>","include_value":true}`，打开和取消由授权回执提供唯一目标，并由后续只读调用核验终态。

获准的 WOS 回归对象 `INagiEditorProbe` 可使用以下两条专项流程。

- `wos_worker_save` 使用原租约、`editor_target`、独立 `operation_id` 和 `action`。`apply-save` 另传 `editor:{frame_id,model_identity}` 与 WOS 已冻结的 `candidate_text`。每个操作号在本机持久占用，重复请求返回 `already_claimed`。可以用 `observe` 续查回执。正式关闭原 worker 后调用 `verify-closed`，从原入口重开后调用 `verify-reopened` 并传新 `editor:{frame_id}`。只有 GUID、方法、原生新框架、SHA-256 与字节数都一致才返回 `persisted`。恢复基线使用新的获准操作号。
- `wos_calculation_property_roundtrip` 使用原租约、`frame_id`、`property_target` 和 `action`。只读 `inspect` 以原生列表或已打开的原生属性弹窗核对 GUID、类型和可见名称。回执中的 `facts` 给出范围、身份、字段和控件命中情况。数值 ID 若由 WOS 的既有工作区证据冻结，会注明 `id_source`。校验、改名与恢复分别使用 `validate`、`apply`、`restore` 和 WOS 的单次 `ticket`。确认前核对原生属性对象或从已核验列表行打开的同一个弹窗，等待字段就绪并读回请求值。无效名称需要在确认后出现准确原生通知，再取消并核对原行。有效更新由 WOS 业务回执与独立冷读确认。

`wos_layout` 接收已获准页面的原租约、`layout_target` 和 `action`。先用 `inspect` 核对原生编辑器和准备宽度。`widen`、`save`、`preview` 分别携带各自的单次 `ticket`。对已尝试的保存，可用原票据调用 `observe-save` 只读复核。预览返回 `preview_page_id` 与 `preview_width_css`，可用同席位的 `screenshot` 采集。签名包的布局夹具可运行 `NAGI_TEST_EXECUTABLE=/path/to/Nagi.app/Contents/MacOS/Nagi node tests/e2e/wos-layout.mjs`。

普通布局任务用同一组 `layout_column`、`layout_delta` 和 `layout_operation` 绑定各项动作。宿主在授权声明中选择 `component-box` 或 `component-button` 作为原生预览宽度来源。

`wos_page_create` 使用同一组租约参数，并附 `create_target` 和 `action`。先由宿主打开已批准父模型的精灵图列表，再用 `inspect` 核对目标不存在。`create` 与 `observe` 使用同一原始单次 `ticket`。创建结果区分含独立列表记录的 `created` 和可续查的 `outcome_unknown`。用 `reopen` 从同一模型行打开独立页面文件，最后用 `inspect` 冷读实际版本、GUID 和空白状态。

`wos_page_assemble` 使用原租约和 `assembly_target`。先 `snapshot-blank`，再用宿主冻结的任务素材 `apply`。`apply`、`save` 和 `preview` 分别使用各自的单次 `ticket`。`observe-save` 使用原保存票据。`cold-read` 只读取宿主从原生列表重开的同一个对象。预览结果中的 `preview_page_id` 可用于后台截图和业务验证。

## 验证

运行打包版状态和性能回归。

```sh
NAGI_TEST_EXECUTABLE="$PWD/dist/page-state-release/mac-arm64/Nagi.app/Contents/MacOS/Nagi" \
NAGI_TEST_EVIDENCE=test-results/page-state-release/state npm run test:app -- --page-state
```

加 `NAGI_TEST_PAGE_STATE_MODEL=1` 可另跑同一任务的 Codex 模型试验，实测模型用量单独记录。隔离客户端基准报告的工具正文 token 采用 `o200k_base`。

#### 四路径实测

jsGrid 与 Tabulator 各覆盖初始、排序后和第二页。四种等价路径交错运行，每种 18 次，共 72 次。每次均核对同一记录的编辑值、取消后回读，以及可信事件命中的记录。

| 路径 | 通过 | 调用数 | 工具正文 token 中位数 | MCP 客户端耗时中位数 / P95 |
| --- | ---: | ---: | ---: | ---: |
| 全表逐步 | 18/18 | 7 | 2593 | 30.15 / 133.55 ms |
| 按目标逐步 | 18/18 | 7 | 1808 | 27.59 / 120.81 ms |
| 按目标合并核验 | 18/18 | 3 | 1219 | 19.38 / 130.49 ms |
| 固定流程 | 18/18 | 1 | 816 | 15.02 / 116.81 ms |

四种路径均无错误对象命中或视觉回退。浏览器动作中位数为 5.61 至 6.60 ms，首次索引约 1.30 ms，后续单次更新约 0.33 至 0.43 ms。客户端计时包括 MCP 调用和观察，token 计算在计时结束后进行。当前账户的 Codex app-server 不提供 `gpt-6.2-sol`，该模型 medium 的真实回合和用量缺测。[逐轮数据](test-results/page-state-release/verified/page-state-benchmark.json) · [模型预检](test-results/page-state-release/model-preflight.json)

```sh
npm run typecheck
npm run test:unit
npm run build
```

macOS 安装验收使用 `tests/e2e/official-single-instance.mjs`。`cold <证据目录>` 要求静航已正常退出，用于核验冷启动拒绝覆盖。`running <证据目录> <正式包副本> [开发用 Electron 可执行文件]` 在正式实例已启动后验证同一进程、管理窗口和回环监听。旧的 `test:app`、`test:vertical`、`test:codex` 依赖独立应用资料与本地同源夹具，只适用于仍支持该启动方式的测试环境。

- **WOS 登录入口实站首验。**静航 MCP 观察到 WellinOS 登录入口、登录控件和密码框。实测视口为 1920 × 1080，DPR 和缩放均为 1，首轮诊断席位已归还。[实站首验记录](test-results/wos-live/20261119012725277/checks.json)
- **2026-11-19 · C07 Ace 实站通过。**05 从根组冷启动完成首验。正式 01/02 双席复验中，01 经原生 Undo、取消并放弃配置变更，重开同一连接读回 2645 个 UTF-8 字节，SHA-256 与基线一致。02 的 frame 和选中根组保持一致，macOS 前台应用未变。[05 首验](../WOS4.5VSY/wos4-artifacts/tasks/S01孙宇飞-20261012-WellinFusion入口录制复验/snapshots/nagi-editor-route-0de62e4a285b434e8e2939fb05f93a46/summary.json) · [01/02 双席复验](../WOS4.5VSY/wos4-artifacts/tasks/S01孙宇飞-20261012-WellinFusion入口录制复验/snapshots/nagi-editor-route-b8c1a57789b34e0ea6d5554b4447986c/双席对照.json)
- **Monaco 实站及夹具。**02 的请求式计算 `INagiEditorProbe` 在真实 worker-space 完成原生 Undo、切换方法和关闭后重开，仍是零字节并与基线 SHA-256 一致。应用夹具另覆盖全文替换、保存回执和重开读回。[02 后端双席验收](../WOS4.5VSY/wos4-artifacts/tasks/S01孙宇飞-20261012-WellinFusion入口录制复验/snapshots/nagi-editor-route-4539e181560341be978bdc3801943a44/后端双席验收.json) · [应用回归](test-results/wos-worker-registered/checks.json)
- **Monaco 持久化实站。**正式 02 对 `INagiEditorProbe.onCreate` 保存 248 字节注释，关闭整个脚本窗口后从同 GUID 的列表行重开，读回哈希与候选一致。反向保存后再次关闭重开，读回 0 字节且哈希与空基线一致。正式 01 同期从组态首页进入项目，两个操作区间重叠 8788 毫秒，macOS 前台应用保持一致。[后端实站流水](../WOS4.5VSY/wos4-artifacts/tasks/S01孙宇飞-20261012-WellinFusion入口录制复验/snapshots/nagi-backend-editor-save-8260c10e1fae193825f33f2c/journal.json) · [双席实站回执](../WOS4.5VSY/wos4-artifacts/tasks/S01孙宇飞-20261012-WellinFusion入口录制复验/snapshots/nagi-collaboration-332342055638833/summary.json)
- **WOS 属性桥实站。**正式双席核验后，`INagiEditorProbe` 的唯一行打开属性，读回「名称」「触发类型」，取消后原行仍可操作。[属性桥实站回执](../WOS4.5VSY/wos4-artifacts/tasks/S01孙宇飞-20261012-WellinFusion入口录制复验/snapshots/nagi-page-state-properties-01a3dd9372844fc588cead89a67391ca/summary.json)
- **WOS 属性名称往返实站。**正式 02 收到原生无效名称提示并取消，再以同一 GUID 提交临时名称和恢复原名。两次更新分别核对成功的 WOS 业务回包和列表读回，最终原名一行、临时名零行。回包使用原操作保留的观测复核。[实站业务回执](../WOS4.5VSY/wos4-artifacts/tasks/S01孙宇飞-20261012-WellinFusion入口录制复验/snapshots/nagi-calculation-property-roundtrip-8260c10e1fae193825f33f2c/原生业务回执复核.json) · [签名包回归](test-results/wos-persistence-async-dialog/checks.json)
- **05 同源 iframe 补装通过。**建模子框架重新建立 3 个区域的索引，查询从唯一可用的「新建」按钮取得引用，同版本续查返回 `unchanged`。[05 实站复验](test-results/page-state-release/wos-05-frame-regression.json)

### 首版打包验收记录

2026-11-19，在 Apple Silicon Mac 上验收 `Nagi.app` 0.1.0。产物使用本地 ad-hoc 签名，通过 `codesign --verify --deep --strict`。受测 `app.asar` 的 SHA-256 为 `fcae15179033bc347c17a2a586bd01b6285d9c91df3058ef75ac8c93afc4f145`。

- [同页接管](test-results/vertical/checks.json) 3 项。隐藏窗口内实际切换原 WebContents，并核对未保存内容、模态、滚动、内存标记和视口。
- [打包应用离线回归](test-results/app/checks.json) 11 项。涵盖稳定格位、同源隔离、连续截图、两种预览、CDP 与已安装的真实 browser-harness、故障恢复、Monaco 和持久化。
- [真实 Codex 与冷启动回归](test-results/codex/checks.json) 4 项。涵盖正常冷启动、重复后台启动、端口冲突日志及 Codex 真正通过 MCP 发现和调用工具。

最终安装包中的实际鼠标键盘接管和真实 WOS 站点联验记录在[活动看板](AI_BOARD.md)。
