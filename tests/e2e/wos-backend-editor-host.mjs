import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

class NativeWorkorderRefusal extends Error {
  constructor(code) { super(code); this.code = code }
}

// Each CLI process handles one real Nagi callback or one fixture host transition.
export async function runFixtureHost(argv) {
  const [rootFlag, root, command, ...args] = argv
  assert.equal(rootFlag, '--repo-root')
  const action = args[0]?.startsWith('--') ? undefined : args.shift()
  const editorDispatch = args.includes('--editor-dispatch')
  if (editorDispatch) args.splice(args.indexOf('--editor-dispatch'), 1)
  const setupRead = args.includes('--editor-setup')
  if (setupRead) args.splice(args.indexOf('--editor-setup'), 1)
  const flags = Object.fromEntries(Array.from({ length: args.length / 2 }, (_, index) => [args[index * 2], args[index * 2 + 1]]))
  const load = name => readFile(join(root, name + '.json'), 'utf8').then(JSON.parse)
  const put = (name, value) => writeFile(join(root, name + '.json'), JSON.stringify(value), { mode: 0o600 })
  const path = (name, key) => name + '-' + key
  const emit = value => console.log(JSON.stringify(value))
  const fixture = await load('host')
  const { binding, runtime, editorTarget, endpoint, token, origin, calculation, base, candidate, candidateText, saveIds } = fixture
  if (fixture.variant === 'workorders') {
    assert.equal(new URL(origin).hostname, '127.0.0.1')
    assert.equal(new URL(endpoint).hostname, '127.0.0.1')
    assert.equal(binding.task_path, 'wos4-artifacts/tasks/backend-workorders-fixture')
    assert.ok(base.utf8_bytes > 0 && candidate.utf8_bytes > base.utf8_bytes)
  }
  const page = { slot_id: binding.slot_id, page_id: binding.page_id }
  const business = fixture.variant === 'business'
  const readAuthority = { engine: 'monaco', object_id: fixture.method ?? 'onCreate', operation: business ? 'read-business-method' : 'read-undo-no-save',
    ...(business ? { worker_version: '0' } : {}),
    calculation_guid: calculation, baseline_sha256: null, baseline_bytes: null }
  const requireBinding = (names, prefixed = []) => {
    for (const name of names) assert.equal(flags['--' + (prefixed.includes(name) ? 'nagi-' : '') + name.replaceAll('_', '-')], String(binding[name]), name)
  }
  const requireRuntime = () => {
    for (const name of ['pid', 'instance_id', 'storage_id']) {
      assert.equal(flags['--' + name.replaceAll('_', '-')], String(runtime[name]), name)
    }
  }
  if (command === 'lock' && action === 'Status') {
    const { owner, session, task_path, context_id, lease_id, generation } = binding
    return emit({ status: 'ok', adapter: 'macos-v1', pendingTransaction: false,
      sessions: { [session]: { account: 'fixture', execution_context: { kind: 'main', state: 'active', owner, context_id, lease_id, generation } } },
      account_locks: { fixture: { state: 'locked', session, owner: 'fixture-dev', task: task_path } } })
  }
  const leaseKeys = ['task_path', 'session', 'owner', 'context_id', 'lease_id', 'generation']
  requireBinding(leaseKeys)
  if (command === 'browser') {
    assert.equal(action, 'check-nagi-lease')
    requireBinding(['slot_id', 'page_id'])
    requireRuntime()
    const scope = flags['--wos-scope'], intent = flags['--wos-intent'], target = flags['--editor-target']
    let extra = {}
    if (scope) {
      assert.equal(target, editorTarget, 'editor target is held by the fixture lease')
      assert.ok(business ? scope === 'business-editor' : scope === 'editor-probe' || scope === 'editor-save')
      if (setupRead) {
        assert.ok(business && scope === 'business-editor' && intent === 'Inspect' && !flags['--editor-operation-id'])
        extra = { editor: { ...readAuthority, object_id: 'onCreate' } }
      } else if (business && flags['--editor-operation-id'] === fixture.defineOperationId) {
        const defined = await load('define-transaction').catch(error => { if (error.code !== 'ENOENT') throw error })
        assert.equal(intent, 'Operate')
        if (editorDispatch) {
          assert.ok(!defined)
          await put('define-transaction', { claimed: true })
        }
        extra = { editor: { engine: 'monaco', operation: 'define-business-method', object_id: fixture.method,
          calculation_guid: calculation, name: fixture.calculationName, worker_version: '0', operation_id: fixture.defineOperationId,
          parameter: 'stringMap<var> request', return_type: 'string', claimed: Boolean(defined || editorDispatch) } }
      } else if (scope === 'editor-probe' || business && !flags['--editor-operation-id']) {
        assert.equal(intent, 'Inspect')
        extra = { editor: readAuthority }
      } else {
        const operation_id = flags['--editor-operation-id']
        const direction = Object.keys(saveIds).find(key => saveIds[key] === operation_id)
        assert.ok(direction)
        const transaction = await load('save-transaction')
        assert.equal(transaction.direction, direction)
        if (intent === 'Operate') assert.equal(transaction.journal_stage, 'armed')
        else assert.equal(intent, 'Inspect')
        const [before, after] = direction === 'forward' ? [base, candidate] : [candidate, base]
        extra = { editor: { ...readAuthority, fixture: business ? 'nonproduction-business-method' : 'INagiEditorProbe',
          operation: business ? 'business-method-save' : 'comment-save-verify', operation_id,
          baseline_sha256: before.sha256, baseline_bytes: before.utf8_bytes, candidate_sha256: after.sha256,
          candidate_bytes: after.utf8_bytes, save_selector: '.wos-editor-save', receipt: {
            url: origin + '/api/v1/backend/save', method: 'POST', request_fields: { guid: calculation }, response_fields: { ret: 0 }
          } } }
      }
      Object.assign(extra, { editor_target: target, editor_object_id: extra.editor.object_id })
    }
    return emit({ status: 'pass', operator: 'codex', session: binding.session, scope, intent, ...extra })
  }
  if (command === 'backend-compile') {
    requireBinding(['slot_id', 'page_id'])
    const operation = flags['--operation-id']
    if (business) assert.equal(flags['--business-target'], editorTarget)
    assert.ok(fixture.compileIds.includes(operation))
    const key = path('compile', operation)
    const current = await load(key).catch(error => { if (error.code !== 'ENOENT') throw error })
    if (action === 'observe') return emit({ status: current?.receipt ? 'observed' : current ? 'outcome_unknown' : 'unclaimed',
      operation_id: operation, result: current?.receipt, browser_checked: false })
    requireRuntime()
    if (action === 'complete') {
      const receipt = JSON.parse(flags['--receipt-json'])
      assert.equal(current.frame, receipt.frame_id)
      assert.equal(current.fingerprint, receipt.before_fingerprint)
      assert.equal(receipt.source_sha256, candidate.sha256)
      assert.equal(receipt.dispatched, true)
      assert.equal(receipt.runtime_executed, false)
      assert.ok(!current.receipt)
      await put(key, { ...current, receipt })
      return emit({ status: 'pass', receipt_recorded: true })
    }
    assert.ok(!current, 'compile ticket already consumed')
    assert.ok(action === 'authorize' || action === 'consume')
    if (action === 'consume') await put(key, { frame: flags['--frame-id'], fingerprint: flags['--baseline'] })
    const compile_status_js = `(() => { const root = document.querySelector('#compiler-status');
      return {rootCount:root ? 1 : 0, status:root?.dataset.state ?? 'empty', fingerprint:root?.dataset.fingerprint ?? ''}; })()`
    const transaction = business ? await load('save-transaction') : undefined
    return emit({ status: 'pass', claimed: action === 'consume', authority: {
      engine: 'monaco', object_id: readAuthority.object_id, calculation_guid: calculation, version: '0',
      baseline_sha256: candidate.sha256, baseline_bytes: candidate.utf8_bytes, compile_status_js,
      ...(business ? { contract: 'business-method', resource: editorTarget, cold_frame_id: transaction.forward.reopened_frame_id,
        sdk_model_id: fixture.modelId } : { receipt: { url: origin + '/api/v1/backend/compile', method: 'POST',
          request_fields: { guid: calculation }, response_fields: { ret: 0 }, timeout_ms: 800 } })
    } })
  }

  requireBinding(['slot_id', 'page_id'], ['slot_id', 'page_id'])
  assert.equal(flags['--editor-target'], editorTarget)
  const previous = await load('save-transaction').catch(error => { if (error.code !== 'ENOENT') throw error })
  if (command === 'fixture-observe') return emit({ ...previous, editor_target: editorTarget, status: 'observed',
    close_permitted_by_dispatch: previous?.journal_stage === 'awaiting_close' })
  assert.equal(command, business ? 'backend-business' : 'navigate-desktop')
  if (business) assert.equal(flags['--operation-id'], saveIds.forward)
  else { assert.equal(flags['--browser-provider'], 'nagi'); assert.equal(flags['--target'], 'editor-probe') }
  const mode = business ? action : flags['--editor-mode']
  assert.ok(mode === 'persist' || mode === 'restore')
  const direction = mode === 'persist' ? 'forward' : 'restore'
  const [before, after] = direction === 'forward' ? [base, candidate] : [candidate, base]
  const operation_id = saveIds[direction]
  const transaction = { ...previous, direction, journal_stage: previous?.[direction]?.stage ?? 'ready',
    ...(business ? { operation_id, calculation_guid: calculation, method: fixture.method, worker_version: '0',
      baseline_sha256: before.sha256, candidate_sha256: after.sha256, candidate_bytes: after.utf8_bytes } : {}) }
  const record = async (stage, extra = {}) => {
    transaction.journal_stage = stage
    transaction[direction] = { ...transaction[direction], stage, ...extra }
    await put('save-transaction', transaction)
  }
  if (transaction.journal_stage === 'persisted') return emit({ ...transaction, editor_target: editorTarget, status: 'passed' })
  const client = new Client({ name: 'wos-backend-editor-fixture-host', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(endpoint), { requestInit: { headers: { Authorization: 'Bearer ' + token } } }))
  const call = async (name, args) => {
    const reply = await client.callTool({ name, arguments: args })
    const data = JSON.parse(reply.content[0].text)
    if (fixture.variant === 'workorders' && reply.isError && name === 'wos_worker_save' && args.action === 'apply-save' &&
        data.code === 'worker_candidate_unverified') throw new NativeWorkorderRefusal(data.code)
    assert.ok(!reply.isError, name + ': ' + JSON.stringify(data))
    return data
  }
  const expected = { calculation_guid: calculation, method: readAuthority.object_id, worker_version: '0',
    baseline_sha256: before.sha256, baseline_bytes: before.utf8_bytes, candidate_sha256: after.sha256, candidate_bytes: after.utf8_bytes }
  const workerSave = (action, extra) => call('wos_worker_save', { ...binding, editor_target: editorTarget, operation_id, action,
    ...(business ? { business: true, expected } : {}), ...extra })
  const frames = async () => (await call('list_frames', page)).frames
  const inspect = async frame_id => {
    if (!business) return call('wos_inspect_editor', { ...binding, editor_target: editorTarget, editor: { frame_id } })
    const state = await call('wos_backend_editor_state', { ...binding, editor_target: editorTarget, business:true,
      query: { frame_id, method: fixture.method } })
    assert.ok(state.source)
    return { ...state.source, frame_id: state.frame_id, document: state.document }
  }
  try {
    if (transaction.journal_stage === 'ready') {
      const current = await inspect()
      assert.equal(current.sha256, before.sha256)
      assert.equal(current.utf8_bytes, before.utf8_bytes)
      await record('armed', { frame_id: current.frame_id })
      const result = await workerSave('apply-save', { ...business ? { expected:{...expected, document:current.document, revision:current.revision} } : {},
        editor: { frame_id: current.frame_id, model_identity: current.model_identity },
        candidate_text: direction === 'forward' ? candidateText : '' })
      assert.ok(['save_dispatched', 'save_receipt_confirmed'].includes(result.status), JSON.stringify(result))
    }
    if (transaction.journal_stage === 'armed') {
      let result
      for (let attempt = 0; attempt < 40; attempt++) {
        result = await workerSave('observe')
        if (result.status === 'save_receipt_confirmed') break
        await delay(40)
      }
      assert.equal(result.status, 'save_receipt_confirmed')
      await record('awaiting_close')
      if (fixture.holdRestore && mode === 'restore') {
        emit({ status: 'blocked', reason: 'fixture_close_outcome_pending' })
        process.exitCode = 1
        return
      }
    }
    if (transaction.journal_stage === 'awaiting_close') {
      await call('click', { ...page, selector: '#close-worker' })
      assert.equal((await frames()).some(frame => frame.id === transaction[direction].frame_id), false)
      assert.equal((await workerSave('verify-closed')).status, 'closed')
      await record('closed')
    }
    if (transaction.journal_stage === 'closed') {
      await call('click', { ...page, selector: '#open-worker' })
      let reopened
      for (let attempt = 0; attempt < 60 && !reopened; attempt++) {
        try { reopened = await inspect() } catch { await delay(50) }
      }
      assert.notEqual(reopened.frame_id, transaction[direction].frame_id)
      const cold = await workerSave('verify-reopened', { editor: { frame_id: reopened.frame_id } })
      assert.equal(cold.status, 'persisted')
      assert.equal(cold.observed_sha256, after.sha256)
      assert.equal(cold.utf8_bytes, after.utf8_bytes)
      await record('persisted', { cold_sha256: cold.observed_sha256, cold_utf8_bytes: cold.utf8_bytes,
        reopened_frame_id: cold.reopened_frame_id })
    }
    return emit({ ...transaction, editor_target: editorTarget, status: 'passed' })
  } catch (error) {
    if (!(error instanceof NativeWorkorderRefusal)) throw error
    emit({ status: 'blocked', reason: error.code })
    process.exitCode = 1
  } finally { await client.close() }
}
