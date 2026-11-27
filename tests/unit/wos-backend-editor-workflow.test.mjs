import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { operationHandler } from '../../scripts/workflow-plugins/wos_backend_editor.mjs'

const digest = text => createHash('sha256').update(text).digest('hex')
const uuid = suffix => `00000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`
const lease = { slot_id: uuid(1), page_id: uuid(2), task_path: 'fixture/task', session: '02', owner: 'test',
  context_id: 'test', lease_id: 'test', generation: 1 }
const target = { ...lease, editor_target: 'backend-function:Fixture/Current' }
const worker = { calculation_guid: uuid(3), method: 'onCreate', worker_version: '0' }
const baseline = { ...worker, frame_id: 'original', document: digest('document'), version: digest('version') }
const candidate_text = '// 样例\n'
const expected = { ...worker, baseline_sha256: digest(''), baseline_bytes: 0,
  candidate_sha256: digest(candidate_text), candidate_bytes: Buffer.byteLength(candidate_text), revision: 8, document: baseline.document }
const summary = { calculation_guid: worker.calculation_guid, worker_version: worker.worker_version,
  frame_id: baseline.frame_id, document: baseline.document, version: baseline.version,
  status: 'verified', method: { name: worker.method, status: 'active' }, active_method: worker.method,
  source: { sha256: expected.baseline_sha256, utf8_bytes: 0, revision: 8, model_identity: 'model-original', read_only: false },
  controls: { save: 'ready', compile: 'ready' }, dirty: 'clean', baseline_matches: true }
const saved = { status: 'passed', forward: { stage: 'persisted', cold_sha256: expected.candidate_sha256,
  cold_utf8_bytes: expected.candidate_bytes } }

function harness(replies) {
  const calls = []
  const handle = operationHandler('', async request => {
    calls.push(request)
    const response = replies.shift()
    assert.ok(response, 'Unexpected forwarded call ' + request.name)
    if (response instanceof Error) throw response
    return { content: [{ type: 'text', text: JSON.stringify(response) }] }
  })
  const call = async (tool, args) => {
    const result = await handle({ name: 'nagi_workflow_wos_backend_editor_' + tool, arguments: args })
    return { data: JSON.parse(result.content[0].text), isError: result.isError }
  }
  return { calls, call }
}

test('one grouped read and explicit source version fence', async () => {
  const { calls, call } = harness([summary, { ...summary, text: '' }])
  assert.deepEqual((await call('inspect', target)).data, summary)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'wos_backend_editor_state')
  assert.equal((await call('inspect', { ...target, query: { include_source: true } })).isError, true)
  assert.equal(calls.length, 1)
  const query = { method: worker.method, include_source: true, expected_document: baseline.document, expected_version: baseline.version }
  assert.equal((await call('inspect', { ...target, query })).data.text, '')
  assert.deepEqual(calls[1].arguments.query, query)
})

test('wrong target, changed method, stale document and blocked save fail before the host write', async () => {
  for (const state of [ { ...summary, calculation_guid: uuid(5) }, { ...summary, active_method: 'onClose' },
    { ...summary, version: digest('stale') }, { ...summary, dirty: 'unknown' },
    { ...summary, controls: { save: 'blocked' } } ]) {
    const { calls, call } = harness([state])
    const reply = await call('run', { ...target, action: 'apply-save', baseline, candidate_text, operation_id: uuid(4) })
    assert.equal(reply.isError, true)
    assert.equal(reply.data.code, 'backend_workflow_save_precondition_failed')
    assert.equal(calls.length, 1)
  }
})

test('save timeout preserves the original ticket and never advances to another mutation', async () => {
  const { calls, call } = harness([summary, new Error('disconnected')])
  const operation_id = uuid(4)
  const reply = await call('run', { ...target, action: 'apply-save', baseline, candidate_text, operation_id })
  assert.equal(reply.data.status, 'save_outcome_unknown')
  assert.equal(reply.data.next_action, 'observe-save')
  assert.equal(reply.data.operation_id, operation_id)
  assert.deepEqual(reply.data.expected, expected)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].arguments.expected, expected)
  assert.deepEqual(calls[1].arguments.editor, { frame_id: 'original', model_identity: 'model-original' })
  assert.equal(JSON.stringify(reply.data).includes(candidate_text), false)
})

test('full host persistence verifies cold receipt and binds compile to the newly read exact method revision', async () => {
  const reopened = { ...summary, frame_id: 'reopened', document: digest('reopened-document'), source: { ...summary.source,
    sha256: expected.candidate_sha256, utf8_bytes: expected.candidate_bytes, revision: 1, model_identity: 'model-reopened' } }
  const compileReceipt = { status: 'compile_passed', frame_id: 'reopened', source_sha256: expected.candidate_sha256,
    dispatched: true, runtime_executed: false, compilation_status: 'success', network_receipt: 'receipt_confirmed',
    before_fingerprint: 'absent', fingerprint: '10:e12f0021' }
  const { calls, call } = harness([summary, saved, reopened, compileReceipt])
  const reply = await call('run', { ...target, action: 'persist', baseline, candidate_text, compile_operation_id: uuid(5) })
  assert.equal(reply.data.persistence.status, 'persisted')
  assert.equal(reply.data.compilation.status, 'compile_passed')
  assert.deepEqual(calls.map(call => call.name), ['wos_backend_editor_state', 'wos_backend_editor_persist',
    'wos_backend_editor_state', 'wos_backend_compile'])
  assert.deepEqual(calls[1].arguments.expected, expected)
  assert.deepEqual(calls[3].arguments.expected, { ...worker, frame_id: 'reopened', model_identity: 'model-reopened',
    revision: 1, sha256: expected.candidate_sha256, utf8_bytes: expected.candidate_bytes, document: reopened.document })
})

test('uncertain host outcome and reused frame stop the compilation path', async () => {
  const sameFrame = { ...summary, source: { ...summary.source,
    sha256: expected.candidate_sha256, utf8_bytes: expected.candidate_bytes } }
  for (const [replies, count, verification] of [
    [[summary, new Error('timeout')], 2, data => assert.equal(data.next_action, 'observe-persist')],
    [[summary, saved, sameFrame], 3, data => assert.equal(data.compilation.status, 'compile_precondition_unverified')]
  ]) {
    const { calls, call } = harness(replies)
    const reply = await call('run', { ...target, action: 'persist', baseline, candidate_text, compile_operation_id: uuid(5) })
    verification(reply.data)
    assert.equal(calls.length, count)
  }
})

test('resume reads the original host journal and requires an observed continuation boundary', async () => {
  const held = { status: 'observed', direction: 'forward', journal_stage: 'armed', close_permitted_by_dispatch: false }
  const ready = { ...held, journal_stage: 'closed' }
  const args = { ...target, action: 'continue-persist', expected, candidate_text }
  const { calls, call } = harness([held, ready, saved])
  assert.equal((await call('run', args)).data.journal_stage, 'armed')
  assert.equal(calls.length, 1)
  assert.equal((await call('run', args)).data.status, 'persisted')
  assert.deepEqual(calls.map(item => item.arguments.mode), ['observe', 'observe', 'persist'])
  assert.deepEqual(calls[2].arguments.expected, expected)
})

test('an old or unmatched compile panel is inconclusive and only the original ticket can be queried', async () => {
  const operation_id = uuid(5)
  const compilation = { status: 'compile_passed', frame_id: 'reopened', source_sha256: expected.candidate_sha256,
    dispatched: true, runtime_executed: false, compilation_status: 'success', network_receipt: 'timeout_unknown',
    before_fingerprint: '10:e12f0021', fingerprint: '10:e12f0021' }
  const { calls, call } = harness([compilation, { status: 'outcome_unknown', operation_id }])
  const source = { ...worker, frame_id: 'reopened', model_identity: 'model-reopened', revision: 1,
    sha256: expected.candidate_sha256, utf8_bytes: expected.candidate_bytes, document: digest('reopened-document') }
  const result = await call('run', { ...lease, action: 'compile', operation_id, expected: source })
  assert.equal(result.data.status, 'compile_outcome_unknown')
  assert.equal(result.data.next_action, 'observe-compile')
  assert.equal((await call('run', { ...lease, action: 'observe-compile', operation_id })).data.status, 'outcome_unknown')
  assert.deepEqual(calls[1].arguments, { ...lease, operation_id, action: 'observe' })
})

test('native debug uses one ticket and observes a transport failure without starting again', async () => {
  const operation_id = uuid(4)
  const unknown = { status: 'outcome_unknown', operation_id }
  const { calls, call } = harness([new Error('transport'), unknown])
  const args = { ...target, operation_id }
  const run = await call('run', { ...args, action: 'debug' })
  assert.equal(run.data.status, 'debug_outcome_unknown')
  assert.equal(run.data.next_action, 'observe-debug')
  assert.equal(run.data.operation_id, operation_id)
  assert.equal(calls.length, 1)
  const checked = await call('run', { ...args, action: 'observe-debug' })
  assert.equal(checked.data.status, 'outcome_unknown')
  assert.equal(calls.length, 2)
  assert.deepEqual(calls, [
    { name: 'wos_backend_debug', arguments: { ...args, action: 'run' } },
    { name: 'wos_backend_debug', arguments: { ...args, action: 'observe' } }
  ])
})

test('正式配置和种数分步共用原票，配置失败与种数未知分别保留', async () => {
  const operation_id = uuid(4)
  const args = { ...target, operation_id }
  const base = { frame_id: baseline.frame_id, source_sha256: expected.candidate_sha256, start_dispatched: false, restored: true }
  const pending = { ...base, status: 'configuration_not_ready', failures: [{ step: 'cold-read-config', code: 'observation_timeout' }] }
  const ready = { ...base, status: 'configuration_ready', failures: [] }
  const { calls, call } = harness([pending, ready, new Error('transport'), { status: 'outcome_unknown', operation_id }])
  const absent = await call('run', { ...args, action: 'debug-prepared' })
  assert.equal(absent.data.status, 'configuration_not_ready')
  assert.equal(absent.data.receipt.start_dispatched, false)
  assert.equal((await call('run', { ...args, action: 'prepare-debug' })).data.status, 'configuration_ready')
  const uncertain = await call('run', { ...args, action: 'debug-prepared' })
  assert.equal(uncertain.data.next_action, 'observe-debug')
  assert.equal((await call('run', { ...args, action: 'observe-debug' })).data.status, 'outcome_unknown')
  assert.deepEqual(calls.map(({ arguments: { action, operation_id } }) => [action, operation_id]),
    ['run-prepared', 'prepare', 'run-prepared', 'observe'].map(action => [action, operation_id]))
})

test('registered business restoration can persist the original empty source', async () => {
  const original = { ...summary, source: { ...summary.source, sha256: digest('debug'), utf8_bytes: 5 } }
  const receipt = { status: 'passed', forward: { stage: 'persisted', cold_sha256: digest(''), cold_utf8_bytes: 0 } }
  const { calls, call } = harness([original, receipt])
  const result = await call('run', { ...target, action: 'persist', business: true, baseline,
    candidate_sha256: digest(''), candidate_bytes: 0, save_operation_id: uuid(5) })
  assert.equal(result.data.status, 'persisted')
  assert.equal(calls[1].arguments.mode, 'persist')
  assert.equal(calls[1].arguments.expected.candidate_bytes, 0)
  assert.equal('candidate_text' in calls[1].arguments, false)
})
