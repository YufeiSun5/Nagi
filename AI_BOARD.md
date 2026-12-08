# 活跃工作

| 工作 | 状态 | 下一步 | 证据 |
| --- | --- | --- | --- |
| 产品选包分享与能力注释 | done | Windows 本机已安装 0.1.13。设置支持按产品选包、导出与局域网预览合并。注释随成员分享，接收方本地文字优先。开发席位与运行页已恢复。 | [双实例验收](test-results/product-pack-sharing/checks.json) · [产品归档回归](tests/unit/product-archives.test.ts) |
| 桌面窗口体验与 macOS 启动 | 新版已装，继续实站复测 | 六项已实现。正式版已恢复原卡比例并核对左栏与右侧查看等高贴边；其他实机验证见逐项清单。临时测试包触发误报的路径已修复；分发包首次打开和升级另验。 | [需求与复测记录](.ai/docs/desktop-window-acceptance.md) |
| WOS 前后端编辑器工作流工具 | partial | 两个工具已接入正式静航，实站只读与本地完整事务分别验收。前端写入需登记本轮修订，后端需新一轮可用保存事务与同对象编译授权。 | [实测与资源回收](test-results/wos-editor-speed/acceptance.md) |
| 工作流工具权限与个人扩展起始页 | done | 正式桥已迁移，列表刷新显示两个工具。已更新正式应用，将 iTab 设为个人浏览起始页并退出重开，页面、搜索框和组件均可见。 | [浏览回归](test-results/nagi-personal-start/checks.json) · [已装 Codex 桥](test-results/nagi-workflow-path/installed.json) |
| 设置页 MCP 接入 | done | 已安装并启用。在隔离应用验证读写、原生安装和移除、窗口同步与起始页回退。真实 Codex 核对 8 个设置相关工具，并读取工作流和仍生效的 iTab 选项。 | [应用验证](test-results/nagi-settings-mcp/checks.json) · [真实 Codex 验证](test-results/nagi-settings-mcp/installed.json) |
| 个人浏览视口、标签关闭与下载扩展 | done | 个人窗口随大小重排，关闭标签直接执行，AI 标签关闭需确认。下载识别外包 ZIP 内的 CRX 并显示安装结果。专项和完整应用回归通过，已安装并重启本机静航。 | [专项验收](test-results/personal-browser-release/checks.json) · [完整回归](test-results/personal-browser-regression/checks.json) · [安装核验](test-results/personal-browser-release/installed.json) |
| 管理窗口渲染恢复 | done | 管理窗口渲染进程异常退出后重载窗口。签名包实测恢复同一后台席位及原页面计数。 | [应用回归](test-results/nagi-window-recovery/checks.json) |
| 设置抽屉、席位状态与网页右键 | done | 设置可读各席位已加载扩展，待命与实际自动化区分，停止移到更多菜单并确认，「交还」解除人工控制。验证网页右键打开同席位新标签，33 项回归通过并安装到 /Applications/Nagi.app。 | [应用回归](test-results/nagi-desktop-refinements/checks.json) · [设置抽屉](test-results/nagi-desktop-refinements/settings-drawer.png) |
| 磨砂席位总览与独立窗口 | done | 总览并排显示查看与接管，MCP 放入设置。独立窗口通过确认接管、网址复制和右键编辑、双席并行及关闭归还验收。macOS 签名包 33 项回归通过。 | [签名包](dist/nagi-glass-windows/mac-arm64/Nagi.app) · [应用回归](test-results/nagi-glass-windows/checks.json) |
| WOS 4.5 实站登录入口 | done | 2026-11-19 用静航 MCP 核验 WellinOS 登录控件、密码框、1920 × 1080 视口、入口响应及席位归还。 | [首验记录](test-results/wos-live/20261119012725277/checks.json) |
| WOS 实站密码过期分类 | done | 早期直连诊断观测到角色认证响应 -112008，该次提交停在登录阶段。 | [实站脱敏回执](test-results/wos-live/20261119-managed-login/slot6-1795056885541.json) |
| WOS 认证席位绑定与复验 | done | 正式 01/02 双席通过 C07 复验。01 原生 Undo 后重开冷读成功，02 的 frame 和选中根组保持一致，macOS 前台应用未变。 | [双席对照](../WOS4.5VSY/wos4-artifacts/tasks/S01孙宇飞-20261012-WellinFusion入口录制复验/snapshots/nagi-editor-route-b8c1a57789b34e0ea6d5554b4447986c/双席对照.json) |
| WOS 顶层登录与默认入口 | done | wos-managed 已滚动升级至正式默认入口。Finder 窗口和默认 MCP 指向同一进程，原两席在线由 WOS 协作会话核验。 | [默认入口记录](test-results/wos-live/default-runtime-20261119022616641/checks.json) |
| MCP 批量只读观测 | done | 正式实例双页保留正文 20 轮实测，工具调用 6 次减至 1 次，中位数 10.746 → 3.074 ms，P95 14.912 → 4.095 ms。 | [同条件实测](test-results/wos-live/default-runtime-20261119022616641/checks.json) |
| WOS 直连与角色登录诊断 | done | 隔离签名包验证 WOS 分区直连、普通网页保留代理、关闭记住密码、角色登录响应脱敏及无需重提的登录观测。实站待对方会话联验。 | [应用回归](test-results/wos-direct-login/checks.json) |
| WOS 登录业务状态 | done | 协作会话的实站证据将准确角色登录响应 -112008 定位为密码过期。Nagi 签名包提前返回已确认业务状态，管理卡和同租约冷读可见。 | [应用回归](test-results/wos-password-status/checks.json) |
| WOS 建模分组导航 | done | 独立签名包验证官方导航回调 scope 和 intent、纯 Inspect、同源分组树、阻塞遮罩与跨组拒绝。05 实站从授权根组冷启动并打开 C07。 | [导航回归](test-results/wos-modeling-route/checks.json) · [05 实站回执](../WOS4.5VSY/wos4-artifacts/tasks/S01孙宇飞-20261012-WellinFusion入口录制复验/snapshots/nagi-editor-route-0de62e4a285b434e8e2939fb05f93a46/summary.json) |
| WOS 席位身份与自动标题 | done | 隔离签名包验证实际平台账号仅在管理卡展示、根页或租约变化撤销证明、自定义标题和原资料 ID 保留。组内写入仍需专项授权。 | [应用回归](test-results/wos-seat-identity/checks.json) |
| Codex stdio 接入 | done | 无令牌配置验证进程监听归属、SDK 工具注解和真实 Codex app-server 工具查询、调用、文本、图片及错误转发。 | [配置片段](README.md#codex-的-stdio-连接) · [Codex 回归](test-results/codex-stdio/checks.json) |
| WOS 人工交还与安全只读 | done | 27 项签名包回归确认分配账号、错号阻断、原租约冷读、独立二次认证、身份待核及时限制到显露面板及精确编号查询。只读入口和真实安全界面由 WOS 会话联验。 | [签名包](dist/wos-security-identity-gate/mac-arm64/Nagi.app) · [应用证据](test-results/wos-security-identity-gate/checks.json) |
| WOS 安全管理原生控件兼容 | done | 对照同版本桌面源码和历史安全界面，修正无文字统一登录图标、原生业务与安全角色行和名称筛选。27 项签名包回归通过，实站复核由协作会话负责。 | [回归记录](test-results/wos-security-native-entry/checks.json) |
| WOS 安全用户表原生适配 | done | 支持 security 片段、普通用户原生按钮组和密码失效日期分类。脱敏签名包通过 27 项应用回归，正式窗口未动。 | [应用回归](test-results/wos-security-native-table/checks.json) |
| WOS 默认根组与业务行身份核验 | done | 建模系统默认父「根组」可继续选择唯一授权目标，子组仍阻断。两个隔离席位验证角色 2 业务行可补足空 sessionStorage 的账号证据。独立签名包 27 项通过，正式窗口未动。 | [应用回归](test-results/wos-root-group-identity/checks.json) |
| WOS 前端 Ace 发现与撤销 | done | 05 和正式 01 通过 C07 原生 Undo、取消并放弃配置、同连接重开。重开后 2645 个 UTF-8 字节及 SHA-256 与基线一致。 | [05 实站回执](../WOS4.5VSY/wos4-artifacts/tasks/S01孙宇飞-20261012-WellinFusion入口录制复验/snapshots/nagi-editor-route-0de62e4a285b434e8e2939fb05f93a46/summary.json) · [01 双席复验](../WOS4.5VSY/wos4-artifacts/tasks/S01孙宇飞-20261012-WellinFusion入口录制复验/snapshots/nagi-editor-route-b8c1a57789b34e0ea6d5554b4447986c/summary.json) |
| WOS 后端 Monaco 与点击输入校验 | done | 02 的请求式计算 `INagiEditorProbe` 原生 Undo、切换方法、关闭后重开均通过。源码为零字节，SHA-256 与基线一致，01 和前台保持。通用输入前置条件及注册表排除辅助浮层由打包夹具验证。 | [02 实站验收](../WOS4.5VSY/wos4-artifacts/tasks/S01孙宇飞-20261012-WellinFusion入口录制复验/snapshots/nagi-editor-route-4539e181560341be978bdc3801943a44/后端双席验收.json) · [应用回归](test-results/wos-worker-registered/checks.json) |
| 页面状态感知与按需操作 | done | 独立签名包 31 项应用回归。jsGrid 与 Tabulator 四路径 72/72，零错误对象命中；覆盖同源 iframe 重建、隔离环境补装、区域截图与控制权。 | [签名包](dist/page-state-release/mac-arm64/Nagi.app) · [四路径数据](test-results/page-state-release/verified/page-state-benchmark.json) |
| WOS 受管属性桥与同源补装 | done | 正式双席验收，批准对象唯一行打开属性，读两字段，取消后原行仍可操作。05 子帧实站补装，获得唯一新建操作引用，同版本读回 unchanged。 | [属性桥实站回执](../WOS4.5VSY/wos4-artifacts/tasks/S01孙宇飞-20261012-WellinFusion入口录制复验/snapshots/nagi-page-state-properties-01a3dd9372844fc588cead89a67391ca/summary.json) · [05 子帧回执](test-results/page-state-release/wos-05-frame-regression.json) |
| WOS 后端注释持久化与恢复 | done | 正式 02 对 `INagiEditorProbe.onCreate` 正反两程均完成保存、真正关闭、从同 GUID 重开读回。候选 248 字节，恢复 0 字节，两次 SHA-256 均吻合。01 同期从组态首页进入项目，两个流程重叠 8788 毫秒，前台应用保持。 | [后端实站流水](../WOS4.5VSY/wos4-artifacts/tasks/S01孙宇飞-20261012-WellinFusion入口录制复验/snapshots/nagi-backend-editor-save-8260c10e1fae193825f33f2c/journal.json) · [双席实站回执](../WOS4.5VSY/wos4-artifacts/tasks/S01孙宇飞-20261012-WellinFusion入口录制复验/snapshots/nagi-collaboration-332342055638833/summary.json) |
| WOS 回归对象名称校验与恢复 | done | 正式 02 通过无效名称提示和取消、同 GUID 临时改名及恢复。两个有效更新均核对成功业务回执和列表读回，随后独立重开属性确认原名和触发类型。正式 01/02 均为原分配账号、1920 × 1080、ready，04/05 和对象锁已释放。签名包 32 项回归通过。 | [实站业务回执](../WOS4.5VSY/wos4-artifacts/tasks/S01孙宇飞-20261012-WellinFusion入口录制复验/snapshots/nagi-calculation-property-roundtrip-8260c10e1fae193825f33f2c/原生业务回执复核.json) · [重开属性](../WOS4.5VSY/wos4-artifacts/tasks/S01孙宇飞-20261012-WellinFusion入口录制复验/snapshots/nagi-page-state-properties-e68f470162bb4fa3855976224089b7c1/summary.json) · [应用回归](test-results/wos-persistence-async-dialog/checks.json) |
| 视觉命中与最小祖先操作 | done | 短期截图引用返回该点同源 frame 与精简控件语义。选取精确可见标题同一围栏内的唯一相邻操作，拒绝歧义。 | [应用回归](test-results/wos-persistence-native-notice/checks.json) |
| 页面状态模型回合对照 | open | 当前 Codex 账号未提供所需 `gpt-6.2-sol`，MCP 基准与模型用量分开。 | [模型预检](test-results/page-state-release/model-preflight.json) · [基准口径](README.md#四路径实测) |
| MCP 列表行按钮定位 | done | 独立签名包通过 29 项回归。按唯一可见行的精确单元格定位按钮，滚动后复核，拒绝重复、子行、换行与遮挡。 | [应用回归](test-results/visible-row-target/checks.json) · [调用说明](README.md#列表行按钮) |
| MCP 全选编辑动作 | open | 增加跨平台选中当前可编辑控件全部内容的动作。验证两席独立、人工接管时拒绝，以及 macOS 与其他平台的编辑语义。 | [后台操作功能地图](.ai/docs/architecture.md#功能地图) |
| 接管时实际鼠标键盘的最终安装包人工验收 | open | 在用户主动打开的应用中接管并输入，再从原页交还。隐藏自动化保留接管状态与挂载证据。 | [接管功能地图](.ai/docs/architecture.md#功能地图) |
