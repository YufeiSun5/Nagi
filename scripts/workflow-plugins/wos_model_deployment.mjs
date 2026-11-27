import { id, leaseArguments, leaseFields, managedHost, reply, taskPath, validLease } from '../wos-workflow-host.mjs'

export const workflowApiVersion = 1
export const workflowVersion = '1.2.1'
export const workflowNumber = 'NAGI-005'
export const workflowName = '模型实例与部署'

const tool = 'nagi_workflow_wos_model_deployment_run'
const actions = [
  'inspect-project', 'create-project', 'observe-project',
  'inspect-spacetime', 'create-spacetime', 'observe-spacetime-identity',
  'inspect-instance-create', 'create-instance', 'observe-instance-create',
  'inspect-deployment', 'prepare-operations', 'prepare-launch-form', 'launch-operations', 'resume-launch-operations',
  'update-version', 'first-deploy'
]
const pinned = new Set(['create-project', 'create-spacetime', 'create-instance', 'observe-instance-create',
  'prepare-operations', 'prepare-launch-form', 'launch-operations', 'resume-launch-operations', 'update-version', 'first-deploy'])
const optionalVersion = new Set(['launch-operations', 'resume-launch-operations', 'first-deploy', 'update-version'])
const guid = '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
const isGuid = value => typeof value === 'string' && new RegExp(guid).test(value) && value !== '00000000-0000-0000-0000-000000000000'

export const operationTools = [{
  name: tool,
  description: '通过任务登记、同一受管租约和精确操作票运行 WOS 原生实例或部署阶段。首次提交和续办分开，结果未知时续办原票。',
  inputSchema: { type: 'object', additionalProperties: false, required: ['action', ...leaseFields], properties: {
    action: { enum: actions }, task_path: { ...id, pattern: taskPath.source }, session: id, owner: id,
    context_id: id, lease_id: id, generation: { type: 'integer', minimum: 1 }, slot_id: id, page_id: id,
    operation_id: { type: 'string', pattern: guid }, model_version_guid: { type: 'string', pattern: guid }
  } }, annotations: { readOnlyHint: false }
}]

export function createOperationHandler(directory, dependencies) {
  const invoke = managedHost(directory, dependencies)
  return async ({ name, arguments: args }, signal) => {
    if (name !== tool) return
    if (!validLease(args) || !actions.includes(args.action) ||
        Object.keys(args).some(key => !['action', ...leaseFields, 'operation_id', 'model_version_guid'].includes(key)) ||
        (pinned.has(args.action) ? !isGuid(args.operation_id) : args.operation_id !== undefined) ||
        (args.action === 'create-instance' ? !isGuid(args.model_version_guid) :
          args.model_version_guid !== undefined && (!optionalVersion.has(args.action) || !isGuid(args.model_version_guid)))) {
      return reply({ status: 'blocked', reason: 'wos_deployment_arguments_invalid', dispatchAttempted: false })
    }
    const native = ['isolated-backend', args.action, ...leaseArguments(args)]
    if (args.operation_id) native.push('--expected-operation-id', args.operation_id)
    if (args.model_version_guid) native.push('--expected-model-version-guid', args.model_version_guid)
    // 原理：正式 AU 未显式传版本时，只能由宿主从原发布票与独立组态候选派生。
    if (args.action === 'update-version' && args.model_version_guid === undefined) native.push('--version-from-formal-receipts')
    return invoke(native, signal, args.action === 'first-deploy' ? 300_000 : undefined)
  }
}

export function operationHandler(directory) {
  return createOperationHandler(directory)
}
