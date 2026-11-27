# WOS 前端组态工作流

`NAGI-003` 在静航的「设置 → 工作流工具」显示为「WOS 前端组态」。Codex 调用 `nagi_workflow_wos_frontend_editor_run`。同一个模块适用于具备各自宿主登记和对象锁的测试画面。

## 输入与结果

先在 Nagi 仓库运行 `npm run wos:check-page -- <任务/assets/材料目录>`。命令复用原生装配解析器，读取布局、静态组件、变量、行为和绑定，在本机检查草稿或已冻结材料。成功时输出组件、事件和图表数量。组件标识格式错误时，`details.total` 给出错误位置总数，`details.invalid` 最多列出 24 个位置，包含材料文件、组件顺序和可识别的组件名。引用同一标识的布局、静态材料和父子引用应一起修正。这个检查可在领取实站写票前完成。

每次调用带当前 `slot_id`、`page_id`、`task_path`、`session`、`owner`、`context_id`、`lease_id`、`generation` 和 `assembly_target`。先执行 WOS 正式版门禁，再使用宿主已批准的非生产画面和现有组态租约。原生文件 GUID、数字 ID、仓库和版本由宿主提供，静航与同源活动编辑器逐项比对。

- `inspect` 合并返回画布尺寸和图层、布局与组件摘要、工具箱、当前选择及注册实例的属性、绑定和事件。已挂载的折叠工具箱会返回组件类型和模板，`available` 需要当前模板可命中。制作新的组件材料时，传 `query.toolkit_id` 可以读取该原生模板的对象类型、属性名和事件槽，已折叠分组里的同一模板也可读取。遇到同一编号对应不同模板定义时返回 `ambiguous`。可用 `query.component_guid` 单独读组件，无需更改选中项。指定事件时传 `query.event.link_guid`，组件事件同时传 `query.event.component_guid`。默认返回连接摘要和源码指纹。设置 `include_source` 可读取不超过 24,000 个 UTF-8 字节的已登记源码。遮挡、连接重复和当前界面无法证明的属性按阻断或未知返回。
- `query.layout_geometry: true` 返回当前原生序列化布局的固定几何字段，覆盖未挂载的图层、容器、行和列。结合 `query.component_guid` 可读取唯一结构节点。按页读取默认最多 12 项，`query.limit` 可提高至 64 项，回执给出总量和是否截断。工作流的 `output: verification` 也可返回这组几何，无需另读组件概览。
- 新页面完成 `snapshot-blank` 后，用 `assemble-and-save` 传同一编辑器的 `expected`、已冻结的五份材料摘要和可选的 `preview: true`。从 1.7 起，第一段安装布局、控件、变量、绑定和表格配置，经原生保存与冷读取得静态指纹。第二段从已核对的同页冷帧领取独立事件票，完成接线后另行保存并冷读，用静态指纹检查原有区域。只有事件冷读完成才进入预览。保存结果未知时先 `observe-save`，再用失败回执中的 `save_expected` 执行 `verify-saved`。得到 `static-cold` 时，从当前冷帧获取新的 `expected` 后用 `assemble-and-save` 接续事件。同票的事件装配中断仍按 `observe-apply`、`resume-apply` 继续。经授权放弃未保存事件后，可在关闭旧席并从原生列表独立重开同页后由 WOS 宿主 `resume-static` 验指纹、归档原事件票。页面已有编辑内容时沿用相应的修订流程。
- `snapshot-blank` 由宿主冻结新画面的空白基线。`apply` 传 `expected` 和 `change.kind = "assembly"`，并传宿主已冻结的 `layout_sha256`、`static_sha256`、`variables_sha256`、`behavior_sha256` 和 `bindings_sha256`。原生安装包含已验证的布局、组件、表格和图表配置，以及材料冻结的连接。
- `NAGI-003 1.3.1` 的 `assemble-and-save` 可选 `continue_batches: true`。分批后用原票观察当前前缀，核对同一编辑器文件并刷新版本后续办，单次最多续办四批。前缀停滞、无法续办或达到批次上限时返回进度，当前段装配核验完成后才执行该段的原生保存。
- 装配不确定时调用 `observe-apply`。静航只读原应用票的同一编辑器，核对已安装布局、已注册控件和剩余步骤。如果返回 `resumable: true`，用最新 `inspect` 的 `expected` 调用 `resume-apply`，宿主复核原前缀再续接。控件注册超过 12 秒时，原装配票仍可观察。确认控件全注册、变量和脚本尚未创建后，可从变量续接，原生树只安装一次。
- `revision-baseline` 准备已获准的按钮文案修订。`revise-text` 传 `expected` 和类型为 `"button-text"` 的 `change`，包含 `component_guid`、`before` 和 `after`。宿主冻结的组件身份和原文、新文须逐项吻合。
- R13 实站在工单和仓储两个页面均收到原生保存回执，随后同一帧的挂载属性和序列化画面发生变化。R14 候选按原生 1103 Update 的单文件、单个 `$data` 二进制单元读取保存内容，并核对同一编辑器文档。挂载控件有变化时，逐个比对该控件的完整新属性与本次保存文件里的同一控件；同名异标识、管理器变化或未落盘的属性会中止重开。遇到未识别的文件包装，沿原保存票恢复冷读。隔离 Electron 用中文页面内容复验一次保存后同席重开；R14 的真实 WOS 时间待测。
- 开发版 NAGI-003 1.2.0 增加已有画面的 `revise-and-save`。先按下文登记事件脚本或表格配置修订，在独立重开的原生画面取 `expected`。调用时传 `change.kind = "behavior"`，`change.files` 按冻结清单顺序提供每个文件的 `file`、`before_sha256` 和 `source_sha256`。工作流核对基线，写入本次文件，保存、重开，并核对文件摘要、未改内容的指纹和重开帧。若已通过独立的 `revision-baseline`，可单独调用 `revise-behavior` 再走 `persist`。该入口需要支持 `revise-behavior` 阶段的 Nagi 安装包；R13 实站使用 1.1.2。
- 修改成功后重新 `inspect`，把 `object.page_guid`、`document` 和 `version` 放进 `expected` 后执行 `persist`。工作流保存一次、验证业务回执、重开同一文件并冷读核对。可传 `preview: true`，取得属于这个画面的 `preview_page_id`。
- 保存结果未知时执行 `observe-save`，由宿主用原票据只读回查。保存补证后使用原保存时的 `expected` 调用 `verify-saved`。出现未保存提示或原编辑器版本变化时，自动重开停止并保留保存回执。已冷读的画面也可用新的 `expected` 单独执行 `preview`。

`document` 标识本次挂载的编辑器。`version` 对序列化内容及已核对的原生注册内容取指纹。切换选择时重新读取选择和属性。同文件重开会得到新的 `document`。工具结果中的请求计数统计模块直接发出的静航调用，宿主 CLI 内部的浏览器操作另行计量。

## 当前写入范围

现有 `page-assembly` 宿主事务接受材料冻结后的整页安装，以及现有专项的按钮文案修订。五份材料由宿主绑定具体非生产对象、空白基线、租约、文件哈希和事件源码。原有单表与双图表材料继续沿用各自原始格式。以 `bindings.render` 数组启用混合组件契约，表格 `SetData`、图表 `SetOption` 逐个对应同一份冻结的变量和事件适配器。无表格和图表的表单使用空数组。组件事件与声明的原生连接 GUID、名称、空白内容和挂载实例逐项核对。

已保存的组态也可以从宿主 `wos4 page-assembly --mode revision-baseline` 和 `--mode revise-behavior` 修订冻结清单已有的原生事件与表格脚本。原装配材料、原脚本哈希和保存回包仍参与校验。已登记同文件在新租约独立冷开后，修订清单按原文件叶名冻结新旧 SHA-256，源码位于材料下的 `behavior-revision-sources`，清单哈希登记在 `assembly-plan.json`。修改只走对应连接或表格的原生编辑窗，校对旧源码与修订后读回，再使用原生保存、重开和 `cold-read` 流程。原保存响应不明时先执行 `observe-save`。响应确认后可归还原席，另开同一登记文件接续冷读；这条恢复路径只采证，不派发第二次保存。

已有字符串变量的默认值通过宿主 `--mode variable-baseline` 和 `--mode revise-variable` 修订。`variable-revision.json` 包含同一变量的 `name`、`guid`、`type`、`before` 和 `after`，文件哈希登记在原装配计划，默认值长度沿用原生表单上限。宿主复核原保存、新编辑器与原变量定义。静航使用变量管理器更新同一原生对象的默认值和当前值，然后核对变量元信息、行为脚本和其余页面区块。保存后以同一变量 GUID 和全文值哈希冷验。绑定真实运行时，应在取得正式运行对象身份后冻结材料。

输入框、选择器、树和日期选择器支持特定 JSON 属性。材料使用 `bindings.toolkits` 登记组件名与原生模板 ID，静航在派发前以编辑器当前已挂载的编号和类型核验，冷读同时对比原生注册属性和序列化属性。日期控件原生生成的两个默认输入占位只有完整符合空值签名才通过检查。当前混合契约以冻结事件连接驱动渲染。独立的 `wos4 layout-adjust` 继续使用其专项登记。

## 本地验证

```sh
npm run typecheck
node --test tests/unit/wos-frontend-editor.test.mjs tests/unit/wos-page-assembly-structure.test.mjs
node tests/e2e/wos-page-assembly.mjs --frontend-workflow
node tests/e2e/wos-page-assembly.mjs --frontend-save-recovery
node tests/e2e/wos-page-assembly.mjs --frontend-variable-revision
node tests/e2e/wos-page-assembly.mjs --frontend-workflow-mixed
node tests/e2e/wos-page-assembly.mjs --frontend-workflow-materials dispatch
node tests/e2e/wos-page-assembly.mjs --frontend-workflow-materials inspection
```

单测覆盖不同对象、过期的内容版本、不同的编辑器挂载、遮挡、事件重复、冻结参数不符和保存回执未知时的停机。隔离 Electron 夹具通过工作流加载器、真实 MCP 和宿主进程回调运行，核对一次原生保存回包、并发编辑和放弃确认拦截，以及真实换帧后的冷读和归属预览。延迟回包用例在同步保存超时后由 `observe-save` 回收原回包，并沿用派发前的严格内容快照。只有原生生成的渲染计数可以协调保存前后的版本，仍保留其它实际编辑并拒绝关页。混合组件用例核对同一页的表格和两种图表配置，检修派工和设备巡检用例直接读取五份生成文件。

夹具中的预览用于核对打开来源和文件身份。过滤、分页、图表数据联动、选中行详情和设备树行为需要对应运行时证据。正式版 WOS 网页内的保存和重开按对应测试任务的宿主记录验收。
