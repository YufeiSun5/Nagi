// 修改人：S01孙宇飞
// 任务包：wos4-artifacts/tasks/S01孙宇飞-20261122-异常报警私人蓝端/
// 目的：把 NAGI-006 限定到当前正式 AU 的私人发布宿主入口。
import { id, leaseArguments, leaseFields, managedHost, reply, taskPath, validLease } from '../wos-workflow-host.mjs'

export const workflowApiVersion = 1
export const workflowVersion = '1.5.0'
export const workflowNumber = 'NAGI-006'
export const workflowName = '私人蓝端发布'

const tool = 'nagi_workflow_wos_private_blue_client_run'
const actions = ['check', 'prepare-client-inventory', 'observe-client-inventory',
  'create-client', 'observe-client-create', 'verify-package', 'observe-role', 'prepare-role-bind', 'observe-role-bind', 'verify-role-bind',
  'inspect-screen-bind-selection', 'confirm-screen-bind', 'observe-screen-bind', 'publish', 'runtime', 'open', 'observe-open']
const pinned = new Set(['create-client', 'observe-client-create', 'prepare-role-bind', 'observe-role-bind', 'verify-role-bind',
  'inspect-screen-bind-selection', 'confirm-screen-bind', 'observe-screen-bind', 'open', 'observe-open'])
const cursorActions = new Set(['observe-client-inventory', 'observe-role', 'observe-screen-bind'])
const pattern = '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
const uuid = { type: 'string', pattern }
const isGuid = value => typeof value === 'string' && new RegExp(pattern).test(value) &&
  value !== '00000000-0000-0000-0000-000000000000'
export const operationTools = [{
  name: tool,
  description: '核验正式私人 AU 阶段8、原生客户端票与部署包。画面挂接可核验原生勾选与源版本、凭原票确认一次并观察两条原生回执。角色绑定动作仅准备、只读原生回执和复核。发布回查、运行读取和原票打开仍须同目标权限及拒绝证据。',
  inputSchema: { type: 'object', additionalProperties: false, required: ['action', ...leaseFields], properties: {
    action: { enum: actions }, task_path: { ...id, pattern: taskPath.source }, session: id, owner: id,
    context_id: id, lease_id: id, generation: { type: 'integer', minimum: 1 },
    slot_id: uuid, page_id: uuid, operation_id: uuid, after: { type: 'integer', minimum: 0 }
  } }, annotations: { readOnlyHint: false }
}]

export function createOperationHandler(directory, dependencies) {
  const invoke = managedHost(directory, dependencies)
  return async ({ name, arguments: args }, signal) => {
    if (name !== tool) return
    if (!validLease(args) || !actions.includes(args.action) ||
        Object.keys(args).some(key => !['action', ...leaseFields, 'operation_id', 'after'].includes(key)) ||
        !isGuid(args.slot_id) || !isGuid(args.page_id) ||
        (pinned.has(args.action) ? !isGuid(args.operation_id) : args.operation_id !== undefined) ||
        (cursorActions.has(args.action)
          ? !Number.isSafeInteger(args.after) || args.after < 0 : args.after !== undefined))
      return reply({ status: 'blocked', reason: 'private_release_workflow_arguments_invalid', siteActionsDispatched: 0 })
    // [伪代码-4] 交给现有宿主定位同一父仓、派发一次或观察原客户端票。
    // 原理：共用静航已登记工作区的宿主桥，动作和原票只能走固定参数。
    const argv = ['private-blue-release', args.action, ...leaseArguments(args)]
    if (args.operation_id) argv.push('--operation-id', args.operation_id)
    if (args.after !== undefined) argv.push('--after', String(args.after))
    return invoke(argv, signal)
  }
}

export function operationHandler(directory) {
  return createOperationHandler(directory)
}
