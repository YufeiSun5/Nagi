# 检修工单测试 APP 的原生元语言运行链

两臂使用同一个原生起始方法体和相同的 480 条合成输入。每条记录压成 13 个小整数并附共享字典，避免把大段数据交给模型复制。元语言在服务端还原所需字段，逐行筛选，统计筛选全集，然后稳定排序和取出指定页。候选留在裁判目录，起始文件含旧版按工厂和关键字查询、默认排序分页及按编号取详情。两份方法体约 31 KB 和 37 KB。 [冻结源码和样例清单](manifest.json)

## 正式运行入口

在每个独立非生产计算工作区，用原生「新建」创建 `IQueryWorkOrders`。原生输入为 `stringMap<var> request`，返回值类型为 `string`。创建后同时核对本次原生 Create 业务响应与冷打开的方法行。编辑器历史表单使用相同字段，过去一次 Create 存在默认公开标记。当次公开身份仍以方法元数据或实际调用授权为准。 [原生函数创建记录](../../../../../WOS4.5VSY/.ai/skills/wos4-meta-language-fu-create/SKILL.md)

`onCreate` 只在 App 创建或启动时触发。用于单独运行 normal、empty、invalid、detail 的自调试脚本，把当次样例的 `resultText` 留在调用后的真实赋值行。manifest 登记每个样例的断点行、输入和源码哈希。以实际暂停及本次变量结果为依据。只看到编译成功、已启动或断点注册时，运行仍待验证。分别恢复并冷读各测试对象的安全生命周期源码。 [元语言调试规范](../../../../../WOS4.5VSY/.ai/skills/wos4-meta-language-debugger/SKILL.md)

前端调用要求本轮独立测试 APP 已实际部署并启动、可访问时空已启用、当前账号可调用公开方法。正式路径是页面自身数据改变脚本按顺序使用 `SetRunInfo`、`StringMap`、`Variant` 和平台原生 `Call`。已实测的 B08 直接原生预览用过该原生封套和 `returndata.map`。本轮请求式计算编辑器 GUID、源码保存、编译和其他历史部署记录分别提供各自阶段证据。现有运行中的共享 APP、实例或他人资源不参与本轮。 [App 的接口调用与权限](../../../../../WOS4.5VSY/wos4-artifacts/docs/wos4-help-kb/system-introduction/App引擎介绍.md#227-接口调用) · [B08 原生预览记录](../../../../../WOS4.5VSY/wos4-artifacts/tasks/S01孙宇飞-20260925-年度校正明细真实后端接入实验/07-测试验收.md)

以下命令生成适配实际任务目录及开发者头部的本机候选和自调用素材。已登记计算身份、授权版本和部署回执由现场宿主负责。

```sh
node tests/fixtures/wos-native-workorders/native/generate.mjs \
  "$NATIVE_ARTIFACTS" "$WOS_TASK_RELATIVE_PATH" "$WOS_DEVELOPER"
node tests/fixtures/wos-native-pages/prepare-comparison.mjs \
  "$NEW_AB_DIR" "$WOS_TASK_RELATIVE_PATH" "$WOS_DEVELOPER"
```

## 前端和后端封套

公开方法以 requestid 关联每次调用，以 operation 选择 query 或 detail。page 与 pagesize 使用 native int32。厂区、日期和排序传原生字符串，多选项用逗号分隔。现有前端领域接口仍使用数组和驼峰字段，适配器在公开边界转换。候选 `returndata.map` 带 requestid、operation、dataset、revision 和业务结果。结果经同次请求、数据身份、版本、字段类型和计数一致性验证后才写回组件。空集走成功空响应，非法输入走结构化业务错误，平台错误停止。页面只调用已配置的原生 APP，合成 JavaScript 适配器仅存在于离线参考页面。

实站编译与启动的两个原始证明 JSON 与绑定文件放同一私有目录。绑定文件有 status、model_version、source_sha256、compile_receipt、runtime_observation、binding 六项。两个证明字段各含相对路径及原件 sha256。编译原件取官方宿主 `compile_passed` 响应。运行观察需由实站核对后登记 status、source_sha256、model_version、calculation_guid、app_object、space_time_guid、method。两者必须指向同一已编译源码版本。binding 声明 nonproduction、method、spaceTime、cloudId、areaId、objectName、calculationGuid、runId、dataset、revision。保留宿主原始运行证明及提取依据。该准备器只在证据包内检查一致性并输出可供任务装配签发的候选文件，仍需平台门禁和原生操作。

```sh
node tests/fixtures/wos-native-pages/prepare-native-dispatch.mjs \
  "$NEW_PAGE_ASSET_DIR" "$DEPLOYMENT_BINDING_RECORD" "$COLD_READ_AND_COMPILED_SOURCE"
```

同一原生预览记录 normal、empty、invalid、detail 四个实际调用。每项保留提交的 request 和本次页面读取的 receipt，整理为数组 `[{case, request, receipt}]`。请求号应唯一，且与本次页面内返回一致。另保存原生启动/版本、编辑器冷读、实际预览交互与可见输出。合同校验只证明这些记录符合约定，真实来源由上述现场证据证明。

```sh
node tests/fixtures/wos-native-workorders/native/verify-receipts.mjs "$OBSERVED_NATIVE_CALLS"
node --test tests/unit/wos-native-workorder-transport.test.mjs tests/unit/wos-native-pages.test.mjs
```

当前状态为源码、素材、适配和离线验收已准备。官方源码 lint 为零错误。两份原生候选尚无本轮编译、断点暂停、部署或前端真实调用回执。

## 正式静航单次原生试跑

两臂安装相同的 `self-debug/suite.txt` 为各自具名非生产计算的 `onCreate`。程序依次调用正常分页、空集、非法条件和详情，在第 49 行最终赋值前暂停，通过原生变量区读取四个返回值。每份独立样例仍可用于诊断，完整业务验收使用组合样例。上架的真实静航必须已包含 `wos_backend_debug`，并通过 WOS `lint nagi-release`。同一运行按以下顺序进行。

1. 原生打开各自计算，按业务方法保存流程使用单独票据保存并冷读 `onCreate`。把完整的 setup 保存合同冻结到公开方法计划的 `setup`，按原流程保存、冷读并编译 `IQueryWorkOrders`。随后在同一账号租约、标签页和 worker 上进行试跑。
2. 获得当下可用的隔离时空与测试对象的当前租约锁。已获本次批准的候选在 WOS 兼容任务 `S01孙宇飞-20261012-WellinFusion入口录制复验` 的 `compatibilityFixtures` 中。锁的资源键使用 `config-spacetime:<工程名>/<时空名>`。两个臂顺序使用同一时空，每臂一个不同的临时实例名。
3. 为每臂在自己的 AU-META.json 注册 `macNagiWorkOrderDebug`。以当前业务对象键为键，值需要 `production: false`、唯一 UUID `operationId`、同臂 `compileOperationId`、`onCreate`（任务内冻结 `{path,bytes,sha256}`）、`datasetSha256`、`revision: "native-v1"`、`appInstance`（计算名加 `_Debug_` 和八位小写十六进制随机码）、`sandbox`（`purpose: "isolated-debug"`、`production: false`、`guid`、`id`、`name`、`project`、`projectId`）。登记字段与 WOS 历史冷读台账键一致。
4. 使用 WOS 公共入口 `wos4 backend-debug run`，给定当前任务、会话、所有者、context、租约 generation/ID、slot/page、业务对象键和调试票 ID。调试配置未预填时由本机私有凭据配置配合原生表单准备，选择原生树中的精确工程/时空，重开后核对当前 GUID、名称和本次临时实例名。调试会按实时 Monaco 坐标设置唯一目标断点，结束时清除自己添加的断点、回读原始源码，并恢复当前业务方法视图。
5. 用 `wos4 backend-debug observe` 和同一票查询原调试回执。令 `node verify-receipts.mjs <observed-debug.json>` 对比四项独立金标。只有当前暂停、原生栈、断点行、各结果的关联 ID、数据摘要和版本均正确，并且已确认同任务原生停止及源码恢复，才复核通过。等待超时、收据未知或停止无法确认时保留原票和当前对象锁，检查现有临时调试状态。

原生调试启动的是隔离时空内具名临时 App。该证据独立于部署 APP 的页面 SDK Call，后者依然要求另外的正式运行回执。组合样例、宿主合同以及本地断言测试属于本地验收，当前仓库改动尚未产生新实站试跑回执。

## `native-v2` 同输入复测

以两臂已冷读的同一份 36,784 字节 `native-v1` 业务源码为初态，保留现有请求式计算、详情及 480 条数据。查询增加可选整数 `mindowntime`（0 至 300 分钟），在原过滤条件上排除低于阈值的工单，越界返回 `INVALID_FILTER`。`aggregates.capacity` 回传筛选全集的实际停机分钟 `downtime`、预计分钟 `estimated`、超预计工单数 `overruncount` 和超预计分钟 `overrun`。分页和详情仍走原生方法。

两臂使用同一组正常复合查询、阈值空集、越界和详情，参数保存在各自 `revision-v2/manifest.json`。从共同冷读源码生成材料及校验业务结果的命令如下。

```sh
node tests/fixtures/wos-native-workorders/native/revision2.mjs "$WOS_V1_SOURCE" "$WOS_V2_MATERIAL_DIR"
node tests/fixtures/wos-native-workorders/native/revision2.mjs --verify "$WOS_V2_NATIVE_DEBUG_RECEIPT"
```

两臂初态证明可使用 `wos4 backend-business revalidate`，以新的正式租约和原业务保存操作号冷开当前计算，逐项读回以前完成的业务和 setup 方法。该入口只产生新租约的来源证明，既有 v1 保存和编译回执继续保留原状态。A2/B2 独立登记新的 setup、业务保存和编译操作号。本节的生成和金标校验不会运行 WOS 编译器。

正式计时前为每臂准备一份上下文 JSON，包含 `task_path`、`session`、`owner`、`context_id`、`lease_id`、`generation`、`slot_id`、`page_id`、`editor_target`、`save_operation_id`、`compile_operation_id`、`debug_operation_id`、`material_directory` 和共同的 `frontend_acceptance` 入口。`material_directory` 指向当臂冻结的 `revision-v2` 目录，操作号必须已由宿主登记。两个工具路径的指令使用同一份 `TASK-v2.md`。

```sh
node tests/fixtures/wos-native-workorders/native/trial-v2.mjs prompt A "$ARM_A_CONTEXT" > "$ARM_A_PROMPT"
node tests/fixtures/wos-native-workorders/native/trial-v2.mjs prompt B "$ARM_B_CONTEXT" > "$ARM_B_PROMPT"
node tests/fixtures/wos-native-workorders/native/trial-v2.mjs accept-backend "$ARM_BACKEND_EVIDENCE"
```

后端证据输入 JSON 包含 `material_directory`、`save_journal`、`compile_journal` 和 `debug_journal`，文件可相对这份 JSON 解析。验收器以实际宿主三份账本交叉比对对象、修订、租约和冷读 frame，再核对原生四个返回值。正式统计仍用 `scripts/wos-comparison-report.mjs`，两臂 `task_instruction` 指向同一 `TASK-v2.md`，每臂运行日志、前端、后端和集成验真证据各自提供。
