import { setTimeout as delay } from 'node:timers/promises'
import { addMarker, runningTimer, timerIdPattern } from './experiment_timer.mjs'

export const workflowApiVersion = 1
export const workflowVersion = '1.7.1'
export const workflowNumber = 'NAGI-003'
export const workflowName = 'WOS 前端组态'

const tool = 'nagi_workflow_wos_frontend_editor_run'
const inspectTool = 'wos_frontend_editor_inspect'
const stageTool = 'wos_frontend_editor_stage'
const keyNames = ['slot_id', 'page_id', 'task_path', 'session', 'owner', 'context_id', 'lease_id', 'generation', 'assembly_target']
const phaseFor = {
  'snapshot-blank': 'blank', apply: 'applied', 'observe-apply': 'apply-progress', 'resume-apply': 'applied',
  'structure-baseline': 'structure-baseline', 'revise-structure': 'applied',
  'revision-baseline': 'revision-baseline', 'revise-text': 'applied', 'revise-behavior': 'applied',
  save: 'saved', 'observe-save': 'saved', reopen: 'reopened', 'cold-read': 'cold', preview: 'previewed'
}
const actions = ['patch-structure', 'structure-baseline', 'revise-structure', 'assemble-and-save', 'revise-and-save', 'inspect', 'snapshot-blank', 'apply', 'observe-apply', 'resume-apply', 'revision-baseline', 'revise-text', 'revise-behavior', 'persist',
  'observe-save', 'verify-saved', 'preview']
const guarded = new Set(['patch-structure', 'revise-structure', 'assemble-and-save', 'revise-and-save', 'apply', 'resume-apply', 'revise-text', 'revise-behavior', 'persist', 'verify-saved', 'preview'])
const changes = { 'patch-structure': 'structure', 'revise-structure': 'structure', 'assemble-and-save': 'assembly', apply: 'assembly', 'revise-text': 'button-text',
  'revise-and-save': 'behavior', 'revise-behavior': 'behavior' }
const saveFlows = ['patch-structure', 'assemble-and-save', 'revise-and-save', 'persist', 'verify-saved']
const id = { type: 'string', minLength: 1, maxLength: 512 }
const nativeId = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$' }
const sha = { type: 'string', pattern: '^[a-f0-9]{64}$' }
const guid = { type: 'string', format: 'uuid', pattern: '^[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$' }
const boolean = { type: 'boolean' }
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false })
const assetKeys = ['layout_sha256', 'static_sha256', 'variables_sha256', 'behavior_sha256', 'bindings_sha256']
const caption = { type: 'string', minLength: 1, maxLength: 120 }

export const operationTools = [{
  name: tool,
  description: '读取 WOS 测试画面的组件、属性和事件。inspect 可用 query.layout_geometry 读取序列化布局几何。output=verification 只返回画面身份、版本、计数、按钮状态及指定核验项。空白页可用 assemble-and-save 先保存静态画面并冷读，再接线事件、保存并冷读。同一命令可从已核实的静态冷读继续。已有画面可用 patch-structure 按两版材料精确增删、移动或修改一处样式并立即保存冷读。已有画面可用 revise-and-save 校验基线、只改已登记文件的事件或表格配置、保存并重开核对。两个流程均可打开预览。分批装配可用 continue_batches 续办已确认的原票。装配中断用 observe-apply 查原票。保存结果未知用 observe-save 查原票，再用 verify-saved 续接。',
  inputSchema: object({
    ...Object.fromEntries(keyNames.map(key => [key, id])),
    generation: { type: 'integer', minimum: 1 },
    action: { type: 'string', enum: actions },
    query: object({
      toolkit_id: nativeId,
      component_guid: nativeId,
      event: object({ component_guid: nativeId, link_guid: nativeId, include_source: boolean }, ['link_guid']),
      layout_geometry: boolean,
      limit: { type: 'integer', minimum: 1, maximum: 120 }
    }, []),
    output: { type: 'string', enum: ['verification'] },
    expected: object({ page_guid: guid, document: sha, version: sha }),
    change: { oneOf: [
      ...['assembly','structure'].map(kind => object({ kind: { const: kind }, ...Object.fromEntries(assetKeys.map(key => [key, sha])),
        bound_static_sha256: sha }, ['kind', ...assetKeys])),
      object({ kind: { const: 'button-text' }, component_guid: nativeId, before: caption, after: caption }),
      object({ kind: { const: 'behavior' }, files: { type: 'array', minItems: 1, maxItems: 8, items: object({
        file: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]{0,127}$' }, before_sha256: sha, source_sha256: sha
      }) } })
    ] },
    preview: boolean,
    continue_batches: boolean,
    timer_id: { type: 'string', pattern: timerIdPattern.source }
  }, [...keyNames, 'action'])
}]

const response = (data, isError = false) => ({ ...(isError ? { isError: true } : {}), content: [{ type: 'text', text: JSON.stringify(data) }] })
const matches = (schema, value) => typeof value === 'string' && new RegExp(schema.pattern).test(value)
const code = result => typeof result?.code === 'string' && /^[a-z][a-z0-9_-]{0,127}$/.test(result.code) ? result.code : null

export function operationHandler(directory, forward) {
  async function execute({ name, arguments: args }, signal) {
    if (name !== tool) return
    const { action, expected, change, query, output, preview, continue_batches } = args ?? {}
    const validExpected = expected && matches(sha, expected.document) && matches(sha, expected.version) &&
      matches(guid, expected.page_guid)
    if (!actions.includes(action) || (guarded.has(action) !== Boolean(expected)) || (expected && !validExpected) ||
      (change?.kind !== (Object.hasOwn(changes, action) ? changes[action] : undefined)) ||
      (change !== undefined && !Object.hasOwn(changes, action)) ||
      (preview !== undefined && (typeof preview !== 'boolean' || !saveFlows.includes(action))) ||
      (continue_batches !== undefined && (action !== 'assemble-and-save' || typeof continue_batches !== 'boolean')) ||
      (query !== undefined && action !== 'inspect') ||
      (output !== undefined && (action !== 'inspect' || output !== 'verification'))) {
      return response({ status: 'rejected', code: 'wos_frontend_editor_arguments_invalid' }, true)
    }
    const target = Object.fromEntries(keyNames.map(key => [key, args[key]]))
    const receipts = []
    let saveExpected = expected
    let errorCode
    let reopenConflict
    let eventFailure
    let calls = 0
    const started = performance.now()
    const timing = () => ({ nagi_requests: calls, duration_ms: Math.round((performance.now() - started) * 10) / 10 })
    async function call(name, options) {
      try {
        signal?.throwIfAborted()
        calls++
        const result = await forward({ name, arguments: { ...target, ...options } }, signal)
        const data = JSON.parse(result.content?.[0]?.text)
        errorCode = code(data)
        eventFailure = errorCode?.startsWith('page_assembly_event_') ? data.details : undefined
        reopenConflict = errorCode === 'wos_frontend_editor_version_changed' && options.mode === 'reopen' ? data.details : undefined
        return result.isError ? null : data
      } catch {
        errorCode = 'wos_frontend_editor_transport_unconfirmed'
        eventFailure = undefined
        return null
      }
    }
    async function inspect(options = {}) {
      return call(inspectTool, options)
    }
    function sameObject(value) {
      return value && value.page_guid === expected?.page_guid
    }
    async function stage(mode, scope = {}) {
      const data = await call(stageTool, { mode, ...scope })
      const phase = phaseFor[mode]
      const partial = ['apply', 'resume-apply'].includes(mode) && data?.phase === 'apply-progress' &&
        data.resumable === true && matches(sha, data.prefix_sha256)
      if (data?.status !== 'passed' || (data.phase !== phase && !partial && !(mode === 'cold-read' && ['previewed','static-cold'].includes(data.phase))) ||
          data.resource !== target.assembly_target || (expected && !sameObject(data))) return false
      if (['save', 'observe-save'].includes(mode) &&
          (data.native_receipt?.correlated !== true || data.native_receipt.model_id !== data.platform_id ||
            data.native_receipt.ret !== 0 || data.native_receipt.http_status !== 200)) return false
      if (mode === 'reopen' && typeof data.frame_id !== 'string') return false
      if (mode === 'observe-apply' && (typeof data.resumable !== 'boolean' || !matches(sha, data.prefix_sha256))) return false
      if (mode === 'cold-read' && !data.native_cold) return false
      if (data.phase === 'static-cold' && (data.assembly_part !== 'static' || data.native_cold.connections !== 0)) return false
      if (mode === 'preview' && (!matches(guid, data.preview_page_id) || data.opener_page_id !== target.page_id)) return false
      const fields = [
        'page_guid', 'platform_id', 'page_model_guid', 'frame_id', 'evidence', 'assembly_part', 'static_evidence', 'native_receipt', 'receipt_only',
        'baseline_sha256', 'content_sha256', 'before_sha256', 'invariant_sha256', 'native_cold', 'revision_verified', 'structure_verified', 'target_sha256', 'target_guid', 'change_kind',
        'preview_page_id', 'opener_page_id', 'resumable', 'resume_from', 'prefix_sha256', 'stages', 'events', 'configurations', 'event_modal_facts'
      ]
      receipts.push({ mode, phase: data.phase, ...Object.fromEntries(fields.filter(key => Object.hasOwn(data, key)).map(key => [key, data[key]])) })
      return true
    }
    function stopped(mode) {
      const next = ['save', 'observe-save'].includes(mode) ? 'observe-save' : mode === 'apply' || mode === 'resume-apply' ? 'observe-apply' :
        mode === 'cold-read' ? 'verify-saved' : null
      return response({ status: 'unconfirmed', stopped_at: mode, code: errorCode ?? 'wos_frontend_editor_receipt_unconfirmed',
        receipts, ...(next && { next }), ...(eventFailure && { event_failure: eventFailure }),
        ...(reopenConflict && { reopen_conflict: reopenConflict }),
        ...(saveExpected !== expected && { save_expected: saveExpected }), ...timing() }, true)
    }
    function passed({ awaitingBatch = false } = {}) {
      // 原理：分段装配保留原票，完成前绝不进入保存。下一段先观察并刷新当前编辑器版本。
      if (awaitingBatch || action !== 'observe-apply' && receipts.at(-1)?.phase === 'apply-progress')
        return response({ status: 'apply-progress', action, next: 'observe-apply', receipts, ...timing() })
      return response({ status: 'verified', action, receipts, ...timing() })
    }
    if (action === 'inspect') {
      // [伪代码-1] 通过原生只读入口保留身份、版本和本次指定的核验字段。
      // 原理：省去未指定的组件清单和工具箱概览，指定组件与事件仍沿用原只读回执。
      const verification = output === 'verification'
      const request = verification ? { query: { ...query,
        limit: query?.layout_geometry && !query.component_guid ? query.limit ?? 12 : 1 } } : query ? { query } : {}
      const result = await inspect(request)
      if (result?.status !== 'ready') return stopped('inspect')
      if (!verification) return response({ ...result, ...timing() })
      const { status, frame_id, object, document, version, canvas, component_count, controls } = result
      const selected = result.component
      const component = selected && {
        guid: selected.guid, name: selected.name, type: selected.type, parent_guid: selected.parent_guid,
        registered: selected.registered, properties: selected.properties, detail_config: selected.detail_config,
        event_count: selected.event_count
      }
      return response({
        status, frame_id, object, document, version, canvas, component_count, controls,
        ...(query?.component_guid && { component, component_state: result.component_state }),
        ...(query?.toolkit_id && { toolkit: result.toolkit }),
        ...(query?.event && { event: result.event }),
        ...(query?.layout_geometry && { layout_geometry: result.layout_geometry }),
        ...timing()
      })
    }
    if (!saveFlows.includes(action)) {
      return await stage(action, { ...(expected && { expected }), ...(change && { change }) }) ? passed() : stopped(action)
    }
    async function assemblePart(baseline) {
      if (!await stage('apply', { expected: baseline, change, static_first: true })) {
        if (errorCode !== 'page_assembly_components_registration_pending') return stopped('apply')
        // 原票观察可以确认已完成的组件注册。
        if (!await stage('observe-apply')) return stopped('observe-apply')
        if (!receipts.at(-1).resumable) {
          errorCode = 'page_assembly_prefix_not_resumable'
          return stopped('observe-apply')
        }
        const progress = await inspect({ query: { limit: 1 } })
        if (progress?.status !== 'ready' || !sameObject(progress.object) ||
            progress.document !== baseline.document || !matches(sha, progress.version)) return stopped('inspect')
        if (!await stage('resume-apply', { expected: { ...baseline, version: progress.version } })) return stopped('resume-apply')
      }
      // [伪代码-1] 只续办每轮已核实且继续前进的原装配票。
      // 原理：每批重新观察原票和编辑器版本，限制单次调用的工作量；保存仍由宿主作最终校验。
      const observedPrefixes = new Set()
      const maxResumeBatches = 4
      for (let batch = 0; continue_batches && batch < maxResumeBatches && receipts.at(-1)?.phase === 'apply-progress'; batch++) {
        if (!await stage('observe-apply')) return stopped('observe-apply')
        const observed = receipts.at(-1)
        if (!observed.resumable || observedPrefixes.has(observed.prefix_sha256)) break
        observedPrefixes.add(observed.prefix_sha256)
        const progress = await inspect({ query: { limit: 1 } })
        if (progress?.status !== 'ready' || !sameObject(progress.object) ||
            progress.document !== baseline.document || !matches(sha, progress.version)) return stopped('inspect')
        if (!await stage('resume-apply', { expected: { ...baseline, version: progress.version } })) return stopped('resume-apply')
      }
      if (receipts.at(-1)?.phase === 'apply-progress') return passed({ awaitingBatch: true })
    }
    if (action === 'revise-and-save') {
      if (!await stage('revision-baseline')) return stopped('revision-baseline')
      if (!await stage('revise-behavior', { expected, change })) return stopped('revise-behavior')
    }
    if (action === 'patch-structure') {
      if (!await stage('structure-baseline')) return stopped('structure-baseline')
      if (!await stage('revise-structure', { expected, change })) return stopped('revise-structure')
    }
    async function saveAndRead(baseline) {
      if (['patch-structure','assemble-and-save','revise-and-save'].includes(action)) {
        const applied = receipts.at(-1)
        const read = await inspect({ query: { limit: 1 } })
        if (!matches(sha, applied.content_sha256) || read?.status !== 'ready' || !sameObject(read.object) ||
            read.document !== baseline.document || !matches(sha, read.version) || read.version === baseline.version) {
          return stopped('inspect')
        }
        // 保存派发前复核装配指纹与当前文档版本。
        saveExpected = { ...baseline, version: read.version }
      }
      if (action !== 'verify-saved' && !await stage('save', { expected: saveExpected })) return stopped('save')
      if (!await stage('reopen', { expected: saveExpected })) {
        // 已重开但冷读未完成时，只补原冷读，原保存票不重发。
        if (action === 'verify-saved' && await stage('cold-read')) return
        return stopped('reopen')
      }
      // 事件可能在新帧出现后才完成注册，只重试冷读。
      let cold = await stage('cold-read')
      for (const waitMs of [250, 750]) {
        if (cold || errorCode !== 'page_assembly_event_unverified' || signal?.aborted) break
        await delay(waitMs, undefined, { signal })
        cold = await stage('cold-read')
      }
      if (!cold) return stopped('cold-read')
    }
    let baseline = expected
    for (let part = 0; part < 2; part++) {
      if (action === 'assemble-and-save') {
        const interrupted = await assemblePart(baseline)
        if (interrupted) return interrupted
      }
      const interrupted = await saveAndRead(baseline)
      if (interrupted) return interrupted
      if (receipts.at(-1).phase !== 'static-cold') break
      if (action !== 'assemble-and-save')
        return response({ status: 'static-cold', action, next: 'assemble-and-save', receipts, ...timing() })
      if (part !== 0) return stopped('cold-read')
      const read = await inspect({ query: { limit: 1 } })
      if (read?.status !== 'ready' || !sameObject(read.object) || !matches(sha, read.version) ||
          !matches(sha, read.document) || read.document === baseline.document ||
          read.frame_id !== receipts.findLast(item => item.mode === 'reopen')?.frame_id) return stopped('inspect')
      baseline = { page_guid: expected.page_guid, document: read.document, version: read.version }
    }
    if (action === 'patch-structure') {
      const proof = receipts.at(-1).structure_verified
      const before = receipts.find(item => item.mode === 'structure-baseline')
      const after = receipts.find(item => item.mode === 'revise-structure')
      if (!proof || !matches(sha, before.invariant_sha256) || proof.invariant_sha256 !== before.invariant_sha256 ||
          proof.before_sha256 !== before.before_sha256 || proof.after_sha256 !== after.content_sha256 ||
          !matches(sha, proof.before_target_sha256) || !matches(sha, proof.after_target_sha256) ||
          proof.before_target_sha256 === proof.after_target_sha256 ||
          proof.cold_frame_id !== receipts.find(item => item.mode === 'reopen')?.frame_id) return stopped('cold-read')
    }
    if (action === 'revise-and-save') {
      const proof = receipts.at(-1).revision_verified
      const baseline = receipts.find(item => item.mode === 'revision-baseline')
      const changed = receipts.find(item => item.mode === 'revise-behavior')
      if (!Array.isArray(proof?.changes) || proof.changes.length !== change.files.length ||
          !change.files.every((entry, i) => ['file', 'before_sha256', 'source_sha256'].every(key => entry[key] === proof.changes[i]?.[key])) ||
          !matches(sha, baseline.before_sha256) || !matches(sha, baseline.invariant_sha256) ||
          proof.before_sha256 !== baseline.before_sha256 || proof.invariant_sha256 !== baseline.invariant_sha256 ||
          proof.after_sha256 !== changed.content_sha256 || proof.frame_id !== receipts.find(item => item.mode === 'reopen').frame_id) {
        return stopped('cold-read')
      }
    }
    if (preview) {
      const read = await inspect({ query: { limit: 1 } })
      if (read?.status !== 'ready' || !sameObject(read.object) || !matches(sha, read.document) || !matches(sha, read.version) ||
          read.frame_id !== (receipts.findLast(item => item.mode === 'reopen') ?? receipts.at(-1))?.frame_id) return stopped('inspect')
      const previewExpected = { page_guid: read.object.page_guid, document: read.document, version: read.version }
      if (!await stage('preview', { expected: previewExpected })) return stopped('preview')
    }
    return passed()
  }

  return async (params, signal) => {
    if (params.name !== tool) return
    const timerId = params.arguments?.timer_id
    if (timerId === undefined) return execute(params, signal)
    // 原理：使用明确的实验编号归集调用，其他会话或其他页面不自动进入同一计时。
    let folder
    try {
      if (typeof timerId !== 'string' || !timerIdPattern.test(timerId)) throw new Error('invalid timer')
      folder = await runningTimer(directory, timerId)
    } catch {
      return response({ status: 'rejected', code: 'frontend_timer_not_running' }, true)
    }
    const output = await execute(params, signal)
    const data = JSON.parse(output.content[0].text)
    try {
      if (typeof data.duration_ms === 'number') {
        await addMarker(folder, {
          label: 'NAGI-003 ' + params.arguments.action,
          duration_ms: data.duration_ms,
          nagi_requests: data.nagi_requests,
          status: data.status
        })
      }
      return response({ ...data, timer_id: timerId }, output.isError === true)
    } catch {
      return response({ ...data, timer_id: timerId, timer_error: 'timer_store_unavailable' }, output.isError === true)
    }
  }
}
