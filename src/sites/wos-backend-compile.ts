import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { Diagnostics } from '../browser/diagnostics'
import type { Page } from '../browser/page'
import { SlotError } from '../slots/write-gate'
import { observeClick, receiptSchema } from './action'
import { baselineHash, businessMethodName, inspectEditor, type EditorAuthority } from './editor-probe'
import { monacoRegistrySource } from './monaco'
import { backendSourceIdentity } from './wos-backend-editor'
import { observeSdkCompile } from './wos-sdk-compile'

const legacyCompileAuthority = z.object({
  engine: z.literal('monaco'), object_id: z.literal('onCreate'), calculation_guid: z.uuid(),
  version: z.literal('0'), baseline_sha256: baselineHash,
  baseline_bytes: z.number().int().positive().max(524288),
  receipt: receiptSchema, compile_status_js: z.string().min(1).max(10000)
}).strict()
const businessHttpAuthority = legacyCompileAuthority.extend({
  contract: z.literal('business-method'), resource: z.string().startsWith('backend-function:').max(512),
  object_id: businessMethodName, cold_frame_id: z.string().min(1).max(128)
})
const businessSdkAuthority = businessHttpAuthority.omit({ receipt: true }).extend({ sdk_model_id: z.string().regex(/^[1-9][0-9]{0,19}$/) })
export const compileAuthority = z.union([legacyCompileAuthority, businessHttpAuthority, businessSdkAuthority])

type Authority = z.infer<typeof compileAuthority>
export const backendCompileExpected = backendSourceIdentity
type Expected = z.infer<typeof backendCompileExpected>
type Model = { identity: string; revision: number }
type Before = { fingerprint: string; frame_id: string; model_identity: string }
type Panel = { status: string; rootCount: number; fingerprint: string; text?: string }
const blocked = (code: string) => new SlotError(code, 'The dedicated test calculation or compile receipt could not be verified.')

function panel(page: Page, frame: string, authority: Authority) {
  return page.evaluateInFrame<Panel>(frame, authority.compile_status_js)
}

function actionExpression(origin: string, authority: Authority, baseline: string, model: Model, dispatch: boolean) {
  return '(async () => {' +
    'const expected = ' + JSON.stringify({ origin, guid: authority.calculation_guid, version: authority.version,
      method: authority.object_id, baseline, model, dispatch }) + ';' +
    String.raw `
    const registry = await (${monacoRegistrySource})(true)
    if (!registry.map) return false
    const url = new URL(location.href)
    if (url.origin !== expected.origin || url.pathname !== '/worker-space/index.html' ||
        JSON.stringify(url.searchParams.getAll('guid')) !== JSON.stringify([expected.guid]) ||
        JSON.stringify(url.searchParams.getAll('version')) !== JSON.stringify([expected.version])) return false
    const visible = node => node?.getClientRects().length &&
      node.checkVisibility({visibilityProperty:true,opacityProperty:true}) && !node.closest('[hidden],[aria-hidden=true]')
    const surfaces = [...registry.map.keys()].flatMap(editor => {
      const node = editor.getDomNode?.(), model = editor.getModel?.()
      if (!visible(node) || !node.matches('.code-editor-body .monaco-editor') || !model || model.isDisposed?.()) return []
      return [{node,model}]
    })
    const direct = surfaces.filter(({node}) => !surfaces.some(other => other.node !== node && other.node.contains(node)))
    if (direct.length !== 1) return false
    const model = direct[0].model
    if (('monaco:' + model.id + ':' + model.uri?.toString()) !== expected.model.identity ||
        model.getVersionId?.() !== expected.model.revision ||
        [...document.querySelectorAll('.monaco-editor-view .tab-un-save')].some(visible)) return false
    const method = [...document.querySelectorAll('.model-function-list-item:is(.active,.is-active) .model-function-list-item-text')].filter(visible)
    const controls = [...document.querySelectorAll('.wos-editor-complie')].filter(visible)
    const button = controls[0]
    if (method.length !== 1 || method[0].innerText.trim() !== expected.method || controls.length !== 1 ||
        button.matches(':disabled,[aria-disabled=true],[aria-busy=true]') || button.closest('[aria-busy=true]') ||
        [...document.querySelectorAll('.wos-editor-debug-stop')].some(visible)) return false
    const rect = button.getBoundingClientRect()
    let x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
    if (!button.contains(document.elementFromPoint(x,y))) return false
    let doc = document
    let anchor = button
    for (let view = window; ; view = view.parent) {
      const dialogs = [...doc.querySelectorAll('dialog[open],[role=alertdialog],[aria-modal=true],.el-message-box,.el-dialog')].filter(visible)
      const alerts = [...doc.querySelectorAll('.el-message,.el-notification,[role=alert]')].filter(visible)
      if (dialogs.some(node => !node.contains(anchor)) || alerts.some(node =>
          /会话失效|登录失效|全部失败|无法连接到云|未找到访问区域/.test(node.innerText))) return false
      if (view === view.top) break
      const owner = view.frameElement
      if (!visible(owner) || !owner.ownerDocument) return false
      const frameRect = owner.getBoundingClientRect()
      if (Math.abs(frameRect.width - owner.offsetWidth) > 1 || Math.abs(frameRect.height - owner.offsetHeight) > 1) return false
      x += frameRect.x + owner.clientLeft
      y += frameRect.y + owner.clientTop
      doc = owner.ownerDocument
      anchor = owner
      if (doc.elementFromPoint(x,y) !== owner) return false
    }
    ` +
    'const current = ' + authority.compile_status_js + ';' +
    'if (expected.baseline === "absent" ? current.rootCount !== 0 :' +
    'current.rootCount !== 1 || current.fingerprint !== expected.baseline) return false;' +
    'if (expected.dispatch) button.click(); return true; })()'
}

export async function compileBackend(page: Page, diagnostics: Diagnostics, origin: string, authority: Authority,
  consume: (before: Before) => Promise<Authority>, expected?: Expected) {
  // [伪代码-1] 冷读正确 worker、活动函数、源码与编译信息基线。
  // 原理：只从已冻结计算的原生 Monaco 读取完整源码 SHA，编译信息使用 WOS 公共 helper。
  if (expected && (expected.calculation_guid !== authority.calculation_guid || expected.method !== authority.object_id ||
      expected.worker_version !== authority.version || expected.sha256 !== authority.baseline_sha256 ||
      expected.utf8_bytes !== authority.baseline_bytes)) throw blocked('backend_compile_target_mismatch')
  const business = 'contract' in authority
  if (business && expected && expected.frame_id !== authority.cold_frame_id) throw blocked('backend_compile_target_mismatch')
  const readAuthority: EditorAuthority = business
    ? { ...authority, worker_version: authority.version, operation: 'read-business-method' }
    : { ...authority, worker_version: authority.version, operation: 'read-undo-no-save' }
  const editor = await inspectEditor(page, origin, { frame_id: business ? authority.cold_frame_id : expected?.frame_id }, readAuthority)
  if (typeof editor.revision !== 'number' || (expected && (editor.model_identity !== expected.model_identity ||
      (expected.revision !== undefined && editor.revision !== expected.revision) ||
      (expected.document !== undefined && editor.document !== expected.document)))) throw blocked('backend_compile_editor_changed')
  const model = { identity: editor.model_identity, revision: editor.revision }
  const observedModel = (current: typeof editor) => current.model_identity === model.identity && current.revision === model.revision &&
    current.document === editor.document
  const frame = editor.frame_id
  const stamp = page.observationStamp()
  const before = await panel(page, frame, authority)
  const baseline = before.rootCount === 0 ? 'absent' : before.fingerprint
  const act = async (dispatch: boolean) => {
    const current = page.observationStamp()
    if (page.dialog() || page.state().site_notice?.blocking || !current.ready || current.navigation !== stamp.navigation ||
        current.url !== stamp.url || !await page.evaluateInFrame<boolean>(frame, actionExpression(origin, authority, baseline, model, dispatch))) {
      throw blocked('backend_compile_target_changed_or_blocked')
    }
  }
  await act(false)
  const ready = await inspectEditor(page, origin, { frame_id: frame }, readAuthority)
  if (!observedModel(ready)) throw blocked('backend_compile_editor_changed')

  // [伪代码-2] 消耗单次编译票后执行原生编译控件的协议点击。
  // 原理：网络观察器在点击前限定当前 frame 和已冻结请求字段，原生按钮负责实际编译。
  const claimed = await consume({ fingerprint: baseline, frame_id: frame, model_identity: editor.model_identity })
  if (JSON.stringify(claimed) !== JSON.stringify(authority)) throw blocked('backend_compile_authority_changed')
  const immediate = await inspectEditor(page, origin, { frame_id: frame }, readAuthority)
  if (!observedModel(immediate)) throw blocked('backend_compile_editor_changed')
  const network = 'sdk_model_id' in authority
    ? await observeSdkCompile(page, diagnostics, origin, frame, authority.sdk_model_id, authority.version, () => act(true))
    : (await observeClick(page, diagnostics, '.wos-editor-complie', frame, authority.receipt, undefined, () => act(true))).status

  // [伪代码-3] 对比本轮新指纹并独立回读相同源码。
  // 原理：网络 ret=0 只代表动作归属，新 worker 编译成功才算通过。旧消息、失败和超时各自保留。
  const read = async () => {
    const current = page.observationStamp()
    if (page.dialog() || page.state().site_notice?.blocking || !current.ready ||
        current.navigation !== stamp.navigation || current.url !== stamp.url) {
      throw blocked('backend_compile_document_changed')
    }
    return panel(page, frame, authority)
  }
  const terminal = (current: Panel) => current.rootCount === 1 && current.fingerprint !== baseline &&
    (current.status === 'success' || current.status === 'error')
  const expires = Date.now() + 2000
  let current = await read()
  while (!terminal(current) && Date.now() < expires) {
    await delay(75)
    current = await read()
  }
  if (!terminal(current)) {
    await delay(250)
    current = await read()
  }
  const after = await inspectEditor(page, origin, { frame_id: frame }, readAuthority)
  if (!observedModel(after)) throw blocked('backend_compile_editor_changed')
  const compileStatus = terminal(current) && current.status === 'error' && (!business || network === 'receipt_confirmed') ? 'compile_error' :
    terminal(current) && current.status === 'success' && network === 'receipt_confirmed' ? 'compile_passed' : 'protocol_compile_inconclusive'
  const compileMessage = terminal(current) && current.status === 'error' && typeof current.text === 'string' && current.text.trim()
    ? current.text.trim().slice(0, 1500) : undefined
  return { status: compileStatus,
    frame_id: frame, compilation_status: current.status, before_fingerprint: baseline,
    fingerprint: current.fingerprint, source_sha256: after.sha256, network_receipt: network,
    dispatched: true, runtime_executed: false,
    ...(compileMessage ? { compile_message: compileMessage } : {}) }
}
