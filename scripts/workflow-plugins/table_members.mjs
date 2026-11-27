import { id, leaseArguments, leaseFields, managedHost, reply, taskPath, validLease } from '../wos-workflow-host.mjs'

export const workflowApiVersion = 1
export const workflowVersion = '1.1.0'
export const workflowNumber = 'NAGI-002'
export const workflowName = '变量分页核对'

const tool = 'nagi_workflow_table_members_read_page'
const modify = 'nagi_workflow_table_members_modify'
const resource = /^business-event:[^/\\\x00-\x1f\x7f]+\/[^/\\\x00-\x1f\x7f]+$/u
export const operationTools = [{
  name: tool, description: '按页面、框架和表格区域读取当前页的成员名称、类型、值和描述，并检查读取前后名称顺序一致。',
  inputSchema: { type: 'object', properties: { slot_id: id, page_id: id, frame_id: id, region: id },
    required: ['slot_id', 'page_id', 'frame_id', 'region'], additionalProperties: false },
  annotations: { readOnlyHint: true }
}, {
  name: modify, description: '按同一受管席位与精确表目标执行任务中冻结的字段差量，默认用原生单行命令并冷读。存在未决票时先恢复原票。',
  inputSchema: { type: 'object', required: [...leaseFields, 'table_target'], additionalProperties: false,
    properties: { task_path: { ...id, pattern: taskPath.source }, session: id, owner: id, context_id: id,
      lease_id: id, generation: { type: 'integer', minimum: 1 }, slot_id: id, page_id: id,
      table_target: { type: 'string', minLength: 1, maxLength: 300, pattern: resource.source } } },
  annotations: { readOnlyHint: false }
}]

export function createOperationHandler(directory, forward, dependencies) {
  const invoke = managedHost(directory, dependencies)
  return async ({ name, arguments: args }, signal) => {
    if (name === modify) {
      if (!validLease(args) || typeof args.table_target !== 'string' || args.table_target.length > 300 ||
          !resource.test(args.table_target) || Object.keys(args).some(key => key !== 'table_target' && !leaseFields.includes(key))) {
        return reply({ status: 'blocked', reason: 'wos_table_members_arguments_invalid', dispatchAttempted: false })
      }
      // 原理：宿主读取本任务的冻结单行差量及原票，调用方不能从插件下发任意字段写脚本。
      return invoke(['table-experiment', '--browser-provider', 'nagi', '--mode', 'modify-members',
        '--table-target', args.table_target, ...leaseArguments(args)], signal)
    }
    if (name !== tool) return
    const { slot_id, page_id, frame_id, region } = args
    async function read(field) {
      const result = await forward({ name: 'query_page_state', arguments: { slot_id, page_id, frame_id,
        query: { region, field, include_value: true, limit: 120, max_text: 160 } } }, signal)
      if (result.isError) throw new Error('成员列读取失败')
      const data = JSON.parse(result.content[0].text)
      if (data.status !== 'ready' || data.truncated || data.site_notice?.blocking || data.frame_id !== frame_id ||
          !data.document || !Array.isArray(data.items) || !data.items.every(item => typeof item.value === 'string')) {
        throw new Error('成员表格未就绪或超出本次读取范围')
      }
      return { doc: data.document, revision: data.version, values: data.items.map(item => item.value) }
    }
    // [伪代码-1] 读取当页列值，并用首尾两次名称校验拦截翻页或重排期间的混合结果。
    const start = await read('名称')
    const columns = []
    for (const field of ['类型', '值', '描述', '名称']) {
      const col = await read(field)
      if (col.doc !== start.doc || col.revision !== start.revision || col.values.length !== start.values.length) throw new Error('成员表格已变化')
      columns.push(col.values)
    }
    if (!start.values.length || new Set(start.values).size !== start.values.length ||
        start.values.some((name, index) => !name || name !== columns[3][index])) throw new Error('成员名称不唯一或已变化')
    const rows = start.values.map((name, i) => ({ name, type: columns[0][i], value: columns[1][i], description: columns[2][i] }))
    return { content: [{ type: 'text', text: JSON.stringify({ document: start.doc, region, rows }) }] }
  }
}

export function operationHandler(directory, forward) {
  return createOperationHandler(directory, forward)
}
