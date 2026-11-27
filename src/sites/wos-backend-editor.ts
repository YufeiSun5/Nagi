import { z } from 'zod'
import type { Page } from '../browser/page'
import { SlotError } from '../slots/write-gate'
import { baselineHash, type EditorAuthority } from './editor-probe'
import { monacoDocument, monacoRegistrySource, sha256 } from './monaco'

const workerPath = '/worker-space/index.html'
const sourceLimit = 524_288
export const backendMethod = z.string().trim().min(1).max(200).refine(name => !/[\u0000-\u001f\u007f]/.test(name))
export const workerVersion = z.string().min(1).max(64).regex(/^[a-zA-Z0-9_.-]+$/)
export const backendSourceIdentity = z.strictObject({
  calculation_guid: z.uuid(), method: backendMethod, worker_version: workerVersion,
  frame_id: z.string().min(1).max(128), model_identity: z.string().min(1).max(2200),
  sha256: baselineHash, utf8_bytes: z.number().int().nonnegative().max(sourceLimit),
  revision: z.number().int().positive().optional(), document: baselineHash.optional()
})
export const backendEditorQuery = z.strictObject({
  frame_id: z.string().min(1).max(128).optional(), method: backendMethod.optional(),
  include_source: z.boolean().optional(), expected_document: baselineHash.optional(), expected_version: baselineHash.optional()
}).refine(query => !query.include_source || Boolean(query.method && query.expected_document && query.expected_version))

type Query = z.infer<typeof backendEditorQuery>
type Authority = Extract<EditorAuthority, { engine: 'monaco' }>
type Point = { x: number; y: number }
type Control = 'ready' | 'blocked' | 'unknown'
type ControlSample = { state: Control; point?: Point }
type Source = { text: string; model_identity: string; revision: number; read_only: boolean | null }
type Worker = {
  time_origin: number; worker_version: string | null; point: Point
  methods: { name: string; active: boolean }[] | null; source: Source | null; source_status: string
  dirty: 'clean' | 'dirty' | 'unknown'; controls: { save: ControlSample; compile: ControlSample }
}

const rejected = (code: string, message: string) => new SlotError(code, message)

function workerExpression(origin: string, authority: Authority) {
  return String.raw`(async () => {
    const expected = ${JSON.stringify({ origin, path: workerPath, guid: authority.calculation_guid, method: authority.object_id })}
    const url = new URL(location.href)
    const guids = url.searchParams.getAll('guid'), versions = url.searchParams.getAll('version')
    if (url.origin !== expected.origin || url.pathname !== expected.path || guids.length !== 1 ||
        guids[0] !== expected.guid || versions.length > 1 ||
        (versions.length && !/^[a-zA-Z0-9_.-]{1,64}$/.test(versions[0]))) return null
    const registry = await (${monacoRegistrySource})(true)
    if (location.href !== url.href) return null
    const visible = node => node?.nodeType === 1 && node.getClientRects().length > 0 &&
      !node.closest('[hidden]') && node.checkVisibility({visibilityProperty:true,opacityProperty:true})
    const hit = node => {
      const box = node.getBoundingClientRect()
      const x = box.left + box.width / 2, y = box.top + box.height / 2
      return box.width > 0 && box.height > 0 && node.contains(document.elementFromPoint(x, y)) ? {x,y} : null
    }
    const menus = [...document.querySelectorAll('.model-function-list')].filter(visible)
    const rows = menus.length === 1 ? [...menus[0].querySelectorAll('.model-function-list-item')].filter(visible) : []
    const observed = rows.length <= 128 ? rows.map(row => {
      const labels = [...row.querySelectorAll('.model-function-list-item-text')].filter(node =>
        visible(node) && node.closest('.model-function-list-item') === row)
      const name = labels.length === 1 ? labels[0].innerText.trim() : ''
      return /^[^\x00-\x1f\x7f]{1,200}$/.test(name) ? {name, active:row.matches('.active,.is-active')} : null
    }) : []
    const methods = rows.length && observed.length === rows.length && observed.every(Boolean) ? observed : null
    const active = methods?.filter(item => item.active) ?? []
    const method = active.length === 1 && methods.filter(item => item.name === active[0].name).length === 1 ? active[0].name : null
    const surfaces = registry.map ? [...registry.map.keys()].flatMap(editor => {
      const node = editor.getDomNode?.(), model = editor.getModel?.()
      return visible(node) && node.matches('.code-editor-body .monaco-editor') && model && !model.isDisposed?.()
        ? [{editor,node,model}] : []
    }) : []
    const direct = surfaces.filter(({node}) => !surfaces.some(other => other.node !== node && other.node.contains(node)))
    const editorPoint = direct.length === 1 ? hit(direct[0].node) : null
    const point = editorPoint ?? (menus.length === 1 && hit(menus[0]))
    if (!point) return null
    const blocking = [...document.querySelectorAll('dialog[open],[role=alertdialog],[aria-modal=true],.el-message-box,.el-dialog')]
      .some(node => visible(node) && (!editorPoint || !node.contains(direct[0].node))) ||
      [...document.querySelectorAll('.el-message,.el-notification,[role=alert]')].some(node =>
        visible(node) && /会话失效|登录失效|全部失败|无法连接到云|未找到访问区域/.test(node.innerText))
    if (blocking) return null
    const owner = editorPoint ? direct[0].node.closest('.monaco-editor-view') : null
    const control = (selector, blocked) => {
      const controls = [...(owner ?? document).querySelectorAll(selector)].filter(visible)
      if (controls.length !== 1) return {state:'unknown'}
      const node = controls[0]
      if (blocked || node.matches(':disabled,[aria-disabled=true],[aria-busy=true]') || node.closest('[aria-busy=true]')) {
        return {state:'blocked'}
      }
      const point = hit(node)
      return point ? {state:'ready',point} : {state:'blocked'}
    }
    const debugActive = [...document.querySelectorAll('.wos-editor-debug-stop')].some(visible)
    const tabScope = owner?.querySelector('.monaco-editor-view') ?? owner
    const tabs = tabScope ? [...tabScope.querySelectorAll('[role=tab],.el-tabs__item')].filter(node =>
      visible(node) && node.matches('[aria-selected=true],.is-active')) : []
    let dirty = 'unknown'
    if (method && tabs.length === 1) {
      const label = tabs[0].cloneNode(true)
      label.querySelectorAll('.tab-un-save,.el-icon-close,[aria-hidden=true],[hidden]').forEach(node => node.remove())
      if (label.textContent.trim() === method || tabs[0].getAttribute('aria-label') === method) {
        dirty = [...tabs[0].querySelectorAll('.tab-un-save')].some(visible) ? 'dirty' : 'clean'
      }
    }
    let source = null, source_status = 'unknown'
    if (method && method !== expected.method) source_status = 'method_not_authorized'
    if (method === expected.method && editorPoint) {
      const {editor,node,model} = direct[0]
      const uri = model.uri?.toString(), revision = model.getVersionId?.()
      const model_identity = typeof model.id === 'string' && typeof uri === 'string' && 'monaco:' + model.id + ':' + uri
      const valueLength = model.getValueLength?.()
      const text = !Number.isSafeInteger(valueLength) || valueLength > ${sourceLimit} ? undefined : model.getValue?.()
      const options = editor.getRawOptions?.()
      if (model_identity && model_identity.length <= 2200 && Number.isSafeInteger(revision) && revision > 0 &&
          typeof text === 'string' && new TextEncoder().encode(text).length <= ${sourceLimit} &&
          editor.getModel?.() === model && editor.getDomNode?.() === node && !model.isDisposed?.()) {
        source = {text, model_identity, revision, read_only:options ? options.readOnly === true || options.domReadOnly === true : null}
        source_status = 'verified'
      }
    }
    return {time_origin:performance.timeOrigin, worker_version:versions[0] ?? null, point, methods, source, source_status,
      dirty, controls:{save:control('.wos-editor-save',source?.read_only === true),compile:control('.wos-editor-complie',debugActive)}}
  })()`
}

export async function queryBackendEditor(page: Page, origin: string, query: Query, authority: EditorAuthority) {
  if (authority.engine !== 'monaco') {
    throw rejected('backend_editor_target_unverified', 'The current WOS lease does not authorize a backend worker.')
  }
  if (query.include_source && query.method !== authority.object_id) {
    throw rejected('backend_editor_method_unauthorized', 'The requested method source is outside the WOS editor lease.')
  }
  const before = page.observationStamp()
  const blocked = () => !before.ready || page.dialog() || page.state().site_notice?.blocking
  if (blocked()) throw rejected('backend_editor_blocked', 'The WOS editor page is unavailable or blocked.')
  const inventory = (await page.frameList()).filter(frame => {
    const url = URL.parse(frame.url)
    return url?.origin === origin && url.pathname === workerPath
  })
  if (!inventory.length || inventory.length > 24 || (query.frame_id && !inventory.some(frame => frame.id === query.frame_id))) {
    throw rejected('backend_editor_frame_unverified', 'The authorized WOS worker frame could not be verified.')
  }
  const expression = workerExpression(origin, authority)
  const observed = await Promise.all(inventory.map(async frame => {
    const current = await page.evaluateInFrame<Worker | null>(frame.id, expression)
    if (!current || (await page.frameOwnerHit(frame.id, origin, current.point)).code) return null
    return { frame, current }
  }))
  const matches = observed.filter(value => value !== null)
  if (matches.length !== 1 || (query.frame_id && matches[0].frame.id !== query.frame_id)) {
    throw rejected('backend_editor_target_unverified', 'Expected exactly one visible worker for the authorized WOS calculation.')
  }
  const { frame, current } = matches[0]
  const readControl = async (sample: ControlSample): Promise<Control> => sample.point &&
    (await page.frameOwnerHit(frame.id, origin, sample.point)).code ? 'blocked' : sample.state
  const [save, compile] = await Promise.all([readControl(current.controls.save), readControl(current.controls.compile)])
  const after = page.observationStamp()
  if (blocked() || !after.ready || before.navigation !== after.navigation || before.url !== after.url || before.privacy !== after.privacy) {
    throw rejected('backend_editor_document_changed', 'The WOS worker changed during the grouped read.')
  }

  const { methods, source: model, dirty, worker_version } = current
  const active = methods?.filter(method => method.active) ?? []
  const active_method = active.length === 1 && methods?.filter(item => item.name === active[0].name).length === 1 ? active[0].name : null
  const document = monacoDocument(page.id, frame.id, current.time_origin)
  const source = model && { model_identity: model.model_identity, revision: model.revision, read_only: model.read_only,
    sha256: sha256(model.text), utf8_bytes: Buffer.byteLength(model.text) }
  const controls = { save, compile }
  const version = sha256(JSON.stringify([authority.calculation_guid, document, worker_version, methods, source, dirty, controls]))
  if ((query.expected_document && query.expected_document !== document) ||
      (query.expected_version && query.expected_version !== version)) {
    throw rejected('backend_editor_baseline_drift', 'The worker document or editor state changed since the requested baseline.')
  }
  const baseline_matches = source && authority.baseline_sha256 !== null
    ? source.sha256 === authority.baseline_sha256 && source.utf8_bytes === authority.baseline_bytes : null
  if (query.include_source && (!model || active_method !== query.method || baseline_matches === false)) {
    throw rejected('backend_editor_source_unverified', 'The requested method is not the verified active source at its authorized baseline.')
  }
  const requested = methods?.filter(method => method.name === query.method)
  return { status: 'verified', frame_id: frame.id, calculation_guid: authority.calculation_guid, worker_version,
    document, version, methods, active_method,
    ...(query.method ? { method: { name: query.method, status: !requested ? 'unknown' : !requested.length ? 'not_found' :
      requested.length > 1 ? 'ambiguous' : active_method === query.method ? 'active' : 'inactive' } } : {}),
    source_status: current.source_status, source, baseline_matches, dirty, controls,
    ...(query.include_source && model ? { text: model.text } : {}) }
}
