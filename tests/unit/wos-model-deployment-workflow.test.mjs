import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createOperationHandler, operationTools } from '../../scripts/workflow-plugins/wos_model_deployment.mjs'

const name = operationTools[0].name
const args = { action: 'launch-operations', task_path: 'wos4-artifacts/tasks/私有发布', session: 'slot1',
  owner: '开发者_code-ai', context_id: 'context', lease_id: 'lease', generation: 3, slot_id: 'slot', page_id: 'page',
  operation_id: '47b592a5-bd22-42b7-8aca-a844ce4ce2d4', model_version_guid: '09c59690-93a1-4fa2-91b6-fb18ff359e52' }
const call = async (handle, values) => JSON.parse((await handle({ name, arguments: values })).content[0].text)

test('固定调用现有 WOS 宿主，超时后只按原票查询一次', async () => {
  const calls = []
  const handle = createOperationHandler('/private/data', { resolveWorkspace: async directory => {
    assert.equal(directory, '/private/data')
    return '/work/approved'
  }, run: async (program, argv, options) => {
    calls.push({ program, argv, options })
    if (calls.length === 1) throw new Error('host timeout')
    return { stdout: JSON.stringify({ status: 'verified', nativeElapsedMs: 72 }) }
  } })
  assert.equal((await call(handle, args)).status, 'host-outcome-unknown')
  assert.equal(calls.length, 1)
  const resumed = await call(handle, { ...args, action: 'resume-launch-operations' })
  assert.equal(resumed.nativeElapsedMs, 72)
  assert.equal(typeof resumed.hostElapsedMs, 'number')
  assert.equal(calls[1].program, '/work/approved/wos4-artifacts/scripts/wos4')
  assert.deepEqual(calls[1].argv.slice(0, 4), ['--repo-root', '/work/approved', 'isolated-backend', 'resume-launch-operations'])
  assert.deepEqual(calls[1].argv.slice(-4), ['--expected-operation-id', args.operation_id,
    '--expected-model-version-guid', args.model_version_guid])
  assert.equal(calls[1].options.cwd, '/work/approved')
})

test('拒绝替换工作区、任意动作、非任务路径和缺少冻结版本的实例创建', async () => {
  const handle = createOperationHandler('/private/data', { resolveWorkspace() { assert.fail('不应读取工作区') } })
  for (const invalid of [{ ...args, root: '/unapproved' }, { ...args, action: 'delete' },
    { ...args, task_path: 'wos4-artifacts/tasks/..' }, { ...args, session: '--shell' },
    { ...args, operation_id: undefined }, { ...args, action: 'create-instance', model_version_guid: undefined }]) {
    assert.equal((await call(handle, invalid)).reason, 'wos_deployment_arguments_invalid')
  }
})

test('宿主非零退出的结构化原票可供续办', async () => {
  const handle = createOperationHandler('/private/data', { resolveWorkspace: async () => '/work/approved',
    run() { throw Object.assign(new Error('host exit 1'), { stdout: '{"status":"awaiting-repository-query","ticket":"ticket.json"}' }) } })
  assert.equal((await call(handle, args)).ticket, 'ticket.json')
})

test('一调用首发保留原票，已知版本原样送宿主，未填版本由宿主专项门禁裁定', async () => {
  let calls = 0
  const handle = createOperationHandler('/private/data', { resolveWorkspace: async () => '/work/approved',
    run: async (_program, argv, options) => {
      calls++
      assert.equal(argv[3], 'first-deploy')
      assert.equal(options.timeout, 300_000)
      const expected = ['--expected-operation-id', args.operation_id]
      if (calls === 2) expected.push('--expected-model-version-guid', args.model_version_guid)
      assert.deepEqual(argv.slice(-expected.length), expected)
      return { stdout: '{"status":"first-deploy-awaiting-original","stage":"leaf.deploy","nextAction":"first-deploy"}' }
    }
  })
  const auto = await call(handle, { ...args, action: 'first-deploy', model_version_guid: undefined })
  assert.equal(auto.stage, 'leaf.deploy')
  assert.equal(calls, 1)
  const result = await call(handle, { ...args, action: 'first-deploy' })
  assert.equal(calls, 2)
  assert.equal(result.stage, 'leaf.deploy')
  assert.equal(result.nextAction, 'first-deploy')
})

test('同实例换版可由正式宿主从原票取版本，显式版本仍原样送入', async () => {
  const calls = []
  const handle = createOperationHandler('/private/data', { resolveWorkspace: async () => '/work/approved',
    run: async (_program, argv) => { calls.push(argv); return {stdout:'{"status":"blocked","reason":"formal_backend_release_registration_required"}'} } })
  const update = { ...args, action: 'update-version' }
  const missing = await call(handle, { ...update, model_version_guid: undefined })
  assert.equal(missing.reason, 'formal_backend_release_registration_required')
  assert.deepEqual(calls[0].slice(-3), ['--expected-operation-id', args.operation_id, '--version-from-formal-receipts'])
  await call(handle, update)
  assert.deepEqual(calls[1].slice(-2), ['--expected-model-version-guid', args.model_version_guid])
})
