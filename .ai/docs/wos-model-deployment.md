# WOS 模型实例与部署

NAGI-005 由现有 Codex 工作流加载器发现。模块通过静航默认资料目录下的私有 `wos-login.json` 选择已登记的 WOS 工作区，使用参数数组调用该工作区的 `wos4 isolated-backend`。插件请求只能选择已登记动作。宿主负责账号、操作模式、租约、资源锁、任务证据和原生 UI，生产与测试仍各按原有授权。

现有 `--workflows-only --module=wos_model_deployment` 打包方式可单独分发该模块。模块由已运行的桥刷新。需要对应 WOS 宿主源码；首次安装、正式应用或实站验收按单独授权执行。

使用 `nagi_workflow_wos_model_deployment_run`，提交 `task_path`、`session`、`owner`、`context_id`、`lease_id`、`generation`、`slot_id`、`page_id`。操作号取自任务冻结的原生登记。以下是分步入口。

| 阶段 | 动作 | 原生验收 |
| --- | --- | --- |
| 工程 | `inspect-project`、`create-project`、`observe-project` | 精确工程和根仓库身份，创建后独立冷读 |
| 配置时空 | `inspect-spacetime`、`create-spacetime`、`observe-spacetime-identity` | 同工程、同配置叶身份 |
| 管控实例 | `inspect-instance-create`、`create-instance`、`observe-instance-create` | `create-instance` 需 `operation_id` 与 `model_version_guid`，后者与登记版本、实际原生候选一致。原票观察保留创建业务回执及同叶冷读 |
| 首发创建运行时空 | `prepare-launch-form`、`prepare-operations`、`launch-operations` | 先按同仓库原生行打开云区草稿，沿现有可见入口选择已授权的云区，冻结同原生清单的 `inspection.cloudSelection`。最后一次确认使用该原始草稿，回读仓库状态 |
| 首次部署或启动 | `prepare-operations`、`launch-operations` | 每一步单独登记 `operation_id`，叶部署及启动传 `model_version_guid`。宿主核对同叶包、确切实例、冻结版本、当前原生视图及合法前置状态 |
| 首发续办 | `resume-launch-operations` | 相同操作号、仓库、版本与席位；只观察已登记派发游标之后的原生结果和同仓库冷查询 |
| 更新已有版本 | `update-version` | 同一 `operation_id` 与 `model_version_guid` 复用 WOS 已有保数更新链，沿其配置、产包、部署进度和原票续办 |

## 一调用首发

`action: "first-deploy"` 接收同样的租约字段、整体 `operation_id` 和 `model_version_guid`。在 AU 的 `macNagiIsolatedBackend.firstDeploymentWorkflow` 登记以下字段。

- `operationId` 和 `modelVersionGuid` 分别为本轮整体票及已提交模型的精确组态版本 GUID。
- `environment` 是本任务哈希冻结的测试云区证据，与目标工程 GUID、云 GUID、数据区 ID 和原生显示名称一致。
- `operations` 用 `root.create-runtime-spacetime`、`root.deploy`、`root.start` 及三个对应的 `leaf.*` 作为阶段键。每个需执行的阶段登记独立的 `operationId`、`target` 和 `action`。已在目标或后继状态的阶段可由现场冷读跳过。保留现有 `project`、`spacetime`、`instance`、源提交与适用冷读引用。
- 遇到原单步流程已派发而终态未明时，同阶段可登记原 `originalTicket` 和 `inspection` 哈希引用。宿主用原页面、源 FU、原游标和精确网络合同走 `observe-operations`，保留旧票。已发现旧派发账本但缺原票登记时，在待恢复阶段停下。

使用当前任务中登记的 `BACKEND-TRACK` 和已授权主租约。发生业务写入的步骤仍要求其原有精确对象锁，普通单步入口继续可用。工具按工程、叶时空、实例、运行根、运行叶的顺序执行。根和叶通过当前独立原生查询判定起始状态，部署回执再与同仓库后续查询核对。已有状态只跳过穷举出的合规前置及后继状态。

返回 `first-deploy-blocked` 时查看 `stage`、`reason` 和 `nextAction`。收到 `first-deploy-awaiting-original` 后用同一整体票、席位和版本调用 `first-deploy`，宿主先处理原子票再进入下一阶段。每一业务阶段的调用耗时和可取得的原生耗时分别写入 `snapshots/nagi-first-deploy`。结果 `first-deploy-verified` 要求同工程根和叶均已启动，实际运行加载版本仍单独核验。

首发结果的 `intendedModelVersionGuid` 表示实例证据和包匹配的目标版本。`runtimeVersionVerified` 记录运行版本尚须独立核对。`nativeElapsedMs` 来自原生请求和业务通知，`hostElapsedMs` 包括预检、页面等待与查询。`host-outcome-unknown`、`awaiting-native-receipt` 或 `awaiting-repository-query` 时沿同票续办。

本地验证使用 Nagi 的 `node --test tests/unit/wos-model-deployment-workflow.test.mjs`，以及 WOS 的 `test_nagi_deployment_workflow.py`、`test_nagi_deployment_launch.py` 和 `test_nagi_deployment_readback.py`。本地测试覆盖已启动冷读跳过、完整两个原生后继阶段、错误角色和票据阻断、状态变化拒绝及断点续办。
