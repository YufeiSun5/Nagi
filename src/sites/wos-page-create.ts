import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { Diagnostics } from '../browser/diagnostics'
import type { Page } from '../browser/page'
import { SlotError } from '../slots/write-gate'

const plainName = z.string().min(1).max(160).regex(/^[^/\u0000-\u001f]+$/u)
const id = z.string().regex(/^[1-9][0-9]{0,23}$/)
const guid = z.uuid()
export const pageCreateAction = z.enum(['inspect', 'create', 'observe', 'reopen'])
export const pageCreateAuthority = z.object({
  page_name: plainName, parent_model: plainName, parent_guid: guid,
  description: z.string().max(800), page_type: z.literal('21'), model_type: z.literal(1005),
  page_model_id: id.optional(), page_model_guid: guid.optional(),
  platform_id: id.optional(), page_guid: guid.optional()
}).refine(a => Boolean(a.page_model_id) === Boolean(a.page_model_guid) &&
  Boolean(a.platform_id) === Boolean(a.page_guid) && (!a.page_guid || Boolean(a.page_model_guid)) &&
  (!a.page_model_guid || a.parent_guid !== a.page_model_guid) &&
  (!a.page_guid || a.page_model_guid !== a.page_guid && a.page_model_id !== a.platform_id))
type Authority = z.infer<typeof pageCreateAuthority>
type Action = z.infer<typeof pageCreateAction>
type Point = { x: number; y: number }
type Identity = { page_model_id: string; page_model_guid: string }
type Listed = {
  document: number; point: Point; create?: Point; edit?: Point; row_matches: number; native_matches: number;
  native_ready: boolean; native_complete: boolean; rows: number; total: number; identity?: Identity
}
type Form = { document: number; point: Point; confirm?: Point; empty: boolean; filled: boolean; parent_matches: boolean }
type Editor = Identity & { point: Point; document: number; platform_id: string; page_guid: string; blank: boolean;
  properties: { width: number; height: number; window_style: string } }
type FrameState = { list?: Listed; form?: Form; editor?: Editor; blocker?: Point }
type Located<T> = { frame: string; value: T }
type View = { list?: Located<Listed>; form?: Located<Form>; editor?: Located<Editor>; frames: string[] }
type Attempt = { ticket: string; authority: Authority; frames: string[]; cursor?: number; identity?: Identity }
const attempts = new WeakMap<Page, Attempt>()
const anchors = new WeakMap<Page, { authority: Authority; list: Located<Listed> }>()
const reject = (code: string) => new SlotError(code, 'The scoped WOS page creation state could not be verified.')
const originOf = (url?: string) => URL.parse(url ?? '')?.origin
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const listName = (a: Authority) => a.parent_guid + '页面精灵图管理_框架页面'
const inputValid = (text: unknown): text is string => typeof text === 'string'
const hasIdentity = (identity: Identity | undefined): identity is Identity =>
  Boolean(identity && id.safeParse(identity.page_model_id).success && guid.safeParse(identity.page_model_guid).success)
const sameIdentity = (left: Identity | undefined | false, right: Identity) => Boolean(left &&
  left.page_model_id===right.page_model_id && left.page_model_guid===right.page_model_guid)
const scopedIdentity = (a: Authority, identity: Identity) =>
  (!a.page_model_id || identity.page_model_id === a.page_model_id && identity.page_model_guid === a.page_model_guid) &&
  identity.page_model_guid !== a.parent_guid

function expression(authority: Authority, origin: string, fill = false) {
  // 原理：固定站点适配只读当前原生列表/表单/编辑器，填表仅调用原生两个字段的 setter 和事件。
  return `(() => {
    if (location.origin !== ${JSON.stringify(origin)}) return {}
    const a = ${JSON.stringify(authority)}, listPage = ${JSON.stringify(listName(authority))}
    const visible = node => !!(node?.isConnected && node.getClientRects().length &&
      node.checkVisibility({visibilityProperty:true,opacityProperty:true}))
    const all = (root, selector) => [...root.querySelectorAll(selector)].filter(visible)
    const hit = node => {
      if (!visible(node) || node.matches(':disabled,[aria-disabled=true]')) return undefined
      const bounds = node.getBoundingClientRect(), x=bounds.left+bounds.width/2, y=bounds.top+bounds.height/2
      return node.contains(document.elementFromPoint(x,y)) ? {x,y} : undefined
    }
    const surface = node => {
      const bounds=node.getBoundingClientRect()
      return {x:bounds.left+Math.min(16,bounds.width/2),y:bounds.top+Math.min(16,bounds.height/2)}
    }
    const text = node => node?.innerText?.trim()
    const pages = name => all(document,'[page-name]').filter(node=>node.getAttribute('page-name')===name)
    const buttons = (node, name) => all(node,'button').filter(el=>text(el)===name)
    const exactly = values => values.length===1 ? values[0] : undefined
    const primitive = value => value != null && typeof value==='object' ? value.value ?? value.text ?? value.label : value
    const ident = (row, names) => primitive(row?.[names[0]] ?? row?.[names[1]])
    const uuid = value => typeof value==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
    const nativeId = value => typeof value==='string' && /^[1-9][0-9]{0,23}$/.test(value) ||
      typeof value==='number' && Number.isSafeInteger(value) && value>0
    const describe = (modelId, modelGuid) => nativeId(modelId) && uuid(modelGuid)
      ? {page_model_id:String(modelId),page_model_guid:modelGuid} : undefined
    const repositoryVar = '当前数字孪生模型仓库GUID'
    const report={}
    const root=exactly(pages(listPage)), form=exactly(pages('页面精灵图_新建'))
    const modal=all(document,'.el-message-box__wrapper, [role=alertdialog], dialog[open]').find(node=>!form?.contains(node))
    const duplicates=pages(listPage).length>1 ? pages(listPage) : pages('页面精灵图_新建')
    if (modal || duplicates.length>1) return {blocker:surface(modal ?? duplicates[0])}
    const nativeView = node => node.querySelector('#pageView')?.__vue__
    if (root) {
      const rows=all(root,'.el-table__body-wrapper tbody > tr.el-table__row')
      const targets=rows.filter(row=>all(row,'.cell').some(cell=>text(cell)===a.page_name))
      const tables=all(root,'.el-table')
      const arrays=new Set(tables.flatMap(table=>{
        const v=table.__vue__ ?? table.__vueParentComponent?.proxy
        return [v?.data,v?._data?.data,v?.$props?.data,v?.store?.states?.data]
          .map(value=>Array.isArray(value)?value:value?.value).filter(Array.isArray)
      }))
      const table=arrays.size===1 ? [...arrays][0] : undefined
      const matches=table && table.length<=5000 ? table.filter(row=>ident(row,['$name','name'])===a.page_name) : []
      const identity=matches.length===1 ? describe(ident(matches[0],['$id','id']),ident(matches[0],['$guid','guid'])) : undefined
      const runtimeParent=nativeView(root)?.$Variable?.[repositoryVar]
      const create=hit(exactly(buttons(root,'新建'))), edit=targets.length===1 ? hit(exactly(buttons(targets[0],'编辑'))) : undefined
      const total=exactly(all(root,'.el-pagination__total'))
      const totalRows=Number(text(total)?.match(/([0-9]+)/)?.[1] ??
        root.innerText?.split('\\n').find(line=>/^共\\s*[0-9]+\\s*条$/.test(line.trim()))?.match(/[0-9]+/)?.[0] ?? NaN)
      const filter=all(root,'input[type=text],input[type=search],input:not([type])')
        .some(input=>!input.readOnly && !input.disabled && input.value.trim()!=='')
      const loading=all(root,'.el-loading-mask').length>0
      // 原理：只有当前完整列表能证明同名不存在，分页或空未挂载均不参与写入。
      if (runtimeParent==null || runtimeParent===a.parent_guid) report.list={document:performance.timeOrigin,
        point:create ?? edit ?? surface(root),create,edit,row_matches:targets.length,native_matches:matches.length,
        native_ready:Boolean(!loading && table && table.length<=5000),
        native_complete:Boolean(!filter && !loading && table && Number.isInteger(totalRows) && totalRows===table.length),
        rows:table?.length ?? -1,total:Number.isInteger(totalRows)?totalRows:-1,identity}
    }
    if (form) {
      const runtime=nativeView(form)?.$Variable
      const name=exactly(all(form,'input[type=text],input:not([type])')), desc=exactly(all(form,'textarea'))
      if (name && desc) {
        const parent_matches=runtime?.currentType==='page' && runtime?.[repositoryVar]===a.parent_guid
        const empty=name.value==='' && desc.value===''
        if (${fill} && empty && parent_matches && !name.disabled && !desc.disabled && !name.readOnly && !desc.readOnly) {
          for (const [node,value,proto] of [[name,a.page_name,HTMLInputElement.prototype],[desc,a.description,HTMLTextAreaElement.prototype]]) {
            Object.getOwnPropertyDescriptor(proto,'value').set.call(node,value)
            node.dispatchEvent(new Event('input',{bubbles:true}))
            node.dispatchEvent(new Event('change',{bubbles:true}))
          }
        }
        const confirm=hit(exactly(buttons(form,'确认')))
        report.form={document:performance.timeOrigin,point:confirm ?? surface(form),confirm,empty,
          filled:name.value===a.page_name && desc.value===a.description,parent_matches}
      }
    }
    const canvas=exactly(all(document,'#page_edit_view_area'))
    const v=canvas?.__vue__, store=v?.$store?.state
    const selected=store?.[v?.storeName?.dataStore]?.achievements, p=store?.[v?.storeName?.viewStore]?.pageData
    const version=selected?.guidVersion
    if (canvas && (!selected || !Array.isArray(p?.objects) || !version?.guid || !p?.pageProperty?.name)) return report
    if (canvas && (selected.type!==1005 || selected.FUType!=='21' || selected.runModelName!==a.page_name ||
        p.pageProperty?.name!==a.page_name || version?.version!==0 || !nativeId(version.id) || !uuid(version.guid))) {
      report.blocker=surface(canvas);return report
    }
    if (canvas) {
      const model=describe(selected.modeldbrepository?.id,selected.modeldbrepository?.guid)
      const modelGuid=selected.modeldbrepository?.guid
      const active=all(document,'button:has(i.custom-icon-save)');const point=hit(exactly(active)) ?? surface(canvas)
      // 原理：空白页可含平台默认布局层，只检查业务组件、变量和源码连接为空。
      const noBusiness = value => !value || typeof value!=='object' ||
        !String(value.prototypeName??'').startsWith('Element') && !value.script && Object.values(value).every(noBusiness)
      if (uuid(modelGuid)) report.editor={point,document:performance.timeOrigin,platform_id:String(version.id),page_guid:version.guid,
        page_model_id:model?.page_model_id??a.page_model_id,page_model_guid:modelGuid,
        blank:noBusiness(p.objects)&&noBusiness(p.linkMng)&&Array.isArray(p.variable)&&!p.variable.length&&
          Array.isArray(p.dataLink)&&!p.dataLink.length,
        properties:{width:Number(p.pageProperty?.pageSize?.width),height:Number(p.pageProperty?.pageSize?.height),window_style:p.pageProperty?.windowStyle}}
    }
    return report
  })()`
}

async function readState(page: Page, authority: Authority, origin: string): Promise<View> {
  const tree = await page.frameList()
  const same = new Set<string>()
  for (const frame of tree) {
    if (originOf(frame.url) === origin && (!frame.parentId || same.has(frame.parentId))) same.add(frame.id)
  }
  if (!same.has(tree[0]?.id) || page.dialog()) throw reject('page_create_surface_unverified')
  const results = await Promise.all([...same].map(async frame => ({
    frame, state: await page.evaluateInFrame<FrameState>(frame, expression(authority, origin))
      .catch(error => {
        if (error instanceof SlotError && error.code === 'frame_context_missing') return {} as FrameState
        throw error
      })
  })))
  const view: View = { frames:[...same] }
  for (const { frame, state } of results) {
    if (state.blocker && !(await page.frameOwnerHit(frame,origin,state.blocker)).code) throw reject('page_create_surface_unverified')
    for (const kind of ['list','form','editor'] as const) {
      const value = state[kind]
      if (!value || (await page.frameOwnerHit(frame, origin, value.point)).code) continue
      if (view[kind]) throw reject('page_create_surface_ambiguous')
      Object.assign(view, { [kind]: { frame, value } })
    }
  }
  return view
}

const absent = (list?: Located<Listed>): list is Located<Listed> => Boolean(list && list.value.native_ready &&
  list.value.native_complete && list.value.row_matches===0 && list.value.native_matches===0)
const observedIdentity = (list?: Located<Listed>) => list?.value.native_ready && list.value.row_matches===1 &&
    list.value.native_matches===1 && hasIdentity(list.value.identity) ? list.value.identity : undefined

function keyed(body: unknown, key: string, value: string) {
  const list = (body as { keyValueList?: unknown } | null)?.keyValueList
  if (!Array.isArray(list)) return
  const matches = list.filter(item => item?.key === key)
  return matches.length === 1 ? matches[0].value?.[value] : undefined
}

export function pageCreateRequest(payload: unknown, a: Authority) {
  const request = payload as { header?: { dataType?: unknown; commandID?: unknown }; data?: { input?: unknown } } | null
  if (request?.header?.dataType!==1001 || request.header.commandID!==513) return false
  const keys=keyed(request.data?.input,'datafields','stringArrayValue')?.stringArray
  const groups=keyed(request.data?.input,'datavalues','valueArray2DValue')?.arrays
  const values=groups?.[0]?.values
  const prefix=['$name','$description','$parentguid','$label1']
  const full=[...prefix,'$label2','$label3','$auType','$webAuType']
  if ((!equal(keys,prefix) && !equal(keys,full)) || !Array.isArray(groups) || groups.length!==1 ||
      !Array.isArray(values) || values.length<4 || values.length>keys.length ||
      !values.slice(0,4).every(value=>inputValid(value?.stringValue))) return false
  if (values[0].stringValue!==a.page_name || values[1].stringValue!==a.description || values[2].stringValue!==a.parent_guid) return false
  try {
    const tag=JSON.parse(values[3].stringValue)
    return tag?.FUType===a.page_type && tag?.type===a.model_type && Object.keys(tag).length===2
  } catch { return false }
}

export function pageCreateResponse(payload: unknown): Identity | undefined {
  const response = payload as { header?: { commandID?: unknown }; data?: { output?: unknown } } | null
  const output = response?.data?.output
  const errors=keyed(output,'errorcodes','int32ArrayValue')?.int32Array
  if (response?.header?.commandID!==513 || keyed(output,'ret','int32Value')!==0 ||
      !Array.isArray(errors) || errors.length!==1 || errors[0]!==0) return
  const ids=keyed(output,'ids','uint64ArrayValue')?.uint64Array
  const guids=keyed(output,'guids','stringArrayValue')?.stringArray
  if (!Array.isArray(ids) || ids.length!==1 || !Array.isArray(guids) || guids.length!==1) return
  const value=ids[0]
  if (typeof value!=='string' && !(typeof value==='number' && Number.isSafeInteger(value))) return
  const found={page_model_id:String(value),page_model_guid:guids[0]}
  return hasIdentity(found) ? found : undefined
}

async function currentReceipt(page: Page, journal: Diagnostics, origin: string, attempt: Attempt) {
  if (attempt.cursor===undefined) return
  const deadline=Date.now()+12000
  const matches=new Map<string, Promise<boolean>>()
  do {
    const { events,truncated } = journal.query(attempt.cursor,1200,page.id)
    const candidates=events.filter(event=>event.kind==='request' && event.url===origin+'/api/v1/Create' &&
      event.method==='POST' && event.request_id && event.frame_id && attempt.frames.includes(event.frame_id))
    if (truncated || candidates.length>12) return
    const requests=(await Promise.all(candidates.map(async event=>{
      const requestId=event.request_id!, frameId=event.frame_id!
      if (!matches.has(requestId)) matches.set(requestId,page.originalRequestJson(requestId,frameId)
        .then(data=>pageCreateRequest(data,attempt.authority)))
      return await matches.get(requestId) ? requestId : null
    }))).filter(Boolean)
    if (requests.length>1) return
    if (requests.length===1) {
      const requestId=requests[0]!
      const relevant=events.filter(event=>event.request_id===requestId)
      const response=relevant.find(event=>event.kind==='response')
      if (relevant.some(event=>event.kind==='failed') || response && response.status!==200) return
      if (response && relevant.some(event=>event.kind==='finished')) {
        const body=await page.responseBody(requestId,65536)
        if (body.status!=='available' || body.truncated || body.encoding!=='utf8') return
        try {
          const identity=pageCreateResponse(JSON.parse(body.body ?? ''))
          return hasIdentity(identity) && scopedIdentity(attempt.authority,identity) ? identity : undefined
        } catch { return }
      }
    }
    await delay(45)
  } while (Date.now()<deadline)
}

async function waitState<T>(page: Page, a: Authority, origin: string, match: (view: View) => T | undefined) {
  const deadline=Date.now()+9000
  do {
    if (page.state().site_notice?.code==='session_expired') throw reject('session_expired')
    const value=match(await readState(page,a,origin))
    if (value!==undefined) return value
    await delay(45)
  } while (Date.now()<deadline)
}

async function press(page: Page, frame: string, origin: string, point: Point | undefined, boundary?: () => void) {
  if (!point) throw reject('page_create_control_unverified')
  const owner=await page.frameOwnerHit(frame,origin,point)
  if (!owner.point || owner.code) throw reject('page_create_control_unverified')
  boundary?.()
  await page.point(owner.point.x,owner.point.y)
}

const editorResult = ({ frame,value }:Located<Editor>, a:Authority) => {
  if (!hasIdentity(value) || !scopedIdentity(a,value) || value.platform_id===value.page_model_id ||
      value.page_guid===value.page_model_guid || value.platform_id!==a.platform_id && Boolean(a.platform_id) ||
      value.page_guid!==a.page_guid && Boolean(a.page_guid)) throw reject('page_create_editor_identity_mismatch')
  return {status:'opened',frame_id:frame,page_model_id:value.page_model_id,page_model_guid:value.page_model_guid,
    page_name:a.page_name,parent_guid:a.parent_guid,model_type:a.model_type,version:0,
    platform_id:value.platform_id,page_guid:value.page_guid,blank:value.blank,properties:value.properties}
}
const unknown = {status:'outcome_unknown',receipt_confirmed:false} as const
const listResult = (a:Authority,list:Located<Listed>) => ({parent_guid:a.parent_guid,list_page:listName(a),
  frame_id:list.frame,total:list.value.total,list_complete:list.value.native_complete,target_count:list.value.row_matches})

export async function runPageCreate(page: Page, journal: Diagnostics, origin: string, a: Authority,
  action: Action, ticket: string | undefined, recheck: (dispatch?: boolean) => Promise<void>) {
  await recheck()
  const existing=attempts.get(page)
  if (action==='observe' || action==='create' && existing) {
    if (!existing || existing.ticket!==ticket || !equal(existing.authority,a)) return unknown
    if (action==='create') throw reject('page_create_already_attempted')
    return confirmCreated(page,journal,origin,existing,recheck)
  }
  const view=await readState(page,a,origin)
  const native=observedIdentity(view.list)
  if (action==='inspect') {
    if (view.editor) return editorResult(view.editor,a)
    if (view.list && native && scopedIdentity(a,native)) return {status:'listed',page_name:a.page_name,
      ...listResult(a,view.list),...native,list_verified:true}
    if (!view.form && absent(view.list)) {
      anchors.set(page,{authority:a,list:view.list})
      return {status:'absent',...listResult(a,view.list),list_verified:true}
    }
    throw reject('page_create_list_unverified')
  }
  if (action==='reopen') {
    if (!a.page_model_id || !a.page_model_guid || view.form || view.editor || !view.list || !native || !scopedIdentity(a,native)) {
      throw reject('page_create_list_unverified')
    }
    await recheck()
    const latest=await readState(page,a,origin)
    if (!latest.list || latest.list.frame!==view.list.frame || latest.list.value.document!==view.list.value.document ||
        !sameIdentity(observedIdentity(latest.list),native)) throw reject('page_create_list_unverified')
    // [伪代码-1] 滚动到同名唯一原生行，点击前重新核对同一列表和模型身份。
    // 原理：列表可循环利用 DOM 行。精确行选择器防重绑，原生对象标识防止同名数据漂移。
    const row = `[page-name=${JSON.stringify(listName(a))}] .el-table__body-wrapper tbody > tr.el-table__row`
    const guard = `(() => {
      const state = ${expression(a, origin)}
      const list = state.list
      return !state.blocker && !state.form && !state.editor && list?.document === ${latest.list.value.document} &&
        list.native_ready && list.native_complete && list.row_matches === 1 && list.native_matches === 1 &&
        list.identity?.page_model_id === ${JSON.stringify(native.page_model_id)} &&
        list.identity?.page_model_guid === ${JSON.stringify(native.page_model_guid)}
    })()`
    try {
      await page.click({role:'button',text:'编辑',within:{row_selector:row,cell_selector:'.cell',cell_text:a.page_name}},
        latest.list.frame,undefined,undefined,guard)
    } catch (error) {
      if (error instanceof SlotError && error.code==='target_not_interactable') throw reject('page_create_control_unverified')
      throw error
    }
    const opened=await waitState(page,a,origin,next=>next.editor)
    if (!opened) throw reject('page_create_editor_unverified')
    await recheck()
    return { ...editorResult(opened,a),list_verified:true,dispatched:true }
  }
  const anchor=anchors.get(page)
  if (!ticket || !anchor || !equal(anchor.authority,a) || a.page_model_id || view.editor || view.form ||
      !absent(view.list) || view.list.frame!==anchor.list.frame || view.list.value.document!==anchor.list.value.document ||
      view.list.value.rows!==anchor.list.value.rows) throw reject('page_create_baseline_conflict')
  // 原理：当前同父列表证明不存在，再用可见「新建」选择原生表单；真正提交由单次票据控制。
  await press(page,view.list.frame,origin,view.list.value.create)
  const form=await waitState(page,a,origin,next=>next.form?.value.parent_matches && next.form.value.empty ? next.form : undefined)
  if (!form) throw reject('page_create_form_unverified')
  await recheck()
  const filled=await page.evaluateInFrame<FrameState>(form.frame,expression(a,origin,true))
  if (filled.form?.document!==form.value.document || !filled.form.filled || !filled.form.parent_matches) {
    throw reject('page_create_form_unverified')
  }
  const latest=await readState(page,a,origin)
  if (!absent(latest.list) || !latest.form || latest.form.frame!==form.frame ||
      latest.form.value.document!==form.value.document || !latest.form.value.filled ||
      !latest.form.value.parent_matches || !latest.form.value.confirm) throw reject('page_create_form_unverified')
  const attempt={ticket,authority:a,frames:latest.frames} as Attempt
  await recheck(true)
  attempts.set(page,attempt)
  try { await press(page,form.frame,origin,latest.form.value.confirm,()=>{attempt.cursor=journal.cursor}) }
  catch { return unknown }
  return confirmCreated(page,journal,origin,attempt,recheck)
}

async function confirmCreated(page: Page, journal: Diagnostics, origin: string, attempt: Attempt, recheck: () => Promise<void>) {
  const a=attempt.authority
  const identity=attempt.identity ?? await currentReceipt(page,journal,origin,attempt)
  if (!identity) return unknown
  attempt.identity=identity
  const receipt={method:'POST',path:'/api/v1/Create',data_type:1001,command_id:513,name:a.page_name,
    description:a.description,parent_guid:a.parent_guid,page_type:a.page_type,model_type:a.model_type,
    ret:0,errorcodes:[0],http_status:200,correlated:true,...identity}
  const receiptOnly={status:'receipt_only',receipt_only:true,receipt_confirmed:true,list_verified:false,...identity,receipt}
  // 原理：会话失效后只接纳已归属于单次派发的回执。旧弹窗下的列表不能作为持久化证明。
  const expired=()=>page.state().site_notice?.code==='session_expired'
  if (expired()) return receiptOnly
  let listed: Located<Listed> | undefined
  try {
    listed=await waitState(page,a,origin,view=>!view.form && sameIdentity(observedIdentity(view.list),identity) ? view.list : undefined)
    if (expired()) return receiptOnly
    await recheck()
  } catch (error) {
    if (expired()) return receiptOnly
    throw error
  }
  return listed ? {status:'created',receipt_confirmed:true,list_verified:true,page_name:a.page_name,
    ...listResult(a,listed),...identity,receipt}
    : {status:'outcome_unknown',receipt_confirmed:true,list_verified:false,...identity}
}
