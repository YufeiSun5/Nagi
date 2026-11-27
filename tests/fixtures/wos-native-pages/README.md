# WOS 原生页面对照素材

| 用例 | 原生结构 | 本地核对 |
| --- | --- | --- |
| 检修派工看板 | 一张表、两张独立指标图、工厂和区域、状态和优先级多选、起止日期、关键字、排序、页长和详情 | 真实运行同一纯查询模块，覆盖 480 条起始数据、复合查询第 2 页、跨区域汇总、上一页、选中行处理人员、空结果和参数错误 |
| 设备树与巡检草稿 | 左侧原生树、右侧嵌套列容器里的巡检表单，零表格和零图表 | 独立设备叶子选择、缺备注拒绝、两台设备草稿、分组节点拒绝 |

组件名和字段来自 WOS 项目的组件目录、原生形状和图表装配记录。使用了 ElementInput、ElementSelect、ElementDateTimePicker、ElementTree、ElementTable、ElementChart、ElementButton、ElementText，以及 RContainer/RRow/RCol。树在历史目录中属于探索过的控件，节点选择仍要在实际 preview 取证。两个页面使用不同的布局树和事件方案。 [WOS 控件目录](../../../../WOS4.5VSY/.ai/skills/wos4-component-catalog/SKILL.md) · [原生控件形状](../../../../WOS4.5VSY/wos4-artifacts/ui-materials/native/0.1.0-candidate/shapes.json)

## 发给两个执行臂的材料

在 Nagi 仓库运行以下命令，输出目录应尚未创建。两个独立子目录包含逐字节相同的起始前端五文件、起始后端源码、480 条数据和任务说明。前端起始查询适配器只显示等待接入，需实际完成接线。两臂还各有逐字节相同的原生元语言起始源码，独立测试 APP 发布与运行步骤见原生运行资料。分别发放各自目录。裁判保管本目录中的参考装配输出、后端参考实现和独立验收预期。

```sh
node tests/fixtures/wos-native-pages/prepare-comparison.mjs /tmp/wos-native-pages-ab
```

两臂按各自目录的 frontend/TASK.md 执行同一页面任务，按根目录的 TASK.md 执行同一后端变更。comparison-input.json 记录输入 SHA-256，报告使用各自的 comparison-input.json 和 frontend/TASK.md，后者附带同一条前端操作顺序。运行前为两臂分配身份不同但内容相同的空白非生产画面和后端对象。实际原生空白快照与当前源码基线由宿主冷读冻结，记录归一化结构和各自平台标识。文件哈希证明本机输入相同。分组流程的宿主授权、原生快照、持久化和只读回执仍需各自验真。 [检修任务说明](dispatch-brief.md) · [设备树迁移说明](inspection-brief.md) · [后端对照材料](../wos-native-workorders/README.md) · [原生运行资料](../wos-native-workorders/native/README.md)

两臂使用相同消息、模型、推理级别和验收规则。入口和工具配置由裁判在各自会话之外分配。记录前端、后端和联调各自的接令与通过时间，并保留原生保存、关闭、重开、预览、交互和联调用的分阶段回执。总墙钟从执行臂收到共同任务开始，到裁判复核最后一项验收完成为止。令牌只读自实际 Codex 单轮流的用量回执，计入重试和子代理。缺回执的指标保持空。 [对照汇总程序](../../../scripts/wos-comparison-report.mjs)

桌面端每个独立测试回合可在本臂记录的 `desktop_sessions` 中登记该回合的 `file` 和 `session_id`。汇总程序逐条读取本机原始计量，核对模型和推理档位，合计缓存输入、未缓存输入与输出。两臂使用同一会话或缺少完整用量时，节省量留空。原始会话文件留在本机。

## 本地验证与原生验收边界

dispatch 和 inspection 为裁判参考五文件。生产装配输入解析器已实际接收两套素材，并将篡改文件拒绝。WOS 宿主源码检查校验了 13 份事件和表配置，错误为零。实站签发时，每份 behavior.json 的源码和哈希应与宿主登记的同名源码文件一致。脚本测试执行真实合成工单查询模块和生成的事件源码，组件方法由测试桩记录参数。可复跑下面的命令。

```sh
node tests/fixtures/wos-native-pages/generate.mjs
node --test tests/unit/wos-native-pages.test.mjs
python3.12 tests/fixtures/wos-native-pages/lint-wos.py "$WOS_ROOT"
```

- 派工参考源码的 DispatchUpdate 把本地合成数据隔离在 transport.query(request) 和 transport.detail(id)。两者返回同一后端契约。完成实站联调还需把该边界接到宿主已验证的原生业务调用，并保留同页面实际调用回执。当前交付已验证合成适配器；原生业务调用待接与待验。
- 报修日期、多选、选中工单、表格页与图表的可见行为须在实际原生预览逐项观察。选中详情依赖表格当前行值；巡检草稿依赖树当前设备值。页面脚本的本地验证覆盖这两个输入的预期数据形态。原生控件实际是否返回这些形态，仍需实测。
- 保存、冷重开、原生预览和实际 Codex 用量需要独立实站记录。本目录本地结果只标记素材和脚本已验证。任一原生操作或取证失败时，记录实际故障和保留回执，该用例待验。
