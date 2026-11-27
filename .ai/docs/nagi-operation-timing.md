# NAGI-001 操作记录计时

用 `get_nagi_operation` 和原操作 ID 查 `steps[].timing`。时点为 Unix 毫秒，与 005 原生时间账单位一致。

| 字段 | 计时边界 |
| --- | --- |
| `preparationStartedAtMs` | 本步骤原有的 `started_at`，由本地账本在提交下游前记录 |
| `dispatchedAtMs` | 下游已关联的原生请求发出 |
| `businessTerminalAtMs` | 同一请求的原生业务结果收齐 |
| `independentReadbackAtMs` | 同目标冷重开后，独立原生查询确认结果 |

目前表成员单行写入带写回执与冷读回执，批量导入带写回执。其余工具当前缺少原生时点，旧账本也只恢复已有的准备时点。缺失值为 `null`，本地 `finished_at` 继续记录工具返回边界。`run_nagi_operation` 的回报、续跑和去重规则沿用现有契约。账本只保存提取后的毫秒值。

## 父级单模块热更新

核对当前 Codex 连接的正式 `nagi-mcp-stdio.mjs` 来自 `~/Library/Application Support/Nagi/codex-plugin/`。核对候选 SHA-256 后，备份并原子替换同目录的 `nagi-operations.mjs`。以下命令中的 `candidate` 取本轮交接产物的绝对路径。

```zsh
(
  set -e
  candidate='<已核对的本轮候选绝对路径>'
  runtime="$HOME/Library/Application Support/Nagi/codex-plugin"
  backup=$(mktemp -d /tmp/wos-full-implementation.agTTN0/nagi001-installed-before.XXXXXX)
  cp -p "$runtime/nagi-operations.mjs" "$backup/nagi-operations.mjs"
  shasum -a 256 "$backup/nagi-operations.mjs" > "$backup/SHA256"
  staging=$(mktemp -d "$runtime/.publish-nagi001.XXXXXX")
  trap 'rm -f "$staging/nagi-operations.mjs"; rmdir "$staging"' EXIT
  install -m 644 "$candidate" "$staging/nagi-operations.mjs"
  mv -f "$staging/nagi-operations.mjs" "$runtime/nagi-operations.mjs"
  printf '备份目录 %s\n' "$backup"
)
```

在正式连接用 `list_nagi_workflow_plugins` 核对 NAGI-001 为 `1.0.2` 且状态为 `ready`，同时与发布前清单核对其他版本。回退可以用备份同样在运行目录内原子替换。全量 `--workflows-only` 会覆盖其他模块。现有 `--module=` 仅选择 `workflow-plugins/` 下的模块。
