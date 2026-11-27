import { createHash } from 'node:crypto'
import { z } from 'zod'

export const workflowApiVersion = 1
export const workflowVersion = '1.2.0'
export const workflowNumber = 'NAGI-004'
export const workflowName = 'WOS 后端代码编辑器'

const inspect = 'nagi_workflow_wos_backend_editor_inspect'
const run = 'nagi_workflow_wos_backend_editor_run'
const editorState = 'wos_backend_editor_state'
const save = 'wos_worker_save'
const persist = 'wos_backend_editor_persist'
const compile = 'wos_backend_compile'
const debug = 'wos_backend_debug'
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const identifier = z.string().min(1).max(512).regex(/^[^\u0000\r\n]+$/)
const method = z.string().trim().min(1).max(200).regex(/^[^\u0000-\u001f\u007f]+$/)
const workerVersion = z.string().min(1).max(64).regex(/^[a-zA-Z0-9_.-]+$/)
const frame = z.string().min(1).max(128)
const revision = z.number().int().positive()
const sourceBytes = z.number().int().nonnegative().max(524288)
const legacySaveBytes = z.number().int().nonnegative().max(8192)
// 恢复原始空 onCreate 时，零字节仍由宿主的独立恢复票校验。
const businessSaveBytes = sourceBytes
const modelIdentity = z.string().min(1).max(2200)
const lease = z.strictObject({
  slot_id: z.uuid(), page_id: z.uuid(), task_path: identifier, session: identifier,
  owner: identifier, context_id: identifier, lease_id: identifier, generation: z.number().int().positive()
})
const target = lease.extend({ editor_target: identifier })
const businessFlag = z.literal(true).optional()
const businessSave = { business: businessFlag, save_operation_id: z.uuid().optional(),
  candidate_sha256: hash.optional(), candidate_bytes: businessSaveBytes.optional() }
const businessCompile = { business: businessFlag, editor_target: identifier.optional() }
const inspectInput = target.extend({ business: businessFlag,
  query: z.strictObject({ frame_id: frame.optional(), method: method.optional(), include_source: z.boolean().optional(),
    expected_document: hash.optional(), expected_version: hash.optional() }).optional()
})
const worker = z.strictObject({ calculation_guid: z.uuid(), method, worker_version: workerVersion })
const saveExpectation = worker.extend({ baseline_sha256: hash, baseline_bytes: sourceBytes,
  candidate_sha256: hash, candidate_bytes: sourceBytes, revision: revision.optional(), document: hash.optional() })
const compileExpectation = worker.extend({ frame_id: frame, model_identity: modelIdentity, revision,
  sha256: hash, utf8_bytes: sourceBytes, document: hash })
const candidate = target.extend({
  baseline: worker.extend({ frame_id: frame, document: hash, version: hash }), candidate_text: z.string().max(524288).optional() })
const resume = target.extend({ expected: saveExpectation, candidate_text: z.string().max(524288).optional() })
const check = target.extend({ operation_id: identifier, expected: saveExpectation })
const compileInput = lease.extend({ operation_id: z.uuid(), expected: compileExpectation, ...businessCompile })
const runInput = z.discriminatedUnion('action', [
  candidate.extend({ action: z.literal('apply-save'), operation_id: identifier }),
  candidate.extend({ action: z.literal('persist'), compile_operation_id: z.uuid().optional(), ...businessSave }),
  candidate.extend({ action: z.literal('restore') }),
  resume.extend({ action: z.literal('continue-persist'), ...businessSave }),
  resume.extend({ action: z.literal('continue-restore') }),
  target.extend({ action: z.literal('observe-persist'), expected: saveExpectation, ...businessSave }),
  check.extend({ action: z.literal('observe-save') }),
  check.extend({ action: z.literal('verify-closed') }),
  check.extend({ action: z.literal('verify-reopened'), reopened_frame_id: frame }),
  check.extend({ action: z.literal('verify-reopened-and-compile'), reopened_frame_id: frame, compile_operation_id: z.uuid() }),
  compileInput.extend({ action: z.literal('compile') }),
  lease.extend({ action: z.literal('observe-compile'), operation_id: z.uuid(), ...businessCompile }),
  target.extend({ action: z.literal('debug'), operation_id: z.uuid() }),
  target.extend({ action: z.literal('prepare-debug'), operation_id: z.uuid() }),
  target.extend({ action: z.literal('debug-prepared'), operation_id: z.uuid() }),
  target.extend({ action: z.literal('observe-debug'), operation_id: z.uuid() })
])

export const operationTools = [{
  name: inspect, description: '一次读取已授权 WOS 后端计算的当前方法清单、活动方法、源码摘要、未保存状态和工具栏。选定已授权方法并带回 document、version 后，可按需读取完整源码。',
  inputSchema: z.toJSONSchema(inspectInput), annotations: { readOnlyHint: true }
}, {
  name: run, description: '以原 WOS 票据保存、冷开和编译同一对象。正式阶段5可先单独冷验原生调试配置，再用原票启动一次 onCreate。结果未知时查询原票。',
  inputSchema: { type: 'object', ...z.toJSONSchema(runInput) }, annotations: { readOnlyHint: false, destructiveHint: true }
}]

function output(data, isError = false) {
  return { content: [{ type: 'text', text: JSON.stringify(data) }], ...(isError ? { isError: true } : {}) }
}

function payload(reply) {
  try {
    const data = JSON.parse(reply?.content?.find(item => item.type === 'text')?.text)
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null
  } catch { return null }
}

function saveMatches(result, operationId, expected) {
  return result?.operation_id === operationId && result.calculation_guid === expected.calculation_guid &&
    result.method === expected.method && result.worker_version === expected.worker_version &&
    result.baseline_sha256 === expected.baseline_sha256 && result.candidate_sha256 === expected.candidate_sha256 &&
    result.utf8_bytes === expected.candidate_bytes
}

function persistenceResult(direction, expected, observation) {
  const leg = observation.data?.[direction]
  const confirmed = ['passed', 'observed'].includes(observation.data?.status) && leg?.stage === 'persisted' &&
    leg.cold_sha256 === expected.candidate_sha256 && leg.cold_utf8_bytes === expected.candidate_bytes
  return { status: confirmed ? 'persisted' : 'save_outcome_unknown', expected,
    receipt: leg, host_status: observation.data?.status, code: observation.code,
    ...(confirmed ? {} : { next_action: 'observe-persist' }) }
}

function compileResult(receipt, expected) {
  const bound = receipt?.frame_id === expected.frame_id && receipt?.source_sha256 === expected.sha256 &&
    receipt?.dispatched === true && receipt?.runtime_executed === false &&
    receipt?.network_receipt === 'receipt_confirmed' && typeof receipt?.fingerprint === 'string' &&
    /^[0-9]+:[a-f0-9]{8}$/.test(receipt.fingerprint) && receipt.fingerprint !== receipt?.before_fingerprint
  if (bound && receipt.status === 'compile_passed' && receipt.compilation_status === 'success') return 'compile_passed'
  if (bound && receipt.status === 'compile_error' && receipt.compilation_status === 'error') return 'compile_error'
  return 'compile_outcome_unknown'
}

export function operationHandler(_directory, forward) {
  return async ({ name, arguments: raw }, signal) => {
    if (name !== inspect && name !== run) return
    const parsed = (name === inspect ? inspectInput : runInput).safeParse(raw)
    if (!parsed.success) return output({ code: 'backend_workflow_invalid_arguments' }, true)
    const args = parsed.data
    const call = (name, params) => forward({ name, arguments: params }, signal)
    if (name === inspect) {
      if (args.query?.include_source && !(args.query.method && args.query.expected_document && args.query.expected_version)) {
        return output({ code: 'backend_workflow_source_version_required' }, true)
      }
      return call(editorState, args)
    }
    const binding = lease.parse(Object.fromEntries(Object.keys(lease.shape).map(key => [key, args[key]])))
    if (['debug', 'prepare-debug', 'debug-prepared', 'observe-debug'].includes(args.action)) {
      // 调试只转发一次。丢失答复时保留原票，后续只查询该票。
      const prepare = args.action === 'prepare-debug'
      const observe = args.action === 'observe-debug'
      const { operation_id, editor_target } = args
      const action = prepare ? 'prepare' : observe ? 'observe' : args.action === 'debug-prepared' ? 'run-prepared' : 'run'
      const result = await ticketed(debug, { ...binding, editor_target, operation_id, action })
      const observed = observe && result.data?.operation_id === operation_id &&
        ['unclaimed', 'observed', 'outcome_unknown'].includes(result.data.status)
      const configuration = !observe && result.data?.start_dispatched === false &&
        (result.data.status === 'configuration_not_ready' || prepare && result.data.status === 'configuration_ready')
      const recorded = !prepare && !observe && ['runtime_observed', 'runtime_inconclusive', 'restoration_unverified',
        'blocked_before_start'].includes(result.data?.status)
      const terminal = observed || configuration || recorded
      return output({ operation_id, status: terminal ? result.data.status : 'debug_outcome_unknown',
        ...(terminal ? { receipt: result.data } : { code: result.code, next_action: 'observe-debug' }) })
    }
    const business = args.business ? { business: true } : {}
    const isCompile = args.action === 'compile' || args.action === 'observe-compile'
    if ((isCompile && Boolean(args.business) !== Boolean(args.editor_target)) ||
        (!isCompile && Boolean(args.business) !== Boolean(args.save_operation_id))) {
      return output({ code: 'backend_workflow_business_scope_required' }, true)
    }
    const businessPersist = args.business ? { ...business, save_operation_id: args.save_operation_id } : {}
    const saveArgs = { ...binding, editor_target: args.editor_target, operation_id: args.operation_id }

    async function ticketed(tool, params) {
      try {
        const reply = await call(tool, params)
        const data = payload(reply)
        return reply?.isError ? { code: data?.code ?? 'backend_workflow_receipt_unknown' } : { data }
      } catch { return { code: 'backend_workflow_transport_unknown' } }
    }

    async function runCompile(operation_id, expected, action = 'compile') {
      const params = { ...binding, operation_id, action, ...(args.business ? { ...business, editor_target: args.editor_target } : {}),
        ...(action === 'compile' ? { expected } : {}) }
      const observed = await ticketed(compile, params)
      const receipt = action === 'observe' && observed.data?.operation_id === operation_id ? observed.data?.result :
        action === 'compile' ? observed.data : undefined
      if (action === 'observe') {
        return { status: observed.data?.operation_id === operation_id ? observed.data.status : 'compile_outcome_unknown',
          operation_id, receipt, code: observed.code }
      }
      const status = compileResult(receipt, expected)
      return { status, operation_id, receipt, code: observed.code,
        ...(status === 'compile_outcome_unknown' ? { next_action: 'observe-compile', host_status: observed.data?.status } : {}) }
    }

    if (args.action === 'compile' || args.action === 'observe-compile') {
      return output(await runCompile(args.operation_id, args.expected, args.action === 'compile' ? 'compile' : 'observe'))
    }

    async function runSave(action, expected, extra = {}) {
      const observed = await ticketed(save, { ...saveArgs, action, expected, ...extra })
      const receipt = saveMatches(observed.data, args.operation_id, expected) ? observed.data : undefined
      const status = receipt?.status ?? 'save_outcome_unknown'
      const next_action = ({
        save_receipt_confirmed: 'host-close-and-reopen', closed: 'host-reopen',
        persisted: 'compile', candidate_or_save_unverified: 'inspect-editor'
      })[status] ?? 'observe-save'
      return { status, operation_id: args.operation_id, expected, receipt, code: observed.code, next_action }
    }

    if (args.action === 'observe-persist' || args.action === 'continue-persist' || args.action === 'continue-restore') {
      const params = { ...binding, editor_target: args.editor_target, expected: args.expected, ...businessPersist }
      const reread = await ticketed(persist, { ...params, mode: 'observe' })
      const current = reread.data
      const observed = { status: current?.status ?? 'save_outcome_unknown', expected: args.expected,
        direction: current?.direction, journal_stage: current?.journal_stage, native_status: current?.native_status,
        close_permitted_by_dispatch: current?.close_permitted_by_dispatch,
        forward: current?.forward, restore: current?.restore, code: reread.code }
      if (args.action === 'observe-persist') return output(observed)
      const mode = args.action === 'continue-persist' ? 'persist' : 'restore'
      const direction = mode === 'persist' ? 'forward' : 'restore'
      const prior = persistenceResult(direction, args.expected, reread)
      if (prior.status === 'persisted') return output(prior)
      if (current?.status !== 'observed' || current.direction !== direction ||
          !(current.journal_stage === 'closed' || (['armed', 'awaiting_close'].includes(current.journal_stage) &&
            current.close_permitted_by_dispatch === true))) return output(observed)
      const candidate_text = args.candidate_text
      if ((!args.business && candidate_text === undefined) || (candidate_text !== undefined &&
          (Buffer.byteLength(candidate_text) !== args.expected.candidate_bytes ||
          createHash('sha256').update(candidate_text).digest('hex') !== args.expected.candidate_sha256))) {
        return output({ code: 'backend_workflow_candidate_changed' }, true)
      }
      return output(persistenceResult(direction, args.expected, await ticketed(persist, { ...params, mode,
        ...(candidate_text !== undefined ? { candidate_text } : {}) })))
    }

    if (['apply-save', 'persist', 'restore'].includes(args.action)) {
      const { baseline, candidate_text } = args
      if (!args.business && typeof candidate_text !== 'string') return output({ code: 'backend_workflow_invalid_arguments' }, true)
      const measured = await call(editorState, { ...binding, editor_target: args.editor_target, ...business,
        query: { frame_id: baseline.frame_id, method: baseline.method,
          expected_document: baseline.document, expected_version: baseline.version } })
      if (measured.isError) return measured
      const state = payload(measured)
      const source = state?.source
      const candidate_bytes = candidate_text === undefined ? args.candidate_bytes : Buffer.byteLength(candidate_text)
      const candidate_sha256 = candidate_text === undefined ? args.candidate_sha256 : createHash('sha256').update(candidate_text).digest('hex')
      const candidateLimit = args.business ? businessSaveBytes : legacySaveBytes
      const baselineLimit = args.business ? sourceBytes : legacySaveBytes
      if (state?.status !== 'verified' || state.calculation_guid !== baseline.calculation_guid ||
          state.worker_version !== baseline.worker_version || state.frame_id !== baseline.frame_id ||
          state.document !== baseline.document || state.version !== baseline.version ||
          state.active_method !== baseline.method || state.method?.name !== baseline.method || state.method?.status !== 'active' ||
          state.dirty !== 'clean' ||
          state.controls?.save !== 'ready' || source?.read_only !== false || state.baseline_matches === false ||
          !modelIdentity.safeParse(source?.model_identity).success || !revision.safeParse(source?.revision).success ||
          !hash.safeParse(source?.sha256).success || !baselineLimit.safeParse(source?.utf8_bytes).success ||
          !candidateLimit.safeParse(candidate_bytes).success || !hash.safeParse(candidate_sha256).success ||
          candidate_sha256 === source.sha256 || (args.candidate_sha256 && args.candidate_sha256 !== candidate_sha256) ||
          (args.candidate_bytes !== undefined && args.candidate_bytes !== candidate_bytes)) {
        return output({ code: 'backend_workflow_save_precondition_failed' }, true)
      }
      const expected = { calculation_guid: baseline.calculation_guid, method: baseline.method, worker_version: baseline.worker_version,
        baseline_sha256: source.sha256, baseline_bytes: source.utf8_bytes, candidate_sha256, candidate_bytes,
        revision: source.revision, document: baseline.document }
      const editor = { frame_id: baseline.frame_id, model_identity: source.model_identity }
      if (args.action === 'apply-save') return output(await runSave('apply-save', expected, { editor, candidate_text }))

      const observed = await ticketed(persist, { ...binding, editor_target: args.editor_target, mode: args.action,
        expected, ...(candidate_text !== undefined ? { candidate_text } : {}), ...businessPersist })
      const persistence = persistenceResult(args.action === 'persist' ? 'forward' : 'restore', expected, observed)
      if (persistence.status !== 'persisted') return output(persistence)
      if (!args.compile_operation_id) return output(persistence)

      const reopened = await ticketed(editorState, { ...binding, editor_target: args.editor_target, ...business,
        query: { method: baseline.method } })
      const cold = reopened.data
      if (cold?.status !== 'verified' || cold.calculation_guid !== expected.calculation_guid ||
          cold.worker_version !== expected.worker_version || cold.frame_id === baseline.frame_id ||
          cold.active_method !== expected.method || cold.dirty !== 'clean' || cold.controls?.compile !== 'ready' ||
          cold.source?.sha256 !== expected.candidate_sha256 || cold.source?.utf8_bytes !== expected.candidate_bytes) {
        return output({ persistence, compilation: { status: 'compile_precondition_unverified', code: reopened.code } })
      }
      const compileTarget = compileExpectation.safeParse({ calculation_guid: cold.calculation_guid, method: cold.active_method,
        worker_version: cold.worker_version, frame_id: cold.frame_id, model_identity: cold.source.model_identity,
        revision: cold.source.revision, sha256: cold.source.sha256, utf8_bytes: cold.source.utf8_bytes, document: cold.document })
      return output({ persistence, compilation: compileTarget.success
        ? await runCompile(args.compile_operation_id, compileTarget.data) : { status: 'compile_precondition_unverified' } })
    }

    if (args.action === 'observe-save' || args.action === 'verify-closed') {
      return output(await runSave(args.action === 'observe-save' ? 'observe' : 'verify-closed', args.expected))
    }
    if (args.action === 'verify-reopened-and-compile') {
      const closed = await runSave('verify-closed', args.expected)
      if (!['closed', 'persisted'].includes(closed.status)) return output(closed)
    }
    const persisted = await runSave('verify-reopened', args.expected, { editor: { frame_id: args.reopened_frame_id } })
    const receipt = persisted.receipt
    if (persisted.status !== 'persisted' || receipt?.reopened_frame_id !== args.reopened_frame_id ||
        receipt.reopened_frame_id === receipt.frame_id || receipt.observed_sha256 !== args.expected.candidate_sha256 ||
        !revision.safeParse(receipt.revision).success || !modelIdentity.safeParse(receipt.model_identity).success ||
        !hash.safeParse(receipt.reopened_document).success) {
      return output({ ...persisted, status: 'save_persistence_unverified', next_action: 'observe-save' })
    }
    if (args.action === 'verify-reopened') return output(persisted)
    const expected = { calculation_guid: args.expected.calculation_guid, method: args.expected.method,
      worker_version: args.expected.worker_version, frame_id: receipt.reopened_frame_id,
      model_identity: receipt.model_identity, revision: receipt.revision, sha256: receipt.observed_sha256,
      utf8_bytes: receipt.utf8_bytes, document: receipt.reopened_document }
    return output({ persistence: persisted, compilation: await runCompile(args.compile_operation_id, expected) })
  }
}
