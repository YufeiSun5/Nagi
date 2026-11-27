import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Page } from '../browser/page'
import { SlotError } from '../slots/write-gate'
import { editorIdentity, monacoDocument, monacoRegistrySource, sha256 } from './monaco'

export const editorDiscovery = editorIdentity.partial()
export const probeEditor = editorDiscovery.required({ frame_id: true }).extend({
  model_identity: z.string().min(1).max(2200)
})
export const baselineHash = z.string().regex(/^[a-f0-9]{64}$/)
const authorityBase = z.object({
  object_id: editorIdentity.shape.object_id,
  operation: z.literal('read-undo-no-save'),
  baseline_sha256: baselineHash
})
const nativeID = z.union([z.string().min(1).max(512), z.number().int().nonnegative()]).transform(String)
const activeMethod = '.model-function-list-item:is(.active,.is-active) .model-function-list-item-text'
export const editorAuthority = z.discriminatedUnion('engine', [
  authorityBase.extend({ engine: z.literal('monaco'), object_id: z.literal('onCreate'), calculation_guid: z.uuid(),
    baseline_sha256: baselineHash.nullable(), baseline_bytes: z.number().int().nonnegative().max(524_288).nullable(),
    worker_version: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_.-]+$/).optional()
  }).refine(value => (value.baseline_sha256 === null) === (value.baseline_bytes === null)),
  authorityBase.extend({
    engine: z.literal('ace'), group: nativeID, model: nativeID, page: nativeID,
    page_guid: nativeID, page_id: nativeID, component: nativeID, event: z.literal('数据改变'),
    script: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), baseline_bytes: z.number().int().positive().max(524_288)
  })
])
export const businessMethodName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,119}$/)
export const businessEditorAuthority = z.strictObject({
  engine: z.literal('monaco'), operation: z.literal('read-business-method'), object_id: businessMethodName,
  calculation_guid: z.uuid(), worker_version: z.literal('0'),
  baseline_sha256: baselineHash.nullable(), baseline_bytes: z.number().int().nonnegative().max(524_288).nullable()
}).refine(value => (value.baseline_sha256 === null) === (value.baseline_bytes === null))
export type EditorAuthority = z.infer<typeof editorAuthority> | z.infer<typeof businessEditorAuthority>

type Identity = z.infer<typeof editorDiscovery>
type Snapshot = {
  engine: 'monaco' | 'ace'; model_identity: string; model_uri?: string
  text: string; revision: number | string | null; read_only: boolean; redo_available: boolean; connection_id?: string
  undo_supported: boolean; time_origin?: number
}
type Probe = { baseline: Snapshot; point: Point } & ({ kind: 'undo'; marker: string } |
  { kind: 'worker-apply'; candidate: string; save_selector: string } | { kind: 'worker-save'; save_selector: string })
type FrameFailure = { code: string; matches?: number }
type FrameResult = FrameFailure | Snapshot | { status: 'restored'; marker_seen: boolean; redo_available: boolean } |
  { status: 'save_ready'; revision: number; control: Point }
type Point = { x: number; y: number }
type FrameFacts = Record<string, boolean | number>
type FrameObservation = { model: FrameResult; point?: Point; facts: FrameFacts; source?: string }

const failurePhases = new Map(Object.entries({
  editor_origin_mismatch: 'frame', editor_frame_owner_unverified: 'frame', editor_frame_css_hidden: 'frame',
  editor_frame_geometry_mismatch: 'frame',
  editor_frame_unverified: 'frame', editor_frame_context_unavailable: 'frame', editor_frame_query_failed: 'frame',
  editor_dialog_not_unique: 'dialog', editor_confirm_not_unique: 'dialog',
  editor_surface_not_unique: 'surface', editor_surface_obscured: 'surface', editor_frame_obscured: 'surface',
  editor_engine_mismatch: 'engine', editor_asset_not_unique: 'engine', editor_registry_unavailable: 'engine',
  editor_registration_pending: 'engine', editor_ace_unavailable: 'engine',
  editor_model_mismatch: 'model', editor_model_identity_unavailable: 'model', editor_source_too_large: 'model',
  editor_page_root_not_unique: 'page_identity', editor_page_runtime_unavailable: 'page_identity',
  editor_page_id_mismatch: 'page_identity', editor_page_guid_mismatch: 'page_identity', editor_page_name_mismatch: 'page_identity',
  editor_worker_space_mismatch: 'page_identity', editor_calculation_guid_mismatch: 'page_identity',
  editor_object_mismatch: 'connection', editor_connection_row_not_unique: 'connection',
  editor_connection_registry_unavailable: 'connection', editor_connection_name_not_unique: 'connection',
  editor_connection_source_not_unique: 'connection', editor_connection_record_mismatch: 'connection',
  editor_baseline_drift: 'baseline', editor_read_only: 'undo', editor_undo_api_unsupported: 'undo',
  editor_redo_present: 'undo', editor_autosave_enabled: 'undo', editor_undo_unverified: 'undo',
  editor_native_undo_unverified: 'undo', editor_not_unique: 'discovery', editor_not_found: 'discovery'
}))

export class EditorProbeError extends SlotError {
  constructor(code: string, message: string, readonly details: {
    stage: string; frames_checked?: number; matched_frames?: number
    matches?: number; failures?: { code: string; stage: string; frames: number }[]
    facts?: FrameFacts
  }) {
    super(code, message)
  }
}

function safeFrameFailure(value: FrameFailure) {
  const stage = failurePhases.get(value.code)
  return { code: stage ? value.code : 'editor_frame_query_failed', stage: stage ?? 'frame',
    ...(Number.isSafeInteger(value.matches) && value.matches! >= 0 ? { matches: value.matches } : {}) }
}

const limit = 524_288
const sessionNamespaces = new WeakMap<Page, string>()
const numericFacts = ['dom_frame_depth', 'dom_frame_elements', 'dom_frame_aria_hidden', 'owners_checked',
  'aria_hidden_owners', 'dialogs', 'confirm_buttons', 'surfaces', 'code_editor_assets', 'page_roots',
  'connection_rows', 'named_connections', 'source_connections', 'registered_surfaces'] as const
const booleanFacts = ['local_hit', 'ace_global', 'ace_attached', 'ace_session', 'ace_session_id',
  'ace_get_revision', 'ace_native_history', 'vue_runtime', 'page_id_matches', 'page_guid_matches',
  'page_name_matches', 'connection_registry', 'connection_record_matches', 'baseline_matches',
  'worker_space', 'calculation_guid_matches', 'monaco_undo_available'] as const

function safeFacts(facts: FrameFacts): FrameFacts {
  return Object.fromEntries([
    ...numericFacts.filter(key => Number.isSafeInteger(facts[key]) && Number(facts[key]) >= 0).map(key => [key, facts[key]]),
    ...booleanFacts.filter(key => typeof facts[key] === 'boolean').map(key => [key, facts[key]])
  ])
}

async function readFrame(page: Page, frameId: string, origin: string, identity: Identity, authority: EditorAuthority,
  probe?: Probe) {
  let sessionNamespace = sessionNamespaces.get(page)
  if (!sessionNamespace) {
    sessionNamespace = '__nagiEditorSession_' + randomUUID().replaceAll('-', '')
    sessionNamespaces.set(page, sessionNamespace)
  }
  return page.evaluateInFrame<FrameObservation>(frameId, `(async () => {
    const facts = {}
    const probe = ${JSON.stringify(probe ?? null)}
    let point, baselineText
    const run = async () => {
    if (location.origin !== ${JSON.stringify(origin)}) return {code:'editor_origin_mismatch'}
    const identifier = ${JSON.stringify(identity)}
    const authority = ${JSON.stringify(authority)}
    if (authority.engine === 'monaco') {
      const worker = new URL(location.href)
      facts.worker_space = worker.pathname === '/worker-space/index.html'
      const guids = worker.searchParams.getAll('guid')
      facts.calculation_guid_matches = guids.length === 1 && guids[0] === authority.calculation_guid
      if (!facts.worker_space) return {code:'editor_worker_space_mismatch'}
      if (!facts.calculation_guid_matches) return {code:'editor_calculation_guid_mismatch'}
      if (authority.worker_version !== undefined &&
          JSON.stringify(worker.searchParams.getAll('version')) !== JSON.stringify([authority.worker_version])) {
        return {code:'editor_worker_space_mismatch'}
      }
    }
    const visible = node => node?.nodeType === 1 &&
      node.getClientRects().length > 0 && !node.closest('[hidden]') &&
      node.checkVisibility({visibilityProperty:true,opacityProperty:true})
    facts.dom_frame_depth = 0
    facts.dom_frame_elements = 0
    facts.dom_frame_aria_hidden = 0
    for (let scope = window; scope !== scope.top; scope = scope.parent) {
      facts.dom_frame_depth++
      try {
        const frame = scope.frameElement
        if (frame) {
          facts.dom_frame_elements++
          if (frame.closest('[aria-hidden="true"]')) facts.dom_frame_aria_hidden++
        }
      } catch {}
    }
    const objectMatches = () => {
      if (authority.engine === 'ace') return true
      const markers = [...document.querySelectorAll(${JSON.stringify(activeMethod)})].filter(visible)
      return markers.length === 1 && markers[0].innerText.trim() === authority.object_id
    }
    if (!objectMatches()) return {code:'editor_object_mismatch'}
    const isMonaco = authority.engine === 'monaco'
    const registry = isMonaco ? await (${monacoRegistrySource})(true) : undefined
    if (registry) facts.code_editor_assets = registry.count
    if (isMonaco && !registry.map) return {code:registry.code}
    const declared = [...document.querySelectorAll(isMonaco ? (identifier.editor_selector ?? '.code-editor-body .monaco-editor') : '.el-dialog')]
      .filter(node => visible(node) && (authority.engine !== 'ace' || [...node.querySelectorAll('.ace_editor')]
        .some(editor => editor.closest('.el-dialog') === node && visible(editor))))
    const editable = isMonaco ? Array.from(registry.map.keys()).flatMap(editor => {
      const node = editor.getDomNode?.(), model = editor.getModel?.()
      return visible(node) && model && !model.isDisposed?.() && node.matches('.monaco-editor') &&
        declared.some(scope => scope.contains(node)) ? [{editor,node}] : []
    }) : []
    const direct = editable.filter(({node}) => !editable.some(other => other.node !== node && other.node.contains(node)))
    const interactable = direct.filter(({node}) => {
      const r = node.getBoundingClientRect()
      return node.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
    })
    if (isMonaco) facts.registered_surfaces = direct.length
    if (isMonaco && direct.length && !interactable.length) return {code:'editor_surface_obscured'}
    const boxes = isMonaco ? interactable.map(entry => entry.node) : declared
    facts.dialogs = boxes.length
    if (boxes.length !== 1) return {code:authority.engine === 'ace' ? 'editor_dialog_not_unique' : 'editor_surface_not_unique',matches:boxes.length}
    const box = boxes[0]
    const confirms = authority.engine === 'ace' ? [...box.querySelectorAll('#SCRIPTEDITOR_COMFIRM')]
      .filter(node => visible(node) && node.closest('.el-dialog') === box) : []
    if (authority.engine === 'ace') facts.confirm_buttons = confirms.length
    const nativeSelector = '.monaco-editor, .ace_editor'
    const surfaces = isMonaco ? [box] : [box, ...box.querySelectorAll(nativeSelector)].filter(node => node.matches(nativeSelector) && visible(node))
    facts.surfaces = surfaces.length
    if (surfaces.length !== 1) return {code:'editor_surface_not_unique',matches:surfaces.length}
    const surface = surfaces[0]
    const rect = surface.getBoundingClientRect()
    point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    facts.local_hit = surface.contains(document.elementFromPoint(point.x, point.y))
    let connectionId
    const inspectConnection = text => {
      const roots = [...document.querySelectorAll('#page_edit_view_area')].filter(visible)
      facts.page_roots = roots.length
      const view = roots.length === 1 ? roots[0].__vue__ : undefined
      const identity = view?.$store?.state?.[view.storeName?.dataStore]?.achievements?.guidVersion
      const page = (view?.comMap ?? view?._data?.comMap)?.$Children?.PageView
      facts.vue_runtime = !!identity && !!page
      facts.page_id_matches = !!identity && String(identity.id) === authority.page_id
      facts.page_guid_matches = identity?.guid === authority.page_guid
      facts.page_name_matches = page?.data?.pageProperty?.name === authority.page
      const rows = [...document.querySelectorAll('#propery_container .upDateLink')]
        .filter(node => visible(node) && node.id === authority.component)
      facts.connection_rows = rows.length
      const pool = page?.linkMng?.objectToJson?.()?.linkList
      facts.connection_registry = Array.isArray(pool) && typeof page?.linkMng?.getLinkById === 'function'
      const named = Array.isArray(pool) ? pool.filter(link => (link?.linkName ?? link?.name) === authority.component) : []
      const sourced = Array.isArray(pool) && typeof text === 'string' ? pool.filter(link => link?.script === text) : []
      facts.named_connections = named.length
      facts.source_connections = sourced.length
      const link = named.length === 1 ? named[0] : undefined
      const connected = link && link.linkId != null ? page?.linkMng?.getLinkById?.(link.linkId) : undefined
      facts.connection_record_matches = !!connected && !!link.KSCGUID &&
        connected.KSCGUID === link.KSCGUID && typeof text === 'string' && connected.script === text
      if (roots.length !== 1) return {code:'editor_page_root_not_unique',matches:roots.length}
      if (!facts.vue_runtime) return {code:'editor_page_runtime_unavailable'}
      if (!facts.page_id_matches) return {code:'editor_page_id_mismatch'}
      if (!facts.page_guid_matches) return {code:'editor_page_guid_mismatch'}
      if (!facts.page_name_matches) return {code:'editor_page_name_mismatch'}
      if (rows.length !== 1) return {code:'editor_connection_row_not_unique',matches:rows.length}
      if (!facts.connection_registry) return {code:'editor_connection_registry_unavailable'}
      if (!link) return {code:'editor_connection_name_not_unique',matches:named.length}
      if (sourced.length !== 1 || sourced[0] !== link) return {code:'editor_connection_source_not_unique',matches:sourced.length}
      if (!facts.connection_record_matches) return {code:'editor_connection_record_mismatch'}
      return JSON.stringify([authority.page_guid, link.linkId, link.KSCGUID])
    }
    if (authority.engine === 'ace') {
      const mounted = surface.env?.editor
      const aceSession = mounted?.getSession?.()
      const aceUndo = aceSession?.getUndoManager?.()
      facts.ace_global = typeof window.ace?.edit === 'function'
      facts.ace_attached = !!mounted && mounted.container === surface
      facts.ace_session = typeof aceSession?.getValue === 'function'
      facts.ace_session_id = typeof aceSession?.id === 'string' && !!aceSession.id
      facts.ace_get_revision = typeof aceUndo?.getRevision === 'function'
      facts.ace_native_history = typeof aceUndo?.hasUndo === 'function' && typeof aceUndo?.hasRedo === 'function'
      const source = facts.ace_session ? aceSession.getValue() : undefined
      if (typeof source === 'string' && source.length <= ${limit}) baselineText = source
      try { connectionId = inspectConnection(baselineText) }
      catch { connectionId = {code:'editor_connection_registry_unavailable'} }
    }
    const resolvedRegistry = registry ?? await (${monacoRegistrySource})()
    facts.code_editor_assets = resolvedRegistry.count
    if (authority.engine === 'ace' && confirms.length !== 1) return {code:'editor_confirm_not_unique',matches:confirms.length}
    if (!facts.local_hit) return {code:'editor_surface_obscured'}
    let engine, modelIdentity, modelUri, read, revision, readonly, redo, roundtrip, supportsUndo, replace, stillCurrent
    if (resolvedRegistry.count) {
      if (!resolvedRegistry.map) return {code:resolvedRegistry.code}
      if (!surface.matches('.monaco-editor')) return {code:'editor_engine_mismatch'}
      const editors = [...resolvedRegistry.map.keys()].filter(editor => editor.getDomNode?.() === surface && editor.getModel?.())
      if (editors.length !== 1) return {code:'editor_model_mismatch'}
      const editor = editors[0], model = editor.getModel()
      modelUri = model.uri.toString()
      engine = 'monaco'
      if (typeof model.id !== 'string' || model.isDisposed?.()) return {code:'editor_model_identity_unavailable'}
      modelIdentity = 'monaco:' + model.id + ':' + modelUri
      read = () => model.getValue()
      replace = value => model.setValue(value)
      stillCurrent = () => editor.getModel() === model && editor.getDomNode?.() === surface && !model.isDisposed?.()
      revision = () => model.getVersionId()
      const options = editor.getRawOptions?.()
      // Monaco reports configured readOnly through getRawOptions on standalone editors.
      readonly = () => !options || options.readOnly === true || options.domReadOnly === true
      redo = () => typeof model.canRedo !== 'function' || model.canRedo()
      if (typeof model.canUndo === 'function') facts.monaco_undo_available = model.canUndo()
      supportsUndo = typeof editor.executeEdits === 'function' && typeof editor.pushUndoStop === 'function' &&
        typeof model.canUndo === 'function' && typeof model.canRedo === 'function' && typeof model.undo === 'function' &&
        typeof model.getAlternativeVersionId === 'function'
      roundtrip = async (marker, before) => {
        if (!supportsUndo || editor.getModel() !== model) return false
        const state = editor.saveViewState?.(), savedRevision = model.getAlternativeVersionId(), hadUndo = model.canUndo()
        const line = model.getLineCount(), column = model.getLineMaxColumn(line)
        const range = {startLineNumber:line, endLineNumber:line, startColumn:column, endColumn:column}
        let markerSeen = false
        try {
          editor.pushUndoStop()
          editor.executeEdits('nagi-editor-round-trip', [{range,text:marker}])
          editor.pushUndoStop()
        } finally {
          markerSeen = model.getValue() === before + marker && model.canUndo()
          if (markerSeen) await model.undo()
          if (state && editor.getModel() === model) editor.restoreViewState?.(state)
        }
        return markerSeen && editor.getModel() === model && model.getAlternativeVersionId() === savedRevision &&
          model.canUndo() === hadUndo
      }
    } else {
      if ([...document.querySelectorAll('script[src], link[href]')].some(node =>
        /\\/CodeEditor-[^/]+\\.js$/.test(new URL(node.src || node.href, location.href).pathname))) {
        return {code:'editor_asset_not_unique'}
      }
      if (!surface.matches('.ace_editor') || typeof window.ace?.edit !== 'function') return {code:'editor_ace_unavailable'}
      // Use the mounted editor. ace.edit(element) can create a replacement when env is absent.
      const editor = surface.env?.editor
      if (!editor || editor.container !== surface || typeof editor.getSession !== 'function') {
        return {code:'editor_model_mismatch'}
      }
      const session = editor.getSession()
      if (!session || typeof session.getValue !== 'function') return {code:'editor_model_identity_unavailable'}
      const undo = session.getUndoManager?.()
      const namespace = ${JSON.stringify(sessionNamespace)}
      if (!Object.hasOwn(window, namespace)) {
        const ids = new WeakMap()
        const realm = [...crypto.getRandomValues(new Uint32Array(4))].map(value => value.toString(16).padStart(8, '0')).join('')
        let sequence = 0
        Object.defineProperty(window, namespace, {value: object => {
          if (!ids.has(object)) ids.set(object, ++sequence)
          return realm + '-' + ids.get(object)
        }})
      }
      const objectID = window[namespace]
      const legacyHistory = undo && typeof undo.getRevision !== 'function' &&
        Array.isArray(undo.$undoStack) && Array.isArray(undo.$redoStack) && typeof undo.execute === 'function'
      engine = 'ace'
      modelIdentity = 'ace:' + objectID(session) + ':' + objectID(session.getDocument?.() ?? session)
      read = () => session.getValue()
      revision = () => {
        if (typeof undo?.getRevision === 'function') return objectID(undo) + ':' + undo.getRevision()
        if (!legacyHistory) return null
        const top = undo.$undoStack.at(-1)
        if (top && typeof top !== 'object') return null
        return [objectID(undo), undo.$undoStack.length, top ? objectID(top) : 0].join(':')
      }
      readonly = () => typeof editor.getReadOnly !== 'function' || editor.getReadOnly()
      supportsUndo = !!undo && (typeof undo.getRevision === 'function' || legacyHistory) &&
        typeof undo.hasRedo === 'function' && typeof undo.hasUndo === 'function' &&
        typeof session.markUndoGroup === 'function' && typeof editor.undo === 'function' && typeof session.insert === 'function'
      redo = () => !!undo && typeof undo.hasRedo === 'function' && undo.hasRedo()
      roundtrip = async (marker, before) => {
        if (!supportsUndo || editor.getSession() !== session) return false
        const previousRevision = revision(), hadUndo = undo.hasUndo()
        const selection = editor.selection?.toJSON?.()
        const scroll = [session.getScrollTop(), session.getScrollLeft()]
        const row = session.getLength() - 1, column = session.getLine(row).length
        session.markUndoGroup()
        if (revision() !== previousRevision || undo.hasRedo()) return false
        const previousStack = legacyHistory ? undo.$undoStack.slice() : null
        const preservesGroups = extra => !previousStack || (undo.$undoStack.length === previousStack.length + extra &&
          previousStack.every((group, index) => undo.$undoStack[index] === group))
        let markerSeen = false
        try {
          session.insert({row,column}, marker)
          session.markUndoGroup()
        } finally {
          markerSeen = session.getValue() === before + marker && undo.hasUndo() && revision() !== previousRevision && preservesGroups(1)
          if (markerSeen) editor.undo()
          if (editor.getSession() === session) {
            if (selection) editor.selection.fromJSON?.(selection)
            session.setScrollTop(scroll[0])
            session.setScrollLeft(scroll[1])
          }
        }
        return markerSeen && editor.getSession() === session && revision() === previousRevision &&
          undo.hasUndo() === hadUndo && preservesGroups(0)
      }
    }
    if (engine !== authority.engine) return {code:'editor_engine_mismatch'}
    if (identifier.model_uri && identifier.model_uri !== modelUri) return {code:'editor_model_mismatch'}
    const text = read()
    if (typeof text !== 'string' || text.length > ${limit}) return {code:'editor_source_too_large'}
    if (connectionId && typeof connectionId !== 'string') return connectionId
    if (engine === 'ace' && (typeof connectionId !== 'string' || text !== baselineText)) return {code:'editor_connection_record_mismatch'}
    const state = {engine, model_identity:modelIdentity, model_uri:modelUri, text, revision:revision(), connection_id:connectionId,
      time_origin:engine === 'monaco' ? performance.timeOrigin : undefined,
      read_only:readonly(), redo_available:redo(), undo_supported:!!supportsUndo}
    if (!probe) return state
    if (point.x !== probe.point.x || point.y !== probe.point.y) return {code:'editor_frame_geometry_mismatch'}
    if (state.model_identity !== probe.baseline.model_identity || state.revision !== probe.baseline.revision ||
        state.time_origin !== probe.baseline.time_origin ||
        state.text !== probe.baseline.text || state.engine !== probe.baseline.engine ||
        state.connection_id !== probe.baseline.connection_id) return {code:'editor_baseline_drift'}
    if (probe.kind !== 'undo') {
      if (engine !== 'monaco' || state.read_only || !stillCurrent() || !objectMatches()) return {code:'editor_model_mismatch'}
      const owner = surface.closest('.monaco-editor-view')
      const tool = () => {
        const buttons = owner ? [...owner.querySelectorAll(probe.save_selector)]
          .filter(node => visible(node) && node.matches('.wos-editor-save') &&
            !node.matches(':disabled,[aria-disabled=true]')) : []
        if (buttons.length !== 1) return null
        const r = buttons[0].getBoundingClientRect()
        const x = r.left + r.width / 2, y = r.top + r.height / 2
        return buttons[0].contains(document.elementFromPoint(x, y)) ? {x,y} : null
      }
      const dirty = () => [...owner?.querySelectorAll('.tab-un-save') ?? []].filter(visible)
      const activeDirty = () => {
        const nodes = dirty()
        return nodes.length === 1 && nodes[0].closest('[role=tab],.el-tabs__item')?.matches('[aria-selected=true],.is-active')
      }
      if (!tool()) return {code:'editor_save_target_unverified'}
      if (probe.kind === 'worker-apply') {
        if (dirty().length || document.querySelector('[data-autosave="true"],[aria-label="自动保存"][aria-checked="true"]')) {
          return {code:'editor_preexisting_dirty'}
        }
        replace(probe.candidate)
        await new Promise(resolve => {
          const timer = setTimeout(resolve, 350)
          requestAnimationFrame(() => { clearTimeout(timer); resolve() })
        })
      }
      if (!stillCurrent() || !objectMatches() || read() !== (probe.kind === 'worker-apply' ? probe.candidate : state.text)) {
        return {code:'editor_candidate_readback_mismatch'}
      }
      const control = tool()
      if (!control || !activeDirty()) return {code:'editor_save_target_unverified'}
      return {status:'save_ready',revision:revision(),control}
    }
    if (state.read_only || state.redo_available) return {code:state.read_only ? 'editor_read_only' : 'editor_redo_present'}
    if (!state.undo_supported || state.revision === null) return {code:'editor_undo_api_unsupported'}
    if (document.querySelector('[data-autosave="true"],[aria-label="自动保存"][aria-checked="true"]')) {
      return {code:'editor_autosave_enabled'}
    }
    const unchanged = visible(surface) && box.contains(surface) && objectMatches()
    if (!unchanged) return {code:'editor_object_mismatch'}
    let restored = false
    try { restored = await roundtrip(probe.marker, text) } catch {}
    if (read() !== text) return {code:'editor_undo_unverified'}
    if (!restored) return {code:'editor_native_undo_unverified'}
    return {status:'restored', marker_seen:true, redo_available:redo()}
    }
    const model = await run().catch(error => {
      if (probe) throw error
      return {code:'editor_frame_query_failed'}
    })
    return {model,point,facts,source: !probe && !('text' in model) ? baselineText : undefined}
  })()`)
}

async function snapshot(page: Page, origin: string, identity: Identity, authority: EditorAuthority) {
  if ((identity.object_id && identity.object_id !== authority.object_id) ||
      (authority.engine === 'monaco' && identity.identity_selector && identity.identity_selector !== activeMethod)) {
    throw new SlotError('editor_object_mismatch', 'The editor identity does not match the authorized object.')
  }
  const frames = (await page.frameList()).filter(frame => URL.parse(frame.url)?.origin === origin)
  if (!frames.length || (identity.frame_id && !frames.some(frame => frame.id === identity.frame_id))) {
    throw new EditorProbeError('editor_frame_unverified', 'The editor frame is unavailable or outside the verified origin.', {
      stage: 'frame', frames_checked: 0, matched_frames: 0
    })
  }
  const observed = await Promise.all(frames.map(async frame => {
    let model: FrameResult
    let point: Point | undefined
    let facts: FrameFacts = {}
    try {
      const observation = await readFrame(page, frame.id, origin, identity, authority)
      model = observation.model
      point = observation.point
      facts = observation.facts
      const source = 'text' in model ? model.text : observation.source
      if (authority.baseline_sha256 !== null && typeof source === 'string' && source.length <= limit) {
        facts.baseline_matches = sha256(source) === authority.baseline_sha256 && Buffer.byteLength(source) === authority.baseline_bytes
      }
      if (point) {
        const { code, ...geometry } = await page.frameOwnerHit(frame.id, origin, point)
        Object.assign(facts, geometry)
        if (code) model = { code }
      } else if ('text' in model) {
        model = { code: 'editor_frame_geometry_mismatch' }
      }
    } catch (error) {
      model = { code: error instanceof SlotError && ['frame_not_found', 'frame_context_missing'].includes(error.code)
        ? 'editor_frame_context_unavailable' : 'editor_frame_query_failed' }
    }
    return { frame_id: frame.id, model, point, facts: safeFacts(facts) }
  }))
  const matches = observed.flatMap(value => 'text' in value.model && value.point
    ? [{ ...value, point: value.point, model: value.model }] : [])
  const failures = new Map<string, { code: string; stage: string; frames: number }>()
  for (const { model } of observed) {
    if (!('code' in model)) continue
    const { code, stage } = safeFrameFailure(model)
    failures.set(code, { code, stage, frames: (failures.get(code)?.frames ?? 0) + 1 })
  }
  const requested = (identity.frame_id ? observed.find(frame => frame.frame_id === identity.frame_id)
    : observed.length === 1 ? observed[0] : undefined)
  const enumeration = { frames_checked: observed.length, matched_frames: matches.length, failures: [...failures.values()] }
  let cause: FrameFailure | undefined
  if (matches.length > 1) cause = { code: 'editor_not_unique' }
  else if (requested && 'code' in requested.model) cause = requested.model
  else if (failures.has('editor_frame_context_unavailable')) cause = { code: 'editor_frame_context_unavailable' }
  else if (failures.has('editor_frame_query_failed')) cause = { code: 'editor_frame_query_failed' }
  else if (!matches.length) cause = { code: 'editor_not_found' }
  if (cause) {
    const { code, ...details } = safeFrameFailure(cause)
    throw new EditorProbeError(code, 'The current object and one visible editor model could not be verified.', {
      ...enumeration, ...details, ...(requested ? { facts: requested.facts } : {})
    })
  }
  const match = matches[0]
  const digest = sha256(match.model.text)
  if (authority.baseline_sha256 !== null &&
      (digest !== authority.baseline_sha256 || Buffer.byteLength(match.model.text) !== authority.baseline_bytes)) {
    throw new EditorProbeError('editor_baseline_drift', 'The editor source does not match the authorized baseline.', {
      ...enumeration, stage: 'baseline', facts: match.facts
    })
  }
  return { ...match, sha256: digest }
}

function checkStamp(page: Page, before: ReturnType<Page['observationStamp']>) {
  const after = page.observationStamp()
  if (!after.ready || before.navigation !== after.navigation || before.url !== after.url) {
    throw new SlotError('editor_document_changed', 'The editor document or frame changed during verification.')
  }
}

export async function inspectEditor(page: Page, origin: string, identity: Identity, authority: EditorAuthority) {
  const before = page.observationStamp()
  const current = await snapshot(page, origin, identity, authority)
  checkStamp(page, before)
  const { engine, model_identity, model_uri, read_only, redo_available, undo_supported, text, revision, time_origin } = current.model
  const document = typeof time_origin === 'number' ? monacoDocument(page.id, current.frame_id, time_origin) : undefined
  return { status: 'verified', frame_id: current.frame_id, object_id: authority.object_id,
    engine, model_identity, model_uri, read_only, redo_available, undo_supported,
    sha256: current.sha256, utf8_bytes: Buffer.byteLength(text), facts: current.facts,
    ...(engine === 'monaco' ? { revision, document } : {}) }
}

export async function probeEditorUndo(page: Page, origin: string, identity: z.infer<typeof probeEditor>, baseline: string,
  authority: EditorAuthority, recheck: () => Promise<void>) {
  const before = page.observationStamp()
  const initial = await snapshot(page, origin, identity, authority)
  if (initial.sha256 !== baseline || initial.model.model_identity !== identity.model_identity) {
    throw new SlotError('editor_baseline_drift', 'The editor or source no longer matches the inspected baseline.')
  }
  if (initial.model.read_only || initial.model.redo_available) {
    throw new SlotError(initial.model.read_only ? 'editor_read_only' : 'editor_redo_present',
      'The editor is read-only or already has pending redo history.')
  }
  if (!initial.model.undo_supported || initial.model.revision === null) {
    throw new SlotError('editor_undo_api_unsupported', 'The mounted editor does not expose a verifiable native Undo history.')
  }
  await recheck()
  const { code: geometryCode, aria_hidden_owners, owners_checked } = await page.frameOwnerHit(initial.frame_id, origin, initial.point)
  checkStamp(page, before)
  if (geometryCode) {
    const { code, ...details } = safeFrameFailure({ code: geometryCode })
    throw new EditorProbeError(code, 'The editor frame is no longer visible at the inspected point.', {
      ...details, facts: { aria_hidden_owners, owners_checked }
    })
  }
  const marker = '__nagi_undo_probe_' + randomUUID().replaceAll('-', '') + '__'
  let executed: FrameResult
  try {
    executed = (await readFrame(page, initial.frame_id, origin, identity, authority,
      { kind: 'undo', baseline: initial.model, marker, point: initial.point })).model
  }
  catch { throw new SlotError('editor_probe_outcome_unknown', 'Check the current editor before taking another action.') }
  if (!('status' in executed) || executed.status !== 'restored') {
    const { code, ...details } = safeFrameFailure('code' in executed ? executed : { code: 'editor_undo_unverified' })
    throw new EditorProbeError(code, 'The native editor probe did not verify restoration.', details)
  }
  const restored = await snapshot(page, origin, identity, authority).catch(() => {
    throw new SlotError('editor_probe_outcome_unknown', 'The editor could not be read after native Undo.')
  })
  checkStamp(page, before)
  if (restored.model.model_identity !== identity.model_identity || restored.model.text !== initial.model.text ||
      restored.model.connection_id !== initial.model.connection_id) {
    throw new SlotError('editor_undo_unverified', 'Independent readback did not confirm restoration of the original source.')
  }
  return { status: 'restored', frame_id: initial.frame_id, object_id: authority.object_id, engine: initial.model.engine,
    model_identity: identity.model_identity, baseline_sha256: baseline, restored_sha256: restored.sha256,
    marker_observed: executed.marker_seen, redo_available: restored.model.redo_available, save_invoked: false, compile_invoked: false }
}

export async function prepareWorkerSave(page: Page, origin: string, identity: z.infer<typeof probeEditor>,
  authority: EditorAuthority, candidate: string, selector: string, authorize: () => Promise<void>,
  beforeDispatch: () => void, expected?: { revision?: number; document?: string }) {
  const stamp = page.observationStamp()
  const initial = await snapshot(page, origin, identity, authority)
  if (initial.model.model_identity !== identity.model_identity || initial.model.read_only) {
    throw new SlotError('editor_model_mismatch', 'The current worker model could not be verified before applying the candidate.')
  }
  const timeOrigin = initial.model.time_origin
  if ((expected?.revision !== undefined && initial.model.revision !== expected.revision) ||
      (expected?.document && (timeOrigin === undefined || monacoDocument(page.id, initial.frame_id, timeOrigin) !== expected.document))) {
    throw new SlotError('editor_baseline_drift', 'The current model revision changed before applying the candidate.')
  }
  await authorize()
  checkStamp(page, stamp)
  const result = await readFrame(page, initial.frame_id, origin, identity, authority,
    { kind: 'worker-apply', point: initial.point, baseline: initial.model, candidate, save_selector: selector })
  if (!('status' in result.model) || result.model.status !== 'save_ready') {
    throw new SlotError('code' in result.model ? result.model.code : 'editor_save_target_unverified',
      'Candidate application or the native dirty state could not be verified.')
  }
  const mark = result.model
  const hit = await page.frameOwnerHit(initial.frame_id, origin, mark.control)
  if (hit.code || !hit.point) throw new SlotError('editor_save_target_unverified', 'The native save control is obscured.')
  const final = (await readFrame(page, initial.frame_id, origin, identity, authority, {
    kind: 'worker-save', point: initial.point, baseline: { ...initial.model, text: candidate, revision: mark.revision },
    save_selector: selector
  })).model
  checkStamp(page, stamp)
  if (!('status' in final) || final.status !== 'save_ready' || final.control.x !== mark.control.x || final.control.y !== mark.control.y) {
    throw new SlotError('editor_save_target_unverified', 'The native save control or model changed before dispatch.')
  }
  beforeDispatch()
  await page.point(hit.point.x, hit.point.y)
}
