import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { Page } from '../browser/page'
import { SlotError } from '../slots/write-gate'

const selector = z.string().min(1).max(512)
const name = z.string().max(150)
export const calculationPropertyAction = z.enum(['inspect','validate','apply','restore'])
export const calculationPropertyAuthority = z.object({
  object_id: z.literal('INagiEditorProbe'), calculation_guid: z.uuid(),
  calculation_id: z.string().regex(/^\d+$/), model_guid: z.uuid(),
  frame_path: z.string().startsWith('/').max(512).refine(value => !/[?#]/.test(value)),
  list_selector: selector, row_name_selector: selector, dialog_selector: selector, name_selector: selector, kind_selector: selector,
  kind_value: z.string().min(1).max(150), expected_name: name.min(1), requested_name: name,
  temporary_name: z.string().regex(/^INagiEditorProbe_Rt_[a-f0-9]{12}$/), confirm_label: z.literal('确定')
})
type Authority = z.infer<typeof calculationPropertyAuthority>
type View = { code?: string; dialog_open?: boolean; row_matches?: number; point?: {x:number;y:number}
  cancel?: {x:number;y:number}; invalid_notices?: number; observed_name?: string; native_name?: string; id_matches?: boolean;
  original_count?: number; temporary_count?: number; listed_name?: string; open?: {x:number;y:number};
  list_name?: string; scoped_name?: string; id_source?: 'native' | 'frozen-worker-properties';
  facts?: Record<string, boolean | number> }
type Scratch = { current: string; next: string }
type OpenedDialog = { key: string; capture: boolean }
const invalidNameMessage = '名称只能包含中文、英文、数字和下划线，请重新输入'
const noticeCountScript = `[...document.querySelectorAll('.el-message__content')].filter(node =>
  node.getClientRects().length && node.checkVisibility({visibilityProperty:true,opacityProperty:true}) &&
  node.innerText.trim()===${JSON.stringify(invalidNameMessage)}).length`

async function observe(page: Page, frame: string, origin: string, authority: Authority, expected: string,
  edit?: Scratch, opened?: OpenedDialog, settlingFrom?: string) {
  return page.evaluateInFrame<View>(frame, `(() => {
    const approved = ${JSON.stringify(authority)}
    const expected = ${JSON.stringify(expected)}
    const change = ${JSON.stringify(edit ?? null)}
    const opened = ${JSON.stringify(opened ?? null)}
    const settlingFrom = ${JSON.stringify(settlingFrom ?? null)}
    if (location.origin !== ${JSON.stringify(origin)} || location.pathname !== approved.frame_path) return {code:'property_frame_mismatch'}
    const visible = node => node?.getClientRects().length && !node.closest('[hidden]') &&
      node.checkVisibility({visibilityProperty:true,opacityProperty:true})
    const managersFor = nodes => {
      const components = nodes.flatMap(node=>[node?.__vue__,node?.__vueParentComponent?.proxy])
      const candidates = components.flatMap(vue=>[vue,vue?._data,vue?.$data,
        (vue?.comMap??vue?._data?.comMap??vue?.$data?.comMap)?.$Children?.PageView])
      return [...new Set(candidates.map(candidate=>candidate?.variableMng)
        .filter(manager=>typeof manager?.getVarByName==='function'))]
    }
    const read = (manager,field) => manager?.getVarByName(field)?.getValue?.()
    const modelRoots = [...document.querySelectorAll('[page-name]')].filter(node=>visible(node)&&
      node.getAttribute('page-name')===approved.model_guid+'自定义计算建模_框架页面')
    const modelRoot = modelRoots.length===1?modelRoots[0]:undefined
    const lists = modelRoot ? [...modelRoot.querySelectorAll(approved.list_selector)].filter(visible) : []
    const names = lists.flatMap(list => [...list.querySelectorAll(approved.row_name_selector)])
    const visibleNames = [...new Set(names)].filter(visible).map(node=>node.innerText.trim())
    const count = name => visibleNames.filter(value=>value === name).length
    const original_count = count(approved.object_id), temporary_count = count(approved.temporary_name)
    const listed = original_count + temporary_count === 1 ? original_count ? approved.object_id : approved.temporary_name : undefined
    const listManagers = managersFor([modelRoot])
    const listManager = listManagers.length===1?listManagers[0]:undefined
    let data=read(listManager,'queryDatas')
    for(let i=0;i<2&&typeof data==='string';i++) {
      try { data=JSON.parse(data) } catch { data=undefined }
    }
    const modelGuid = read(listManager,'当前数字孪生模型仓库GUID')
    const tables = modelRoot ? [modelRoot,...modelRoot.querySelectorAll('.el-table')]
      .filter(table=>table.matches('.el-table')&&visible(table)&&lists.some(row=>table.contains(row))) : []
    const table = tables.length===1?tables[0]:undefined
    const tableVue = table?.__vue__ ?? table?.__vueParentComponent?.proxy
    const tableArrays = [...new Set([tableVue?.data,tableVue?.$props?.data,tableVue?.store?.states?.data]
      .map(value=>Array.isArray(value)?value:value?.value).filter(Array.isArray))]
    const scalar = value => value!=null&&typeof value==='object' ? value.value ?? value.text ?? value.label : value
    const plain = value => typeof value==='string' && value.includes('<') ?
      new DOMParser().parseFromString(value,'text/html').body.textContent.trim() : String(value??'').trim()
    const kindMatches = row => {
      const indices=[row?.kindindex,row?.kindIndex].map(value=>plain(scalar(value))).filter(Boolean)
      if (indices.some(index=>/^\\d+$/.test(index)&&index!=='2006')) return false
      const label=plain(scalar(row?.kindtype))
      return indices.some(index=>index==='2006'||index===approved.kind_value) || label===approved.kind_value
    }
    const recordsFor = records => records.length<=5000?records.filter(row=>scalar(row?.guid)===approved.calculation_guid):[]
    const queryRecords = Array.isArray(data)?recordsFor(data):[]
    const actualTables = tableArrays.map(recordsFor)
    const tableRecords = [...new Set(actualTables.filter(matches=>matches.length===1).map(matches=>matches[0]))]
    const sourceConflict = queryRecords.length>1 || actualTables.some(records=>records.length>1)
    const records = [...new Set([...tableRecords,...queryRecords])]
    const consistent = records.length>0 && records.every(row=>plain(scalar(row.name))===listed && kindMatches(row) &&
      (scalar(row.id??row.ID)==null || String(scalar(row.id??row.ID))===approved.calculation_id))
    const listId = records.map(row=>scalar(row.id??row.ID)).find(value=>value!=null)
    const modelMatches = !!modelRoot && (modelGuid==null || modelGuid===approved.model_guid)
    const differentGuid = !!listed && [...tableArrays,...(Array.isArray(data)?[data]:[])].some(rows=>rows.length<=5000 &&
      rows.some(row=>plain(scalar(row?.name))===listed && scalar(row?.guid)!=null && scalar(row.guid)!==approved.calculation_guid))
    const scopedName = listed && modelMatches && !sourceConflict && !differentGuid && (!records.length || consistent) ? listed : undefined
    const listName = scopedName && consistent ? scopedName : undefined
    const evidence={list_name:listName,scoped_name:scopedName,id_source:listName?(listId==null?'frozen-worker-properties':'native'):undefined,
      original_count,temporary_count,facts:{model_roots:modelRoots.length,list_rows:lists.length,name_cells:names.length,
        native_tables:tables.length,native_table_arrays:tableArrays.length,table_calculation_matches:tableRecords.length,
        runtime_manager:!!listManager,records_available:Array.isArray(data),repository_present:modelGuid!=null,
        repository_matches:modelGuid===approved.model_guid,page_name_matches:!!modelRoot,calculation_matches:queryRecords.length,
        duplicate_native_record:sourceConflict,different_guid_for_name:differentGuid,
        native_name_matches:!!listed&&records.length>0&&records.every(row=>plain(scalar(row.name))===listed),
        kind_matches:records.length>0&&records.every(kindMatches),
        id_available:listId!=null,id_matches:listId!=null&&String(listId)===approved.calculation_id}}
    const rowMatches = count(expected || listed)
    const label = value => value?.replace(/\\s+/g,'')
    const where = nodes => {
      if(nodes.length !== 1) return undefined
      const r = nodes[0].getBoundingClientRect(), x=r.left+r.width/2, y=r.top+r.height/2
      return nodes[0].contains(document.elementFromPoint(x,y)) ? {x,y} : undefined
    }
    const dialogs = [...document.querySelectorAll(approved.dialog_selector)].filter(visible)
    if (!dialogs.length) {
      const rows = lists.filter(row => [...row.querySelectorAll(approved.row_name_selector)]
        .filter(node=>visible(node)&&node.innerText.trim()===listed).length===1)
      const controls = rows.length===1 ? [...rows[0].querySelectorAll('button,[role=button]')].filter(node=>visible(node)&&
        !node.matches(':disabled,[aria-disabled=true]')&&label(node.getAttribute('aria-label')||node.innerText)==='属性') : []
      const open = where(controls)
      return {...evidence,dialog_open:false,row_matches:rowMatches,listed_name:listed,open,
        facts:{...evidence.facts,dialogs:0,property_controls:controls.length,property_clickable:!!open}}
    }
    const facts = {...evidence.facts,dialogs:dialogs.length}
    const failure = code => ({...evidence,code,dialog_open:true,facts})
    if (dialogs.length !== 1) return failure('property_dialog_unverified')
    const container = dialogs[0]
    if (opened?.capture && listName===approved.expected_name && !Object.hasOwn(window,opened.key)) {
      Object.defineProperty(window,opened.key,{value:new WeakRef(container),configurable:true})
    }
    const linked = !!opened && window[opened.key]?.deref()===container && listName===approved.expected_name
    facts.dialog_linked = linked
    const pageSelector = '[page-name="自定义计算建模_属性弹窗"]'
    const pages = [...new Set([container.closest(pageSelector), ...container.querySelectorAll(pageSelector)])].filter(visible)
    facts.dialog_pages = pages.length
    if (pages.length !== 1) return failure(linked && pages.length===0 ? 'property_field_pending' : 'property_native_page_unverified')
    const dialog = container.closest('.el-dialog') ?? container
    const runtimes = [pages[0],container,dialog,...pages[0].querySelectorAll('[component-name],[com-name],.page-view')].slice(0,100)
    const managers = managersFor(runtimes)
    const rawRecords = managers.map(manager=>read(manager,'customFuncInfo')).filter(record=>record!=null)
    const objects = rawRecords.map(record=>{
      if(typeof record!=='string') return record
      try { return JSON.parse(record) } catch { return null }
    })
    const repos = managers.flatMap(manager=>[read(manager,'当前工厂模型仓库GUID'),
      read(manager,'当前数字孪生模型仓库GUID')]).filter(repository=>repository!=null)
    const ids = objects.map(info=>scalar(info?.id??info?.ID)).filter(id=>id!=null)
    const nativeNames = objects.map(info=>scalar(info?.name))
    facts.dialog_manager = managers.length>0
    facts.dialog_managers = managers.length
    facts.dialog_record = objects.length>0
    facts.dialog_guid_matches = facts.dialog_record && objects.every(info=>scalar(info?.guid)===approved.calculation_guid)
    facts.dialog_kind_matches = facts.dialog_record && objects.every(kindMatches)
    facts.dialog_repository_present = repos.length>0
    facts.dialog_repository_matches = facts.dialog_repository_present && repos.every(repository=>repository===approved.model_guid)
    facts.dialog_id_present = ids.length>0
    facts.dialog_id_matches = facts.dialog_id_present && ids.every(id=>String(id)===approved.calculation_id)
    const nameFields = [...pages[0].querySelectorAll(approved.name_selector)].filter(visible)
    const kinds = [...pages[0].querySelectorAll(approved.kind_selector)].filter(visible)
    facts.dialog_name_fields = nameFields.length
    facts.dialog_kind_fields = kinds.length
    const input = nameFields[0]
    const kind = kinds[0]
    const kindValue = kind instanceof HTMLInputElement ? kind.value : kind?.innerText.trim()
    const nativeName = nativeNames[0]
    const control = name => {
      const matches = [...dialog.querySelectorAll('button,[role=button]')].filter(node => visible(node) &&
        !node.matches(':disabled,[aria-disabled=true]') && label(node.getAttribute('aria-label') || node.innerText) === name)
      return where(matches)
    }
    const point = control(approved.confirm_label), cancel = control('取消')
    facts.confirm_clickable = !!point
    facts.cancel_clickable = !!cancel
    facts.dialog_name_editable = nameFields.length === 1 && input instanceof HTMLInputElement &&
      input.type === 'text' && !input.readOnly && !input.matches(':disabled')
    facts.dialog_kind_field_matches = kinds.length === 1 && kindValue === approved.kind_value
    facts.dialog_kind_field_empty = kinds.length===1 && (!kindValue ||
      (kind instanceof HTMLInputElement && kindValue===kind.placeholder))
    facts.dialog_name_field_empty = input instanceof HTMLInputElement && !input.value
    facts.dialog_name_matches_row = !!scopedName && nativeNames.length>0 && nativeNames.every(name=>name===scopedName)
    facts.dialog_name_matches_input = input instanceof HTMLInputElement && input.value === nativeName
    if (!scopedName || (facts.dialog_record && (!facts.dialog_guid_matches || !facts.dialog_kind_matches)) ||
        (facts.dialog_repository_present && !facts.dialog_repository_matches) ||
        (facts.dialog_id_present && !facts.dialog_id_matches)) return failure('property_object_unverified')
    if (!facts.dialog_name_editable || kinds.length !== 1) {
      return failure(linked && nameFields.length<=1 && kinds.length<=1 && (!nameFields.length || !kinds.length) ?
        'property_field_pending' : 'property_field_unverified')
    }
    if (!facts.dialog_kind_field_matches) {
      return failure(linked && !facts.dialog_record && facts.dialog_kind_field_empty ? 'property_field_pending' : 'property_identity_drift')
    }
    if (facts.dialog_record && (!nativeNames.every(name=>
      [scopedName,approved.requested_name].includes(name)) || new Set(nativeNames).size!==1)) {
      return failure('property_identity_drift')
    }
    if (!facts.dialog_record && !facts.dialog_linked && expected) return failure('property_native_page_unverified')
    if (linked && !facts.dialog_record && expected===approved.expected_name && !change && settlingFrom===null &&
        (!input.value || !point || !cancel) && (!input.value || input.value===expected)) return failure('property_field_pending')
    if (change) {
      if (input.value !== change.current) return failure('property_identity_drift')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      if (!setter) return failure('property_field_unverified')
      setter.call(input, change.next)
      for (const type of ['input','change','blur']) input.dispatchEvent(new Event(type,{bubbles:true}))
    }
    if (input.value !== (expected || nativeName || scopedName)) {
      return failure(settlingFrom!==null && (!input.value || input.value===settlingFrom) ?
        'property_field_pending' : 'property_identity_drift')
    }
    return {...evidence,facts,dialog_open:true,row_matches:rowMatches,observed_name:input.value,
      native_name:nativeName ?? (facts.dialog_linked ? listName : undefined),
      invalid_notices:${noticeCountScript},point,cancel,id_matches:facts.dialog_id_matches}
  })()`)
}

async function sameOriginAncestors(page: Page, frame: string, origin: string) {
  const frames = await page.frameList()
  const ancestors: string[] = []
  for (let current = frames.find(item => item.id === frame); current?.parentId;) {
    current = frames.find(item => item.id === current!.parentId)
    if (!current?.url.startsWith(origin + '/')) break
    ancestors.push(current.id)
  }
  return ancestors
}

export async function runCalculationProperty(page: Page, frame: string, origin: string, authority: Authority,
  action: z.infer<typeof calculationPropertyAction>, recheck: () => Promise<void>, consume: () => Promise<void>) {
  const reject = (code: string) => new SlotError(code, 'The approved native property state could not be verified.')
  const stamp = page.observationStamp()
  await recheck()
  const inspect = action === 'inspect'
  const activeName = inspect ? '' : authority.expected_name
  let initial = await observe(page, frame, origin, authority, activeName)
  const blocked = (status: string, view: View) => ({status,settled:false,dispatched:false,frame_id:frame,
    diagnostic_code:view.code,facts:view.facts,original_count:view.original_count,temporary_count:view.temporary_count})
  if (inspect) {
    const dialogVerified = initial.dialog_open && initial.facts?.dialog_name_matches_row === true
    const verifiedName = initial.code ? undefined : initial.list_name ?? (dialogVerified ? initial.scoped_name : undefined)
    if (!verifiedName) return blocked('not_found_in_range', initial)
    await recheck()
    return { status:'verified', settled:true, frame_id:frame, model_guid:authority.model_guid, calculation_guid:authority.calculation_guid,
      calculation_id:authority.calculation_id, id_source:initial.id_matches ? 'native' : initial.id_source ?? 'frozen-worker-properties',
      kind_index:2006, name:verifiedName,facts:initial.facts,
      original_count:initial.original_count, temporary_count:initial.temporary_count }
  }
  const linkedDialog = {key:'__nagiDialog_'+randomUUID(),capture:false}
  const readCurrent = (expected: string, edit?: Scratch, settlingFrom?: string) =>
    observe(page,frame,origin,authority,expected,edit,linkedDialog,settlingFrom)
  const changeName = async (current: string, next: string) => {
    let state = await readCurrent(next, {current,next}, current)
    const deadline = Date.now()+3500
    while (state.code==='property_field_pending' && Date.now()<deadline) {
      await delay(45)
      state = await readCurrent(next, undefined, current)
    }
    return state
  }
  try {
    const allowed = action === 'validate' ? authority.expected_name === authority.object_id &&
      authority.requested_name === authority.object_id + '-Invalid' :
      action === 'apply' ? authority.expected_name === authority.object_id && authority.requested_name === authority.temporary_name :
      authority.expected_name === authority.temporary_name && authority.requested_name === authority.object_id
    if (!allowed) return blocked('property_transition_unverified', initial)
    const send = async (point: {x:number;y:number}) => {
      const hit = await page.frameOwnerHit(frame, origin, point)
      if (hit.code || !hit.point || page.observationStamp().navigation !== stamp.navigation) throw reject('property_control_unverified')
      await page.point(hit.point.x,hit.point.y)
    }
    if (!initial.code && !initial.dialog_open) {
      if (!initial.open || initial.scoped_name !== activeName) {
        return blocked('property_list_unverified', initial)
      }
      await recheck()
      await send(initial.open)
      linkedDialog.capture = initial.list_name === activeName
      const openDeadline = Date.now()+3500
      do {
        initial = await readCurrent(activeName)
        if (initial.dialog_open && !initial.code) break
        if (initial.code && initial.code !== 'property_field_pending') break
        await delay(45)
      } while(Date.now()<openDeadline)
    }
    if (initial.code || !initial.dialog_open || (activeName && initial.native_name !== activeName)) {
      return blocked(initial.code ?? 'property_object_unverified', initial)
    }
    if (initial.row_matches !== 1 || initial.scoped_name !== authority.expected_name || !initial.point) {
      return blocked('property_transition_unverified', initial)
    }
    const after = await changeName(authority.expected_name, authority.requested_name)
    if (after.code || !after.point) return blocked(after.code ?? 'property_confirm_unverified', after)
    const hit = await page.frameOwnerHit(frame, origin, after.point)
    if (hit.code || !hit.point) throw reject('property_confirm_unverified')
    const ancestors = action === 'validate' ? await sameOriginAncestors(page,frame,origin) : []
    const readAncestorNotices = () => Promise.all(ancestors.map(id => page.evaluateInFrame<number | null>(id,
      `location.origin===${JSON.stringify(origin)} ? ${noticeCountScript} : null`).catch(() => null)))
    const originalNotices = await readAncestorNotices()
    try { await consume() } catch (error) {
      await changeName(authority.requested_name,authority.expected_name).catch(() => undefined)
      throw error
    }
    const check = await readCurrent(authority.requested_name)
    if (check.code || !check.point || check.point.x !== after.point.x || check.point.y !== after.point.y ||
        page.observationStamp().navigation !== stamp.navigation) throw reject(check.code ?? 'property_confirm_unverified')
    try { await page.point(hit.point.x, hit.point.y) }
    catch { return { status:'outcome_unknown',dispatched:null,frame_id:frame } }
    const deadline = Date.now() + 3500
    do {
      const current = await readCurrent(authority.requested_name).catch(() => undefined)
      if (!current) break
      const ancestorNotices = current.dialog_open && ancestors.length ? await readAncestorNotices() : []
      const freshNotice = (current.invalid_notices ?? 0) > (check.invalid_notices ?? 0) ||
        ancestorNotices.some((count,index) => count != null && originalNotices[index] != null && count > originalNotices[index]!)
      if (action === 'validate' && current.dialog_open && freshNotice && page.observationStamp().navigation===stamp.navigation) {
        const restored = await changeName(authority.requested_name,authority.expected_name)
        if (restored.observed_name !== authority.expected_name || !restored.cancel) {
          return { status:'validation_restore_unverified',dispatched:true, frame_id:frame, cancelled:false }
        }
        const cancel = await page.frameOwnerHit(frame, origin, restored.cancel)
        const verified = await readCurrent(authority.expected_name)
        if (cancel.code || !cancel.point || !verified.cancel || verified.cancel.x !== restored.cancel.x ||
            verified.cancel.y !== restored.cancel.y) {
          return { status:'validation_restore_unverified',dispatched:true,frame_id:frame,cancelled:false }
        }
        await page.point(cancel.point.x,cancel.point.y)
        const until = Date.now()+1600
        do {
          const closed = await readCurrent(authority.expected_name)
          if (!closed.code && !closed.dialog_open && closed.row_matches === 1) return {
            status:'validation_rejected',validation_code:'invalid_name',dispatched:true,frame_id:frame,cancelled:true
          }
          await delay(40)
        } while (Date.now()<until)
        return {status:'validation_restore_unverified',dispatched:true,frame_id:frame,cancelled:false}
      }
      if (action !== 'validate' && !current.dialog_open && !current.code && current.row_matches === 1) {
        return { status:'updated_readback_pending',dispatched:true,frame_id:frame,original_guid_verified:true }
      }
      await delay(45)
    } while (Date.now() < deadline)
    return { status:'outcome_unknown',dispatched:true,frame_id:frame }
  } finally {
    if (linkedDialog.capture) {
      await page.evaluateInFrame(frame,`delete window[${JSON.stringify(linkedDialog.key)}]`).catch(() => undefined)
    }
  }
}
