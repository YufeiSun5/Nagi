# WOS 表字段维护

NAGI-002 保留 `nagi_workflow_table_members_read_page` 的只读当页列核对。`nagi_workflow_table_members_modify` 通过同一静航私有工作区配置调用 `wos4 table-experiment --browser-provider nagi --mode modify-members`。

维护时提交任务、会话、操作人、上下文、租约、代次、静航 slot/page，以及精确 `table_target`。在 WOS 任务包冻结 `assets/table-member-revisions` 中的字段差量，按 WOS 专项规则核对计划并持有该表资源锁。一次字段修改可包含名称、类型、值、描述。新增字段仍先用原生新建，再通过该行维护默认属性。

现有宿主先检查原生组件单行能力、原表与邻项，逐项核对原生回执和同表冷开。未知时继续使用相同计划和原席位恢复原票。插件不接受业务源码、字段请求正文或外部计划路径。
