import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { Diagnostics } from '../browser/diagnostics'
import type { Page } from '../browser/page'
import { SlotError } from '../slots/write-gate'

const label = z.string().min(1).max(200)
const digits = z.string().regex(/^\d{1,24}$/)
const breakpoints = ['xs', 'sm', 'md', 'lg', 'xl'] as const
export const layoutAction = z.enum(['inspect', 'widen', 'save', 'observe-save', 'preview'])
export const layoutAuthority = z.object({
  object_id: label, page_id: digits, page_guid: z.uuid(), model_guid: z.uuid(), page_name: label,
  column_name: label, column_guid: z.string().regex(/^k?[a-f0-9-]{32,36}$/i).optional(),
  step: z.number().int().nonnegative(), expected_width: z.number().int().positive().max(1920),
  requested_width: z.number().int().positive().max(1920),
  breakpoints: z.tuple([z.literal('xs'), z.literal('sm'), z.literal('md'), z.literal('lg'), z.literal('xl')]),
  operation: z.literal('fixed-column-width'),
  translated_selects: z.array(label).max(3).optional(), preview_component: label.optional(),
  preview_mode: z.enum(['component-button','component-box']).optional(),
  recovered_save: z.literal(true).optional(), recovered_invariant_sha256: z.string().regex(/^[a-f0-9]{64}$/).optional()
}).refine(a => a.requested_width > a.expected_width && a.requested_width - a.expected_width <= 512
  && Boolean(a.recovered_save) === Boolean(a.recovered_invariant_sha256)
  && (!a.translated_selects || new Set(a.translated_selects).size === a.translated_selects.length))
type Authority = z.infer<typeof layoutAuthority>
type Action = z.infer<typeof layoutAction>
type Rect = [number, number, number, number]
type Snapshot = {
  editor: [number, number]; viewport: number[]; row: Rect; point: { x: number; y: number };
  savePoint?: { x: number; y: number };
  index: number; cols: { guid: string; strategy: string; widths: number[]; rect: Rect }[];
  invariant: { [key: string]: unknown }; scope: string
}
type Located = { frame: string; state: Snapshot; topSavePoint?: { x: number; y: number } }
type Probe = Snapshot | null | { rejected: string }
type Attempt = { authority: Authority; operation?: string; baseline: Located; widened?: Located; save?: { ticket: string; after?: number };
  stage: 'pending' | 'widened' | 'unknown-save' | 'saved' | 'previewing' | 'preview' }
const attempts = new WeakMap<Page, Attempt>()
const anchors = new WeakMap<Page, { authority: Authority; operation?: string; editor: Located }>()

const failed = (code: string) => new SlotError(code, 'The scoped WOS layout state or action could not be verified.')
const originOf = (url?: string) => URL.parse(url ?? '')?.origin
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, child]) => JSON.stringify(key) + ':' + canonical(child)).join(',') + '}'
  return JSON.stringify(value) ?? 'null'
}
const digest = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex')
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b)
const compact = (n: number) => Math.round(n * 1000) / 1000

function domExpression(authority: Authority, origin: string, write?: Snapshot) {
  // 原理：固定站点程序只读取或调用实际原生列方法，调用方从不提供表达式、选择器或任意 CSS。
  return `(() => {
    const a = ${JSON.stringify(authority)}, expected = ${JSON.stringify(write ? {
      editor: write.editor, scope: write.scope, widths: write.cols[write.index].widths
    } : null)}
    if (location.origin !== ${JSON.stringify(origin)}) return null
    const visible = e => e?.isConnected && e.getClientRects().length &&
      e.checkVisibility({visibilityProperty:true,opacityProperty:true})
    const reject = reason => expected ? false : {rejected:'layout_editor_'+reason}
    const roots = [...document.querySelectorAll('#page_edit_view_area')].filter(visible)
    if (!roots.length) return null
    if (roots.length !== 1) return reject('root_ambiguous')
    if ([...document.querySelectorAll('.v-modal,.el-message-box__wrapper')].some(visible)) {
      return reject('modal_open')
    }
    const root = roots[0], v = root.__vue__, store = v?.$store?.state
    const data = store?.[v?.storeName?.dataStore]?.achievements, page = store?.[v?.storeName?.viewStore]?.pageData
    if (!Number.isInteger(v?._uid) || !page?.objects || !v.comMap?.$Children) return reject('runtime_missing')
    if (data?.runModelName !== a.page_name || String(data?.guidVersion?.id) !== a.page_id ||
      data?.guidVersion?.guid !== a.page_guid || data?.modeldbrepository?.guid !== a.model_guid ||
      page.pageProperty?.name !== a.page_name) return reject('identity_mismatch')
    const instances = Object.values(v.comMap?.$Children ?? {})
    const cols = instances.filter(c => c?.col?.UIName === a.column_name)
    if (cols.length !== 1) return reject('column_ambiguous')
    const col = cols[0], guid = col.col.KSCGUID
    if (!guid || (a.column_guid && guid !== a.column_guid) || col.col.prototypeName !== 'RCol' ||
      col.col.widthStrategy !== 'fixedsize' || col.col.sameWidth !== true || col.col.lockWidthHeight) return reject('column_state_mismatch')
    const rows = instances.filter(c => c?.row?.colsManager?.some(x => x.KSCGUID === guid))
    if (rows.length !== 1 || !visible(rows[0].$el)) return reject('row_unavailable')
    const row = rows[0], ordered = row.row.colsManager.map(item => instances.filter(c => c?.col?.KSCGUID === item.KSCGUID))
    if (ordered.length < 2 || ordered.length > 32 || ordered.some(list => list.length !== 1 ||
      !visible(list[0].$el) || !row.$el.contains(list[0].$el))) return reject('row_membership_mismatch')
    const ids = ordered.map(list => list[0].col.KSCGUID)
    if (new Set(ids).size !== ids.length || !ids.includes(guid)) return reject('column_binding_mismatch')
    const rect = e => { const r = e.getBoundingClientRect(); return [r.x,r.y,r.width,r.height] }
    const native = ordered.map(list => { const c=list[0]; return {
      guid:c.col.KSCGUID,strategy:c.col.widthStrategy,
      widths:c.col.widthStrategy==='autosize' ? [] : a.breakpoints.map(k=>Number(c.col[k+'Width'])),rect:rect(c.$el)
    } })
    if(native.some(c=>c.widths.some(w=>!Number.isFinite(w)))) return reject('invalid_widths')
    const editor=[performance.timeOrigin,v._uid], scope=JSON.stringify([row.row.KSCGUID,ids])
    // 原理：用未被遮挡的画布核对编辑器归属，保存另行核对同文档内可真实点击的原生按钮。
    const hit = (e, samples) => {
      const [x,y,w,h] = rect(e)
      return samples.map(([fx,fy]) => ({x:x+w*fx,y:y+h*fy})).find(p => e.contains(document.elementFromPoint(p.x,p.y)))
    }
    const controls = [...document.querySelectorAll('button:has(i.custom-icon-save)')].filter(visible)
    if (controls.length !== 1) return reject('toolbar_unverified')
    const savePoint = !controls[0].matches(':disabled,[aria-disabled=true]') &&
      hit(controls[0],[[.5,.5],[.2,.5],[.8,.5],[.5,.2],[.5,.8]]) || undefined
    const point = hit(root,[[.5,.5],[.2,.4],[.8,.4],[.2,.7],[.8,.7],[.5,.2]]) ?? savePoint
    if (!point) return reject('surface_obscured')
    if (expected) {
      if (JSON.stringify(expected.editor)!==JSON.stringify(editor) || expected.scope!==scope ||
        JSON.stringify(expected.widths)!==JSON.stringify(native[ids.indexOf(guid)].widths)) return false
      const setter=col.$options?.methods?.setResponseColWidth
      if(typeof setter!=='function' || typeof col.setResponseColWidth!=='function') return false
      const implementation=Function.prototype.toString.call(setter)
      if (!implementation.includes('fixedsize') || !implementation.includes('sameWidth') ||
        !implementation.includes('calculateRowColsWidth') || !implementation.includes('xsWidth') ||
        !implementation.includes('xlWidth') || !native.some(c => c.strategy === 'autosize' && c.rect[2]>0)) return false
      col.setResponseColWidth('xl',a.requested_width)
      return true
    }
    const invariant = JSON.parse(JSON.stringify(page))
    const visit = x => {
      if (!x || typeof x!=='object') return
      if (x.KSCGUID===row.row.KSCGUID && x.prototypeName==='RRow') {
        delete x.contentWidth; delete x.warpCols
      }
      const existing = native.find(c=>c.guid===x.KSCGUID)
      if (existing && x.prototypeName==='RCol') for (const k of a.breakpoints) {
        delete x[k+'AutoWidth']
        if(existing.guid===guid || existing.strategy==='autosize') delete x[k+'Width']
      }
      Object.values(x).forEach(visit)
    }
    visit(invariant.objects)
    return {editor,viewport:[innerWidth,innerHeight,devicePixelRatio,visualViewport.scale],
      row:rect(row.$el),point,savePoint,index:ids.indexOf(guid),cols:native,invariant,scope}
  })()`
}

async function locate(page: Page, authority: Authority, origin: string, forSave = false): Promise<Located> {
  const frames = await page.frameList()
  if (originOf(frames[0]?.url) !== origin) throw failed('layout_editor_origin_mismatch')
  if (page.dialog()) throw failed('layout_editor_native_dialog_open')
  const sameOriginTree = (frame: typeof frames[number]): boolean => {
    for (let current: typeof frame | undefined = frame; current;) {
      if (originOf(current.url) !== origin) return false
      if (!current.parentId) return current.id === frames[0].id
      current = frames.find(item => item.id === current?.parentId)
    }
    return false
  }
  const expression = domExpression(authority, origin)
  const observed = await Promise.all(frames.filter(sameOriginTree).map(async frame => ({
    frame: frame.id, state: await page.evaluateInFrame<Probe>(frame.id, expression)
  })))
  const found = observed.filter(item => item.state !== null)
  if (!found.length) throw failed('layout_editor_root_missing')
  if (found.length > 1) throw failed('layout_editor_frame_ambiguous')
  const state = found[0].state!
  if ('rejected' in state) throw failed(state.rejected)
  const owner = await page.frameOwnerHit(found[0].frame, origin, state.point)
  if (owner.code) throw failed(owner.code)
  if (!forSave) return { frame: found[0].frame, state }
  if (!state.savePoint) throw failed('layout_editor_toolbar_obscured')
  const saveOwner = await page.frameOwnerHit(found[0].frame, origin, state.savePoint)
  if (!saveOwner.point || saveOwner.code) throw failed('layout_editor_toolbar_obscured')
  return { frame: found[0].frame, state, topSavePoint: saveOwner.point }
}

const activeSame = (a: Located, b: Located) => a.frame === b.frame && same(a.state.editor, b.state.editor) && a.state.scope === b.state.scope
const widths = (a: Located) => a.state.cols[a.state.index].widths
const exactWidth = (a: Located, width: number) => widths(a).every(value => value === width)
const near = (a: number, b: number, tolerance = 1.5) => Math.abs(a-b) <= tolerance

function geometryPlan(before: Snapshot, expected: number, requested: number) {
  const ratios = before.cols.flatMap((col, i) => i !== before.index && col.strategy === 'fixedsize' &&
    col.widths[0] > 0 && col.widths.every(width => width === col.widths[0]) ? [col.rect[2] / col.widths[0]] : [])
  if (!ratios.length || Math.min(...ratios) <= 0 || Math.max(...ratios) - Math.min(...ratios) > 0.012) return
  const scale = ratios.reduce((a,b)=>a+b,0)/ratios.length
  const delta = (requested - expected) * scale
  const trailing = before.cols.flatMap((col,i) => col.strategy==='autosize' ? [i] : [])
  if (!near(before.cols[before.index].rect[2], expected*scale) || trailing.length !== 1 ||
      trailing[0] <= before.index || before.cols[trailing[0]].rect[2] <= delta) return
  return {scale, delta, trailing:trailing[0]}
}

export function geometryChange(before: Snapshot, after: Snapshot, expected: number, requested: number) {
  const plan = geometryPlan(before,expected,requested)
  if (!plan || before.index !== after.index || before.cols.length !== after.cols.length || !same(before.viewport, after.viewport) ||
    !near(after.cols[after.index].rect[2], requested*plan.scale) || !before.row.every((v, i) => near(v, after.row[i]))) return false
  const {delta,trailing}=plan
  return before.cols.every((col,i) => {
    const now=after.cols[i]
    return col.guid===now.guid && col.strategy===now.strategy &&
      (i===before.index || i===trailing || same(col.widths,now.widths)) &&
      near(now.rect[0]-col.rect[0],i>before.index?delta:0) &&
      near(now.rect[2]-col.rect[2],i===before.index?delta:i===trailing?-delta:0) &&
      near(now.rect[1],col.rect[1]) && near(now.rect[3],col.rect[3])
  })
}

export function translationInvariant(before: Snapshot['invariant'], after: Snapshot['invariant'], allowed: string[]) {
  const collect = (value: unknown, key: string, result: Record<string,unknown>[]) => {
    if (!value || typeof value !== 'object') return
    const node = value as Record<string, unknown>
    if (node.UIName === key) result.push(node)
    Object.values(node).forEach(child => collect(child, key, result))
  }
  const current = structuredClone(after)
  for (const name of allowed) {
    const old: Record<string,unknown>[] = [], next: Record<string,unknown>[] = []
    collect(before.objects, name, old)
    collect(current.objects, name, next)
    const a=old[0], b=next[0]
    if (old.length !== 1 || next.length !== 1 || a.prototypeName !== 'ElementSelect' ||
      b.prototypeName !== 'ElementSelect' || typeof a.KSCGUID !== 'string' || a.KSCGUID !== b.KSCGUID) return false
    if (Object.hasOwn(a, 'langKeys') || !Object.hasOwn(b, 'langKeys')) continue
    if (typeof a.placeholder !== 'string' || a.loadingText !== '加载中' || a.noDataText !== '无数据' ||
      a.noMatchText !== '无匹配数据' || !Array.isArray(a.selectData)) return false
    const labels = a.selectData.map(option => option?.label)
    if (!labels.every(item => typeof item === 'string')) return false
    const expected = [...new Set([a.placeholder,a.loadingText,a.noDataText,a.noMatchText,...labels].filter(Boolean))]
    if (!same(b.langKeys, expected)) return false
    delete b.langKeys
  }
  return digest(before) === digest(current)
}

export function nativeUpdateRequest(payload: unknown, id: string) {
  const request = payload as { header?: { dataType?: unknown }; data?: { input?: unknown } } | null
  if (request?.header?.dataType !== 1103) return false
  return keyed(request.data?.input, 'modelType', 'int32Value') === 1005 &&
    String(keyed(request.data?.input, 'modelId', 'uint64Value')) === id &&
    keyed(request.data?.input, 'version', 'int32Value') === 0
}

export function nativeUpdateFileContent(payload: unknown) {
  const input = (payload as { data?: { input?: { keyValueList?: unknown } } } | null)?.data?.input
  const fields = input?.keyValueList
  if (!Array.isArray(fields) || fields.length > 48 || new Set(fields.map(row => row?.key)).size !== fields.length) return
  const columns = keyed(input, 'datafields', 'stringArrayValue')?.stringArray
  const groups = keyed(input, 'datavalues', 'valueArray2DValue')?.arrays
  const files = keyed(input, 'fileids', 'uint64ArrayValue')?.uint64Array
  if (!Array.isArray(files) || files.length !== 1 || !/^[1-9][0-9]{0,19}$/.test(String(files[0])) ||
      !Array.isArray(columns) || columns.length !== 1 || columns[0] !== '$data' ||
      !Array.isArray(groups) || groups.length !== 1 || !Array.isArray(groups[0]?.values) ||
      groups[0].values.length !== 1) return
  const cell = groups[0].values[0]
  const wire = cell?.binaryValue
  if (!cell || Object.keys(cell).length !== 1 || typeof wire !== 'string' ||
      wire.length === 0 || wire.length > 4 * Math.ceil(1_048_576 / 3)) return
  const bytes = Buffer.from(wire, 'base64')
  if (bytes.length > 1_048_576 || bytes.toString('base64') !== wire) return
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return
  }
}

export function nativeUpdateFieldKinds(payload: unknown) {
  const request = payload as { data?: { input?: { keyValueList?: unknown } } } | null
  const fields = request?.data?.input?.keyValueList
  if (!Array.isArray(fields) || fields.length > 48) return []
  return fields.flatMap(field => {
    if (typeof field?.key !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(field.key) ||
        !field.value || typeof field.value !== 'object' || Array.isArray(field.value)) return []
    const kinds = Object.keys(field.value).filter(key => /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key)).slice(0, 8).sort()
    return [{ key: field.key, kinds }]
  })
}

function keyed(body: unknown, key: string, value: string) {
  const list = (body as { keyValueList?: unknown } | null)?.keyValueList
  if (!Array.isArray(list)) return
  const matches = list.filter(item => item?.key === key)
  return matches.length === 1 ? matches[0].value?.[value] : undefined
}

async function saveSurface(page: Page, authority: Authority, origin: string) {
  const deadline = Date.now() + 2000
  do {
    try { return await locate(page, authority, origin, true) }
    catch (error) {
      if (!(error instanceof SlotError) || !['layout_editor_toolbar_obscured','layout_editor_surface_obscured',
        'layout_editor_modal_open','editor_frame_obscured'].includes(error.code)) throw error
    }
    await delay(40)
  } while (Date.now() < deadline)
  throw failed('layout_editor_toolbar_obscured')
}

export function nativeUpdateResponse(payload: unknown) {
  const output = (payload as { data?: { output?: unknown } } | null)?.data?.output
  const errors = keyed(output, 'errorcodes', 'int32ArrayValue')
  return keyed(output, 'ret', 'int32Value') === 0 && Array.isArray(errors?.int32Array) &&
    errors.int32Array.length > 0 && errors.int32Array.every((error: unknown) => error === 0)
}

export async function saveReceipt(page: Page, journal: Diagnostics, origin: string, frame: string, id: string, after: number,
  onVerifiedRequest?: (request: unknown) => void) {
  const deadline = Date.now() + 10000
  const observed = new Map<string, Promise<unknown>>()
  do {
    const { events, truncated } = journal.query(after, 1200, page.id)
    const updates = events.flatMap(event => event.kind==='request' && event.frame_id===frame && event.method==='POST' &&
      event.url===origin+'/api/v1/Update' && event.request_id ? [event.request_id] : [])
    if (truncated || updates.length>16 || new Set(updates).size!==updates.length) return false
    const matched = (await Promise.all(updates.map(async req => {
      if (!observed.has(req)) observed.set(req,page.originalRequestJson(req,frame))
      const request=await observed.get(req)
      return nativeUpdateRequest(request,id) ? {req,request} : null
    }))).filter(Boolean)
    if (matched.length>1) return false
    const verified=matched[0]
    if (verified) {
      const {req,request}=verified
      const relevant=events.filter(event=>event.request_id===req)
      const response=relevant.find(event=>event.kind==='response')
      if (relevant.some(event=>event.kind==='failed') || (response && response.status!==200)) return false
      if (response && relevant.some(event=>event.kind==='finished')) {
        const body=await page.responseBody(req,65536)
        if (body.status!=='available' || body.truncated || body.encoding!=='utf8') return false
        let response: unknown
        try { response=JSON.parse(body.body ?? '') } catch { return false }
        if (!nativeUpdateResponse(response)) return false
        onVerifiedRequest?.(request)
        return true
      }
    }
    await delay(50)
  } while(Date.now()<deadline)
  return false
}

export function exactPreview(url: string, origin: string, a: Pick<Authority,'page_id'|'page_guid'|'page_name'>) {
  const uri=URL.parse(url)
  if (!uri || uri.origin!==origin || !uri.hash.startsWith('#/#')) return false
  try {
    const route=JSON.parse(decodeURIComponent(uri.hash.slice(3)))
    return String(route.guidVersion?.id)===a.page_id && route.guidVersion?.guid===a.page_guid &&
      route.runModelName===a.page_name
  } catch { return false }
}

type Child = { id: string; ready: boolean; page: Page }
async function previewWidth(page: Page, origin: string, auth: Authority) {
  const stamp = page.observationStamp()
  if (!stamp.ready || !exactPreview(stamp.url,origin,auth)) return null
  const frames=await page.frameList()
  const selector=auth.preview_component ?? auth.column_name.replace(/_slot$/, '')
  const hits=await Promise.all(frames.filter(f=>originOf(f.url)===origin).map(frame =>
    page.evaluateInFrame<number | null | false>(frame.id,`(() => {
      if (location.origin!==${JSON.stringify(origin)}) return null
      const visible=e=>e && e.getClientRects().length && e.checkVisibility({visibilityProperty:true,opacityProperty:true})
      const roots=[...document.querySelectorAll('#pageView')].filter(visible)
      if (!roots.length) return null
      if (roots.length!==1 || roots[0].__vue__?.data?.pageProperty?.name!==${JSON.stringify(auth.page_name)}) return false
      if (innerWidth!==1920 || innerHeight!==1080 || devicePixelRatio!==1 || visualViewport.scale!==1) return false
      const nodes=[...roots[0].querySelectorAll('.'+CSS.escape(${JSON.stringify(selector)})+
        ${JSON.stringify(auth.preview_mode === 'component-box' ? '' : ' button')})].filter(visible)
      return nodes.length===1 ? nodes[0].getBoundingClientRect().width : false
    })()`).catch(() => false as const)))
  const matches=hits.filter(v=>v!==null)
  const now=page.observationStamp()
  return matches.length===1 && typeof matches[0]==='number' && same(stamp,now) && near(matches[0],auth.requested_width)
    ? matches[0] : null
}
const describe = (a:Located, auth:Authority, verifiedReference?: Located) => ({
  frame_id:a.frame, object_id:auth.object_id, column_guid:a.state.cols[a.state.index].guid, widths:widths(a),
  editor_width_css:compact(a.state.cols[a.state.index].rect[2]), same_editor:true,
  invariant_sha256:digest((verifiedReference ?? a).state.invariant)
})

export async function runLayout(page: Page, journal: Diagnostics, origin: string, authority: Authority, action: Action,
  ticket: string | undefined, operation: string | undefined, recheck: (dispatch?: boolean) => Promise<void>, children: () => Child[]) {
  await recheck()
  if (authority.recovered_save && action!=='preview') throw failed('layout_authorization_required')
  let current=attempts.get(page)
  if (action==='observe-save') {
    if (!current || !current.save || !current.widened || current.save.ticket!==ticket ||
        current.operation!==operation || !same(current.authority,authority)) throw failed('layout_save_outcome_unknown')
    if (current.save.after===undefined) return {status:'not_dispatched',dispatched:false,receipt_confirmed:false}
    if (current.stage==='unknown-save' && !await saveReceipt(page,journal,origin,current.widened.frame,authority.page_id,current.save.after)) {
      throw failed('layout_save_outcome_unknown')
    }
    if (page.state().site_notice?.code === 'session_expired') {
      // 会话失效后只读原操作已关联的响应；实际持久化仍需新登录后重开同一对象。
      await recheck()
      return {status:'saved',dispatched:true,receipt_confirmed:true,receipt_only:true,...describe(current.widened,authority)}
    }
    const saved=await locate(page,authority,origin)
    if (!activeSame(current.widened,saved) || !exactWidth(saved,authority.requested_width) ||
        !translationInvariant(current.widened.state.invariant,saved.state.invariant,authority.translated_selects??[])) {
      throw failed('layout_save_outcome_unknown')
    }
    await recheck()
    if (current.stage==='unknown-save') current.stage='saved'
    return {status:'saved',dispatched:true,receipt_confirmed:true,...describe(saved,authority,current.widened)}
  }
  const live=await locate(page, authority, origin)
  if (action==='inspect') {
    if (!exactWidth(live,authority.expected_width) && !exactWidth(live,authority.requested_width)) throw failed('layout_baseline_conflict')
    if (operation && exactWidth(live,authority.expected_width) &&
        !geometryPlan(live.state,authority.expected_width,authority.requested_width)) throw failed('layout_geometry_unsupported')
    if (current && !activeSame(current.baseline, live)) {
      if (current.stage!=='preview' || authority.page_guid!==current.authority.page_guid ||
          authority.column_name!==current.authority.column_name || !exactWidth(live,current.authority.requested_width)) {
        throw failed('layout_editor_changed')
      }
      attempts.delete(page)
      anchors.set(page,{authority,operation,editor:live})
      return {status:'verified',...describe(live,authority),same_editor:false,cold:true}
    }
    anchors.set(page,{authority,operation,editor:live})
    const reference = current?.widened && ['saved','preview'].includes(current.stage) &&
      translationInvariant(current.widened.state.invariant,live.state.invariant,current.authority.translated_selects??[])
      ? current.widened : undefined
    return {status:'verified',...describe(live,authority,reference),cold:false}
  }
  if (action==='widen') {
    if (current && (!activeSame(current.baseline,live) || !['saved','preview'].includes(current.stage) ||
      current.authority.step>=authority.step)) throw failed('layout_operation_already_started')
    const anchor=anchors.get(page)
    if (!anchor || anchor.operation!==operation || !same(anchor.authority,authority) || !activeSame(anchor.editor,live) ||
        digest(anchor.editor.state.invariant)!==digest(live.state.invariant)) throw failed('layout_baseline_conflict')
    if (!exactWidth(live,authority.expected_width)) throw failed('layout_baseline_conflict')
    if (!geometryPlan(live.state,authority.expected_width,authority.requested_width)) throw failed('layout_geometry_unsupported')
    const a:Attempt={authority,operation,baseline:live,stage:'pending'}
    await recheck(true)
    attempts.set(page,a)
    const checked=await locate(page,authority,origin)
    if (!activeSame(live,checked) || !exactWidth(checked,authority.expected_width) ||
        digest(checked.state.invariant)!==digest(live.state.invariant)) throw failed('layout_baseline_conflict')
    if (!geometryPlan(checked.state,authority.expected_width,authority.requested_width)) throw failed('layout_geometry_unsupported')
    if (!await page.evaluateInFrame(live.frame,domExpression(authority,origin,live.state))) throw failed('layout_outcome_unknown')
    const end=Date.now()+3000
    do {
      const changed=await locate(page,authority,origin)
      if (activeSame(live,changed) && exactWidth(changed,authority.requested_width) &&
        geometryChange(live.state,changed.state,authority.expected_width,authority.requested_width) &&
        digest(live.state.invariant)===digest(changed.state.invariant)) {
        await recheck()
        a.stage='widened'; a.widened=changed
        return {status:'widened',dispatched:true,...describe(changed,authority)}
      }
      await delay(40)
    } while(Date.now()<end)
    throw failed('layout_outcome_unknown')
  }
  if (authority.recovered_save) {
    const {recovered_save, recovered_invariant_sha256, ...original} = authority
    const anchor=anchors.get(page)
    if (current || !anchor || anchor.operation!==operation || !same(anchor.authority,original) || !activeSame(anchor.editor,live) ||
        !exactWidth(live,authority.requested_width) || digest(anchor.editor.state.invariant)!==recovered_invariant_sha256 ||
        digest(live.state.invariant)!==recovered_invariant_sha256) throw failed('layout_recovery_unverified')
    current={authority,operation,baseline:live,widened:live,stage:'saved'}
    attempts.set(page,current)
  }
  if (!current || current.operation!==operation || !same(current.authority,authority) || !activeSame(current.baseline,live) ||
      !exactWidth(live,authority.requested_width) || !current.widened) throw failed('layout_operation_not_verified')
  const unchanged = action==='save'
    ? digest(current.widened.state.invariant)===digest(live.state.invariant)
    : translationInvariant(current.widened.state.invariant,live.state.invariant,authority.translated_selects??[])
  if (!unchanged) {
    throw failed('layout_contents_changed')
  }
  if (action==='save') {
    if (current.stage!=='widened' || !ticket) throw failed('layout_save_already_started')
    current.save={ticket}
    const available=await saveSurface(page,authority,origin)
    if (!activeSame(live,available) || !exactWidth(available,authority.requested_width) ||
        digest(available.state.invariant)!==digest(live.state.invariant)) throw failed('layout_contents_changed')
    await recheck(true)
    current.stage='unknown-save'
    const checked=await saveSurface(page,authority,origin)
    if (!activeSame(live,checked) || !exactWidth(checked,authority.requested_width) ||
        digest(checked.state.invariant)!==digest(live.state.invariant)) throw failed('layout_contents_changed')
    if (!checked.topSavePoint) throw failed('layout_editor_toolbar_obscured')
    current.save.after=journal.cursor
    await page.point(checked.topSavePoint.x,checked.topSavePoint.y)
    if (!await saveReceipt(page,journal,origin,live.frame,authority.page_id,current.save.after)) throw failed('layout_save_outcome_unknown')
    const saved=await locate(page,authority,origin)
    if (!activeSame(live,saved) || !exactWidth(saved,authority.requested_width) ||
      !translationInvariant(live.state.invariant,saved.state.invariant,authority.translated_selects??[])) throw failed('layout_save_outcome_unknown')
    await recheck()
    current.stage='saved'
    return {status:'saved',dispatched:true,receipt_confirmed:true,...describe(saved,authority,current.widened)}
  }
  if (current.stage!=='saved') throw failed('layout_preview_already_started')
  const prior = new Set(children().map(child=>child.id))
  if (prior.size>=2) throw failed('layout_preview_limit')
  await recheck(true)
  current.stage='previewing'
  await page.click({role:'button',text:'预览'},live.frame)
  const end=Date.now()+10000
  do {
    const opened=children().filter(child=>!prior.has(child.id))
    if (opened.length>1) throw failed('layout_preview_unverified')
    const target=opened[0]
    const measured=target?.ready ? await previewWidth(target.page,origin,authority) : null
    if (target && measured!==null) {
      const after=await locate(page,authority,origin)
      if (!activeSame(live,after) || !exactWidth(after,authority.requested_width) ||
        !translationInvariant(live.state.invariant,after.state.invariant,authority.translated_selects??[])) throw failed('layout_editor_changed')
      await recheck()
      current.stage='preview'
      return {status:'previewed',dispatched:true,preview_page_id:target.id,opener_page_id:page.id,
        preview_width_css:compact(measured),...describe(after,authority,current.widened),
        ...(authority.recovered_save ? {recovered_save:true,same_editor:false} : {})}
    }
    await delay(50)
  } while(Date.now()<end)
  throw failed('layout_preview_unverified')
}
