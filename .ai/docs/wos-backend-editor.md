# WOS 后端代码编辑器

`NAGI-004` 随静航 Codex 桥的工作流模块发布。安装后用 `list_nagi_workflow_plugins` 核对模块版本与两个入口。用 WOS 宿主的专项预检取得 `task_path`、`session`、`owner`、`context_id`、`lease_id`、`generation`、`slot_id`、`page_id` 和目标 `editor_target`，并通过现有原生路线打开该计算。

## 查方法和源码

- 调用 `nagi_workflow_wos_backend_editor_inspect`。可用 `query.method` 按完整名称核对方法是否存在、唯一且处于活动状态。默认读取方法清单、活动方法、Monaco 源码 SHA-256、UTF-8 字节数、模型修订号、当前页签未保存状态及保存、编译控件可用性。
- 读全文时在 `query` 提交 `method`、`include_source: true`、`expected_document` 和 `expected_version`。后两个值取自上一次概况的 `document` 和 `version`。源代码只对宿主准许的活动方法返回。
- `null` 和 `unknown` 表示当次证据缺失。`controls` 描述当前原生控件，实际保存或编译仍以各自 WOS 专项授权为准。

## 保存、冷读和编译

- 调用 `nagi_workflow_wos_backend_editor_run` 的 `persist`，附同一租约、`editor_target`、`candidate_text` 和 `baseline`。`baseline` 从概况取 `calculation_guid`、`worker_version`、`frame_id`、`document`、`version`，另传活动方法名称 `method`。工具先复核该状态，再交由 WOS 宿主走原生保存、实际关闭和重开。只有冷读 SHA-256 和字节数吻合才返回 `persisted`。
- 宿主已为同一计算及候选版本单独签发编译票时，可在 `persist` 附 `compile_operation_id`。工具再次读回不同的原生 worker，锁定新模型及修订号，然后调用原生编译。编译通过需要本轮新终态、已归属的网络回执和相同源码。也可独立用 `compile` 传 `operation_id` 和 `expected`，其中包含计算 GUID、方法、worker 版本、frame、文档、模型标识、修订号、SHA-256 和 UTF-8 字节数。
- 保存中断时，以原租约和 `persist` 返回的 `expected` 调用 `observe-persist` 读取 WOS 原事务。`continue-persist` 和 `continue-restore` 接收原 `expected` 和候选，先确认原事务允许继续关闭或冷读。编译中断时，用 `observe-compile` 查询原 `operation_id`。`restore` 接收当前冷读基线和宿主冻结的反向候选。独立的 `apply-save`、`observe-save`、`verify-closed` 和 `verify-reopened` 用于已有的专项保存操作号。

兼容性探针沿用 `editor-save` 授权，保存候选限宿主冻结的注释或恢复空源码，上限 8 KiB。

## 非生产业务方法

- WOS AU 登记 `business-editor`、计算的原生创建冷读证据、当前资源锁和 `macNagiBusinessMethods`。每条合同限定同一计算 ID、GUID、方法和 worker 版本。用宿主 `wos4 backend-business define` 及登记的一次性定义操作号，在该计算内通过原生对话框建公开方法。定义回执只证明界面中可见，保存后的关开另验持久化。
- 用 `wos4 backend-business open` 打开并选择登记的方法，或用 `inspect` 读取已打开方法。宿主命令均传同一租约、`--editor-target`、`--nagi-slot-id` 和 `--nagi-page-id`。工作流 `inspect` 加 `business: true`。
- 保存时将 UTF-8 基线及候选冻结在该 AU 的 `assets/script-source/backend`，每个文件上限 512 KiB。提交工作流 `run`，参数含 `action: "persist"`、`business: true`、`editor_target`、`baseline`、`save_operation_id`、`candidate_sha256` 和 `candidate_bytes`。WOS 读取已登记的原候选文件，工作流请求可以省略 `candidate_text`。批量或重复写入需要分别登记对应候选和操作号。
- `continue-persist` 与 `observe-persist` 使用相同 `save_operation_id` 和原回执的 `expected`。登记了编译票的合同可同时提交 `compile_operation_id`。SDK 传输需要原生编译按钮触发与该计算 ID 和版本对应的请求、确认和回调，同时复核本轮新终态及冷读源码。`observe-compile` 使用相同操作号，并提交 `business: true` 和 `editor_target`。编译回执不含业务执行结果。
- 业务调试若依赖同一计算内的 `onCreate` 测试输入，先用独立保存票冻结并冷读 `onCreate`。完成后恢复公开方法合同，把原 `onCreate` 合同完整归档为 `setup`，再保存业务候选。宿主复核两个合同的计算身份、原租约和 `onCreate` 冷读回执。
- 新租约可用 `wos4 backend-business revalidate ... --operation-id <原保存票>`。从该租约尚未打开目标计算的原生建模界面冷开，在新的 worker 上核对已明确 `persisted` 的公开方法及可选 setup。方法、版本、SHA-256 和 UTF-8 字节数需吻合。宿主单独保存本租约来源证明，原保存和编译账本保持原状态。未完成保存仍按原票与原租约观察。
- 重新领席后调试可引用该版本已验真的原编译。先在同一新 worker 冷读已编译业务方法和 `onCreate`；新调试合同保留原 `compileOperationId`，登记另一个 `operationId` 与临时实例名，并用 `resumeAfter.operationId` 引用以前的调试票。旧轮的宿主回执须证明已恢复，或由已冻结的 `resumeAfter.recoveryEvidence` 证明未启动且确证还原、释放。随后沿用 `wos4 backend-debug run`。编译证据未确认时宿主拒绝签发调试许可。

在 Nagi 项目运行 `node tests/e2e/wos-backend-editor.mjs`，可复核隔离 Electron、真实 Monaco 和已注册 MCP 工具的保存、冷开、编译和原票恢复。回归覆盖已完成回执仍须匹配原计算 GUID，以及旧编译面板或已消费票据不会触发第二次编译。测试宿主模拟 WOS 票据，实际写入仅指向本地夹具。结果见 [夹具验收记录](../../test-results/wos-backend-editor/integration.json)。

追加 `--workorders` 时，夹具预载检修工单旧版源码并提交可执行的业务候选。正式 Nagi 保存处理器返回 `worker_candidate_unverified`。原票观察证实流程停止，独立重开所得源码与原版一致。另用 Node 对同一候选做语法检查和多输入验收，包括正常、空集和结构化错误。两个结果及本地等待时间见 [业务候选夹具记录](../../test-results/wos-backend-editor/workorders-integration.json)。

追加 `--business` 可复核隔离 Electron 的公开方法定义、冻结文件所对应的数据、超过 8 KiB 的可执行候选、真实关开和回读、原票查询及 SDK WebSocket 回执关联。WOS 授权宿主和 SDK 服务端均为本地模拟，独立的 Python 合同测试检查创建身份、资源锁、冻结文件和同一候选的冷读账本。夹具结果见 [业务方法回归](../../test-results/wos-backend-editor/business-integration.json)。
