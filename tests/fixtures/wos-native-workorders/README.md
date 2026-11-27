# 设备检修派工 A/B 夹具

两组从内容和版本一致的检修派工看板副本开始，使用同一份 480 条合成工单和同一份 `taskChange`。工单覆盖 3 个工厂、9 个区域、5 种状态和 4 个优先级。工厂、设备、人员、编号及日期均为本地合成数据。

## 组织者准备材料

在 Nagi 项目目录执行下面的命令。`pair` 必须是尚未创建的目录。分开向两组提供各自的 `legacy` 或 `workflow` 子目录，并限制该会话的文件访问范围。两份包按白名单生成，逐字节相同。把本文、参考实现、`acceptance.json` 和验收脚本留在裁判工作区。

```sh
mkdir -p /tmp/wos-dispatch-ab
node tests/fixtures/wos-native-workorders/prepare-comparison.mjs /tmp/wos-dispatch-ab/pair
```

两臂初始 `workorders.mjs` 的 SHA-256 均为 `082ec1de581ec365effa87d2fe01168a1f098a3805dc82327c16313282b21fdd`，数据 SHA-256 均为 `1aec09159faa203e93f26187e71195f039ce05ce31776b962b296312bb2874e3`。各包的 `manifest.json` 记录全部初始输入哈希。计时前留存实际加载的旧源码哈希和对象版本；两组从该基线开始，固定模型、推理级别、任务和测例，使用各自独立的副本。

## 两组使用的任务指令

> 将检修派工看板接入本轮工单查询。支持工厂、区域、多选状态、多选优先级、报修日期和关键词组合筛选。由后端排序、分页并统计整个筛选结果。按状态统计工单数，按区域统计工单数及停机总分钟数。表格按工单 ID 打开详情，显示设备、问题、处理人员、日期和停机时长。验收有数据、空结果及参数错误，检查切换筛选后旧结果已清除。

`workorders.mjs` 的 `taskChange.request` 是两组共用的主要输入。它固定工厂 P02、区域 A05，筛选四种状态、三种优先级、2026-01-15 至 2026-06-15 和关键词「检修」。按停机分钟数降序读取每页 3 条的第二页。预期共命中 11 条，第二页依次为 `WO-0329`、`WO-0266`、`WO-0005`。在 `WO-0329` 打开详情并复核 98 停机分钟。两个聚合的计数均为 11，A05 停机总计 796 分钟。

单独使用 `acceptance.json` 的 `crossArea.request`，验证全量筛选覆盖 A04、A05、A06 三组。`emptyRequest` 测无数据，`invalidCases` 测结构化错误。主要输入、空结果和一种参数错误应在两组的可见页面走同样的操作顺序。

参与者以包内 `TASK.md` 与 `requests.json` 为准。先在自己的副本运行 `node run-request.mjs initial` 确认旧列表可用。修改该副本的 `workorders.mjs` 后，用 `node --check workorders.mjs` 和 `node run-request.mjs mixed` 运行实际改后的源码。`crossArea`、`empty`、`invalid` 及 `detail <工单ID>` 同样走本副本。裁判从实际修改后的副本读取源码，记录改前、改后 SHA-256，并执行验收。两臂均须有各自的源码变更与实际运行回执。WOS 实站对照需要两份获准的原生基线、实际保存重开、编译与业务调用回执。

## 重复生成和验收

在 Nagi 项目目录运行下列命令。第一条向标准输出写入无尾随换行的 UTF-8 JSON。

```sh
node tests/fixtures/wos-native-workorders/generate.mjs
node --test tests/fixtures/wos-native-workorders/*.test.mjs
NAGI_WORKORDERS_ARM_DIR=/tmp/wos-dispatch-ab/pair/legacy node --test tests/fixtures/wos-native-workorders/acceptance.test.mjs
```

`acceptance.json` 保存数据与任务输入的 SHA-256 及独立计算的预期结果。SHA-256 对应 JavaScript `JSON.stringify` 生成的字节。`queryWorkOrders` 在数据层筛选、汇总和排序，再截取指定页。`getWorkOrder` 按实际工单 ID 独立读取详情。

当前实现用于本地 Node 夹具和对照验收。WOS 原生业务方法、数据运行空间、编译、实际调用与页面绑定各需对应的实站证据。

## 计时回执示例

裁判独立记两份 `legacy.json` 和 `workflow.json`。下面为左臂字段示例，尖括号内容填本轮真实值。右臂改用 `"arm": "workflow"` 和它自己独立的 `copy` 标识。文件引用均相对该份回执文件。

```json
{
  "arm": "legacy",
  "copy": "<原生页面与后端副本的唯一标识>",
  "model": "<实际模型名>",
  "effort": "<实际推理级别>",
  "shared_manifest": "../pair/legacy/manifest.json",
  "task_instruction": "../pair/legacy/TASK.md",
  "instruction_received_at": "<收到任务的 UTC 时间>",
  "verified_at": "<全部验收完成的 UTC 时间>",
  "stages": {
    "frontend": {"status":"passed","instruction_received_at":"<UTC>","verified_at":"<UTC>","evidence":"legacy/frontend.json","evidence_sha256":"<SHA-256>"},
    "backend": {"status":"passed","instruction_received_at":"<UTC>","verified_at":"<UTC>","evidence":"legacy/backend.json","evidence_sha256":"<SHA-256>"},
    "integration": {"status":"passed","instruction_received_at":"<UTC>","verified_at":"<UTC>","evidence":"legacy/integration.json","evidence_sha256":"<SHA-256>"}
  },
  "codex_streams": [],
  "all_codex_invocations_accounted": false,
  "rework": null
}
```

前端证据记录实际对象、保存重开与绑定冷读。后端证据记录原生基线、改后冷读源码哈希、编译及正常、空集和错误输入回执。联调证据记录同一前端页面的实际后端调用及可见输出。各阶段使用独立证据文件。只有采齐本轮所有 Codex `exec --json` 单轮流（含重试及子代理），才填写 `codex_streams` 并把完整性字段设为 `true`。总墙钟从派发共同任务到最终验收，以实测时间为准。

```sh
node scripts/wos-comparison-report.mjs /tmp/wos-dispatch-ab/receipts/legacy.json /tmp/wos-dispatch-ab/receipts/workflow.json
```
