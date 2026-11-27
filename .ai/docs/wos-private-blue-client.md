# WOS 私人蓝端发布

NAGI-006 通过现有工作流加载器发现，入口为 `nagi_workflow_wos_private_blue_client_run`。模块复用受管宿主桥，调用登记工作区的 `wos4 private-blue-release`。插件使用受管的 `task_path`、`session`、`owner`、`context_id`、`lease_id`、`generation`、`slot_id` 和 `page_id`。

| 动作 | 校验与原生入口 |
| --- | --- |
| `check` | 本地核验正式 AU 阶段 8、P0、操作权、发布负责人、已复核源码与独立私人目标。组态客户端创建前允许缺其 GUID。 |
| `prepare-client-inventory`、`observe-client-inventory` | 同一个人席位、同一原生工程和配置叶。观察使用准备返回的 `after` 游标。 |
| `create-client`、`observe-client-create` | 复用原生类型 25 票据和精确 `config-client` 锁，两者均要求登记的同一 `operation_id`。确认回执未知后用原票观察，须有原生创建应答和独立重开身份。 |
| `verify-package` | 读取 `clientPackageProof` 的原生包和客户端冷读路径与 SHA-256，复用现有部署包核验器。 |
| `observe-role` | 使用 `after` 游标，被动观察已登记当前原生属性窗对同 AU、同配置叶发出的 `Query 516 / type 1116`。没有导航、点击或派发请求。只归档角色绑定。 |
| `publish` | 回查已部署、白名单已获准的角色型私人入口。复用原生运行观察，分别返回卡片可见和已挂载的发布结果。正式绑定角色或创建私人 WebJS 的新发布写入仍缺经过验证的正式契约。 |
| `runtime` | 在同一受管本人席位读原生桌面卡片或已打开的运行页。已挂载时比较画面、独立 App 资源版本和源码哈希。 |
| `open`、`observe-open` | 传登记的同一 `operation_id`，复用正式静航卡片点击和打开账本。只观察的动作不补点，原票权限续验时不改变已派发身份。 |

角色路线要求部署客户端与本人桌面卡片登记同名。个人 WebJS 路线仍要求独立的 WebJS 客户端名称。阶段 6、7 已通过并释放后，两个路线均要求非生产、`PRIVATE`，禁止公开和所有人权限，并绑定同一配置和个人账号。

角色型桌面动作需在 `macPrivateRelease.nativeAccess` 登记独立获准的 `authorizedActions`、唯一角色、本人账号身份及经明确授权的拒绝对照身份。证据从当前任务内 `snapshots/` 或 `tests/` 用 SHA-256 固定。首次 `observe-role` 还需登记 `roleObservation.frameId`。

- `approval` 固定本任务、环境、客户端、配置叶、角色、两身份和动作白名单。
- `binding` 固定当前根页租约、原生请求及响应，并且该 AU 的角色名单只有精确角色。历史 1116 回执支持这一段，以共享“开发”角色的旧样本复核协议形状。
- `roleIdentity` 回读当前区域同名角色的唯一 ID/GUID。安全库手册的角色类型 10003 模式 1、2、3 分别核对直接用户、用户组和子角色。生效条件为直接用户仅本人、组和子角色为空。正式静航成员原始回执和完整性证据仍待获准实测。
- `denial` 要求不同的受管租约已核身份，并取得同 App 资源版本的显式原生拒绝。当前实现只接受同源 `GetFileContent` 的关联 HTTP 403 与响应摘要。现有样本未证明该拒绝形状，本工具不主动尝试第三方访问。卡片缺失、登录失败、404 和重定向都不能作为拒绝证明。
- `clientPackageProof.currentPackageEvidence` 复读当前同客户端、同叶已启动的最高包版本。另由 `desktop` 固定主页、打开原票、原生 App 资源和已 Finalize 的源码。包版本与 App 资源版本分别核验。

ACL、当前包和拒绝回执的时效上限为五分钟。过期后须重新取得对应只读证据。权限核验缺项返回具体阶段或 ACL 原因，兼容任务的历史写入许可不能放行正式 AU。详见 WOS 任务内的 006 离线交接，包含现有工具和仍缺证据的边界。

本地验证可运行 Nagi 的 `wos-private-blue-client-workflow`、`wos-native-query-observation`、`wos-blue-client-runtime` 定向测试，以及 WOS 的 `test_nagi_private_blue_workflow.py`、`test_host_nagi_release_client_create.py`。1.1.0 的打开专用权限及原生 1116 被动投影还需随 Nagi 主程序统一交付。与安装态的正式确认和所有实站动作继续由项目原门禁授权。
