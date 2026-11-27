import { setTimeout as delay } from 'node:timers/promises'
import { inflateSync } from 'node:zlib'
import { z } from 'zod'
import type { Page, SocketFrameObservation } from '../browser/page'
import { SlotError } from '../slots/write-gate.ts'
import { rootGroupLabel } from './wos-modeling.ts'
import { rowField, rowValue, stageNativeRow, type RowStage } from './wos-table-row.ts'

const label = z.string().min(1).max(160).regex(/^[^/\u0000-\u001f]+$/u)
const field = z.object({
  name: z.string().regex(/^[A-Za-z_][A-Za-z_0-9]{0,63}$/).refine(name => !['createobject', 'kindindex'].includes(name.toLowerCase())),
  type: z.string().min(1).max(40).regex(/^[A-Za-z][A-Za-z0-9_ ]*$/),
  value: z.string().min(1).max(256),
  description: z.string().min(1).max(160)
}).strict()
const rowBaselineField = field.extend({
  name: z.string().regex(/^[A-Za-z_\u4e00-\u9fa5][A-Za-z_0-9\u4e00-\u9fa5]{0,63}$/u)
    .refine(name=>!['createobject','kindindex'].includes(name.toLowerCase())),
  value: z.string().max(256),
  description: z.string().max(160)
})
const nativeTypes = ['Bool', 'Int8', 'Int16', 'Int32', 'Int64', 'Uint8', 'Uint16', 'Uint32', 'Uint64',
  'Float', 'Double', 'Decimal', 'String', 'Blob', 'DateTime']
const unique = (values: string[]) => new Set(values).size === values.length
const lower = (value: string) => value.toLowerCase()
export const tableMode = z.enum(['inspect', 'create', 'observe', 'inspect-batch', 'batch', 'observe-batch',
  'variable-probe', 'variable-observe', 'variable-restore',
  'component-row-inspect', 'component-row-probe', 'component-row-observe'])
  .describe('单行能力 component-row-bool 支持原生布尔编辑器和空默认字段，支持锁定当前活动页。')
export const tableAuthority = z.object({
  group: z.literal(rootGroupLabel), parent_model: label, parent_guid: z.uuid(),
  parent_id: z.string().regex(/^[1-9][0-9]{0,23}$/), table_name: label,
  description: z.string().max(800), form: z.literal('计划'), non_production: z.literal(true),
  field_profile: z.literal('business').optional(),
  member_write_mode: z.literal('native-batch').optional(),
  variable_test: z.strictObject({field:field.shape.name, original_description:field.shape.description,
    marker:z.string().regex(/^[a-f0-9]{12,24}$/)}).optional(),
  row_test: z.strictObject({before:rowField,after:rowField,expected_page:z.number().int().min(1).optional()}).refine(test =>
    Object.keys(test.before).some(key=>test.before[key as keyof typeof test.before]!==test.after[key as keyof typeof test.after])).optional(),
  fields: z.array(rowBaselineField).min(1).max(200)
}).strict().refine(a => unique(a.fields.map(item => lower(item.name))) &&
  // [伪代码-3] 约束写入页码并允许完整分页基线参与单行校验。
  // 原理：单行路由只写 row_test 的目标，完整字段清单供前后比对及分页验证。
  (a.member_write_mode === 'native-batch' ? a.field_profile === 'business' : Boolean(a.row_test) || a.fields.length <= 40) &&
  (Boolean(a.row_test) || a.fields.every(item=>field.safeParse(item).success)) &&
  (!a.row_test || a.field_profile==='business' && !a.variable_test && !a.member_write_mode) &&
  (!a.variable_test || !a.member_write_mode && a.fields.some(item=>item.name===a.variable_test?.field &&
    item.description===a.variable_test.original_description)) &&
  (a.field_profile === 'business' || (a.fields.length >= 14 && unique(a.fields.map(item => lower(item.type))))) &&
  a.fields.every(item => {
    const type = lower(item.type)
    if (type === 'bool') return /^(true|false)$/.test(item.value)
    if (type === 'datetime') return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(item.value)
    if (/^(u?int\d+|decimal)$/.test(type)) return /^-?(0|[1-9]\d*)$/.test(item.value)
    if (type === 'float' || type === 'double') return /^-?\d+(\.\d+)?$/.test(item.value) && Number.isFinite(Number(item.value))
    return true
  }))

type Authority = z.infer<typeof tableAuthority>
type Field = z.infer<typeof field>
type Point = { x: number; y: number }
type Member = Field & { native_type: number }
type PageScope = { surface?: Point; name: string; document: number }
type List = PageScope & { complete: boolean; count: number; target: number; planned: boolean }
type Form = PageScope & { parent: boolean; kind: boolean; shape: string; createObject: boolean | null; table: string; description: string }
type Members = PageScope & { rows: Member[]; total: number; plan: boolean; sameMount: boolean }
type Frame = { group?: string; parent?: boolean; blocker?: Point; failed?: boolean; list?: List; form?: Form;
  members?: Members; target?: Point; options?: string[]; selected?: boolean; batch?: BatchResult;
  variable?: {status:'ready'|'changed'; candidateVisible?:boolean; rows?:Member[]}; componentRow?: RowStage }
type Located<T> = { frame: string; state: T }
type Action = { key: string; row?: string; value?: string; selectText?: boolean; fields?: BatchField[] }
type Proof = { rows: Member[]; native_types: string[] }
type Attempt = { authority: Authority; ticket: string; dispatched: boolean; stage: string; proof?: Proof }
const attempts = new WeakMap<Page, Map<string, Attempt>>()
type BatchField = Field & { nativeType: number; valueKind: string; nativeValue: string | number | boolean }
type BatchResult = { status: 'ready' | 'accepted' | 'rejected'; ret?: number; errorcode?: string }
type BatchWire = {function:string; requestId:string; requestSeq:number; ackSeq:number; resultSeq:number; requestAt:string; resultAt:string}
type BatchAttempt = { authority: Authority; ticket: string; frame: string; dispatched: boolean; result?: BatchResult;
  proof?: Proof; wire?: BatchWire }
const batchAttempts = new WeakMap<Page, Map<string, BatchAttempt>>()
type VariableOutcome = {
  status:'verified'|'outcome_unknown'; field:string; table_target:string; parent_model:string; parent_guid:string;
  parent_id:string; table_name:string; form:'计划'; setterObserved:boolean; markerPersisted?:boolean;
  nativeWrites:{function:string;requestSeq:number;markerSeen:boolean}[];
  before_rows:Member[]; after_rows?:Member[]; cold_rows?:Member[]; reopened?:boolean;
  coldDescription?:string; originalDescription?:string; restored?:boolean; mode?:string; reason?:string;
  network:{covered:boolean;write_methods:string[];readReceipt?:{requestSeq:number;resultSeq:number}}
}
type VariableAttempt = {authority: Authority; ticket: string; outcome?: VariableOutcome}
const variableAttempts = new WeakMap<Page, Map<string, VariableAttempt>>()
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const reject = (code: string) => new SlotError('table_experiment_' + code, 'The exact WOS table experiment state could not be verified.')
const formPage = '业务数据_新建_页面'
const memberSuffix = '业务数据_成员框架_页面'
const memberPage = '业务数据_成员列表_页面'

type NativeObject = Record<string, unknown>
const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? value as NativeObject : undefined

function unpack(value: unknown): unknown {
  const map = object(value)
  if (!map) return value
  if (Array.isArray(map.keyValueList)) return Object.fromEntries(map.keyValueList.flatMap(entry => {
    const item = object(entry)
    return typeof item?.key === 'string' ? [[item.key, unpack(item.value)]] : []
  }))
  const [key, payload] = Object.entries(map)[0] ?? []
  if (key === 'valueArrayValue') return (object(payload)?.values as unknown[] | undefined)?.map(unpack)
  if (key === 'stringDictionaryArrayValue') return (object(payload)?.keyValueList as unknown[] | undefined)?.map(unpack)
  if (key === 'stringDictionaryValue') return unpack(payload)
  if (key === 'dateTimeValue') return payload
  return payload
}

function nativePacket(frame: SocketFrameObservation) {
  if (!frame.diagnostic || Buffer.byteLength(frame.payload) > 262_144) return undefined
  try {
    const decoded = frame.opcode === 1 ? frame.payload : frame.opcode === 2
      ? inflateSync(Buffer.from(frame.payload,'base64'),{maxOutputLength:262_144}).toString() : ''
    const packet = object(JSON.parse(decoded))
    const header = object(packet?.header), data = object(packet?.data)
    if (header && data) return {header,data}
  } catch { /* 本页协议之外的帧不参与当前业务回执。 */ }
}

function batchMemberValues(rows: unknown, fields: BatchField[]) {
  if (!Array.isArray(rows) || rows.length!==fields.length) return false
  return rows.every((entry,i) => {
    const row = object(entry), field = fields[i]
    if (row?.name!==field.name || row.description!==field.description || row.valuetype!==field.nativeType) return false
    if (field.valueKind==='datetime') {
      const parts = String(field.nativeValue).split(/[- :]/).map(Number)
      const date = object(row.value)
      return Boolean(date && ['year','month','day','hour','minute','second'].every((key,index)=>date[key]===parts[index]))
    }
    if (field.valueKind==='float') return typeof row.value==='number' && Math.fround(row.value)===Math.fround(Number(field.nativeValue))
    return row.value===field.nativeValue
  })
}

function captureBatchWire(page: Page, a: Authority, fields: BatchField[]) {
  type Position = NonNullable<SocketFrameObservation['diagnostic']>
  const method = 'IImportBusObjModelMember'
  let request: {id:string; connection:string; position:Position} | undefined
  let ack: Position | undefined
  let result: BatchWire | undefined
  let invalid = false
  const stop = page.observeSocketFrames(frame => {
    const position=frame.diagnostic, packet=nativePacket(frame)
    if (!position || !packet || invalid) return
    const {header,data}=packet
    const id=String(header.requestID)
    if (frame.sent && header.commandID===28944) {
      const input=object(unpack(data.input))
      if (input?.funcname!==method) return
      const params=Array.isArray(input.params)&&input.params.length===1?object(input.params[0]):undefined
      if (request || !/^[1-9][0-9]{0,19}$/.test(id) || input.name!=='业务数据建模_配置后台' ||
          input.identifiertype!==2 || params?.equipmentspacetimeguid!==a.parent_guid ||
          params.businessobjectmodelname!==a.table_name || params.modeltype!==1012 || params.update!==false ||
          !batchMemberValues(params.members,fields)) { invalid=true; return }
      request={id,connection:frame.connection,position}
    } else if (!frame.sent && request?.id===id && request.connection===frame.connection) {
      if (header.commandID===28944 && header.packetType===2) {
        if (ack || position.seq<=request.position.seq || object(unpack(data.output))?.ret!==0) {invalid=true;return}
        ack=position
      } else if (header.commandID===28945 && header.packetType===3) {
        const reply=object(unpack(data.input)), business=object(reply?.returndata)
        if (result || !ack || position.seq<=ack.seq || reply?.ret!==0 || String(business?.errorcode)!=='0') {invalid=true;return}
        result={function:method,requestId:id,requestSeq:request.position.seq,ackSeq:ack.seq,resultSeq:position.seq,
          requestAt:request.position.at,resultAt:position.at}
      }
    }
  })
  return {stop, get result() { return invalid?undefined:result }}
}

export function projectNativeBatchFields(fields: Field[]): BatchField[] {
  // [伪代码-1] 按冻结类型投影成员及默认值。
  // 原理：使用原生成员导入的类型编码。对超范围数值明确拒绝，避免静默钳制。
  const numericRanges: Record<string, readonly [number, number]> = {
    int8: [-128, 127], int16: [-32768, 32767], int32: [-2147483648, 2147483647],
    uint8: [0, 255], uint16: [0, 65535], uint32: [0, 4294967295],
  }
  return fields.map(field => {
    const type = lower(field.type), nativeType = nativeTypes.findIndex(label => lower(label) === type) + 1
    if (type === 'string') return { ...field, nativeType, valueKind: 'string', nativeValue: field.value }
    if (type === 'bool' && /^(?:true|false)$/.test(field.value))
      return { ...field, nativeType, valueKind: type, nativeValue: field.value === 'true' }
    if (['int64', 'uint64', 'decimal'].includes(type) && /^-?(?:0|[1-9][0-9]*)$/.test(field.value)) {
      const value = BigInt(field.value)
      const limit = type === 'decimal' ? 79228162514264337593543950335n : type === 'int64' ? 9223372036854775807n : 18446744073709551615n
      const minimum = type === 'uint64' ? 0n : type === 'int64' ? -9223372036854775808n : -limit
      if (value >= minimum && value <= limit) return { ...field, nativeType, valueKind: 'string', nativeValue: field.value }
    }
    if (type === 'datetime' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(field.value))
      return { ...field, nativeType, valueKind: type, nativeValue: field.value }
    const value = Number(field.value), range = numericRanges[type]
    if (range && Number.isInteger(value) && value >= range[0] && value <= range[1] ||
        ['float', 'double'].includes(type) && Number.isFinite(value) && (type === 'double' || Number.isFinite(Math.fround(value))))
      return { ...field, nativeType, valueKind: type, nativeValue: value }
    throw reject('batch_field_type_or_value_invalid')
  })
}

function expression(a: Authority, origin: string, action?: Action, expected?: PageScope) {
  return String.raw`(() => {
    if (location.origin !== ${JSON.stringify(origin)}) return {}
    const a = ${JSON.stringify(a)}, action = ${JSON.stringify(action ?? null)}, expected = ${JSON.stringify(expected ?? null)}
    const typeNames = ${JSON.stringify(nativeTypes)}
    const visible = e => e?.getClientRects().length && e.checkVisibility({visibilityProperty:true,opacityProperty:true})
    const all = (e,s) => e ? [...e.querySelectorAll(s)].filter(visible) : []
    const one = a => a.length === 1 ? a[0] : undefined
    const txt = e => (e?.innerText ?? '').trim()
    const pages = all(document,'[page-name]')
    const pageName = e => e.getAttribute('page-name')
    const managers = (root, includeHidden=false) => {
      if (!root) return []
      const children = includeHidden ? [...root.querySelectorAll('*')] : all(root,'*')
      return [...new Set([root,...children.filter(e=>e.closest('[page-name]')===root)]
        .map(e=>e.__vue__?.variableMng).filter(v=>v))]
    }
    const value = (sources,key) => {
      const values = new Set()
      for (const source of sources) for (const entry of source.getAll()) {
        if (entry.objectToJson().varName===key) values.add(entry.getValue())
      }
      if (values.size===1) return [...values][0]
    }
    const read = (root,key) => value(managers(root),key)
    const hit = (e,scroll=false) => {
      if (!visible(e) || e.closest(':disabled,[aria-disabled=true],.is-disabled')) return undefined
      if (scroll) e.scrollIntoView({block:'nearest',inline:'nearest'})
      const r=e.getBoundingClientRect(), x=r.x+r.width/2, y=r.y+r.height/2
      return e.contains(document.elementFromPoint(x,y)) ? {x,y} : undefined
    }
    const surface = e => {
      if (!e) return undefined
      const r=e.getBoundingClientRect(), w=document.documentElement.clientWidth, h=document.documentElement.clientHeight
      if (r.right<=0 || r.bottom<=0 || r.left>=w || r.top>=h) return undefined
      return {x:(Math.max(r.left,0)+Math.min(r.right,w))/2,y:(Math.max(r.top,0)+Math.min(r.bottom,h))/2}
    }
    const scope = e => ({surface:surface(e), name:pageName(e), document:performance.timeOrigin})
    const buttons = (root,names) => one(all(root,'button,[role=button]').filter(e=>names.includes(txt(e))))
    const total = e => Number(txt(one(all(e,'.el-pagination__total'))).match(/^共\s*(\d+)\s*条$/)?.[1] ?? NaN)
    const result = {}
    const modeling = pages.filter(p=>pageName(p)==='建模系统_框架页面')
    const shell = one(modeling)
    const modelRoot = one(all(shell,'[page-name]').filter(p=>pageName(p)===a.parent_model))
    const activeTab = one(all(shell,'[role=tab].is-active').filter(tab=>txt(tab)===a.parent_model))
    // 原理：模型页签是原生编辑框架的别名。仓库三项身份必须来自该页签内同一个原生变量管理器。
    const modelPage = one(all(modelRoot,'[page-name]').filter(p=>pageName(p)==='数字孪生模型编辑_框架页面'))
    const identityKeys = ['数字孪生建模时空仓库Name','数字孪生建模时空仓库GUID','数字孪生建模时空仓库ID']
    const modelManagers = [...new Set([...managers(modelRoot,true),...managers(modelPage,true)])].filter(source=>
      source.getAll().some(entry=>identityKeys.includes(entry.objectToJson().varName)))
    const parent = one(modelManagers)
    // 分组页可能因切换页签而隐藏。把该页的组名和组 GUID 与当前模型原生分组 GUID 绑定。
    const groupPages = [...(shell?.querySelectorAll('[page-name]') ?? [])].filter(p=>
      ['管控单元建模','数字孪生建模_框架页面'].includes(pageName(p)))
    const groupManagers = groupPages.flatMap(p=>managers(p,true)).filter(source=>source.getAll().some(entry=>
      ['当前模型分组名称','当前模型分组guid'].includes(entry.objectToJson().varName)))
    const group = one([...new Set(groupManagers)])
    const groupGuid = group && value([group],'当前模型分组guid')
    const groupName = (group && value([group],'当前模型分组名称')) ?? ''
    const parentMatches = Boolean(activeTab && parent && typeof groupGuid==='string' && groupGuid &&
      value([parent],'分组GUID')===groupGuid &&
      value([parent],identityKeys[0])===a.parent_model && value([parent],identityKeys[1])===a.parent_guid &&
      value([parent],identityKeys[2])===a.parent_id)
    if (modeling.length) {
      result.group = groupName
      result.parent = parentMatches
    }
    const verified = groupName===a.group && parentMatches
    // 返回数据管理会重新挂载列表并改变页名前缀。父身份已核验，列表仍须提供同一仓库 GUID。
    const listSuffix = '业务数据建模_框架页面'
    const formName = ${JSON.stringify(formPage)}, memberSuffix = ${JSON.stringify(memberSuffix)}
    const containers = [all(verified ? modelRoot : undefined,'[page-name]').filter(p=>pageName(p).endsWith(listSuffix)),
      pages.filter(p=>pageName(p)===formName),pages.filter(p=>pageName(p).endsWith(memberSuffix))]
    const [list,form,members] = containers.map(one)
    const member = one(all(members,'[page-name]').filter(p=>pageName(p)===${JSON.stringify(memberPage)}))
    const modal = all(document,'.el-message-box__wrapper,[role=alertdialog],dialog[open]').find(e=>!form?.contains(e))
    if (modal || containers.some(v=>v.length>1)) result.blocker = surface(modal ?? containers.find(v=>v.length>1)[0])
    result.failed = all(document,'.el-message--error,.el-notification.error,[role=alert]').some(e=>
      /更新失败|新建失败|修改失败|无效的日期时间/.test(txt(e)))
    if (!verified) return result
    const rows = e => all(e,'.el-table__body-wrapper tbody > tr.el-table__row')
    const input = e => one(all(e,'input:not([type=checkbox]):not([type=hidden]),textarea'))
    const columns = e => [...e.cells]
    const column = (e,title) => {
      const headlines = all(e,'.el-table__header-wrapper thead th')
      const matches = headlines.flatMap((th,i)=>txt(th)===title?[i]:[])
      return one(matches)
    }
    const byName = (e,key) => rows(e).filter(row=>{
      const cell = columns(row)[column(e,'名称')]
      return input(cell)?.value===key || txt(cell)===key
    })
    let control, options, root, rowGuard
    if (list && read(list,'当前数字孪生模型仓库GUID')===a.parent_guid) {
      const data = read(list,'全部模型成员信息'), matches = Array.isArray(data) ? data.filter(v=>v?.name===a.table_name) : []
      const visibleRows = byName(list,a.table_name)
      const filter = all(list,'input[type=search],input[type=text]').some(e=>!e.closest('.el-table,.el-pagination') && !e.disabled && !e.readOnly && e.value.trim())
      const ready = !all(list,'.el-loading-mask').length
      const planned = matches.length===1 && matches[0].type===1012 && matches[0].morphology?.value===a.form &&
        matches[0].description===a.description
      result.list = {...scope(list), complete:ready && !filter && Array.isArray(data) && data.length===total(list),
        count:Array.isArray(data)? data.length : -1, target:Math.max(matches.length,visibleRows.length), planned}
      if (action?.key==='new' && result.list.complete && !result.list.target && !form && !members) {
        root=list; control=buttons(list,['新建'])
      }
      if (action?.key==='open' && result.list.complete && planned && visibleRows.length===1 && !form && !members) {
        root=list; control=buttons(visibleRows[0],['编辑']); rowGuard=()=>one(byName(list,a.table_name))?.contains(control)
      }
    }
    if (form) {
      const name = one(all(form,'input[placeholder="请输入名称"]')), desc = one(all(form,'textarea'))
      const check = one(all(form,'label.el-checkbox')), checkInput = check?.querySelector('input[type=checkbox]')
      const shape = one(all(form,'.el-select input[placeholder="请选择"]'))
      const kind = read(form,'模型类型')===3
      const parent = read(form,'业务模型GUID')===a.parent_guid
      result.form = {...scope(form),parent,kind,shape:shape?.value ?? '',createObject:checkInput?.checked ?? null,
        table:name?.value ?? '',description:desc?.value ?? ''}
      if (parent && name && desc) {
        root=form
        if (action?.key==='kind' && !kind) control=one(all(form,'.element-card').filter(e=>txt(e)==='业务事'))
        if (kind && action?.key==='shape') control=shape
        if (kind && action?.key==='uncheck' && checkInput?.checked && txt(check)==='创建对象') control=check
        if (kind && action?.key==='table' && name.value==='') control=name
        if (kind && action?.key==='description' && desc.value==='') control=desc
        if (action?.key==='confirm' && kind && shape?.value===a.form && checkInput?.checked===false &&
          name.value===a.table_name && desc.value===a.description) control=buttons(form,['确定','确认'])
        if (kind && action?.key==='form-option') {
          const menus=all(document,'body > .el-popper, .el-select-dropdown')
          const choices=menus.map(menu=>all(menu,'li.el-select-dropdown__item'))
            .filter(items=>items.map(txt).join('|')==='实时|历史|计划')
          // Nested legacy containers may resolve to the exact same option elements.
          const uniqueChoices=choices.filter((items,i)=>choices.findIndex(other=>other[0]===items[0])===i)
          options=one(uniqueChoices)
        }
      }
    }
    if (members && member && read(member,'当前模型GUID')===a.parent_guid &&
        read(member,'数据模型名称')===a.table_name && read(member,'数据模型类型')===1012) {
      const model = read(members,'当前行模型信息'), data = read(member,'全部成员信息')
      const plan = model?.type===1012 && model?.name===a.table_name && model?.morphology?.value===a.form
      const scalar = value => ['number','string','boolean'].includes(typeof value) ? String(value) : ''
      const readRows = Array.isArray(data) && data.length===total(member) && !all(member,'.el-loading-mask').length
      const normalize = rows => rows.map(r=> {
        const displayed = input(columns(one(byName(member,r.name)) ?? {cells:[]})[column(member,'类型')])?.value
        const type = typeNames[r.valuetype-1] ?? displayed ?? String(r.valuetype)
        const payload = r.value?.value ?? r.value
        const field = a.fields.find(f=>f.name===r.name)
        const dataValue = scalar(payload)
        const value = type==='DateTime' && dataValue!==field?.value && payload!=null ? (() => {
          const time = new Date(payload)
          if (Number.isNaN(time.getTime())) return dataValue
          const part = n => String(n).padStart(2,'0')
          return time.getFullYear()+'-'+part(time.getMonth()+1)+'-'+part(time.getDate())+' '+part(time.getHours())+':'+part(time.getMinutes())+':'+part(time.getSeconds())
        })() : dataValue
        return {name:r.name,type,value,description:scalar(r.description),native_type:r.valuetype}
      })
      const normalized = readRows ? normalize(data) : []
      const mountKey = Symbol.for('nagi.wos_table_experiment.previous_member_mount')
      const sameMount = window[mountKey]?.deref() === member
      if (action?.key==='back' && expected?.name===pageName(members) && expected.document===performance.timeOrigin) {
        window[mountKey] = new WeakRef(member)
      }
      result.members = {...scope(members), rows:normalized, total:readRows?total(member):-1, plan, sameMount}
      if (plan && readRows && !form) {
        if (action?.key==='component-row-inspect' || action?.key==='component-row-command') {
          const test = a.row_test
          if (!test || result.blocker || result.failed || expected?.name!==pageName(members) ||
              expected.document!==performance.timeOrigin) return result
          const component = one([...new Set([member,...all(member,'*')]
            .filter(e=>e.closest('[page-name]')===member)
            .map(e=>e.__vue__).filter(vm=>vm?.propData?.UIName==='table1' && vm.propData.prototypeName==='ElementTable' &&
              typeof vm.GetData==='function' && typeof vm.UpdateRow==='function'))])
          const entry = key => one([...new Set(managers(member).flatMap(manager=>manager.getAll()
            .filter(v=>v.objectToJson().varName===key)))])
          const current = Number(txt(one(all(member,'.el-pager .number.active,.el-pager [aria-current=page]'))))
          const last = Number(txt(all(member,'.el-pager .number').at(-1)))
          result.componentRow = (${stageNativeRow.toString()})(component,entry('当前行数据'),entry('修改业务数据成员'),
            data,test,typeNames.indexOf(test.before.type)+1,typeNames.indexOf(test.after.type)+1,
            byName(member,test.before.name).length===1,current || undefined,last || undefined,
            action.key==='component-row-command')
          return result
        }
        if (action?.key === 'variable-inspect' || action?.key === 'variable-change') {
          // [伪代码-1] 只通过原生变量 setter 替换已核验测试字段的描述。
          // 原理：保留原数组及其它字段。这里不触碰表格列编辑，也不调用保存。
          const test = a.variable_test
          if (!test || expected?.name !== pageName(members) || expected.document !== performance.timeOrigin) return result
          const marked = test.original_description + ' [nagi:' + test.marker + ']'
          const from = action.value==='restore' ? marked : test.original_description
          const to = action.value==='restore' ? test.original_description : marked
          const sources = [...new Set(managers(member).flatMap(manager=>manager.getAll()
            .filter(entry=>entry.objectToJson().varName==='全部成员信息')))]
          const entry = one(sources)
          if (!entry || entry.getValue()!==data || typeof entry.setValue!=='function' ||
              normalized.filter(row=>row.name===test.field && row.description===from).length!==1) return result
          result.variable = {status:'ready'}
          if (action.key==='variable-inspect') return result
          const candidate = data.map(row=>row.name===test.field?{...row,description:to}:row)
          entry.setValue(candidate)
          const after = entry.getValue()
          result.variable = {status:'changed',candidateVisible:Array.isArray(after) &&
            after.some(row=>row.name===test.field && row.description===to),rows:Array.isArray(after)?normalize(after):undefined}
          return result
        }
        if (action?.key === 'batch-probe' || action?.key === 'batch-call') {
          // [伪代码-2] 在同一已核验成员页调用原生批量业务方法一次。
          // 原理：只接受新表的系统行。使用当前 WOS 一方 SDK，不替换页面成员变量。
          const match = location.pathname.match(/\/GetFileContent\/(\d+)(?:\/|$)/)
          const cloud = match ? Number(match[1]) : NaN
          const sources = new Set([read(member,'配置后台APP名称'),read(members,'配置后台APP名称')].filter(Boolean))
          const receiver = sources.size === 1 ? [...sources][0] : undefined
          if (a.member_write_mode !== 'native-batch' || expected?.name !== pageName(members) ||
              expected.document !== performance.timeOrigin || normalized.length !== 1 ||
              normalized[0].name !== 'createObject' || normalized[0].native_type !== 1 || normalized[0].value !== 'false' ||
              !Number.isSafeInteger(cloud) || receiver !== '业务数据建模_配置后台' ||
              typeof globalThis.StringMap !== 'function' || typeof globalThis.Variant !== 'function' ||
              typeof globalThis.Call !== 'function') return result
          result.batch = {status:'ready'}
          if (action.key === 'batch-probe') return result
          if (!Array.isArray(action.fields) || action.fields.length !== a.fields.length ||
              !action.fields.every((row,i)=>Object.keys(a.fields[i]).every(key=>row[key]===a.fields[i][key]))) return {}
          return (async () => {
            const {StringMap,Variant,Call} = globalThis
            const fields = action.fields.map(field => {
              const map = new StringMap({})
              map._insert('name', field.name, 'string')
              map._insert('description', field.description, 'string')
              for (const [name,value] of [['valueType',field.nativeType],['metricType',0],['measurementUnit',0],['displayDigits',20],['objectType',1105]])
                map._insert(name,value,'int32')
              for (const name of ['notNull','defaultEnable','updateEnable']) map._insert(name,false,'bool')
              if (field.valueKind === 'datetime') {
                const value = new Date(field.nativeValue.replace(' ','T'))
                if (!Number.isFinite(value.getTime())) throw Error('bad date')
                map._insert('value',value)
              } else {
                map._insert('value',field.nativeValue,field.valueKind)
              }
              return map
            })
            const params = new StringMap({})
            params._insert('equipmentSpaceTimeGUID',a.parent_guid,'string')
            params._insert('businessObjectModelName',a.table_name,'string')
            params._insert('modelType',1012,'int32')
            params._insert('update',false,'bool')
            params._insert('members',fields,'stringmap<var>[]')
            const response = await Call(new StringMap({type:21001,cloudID:cloud}),new StringMap({
              name:receiver,funcname:'IImportBusObjModelMember',identifierType:2,params:[new Variant(params)]
            }))
            const ret = response?.ret, code = response?.returndata?.errorcode
            return {batch:{status:ret===0 && String(code)==='0' && (response.errorcodes??[]).every(v=>v===0)
              ? 'accepted' : 'rejected',ret:typeof ret==='number'?ret:undefined,
              errorcode:typeof code==='string'||typeof code==='number'?String(code):undefined}}
          })()
        }
        root=members
        const row=action?.row ? one(byName(member,action.row)) : undefined
        const cell=key=>row && columns(row)[column(member,key)]
        const type=input(cell('类型')), value=input(cell('值'))
        if (action?.key==='add' && !normalized.some(r=>/^成员\d+$/.test(r.name))) control=buttons(members,['新建','添加行'])
        if (action?.key==='back') control=buttons(members,['数据管理'])
        if (action?.key==='rename') control=input(cell('名称'))
        if (action?.key==='type') control=type
        if (action?.key==='value') control=value
        if (action?.key==='describe') control=input(cell('描述'))
        if (action?.row && control) rowGuard=()=>one(byName(member,action.row))?.contains(control)
        if (row && ['type-option','bool-option'].includes(action?.key)) {
          options=all(document,'.el-select-dropdown .el-select-dropdown__item')
        }
        if (row && action?.key.startsWith('date-')) {
          const panel=one(all(document,'.el-date-picker.el-picker-panel'))
          const editors=all(panel,'.el-date-picker__editor-wrap input')
          if (editors.length===2) {
            if (action.key==='date-day') control=editors[0]
            if (action.key==='date-time') control=editors[1]
            if (action.key==='date-confirm') control=buttons(panel,['确定','确认'])
          }
        }
      }
    }
    if (root && expected && pageName(root)===expected.name && performance.timeOrigin===expected.document &&
        !result.blocker && !result.failed && options?.length &&
        (action.key==='form-option' || new Set(options.map(e=>e.closest('.el-select-dropdown'))).size===1)) {
      const enabled=options.filter(e=>!e.closest('[aria-disabled=true],.is-disabled'))
      result.options=enabled.map(txt)
      control=one(enabled.filter(e=>txt(e)===action.value))
    }
    if (action && root && expected && !result.blocker && !result.failed &&
      pageName(root)===expected.name && performance.timeOrigin===expected.document) {
      const point=hit(control,true)
      if (point && (!rowGuard || rowGuard())) result.target=point
      if (result.target && action.selectText && control===document.activeElement && !control.readOnly &&
          typeof control.selectionStart==='number' && (action.row===undefined || action.key!=='rename' || control.value===action.row)) {
        control.setSelectionRange(0,control.value.length)
        result.selected=control.selectionStart===0 && control.selectionEnd===control.value.length
      }
    }
    return result
  })()`
}

function assertPage(page: Page) {
  if (page.dialog() || page.state().site_notice?.blocking) throw reject('surface_blocked')
}

async function readState(page: Page, a: Authority, origin: string) {
  assertPage(page)
  const same = new Set<string>()
  for (const frame of await page.frameList()) {
    if (URL.parse(frame.url)?.origin === origin && (!frame.parentId || same.has(frame.parentId))) same.add(frame.id)
  }
  const found = await Promise.all([...same].map(async frame => {
    const state = await page.evaluateInFrame<Frame>(frame, expression(a, origin)).catch(error => {
      if (error instanceof SlotError && error.code === 'frame_context_missing') return {} as Frame
      throw error
    })
    return { frame, state }
  }))
  const groups = found.flatMap(({state}) => state.group === undefined ? [] : [state.group])
  const parents = found.flatMap(({state}) => state.parent === undefined ? [] : [state.parent])
  if (!groups.length || groups.some(group => group !== a.group) || parents.length !== 1 || !parents[0]) {
    throw reject('parent_unverified')
  }
  const view: { list?: Located<List>; form?: Located<Form>; members?: Located<Members> } = {}
  for (const {frame, state} of found) {
    if (state.failed || state.blocker && !(await page.frameOwnerHit(frame, origin, state.blocker)).code) {
      throw reject('surface_blocked')
    }
    for (const key of ['list', 'form', 'members'] as const) {
      const scope = state[key]
      if (!scope?.surface || (await page.frameOwnerHit(frame, origin, scope.surface)).code) continue
      if (view[key]) throw reject('surface_ambiguous')
      Object.assign(view, { [key]: { frame, state: scope } })
    }
  }
  return view
}

type View = Awaited<ReturnType<typeof readState>>
type Stage = (view: View) => boolean
const atList: Stage = view => Boolean(view.list?.state.complete && !view.form && !view.members)
const absent: Stage = view => atList(view) && view.list?.state.target === 0
const listed: Stage = view => atList(view) && view.list?.state.target === 1 && view.list.state.planned
const inForm: Stage = view => Boolean(view.form?.state.parent && !view.members)
const inMembers: Stage = view => Boolean(view.members?.state.plan && view.members.state.total >= 0 && !view.form)

async function waitFor(read: () => Promise<View>, test: Stage, code: string) {
  const deadline = Date.now() + 10000
  do {
    const view = await read()
    if (test(view)) return view
    await delay(65)
  } while (Date.now() < deadline)
  throw reject(code)
}

async function control(page: Page, origin: string, a: Authority, scoped: Located<PageScope>, action: Action) {
  assertPage(page)
  const report = await page.evaluateInFrame<Frame>(scoped.frame, expression(a, origin, action, scoped.state))
  if (!report.target || action.selectText && !report.selected) throw reject('control_' + action.key)
  const owner = await page.frameOwnerHit(scoped.frame, origin, report.target)
  if (!owner.point) throw reject('control_' + action.key)
  return owner.point
}

async function click(page: Page, origin: string, a: Authority, scoped: Located<PageScope>, action: Action) {
  const p = await control(page, origin, a, scoped, action)
  await page.point(p.x, p.y)
}

async function enter(page: Page, origin: string, a: Authority, scoped: Located<PageScope>, action: Action, value: string,
  blur = true) {
  await click(page, origin, a, scoped, action)
  await control(page, origin, a, scoped, {...action, selectText: true})
  await page.type(value)
  if (blur) await page.key('Tab')
}

async function options(page: Page, a: Authority, origin: string, scoped: Located<PageScope>, action: Action) {
  const deadline = Date.now() + 2500
  do {
    assertPage(page)
    const report = await page.evaluateInFrame<Frame>(scoped.frame, expression(a, origin, action, scoped.state))
    if (report.options?.length) return report.options
    await delay(55)
  } while (Date.now() < deadline)
  throw reject('options_unverified')
}

function matchesField(member: Member | undefined, field: Field) {
  if (!member || member.name !== field.name || lower(member.type) !== lower(field.type) ||
      member.description !== field.description) return false
  return sampleMatches(member, field)
}

function sampleMatches(member: Member, field: Field) {
  if (/^(float|double)$/i.test(field.type)) {
    const decoded = Number(member.value), expected = Number(field.value)
    return member.value !== '' && Number.isFinite(decoded) && (decoded === expected ||
      lower(field.type) === 'float' && decoded === Math.fround(expected))
  }
  return member.value === field.value
}

const rowNamed = (view: View, name: string) => view.members?.state.rows.find(row => row.name === name)
const systemRows = (rows: Member[]) => rows.filter(row => row.name === 'createObject')
const enteredRows = (rows: Member[]) => rows.filter(row => row.name !== 'createObject')
function covers(a: Authority, labels: string[]) {
  const offered = new Set(labels.map(lower))
  if (offered.size !== labels.length || !a.fields.every(field => offered.has(lower(field.type)))) return false
  return a.field_profile === 'business' || (labels.length >= 14 && labels.length === a.fields.length)
}
function complete(a: Authority, rows: Member[]) {
  const entries = enteredRows(rows)
  const generated = systemRows(rows)
  return generated.length <= 1 && generated.every(row => row.native_type === 1 && row.value === 'false') &&
    entries.length === a.fields.length && unique(rows.map(row => row.name)) &&
    a.fields.every(field => matchesField(entries.find(row => row.name === field.name), field))
}

function batchMode(mode: z.infer<typeof tableMode>) {
  return mode === 'batch' || mode === 'inspect-batch' || mode === 'observe-batch'
}

function variableMode(mode: z.infer<typeof tableMode>) {
  return mode === 'variable-probe' || mode === 'variable-observe' || mode === 'variable-restore'
}

async function runVariableTest(page: Page, origin: string, a: Authority, mode: z.infer<typeof tableMode>,
  ticket: string | undefined, recheck: (dispatch?:boolean) => Promise<void>) {
  const test = a.variable_test
  if (!test || !ticket) throw reject('variable_test_authority_required')
  const entries = variableAttempts.get(page) ?? new Map<string, VariableAttempt>()
  const key = `business-event:${a.parent_model}/${a.table_name}`
  const identity = { table_target:key, parent_model:a.parent_model, parent_guid:a.parent_guid,
    parent_id:a.parent_id, table_name:a.table_name, form:a.form }
  await recheck()
  if (mode === 'variable-observe') {
    const previous = entries.get('restore:'+ticket) ?? entries.get(ticket)
    return previous && equal(previous.authority,a) && previous.outcome ? previous.outcome : {status:'outcome_unknown',...identity}
  }
  const restore = mode === 'variable-restore'
  const attemptKey = restore ? 'restore:'+ticket : ticket
  const original = restore ? entries.get(ticket)?.outcome : undefined
  if (entries.has(attemptKey) || restore && original?.markerPersisted!==true) throw reject('variable_test_original_ticket_required')
  const read = () => readState(page,a,origin)
  const wait = (testView: Stage, code: string) => waitFor(read,testView,code)
  let view = await read()
  if (listed(view)) {
    await click(page,origin,a,view.list!,{key:'open'})
    view = await wait(inMembers,'variable_test_members_mount')
  }
  if (!inMembers(view)) throw reject('variable_test_members_unverified')
  const members = view.members!, before = members.state.rows
  const marked = `${test.original_description} [nagi:${test.marker}]`
  const from = restore ? marked : test.original_description, to = restore ? test.original_description : marked
  const direction = restore ? 'restore' : 'probe'
  const probe = await page.evaluateInFrame<Frame>(members.frame,
    expression(a,origin,{key:'variable-inspect',value:direction},members.state))
  if (probe.variable?.status !== 'ready') throw reject('variable_test_setter_or_baseline_unverified')
  const attempt: VariableAttempt = {authority:a,ticket}
  entries.set(attemptKey,attempt)
  variableAttempts.set(page,entries)
  const writes: {function:string; requestSeq:number; markerSeen:boolean}[] = []
  const nativeReads = new Map<string,number>()
  const requests = (frame:SocketFrameObservation, id:unknown) => frame.connection+':'+String(id)
  let readReceipt: {requestSeq:number;resultSeq:number} | undefined
  const stop = page.observeSocketFrames(frame => {
    const packet = nativePacket(frame)
    if (!packet) return
    const request = requests(frame,packet.header.requestID)
    if (!frame.sent) {
      const dispatch = nativeReads.get(request)
      const reply = object(unpack(packet.data.input)), business=object(reply?.returndata)
      if (packet.header.commandID===28945 && packet.header.packetType===3 && dispatch!==undefined &&
          dispatch<frame.diagnostic!.seq && reply?.ret===0 && String(business?.errorcode)==='0')
        readReceipt={requestSeq:dispatch,resultSeq:frame.diagnostic!.seq}
      return
    }
    const input = object(unpack(packet?.data.input)), name = input?.funcname
    if (packet?.header.commandID===28944 && typeof name==='string' && /^(?:I(?:Create|Modify|Import|Delete))BusObjModelMember$/.test(name))
      writes.push({function:name,requestSeq:frame.diagnostic!.seq,markerSeen:JSON.stringify(input).includes(test.marker)})
    const params=Array.isArray(input?.params)&&input.params.length===1?object(input.params[0]):undefined
    if (packet.header.commandID===28944 && name==='IQueryBusObjModelMember' &&
        input?.name==='业务数据建模_配置后台' && params?.equipmentspacetimeguid===a.parent_guid &&
        params.modelname===a.table_name && params.modeltype===1012)
      nativeReads.set(request,frame.diagnostic!.seq)
  })
  let setterObserved = false
  let afterRows: Member[] | undefined
  try {
    await recheck(true)
    const effect = await page.evaluateInFrame<Frame>(members.frame,
      expression(a,origin,{key:'variable-change',value:direction},members.state))
    if (effect.variable?.status !== 'changed') throw reject('variable_test_setter_outcome_unknown')
    afterRows=effect.variable.rows
    const expected=before.map(row=>row.name===test.field?{...row,description:to}:row)
    setterObserved = effect.variable.candidateVisible === true && equal(afterRows,expected)
    // [伪代码-2] 不触发保存，离开成员页再从同一原生清单重开。
    // 原理：只有重开后的字段值可以判定持久化。原位变量值仅证明 setter 执行。
    await recheck()
    await click(page,origin,a,members,{key:'back'})
    const list = (await wait(listed,'variable_test_return_to_list')).list!
    await click(page,origin,a,list,{key:'open'})
    const cold = (await wait(next=>{
      const state=next.members?.state
      // 原理：冷重开时组件先挂载空数组，等待同一字段和完整行数出现再比较。
      return Boolean(inMembers(next) && state && !state.sameMount && state.rows.length===before.length &&
        state.rows.some(row=>row.name===test.field))
    },'variable_test_cold_member_load_timeout')).members!
    const actual = cold.state.rows.find(row=>row.name===test.field)
    const oldNeighbors = before.filter(row=>row.name!==test.field)
    const newNeighbors = cold.state.rows.filter(row=>row.name!==test.field)
    if (!actual || !equal(oldNeighbors,newNeighbors) || actual.description!==from && actual.description!==to)
      throw reject('variable_test_cold_readback_drift')
    await recheck()
    const retained=actual.description===to
    attempt.outcome = {status:setterObserved?'verified':'outcome_unknown',...identity,field:test.field,mode,originalDescription:test.original_description,
      setterObserved,nativeWrites:writes,reopened:true,coldDescription:actual.description,markerPersisted:!restore && retained,
      restored:restore ? retained : !retained,before_rows:before,after_rows:afterRows,cold_rows:cold.state.rows,
      network:{covered:readReceipt!==undefined,write_methods:[...new Set(writes.map(write=>write.function))],readReceipt}}
  } catch (error) {
    attempt.outcome = {status:'outcome_unknown',...identity,field:test.field,setterObserved,nativeWrites:writes,
      before_rows:before,after_rows:afterRows,
      network:{covered:readReceipt!==undefined,write_methods:[...new Set(writes.map(write=>write.function))],readReceipt},
      reason:error instanceof SlotError?error.code:'variable_test_failed'}
  } finally {
    stop()
  }
  return attempt.outcome
}

async function runBatchMembers(page: Page, origin: string, a: Authority, mode: z.infer<typeof tableMode>,
  ticket: string | undefined, recheck: (dispatch?: boolean) => Promise<void>) {
  const started = performance.now()
  const key = `business-event:${a.parent_model}/${a.table_name}`
  const identity = { table_target: key, parent_model: a.parent_model, parent_guid: a.parent_guid,
    parent_id: a.parent_id, table_name: a.table_name, form: a.form }
  const read = () => readState(page, a, origin)
  const wait = (test: Stage, code: string) => waitFor(read, test, code)
  if (a.member_write_mode !== 'native-batch') throw reject('batch_authority_required')
  const entries = batchAttempts.get(page) ?? new Map<string, BatchAttempt>()
  const prior = entries.get(key)
  await recheck()
  if (mode === 'observe-batch') {
    if (!prior || prior.ticket !== ticket || !equal(prior.authority, a)) return { status: 'outcome_unknown', ...identity }
    if (prior.proof) return { status: 'verified', ...identity, reopened: true, ...prior.proof,
      nativeResult: prior.result, nativeReceipt:prior.wire }
    const view = await read().catch(() => undefined)
    return { status: 'outcome_unknown', ...identity, dispatched: prior.dispatched, nativeResult: prior.result,nativeReceipt:prior.wire,
      rows: view?.members?.frame === prior.frame ? view?.members?.state.rows : undefined }
  }
  let view = await read()
  if (mode === 'batch' && listed(view)) {
    await click(page, origin, a, view.list!, {key: 'open'})
    view = await wait(inMembers, 'batch_members_mount')
  }
  if (!inMembers(view)) throw reject('batch_members_unverified')
  const memberView = view.members!
  const projected = projectNativeBatchFields(a.fields)
  const probe = await page.evaluateInFrame<Frame>(memberView.frame, expression(a, origin, {key:'batch-probe'}, memberView.state))
  if (probe.batch?.status !== 'ready') throw reject('batch_sdk_or_blank_baseline_unverified')
  if (mode === 'inspect-batch') return {status:'batch-ready', ...identity, rows: memberView.state.rows}
  if (!ticket || prior) throw reject('batch_original_ticket_required')

  // [伪代码-3] 消费独立批量票并执行单次写入，随后冷开读取全部成员。
  // 原理：未知结果保留原票和当前可见值。所有验证路径保留系统行并重开同一表。
  await recheck(true)
  const attempt: BatchAttempt = {authority:a,ticket,frame:memberView.frame,dispatched:true}
  entries.set(key, attempt)
  batchAttempts.set(page, entries)
  const watch=captureBatchWire(page,a,projected)
  try {
    const response = await page.evaluateInFrame<Frame>(memberView.frame,
      expression(a, origin, {key:'batch-call',fields:projected},memberView.state))
    attempt.result = response.batch
    attempt.wire=watch.result
    if (response.batch?.status !== 'accepted') return {status:'outcome_unknown', ...identity,
      dispatched:true, nativeResult:attempt.result, reason:'batch_native_result_not_confirmed'}
    if (!attempt.wire) throw reject('batch_native_receipt_unverified')
    await recheck()
    await click(page, origin, a, memberView, {key:'back'})
    const list = (await wait(listed, 'batch_return_to_list')).list!
    await click(page, origin, a, list, {key:'open'})
    const cold = (await wait(next => inMembers(next) && !next.members!.state.sameMount &&
      complete(a,next.members!.state.rows), 'batch_cold_readback')).members!
    await recheck()
    attempt.proof = {rows:cold.state.rows,native_types:[...new Set(a.fields.map(field=>field.type))]}
    return {status:'verified', ...identity, reopened:true, ...attempt.proof, nativeResult:attempt.result,nativeReceipt:attempt.wire,
      total_ms: Math.round(performance.now()-started)}
  } catch (error) {
    attempt.wire=watch.result
    return {status:'outcome_unknown',...identity,dispatched:true,nativeResult:attempt.result,nativeReceipt:attempt.wire,
      reason:error instanceof SlotError ? error.code : 'batch_operation_failed'}
  } finally {
    watch.stop()
  }
}

type RowPacket = {id:string; seq:number; at:string; ack?:number; method:string}
type RowReceipt = {
  function:string; requestId:string; requestSeq:number; ackSeq:number; resultSeq:number;
  requestAt:string; resultAt:string; ret:0; errorcode:'0'
}

function captureRowWire(page:Page, a:Authority, desired:Member[]) {
  const test = a.row_test!
  const nativeType = nativeTypes.indexOf(test.after.type)+1
  const value = rowValue(test.after)
  const writeMethod = 'IModifyBusObjModelMember', readMethod = 'IQueryBusObjModelMember'
  const requests = new Map<string, RowPacket>()
  let countWrites=0, cold=false, writeReceipt:RowReceipt|undefined, readReceipt:RowReceipt|undefined
  const stop=page.observeSocketFrames(frame=>{
    const packet=nativePacket(frame), position=frame.diagnostic
    if (!packet || !position) return
    const {header,data}=packet
    const id=String(header.requestID), key=frame.connection+':'+id
    if (frame.sent && header.commandID===28944) {
      const input=object(unpack(data.input)), method=input?.funcname
      const params=Array.isArray(input?.params)&&input.params.length===1?object(input.params[0]):undefined
      if (typeof method==='string' && /^I(?:Create|Modify|Import|Delete)BusObjModelMember$/.test(method)) countWrites++
      if (!(method===writeMethod && countWrites===1 || method===readMethod && cold) ||
          input?.name!=='业务数据建模_配置后台' || input.identifiertype!==2 || !params ||
          params.equipmentspacetimeguid!==a.parent_guid || params.modeltype!==1012 || !/^[1-9][0-9]{0,19}$/.test(id)) return
      if (method===writeMethod && (params.businessobjectmodelname!==a.table_name ||
          params.oldname!==test.before.name || params.name!==test.after.name || params.valuetype!==nativeType ||
          params.value!==value || params.description!==test.after.description)) return
      if (method===readMethod && params.modelname!==a.table_name) return
      requests.set(key,{id,seq:position.seq,at:position.at,method})
      return
    }
    const request=requests.get(key)
    if (frame.sent || !request) return
    if (header.commandID===28944 && header.packetType===2 && position.seq>request.seq &&
        object(unpack(data.output))?.ret===0) request.ack=position.seq
    if (header.commandID!==28945 || header.packetType!==3) return
    requests.delete(key)
    const reply=object(unpack(data.input)), business=object(reply?.returndata)
    if (request.ack===undefined || position.seq<=request.ack || reply?.ret!==0 || String(business?.errorcode)!=='0') return
    const receipt = {requestId:request.id,requestSeq:request.seq,ackSeq:request.ack,resultSeq:position.seq,
      requestAt:request.at,resultAt:position.at,ret:0 as const,errorcode:'0' as const}
    if (request.method===writeMethod) {
      writeReceipt={function:writeMethod,...receipt}
      return
    }
    const rows=Array.isArray(business?.data) ? business.data.map(object).filter(row=>row?.name!=='kindIndex') : []
    if (rows.length===desired.length && desired.every(expected=>rows.filter(row=>
      row?.name===expected.name && row.valuetype===expected.native_type && row.description===expected.description &&
      (expected.name!==test.after.name || row.value===value)).length===1))
      readReceipt={function:readMethod,...receipt}
  })
  return {stop, beginCold:()=>{cold=true}, get countWrites(){return countWrites},
    get writeReceipt(){return countWrites===1?writeReceipt:undefined}, get readReceipt(){return readReceipt}}
}

type RowOutcome = {
  status:'verified'|'outcome_unknown'; before_rows:Member[]; after_rows?:Member[]; cold_rows?:Member[];
  countWrites:number; component?:RowStage; writeReceipt?:RowReceipt; readReceipt?:RowReceipt;
  reopened?:boolean; reason?:string; total_ms?:number
}
const rowAttempts = new WeakMap<Page, Map<string, {authority:Authority; outcome:RowOutcome}>>()

async function runComponentRow(page:Page,origin:string,a:Authority,mode:z.infer<typeof tableMode>,
  ticket:string|undefined,recheck:(dispatch?:boolean)=>Promise<void>) {
  const started=performance.now(), test=a.row_test
  if (!test) throw reject('component_row_authority_required')
  const identity = {table_target:'business-event:'+a.parent_model+'/'+a.table_name,parent_model:a.parent_model,
    parent_guid:a.parent_guid,parent_id:a.parent_id,table_name:a.table_name,form:a.form}
  const entries=rowAttempts.get(page) ?? new Map<string, {authority:Authority; outcome:RowOutcome}>()
  const previous=ticket ? entries.get(ticket) : undefined
  await recheck()
  if (mode==='component-row-observe') return {status:'outcome_unknown',...identity,
    ...(previous && equal(previous.authority,a) ? previous.outcome : undefined)}
  if (mode==='component-row-probe' && (!ticket || previous)) throw reject('component_row_original_ticket_required')
  const read=()=>readState(page,a,origin), view=await read()
  if (!inMembers(view)) throw reject('component_row_members_unverified')
  const members=view.members!, before=members.state.rows
  if (!unique(before.map(row=>lower(row.name))) ||
      !matchesField(before.find(row=>row.name===test.before.name),test.before)) throw reject('component_row_baseline_unverified')
  const desired=before.map(row=>row.name===test.before.name ?
    {...test.after,native_type:nativeTypes.indexOf(test.after.type)+1,value:String(rowValue(test.after))} : row)
  const matches=(next:View) => inMembers(next) && next.members!.state.rows.length===desired.length &&
    desired.every(field=>matchesField(next.members!.state.rows.find(row=>row.name===field.name),field))
  const inspect=await page.evaluateInFrame<Frame>(members.frame,
    expression(a,origin,{key:'component-row-inspect'},members.state))
  if (inspect.componentRow?.stage!=='ready') return {status:'not-ready', ...identity,
    component:inspect.componentRow,before_rows:before}
  if (mode==='component-row-inspect') return {status:'row-ready', ...identity,
    component:inspect.componentRow,before_rows:before}

  // [伪代码-3] 从派发前监视原生写回执，再通过列表冷重开同一表。
  // 原理：冷读必须来自重开后的查询。按成员名称比对全表，允许原生刷新重新排序。
  const outcome:RowOutcome={status:'outcome_unknown',before_rows:before,countWrites:0}
  const watch=captureRowWire(page,a,desired)
  try {
    await recheck(true)
    entries.set(ticket!,{authority:a,outcome})
    rowAttempts.set(page,entries)
    const response=await page.evaluateInFrame<Frame>(members.frame,
      expression(a,origin,{key:'component-row-command'},members.state))
    outcome.component=response.componentRow
    if (response.componentRow?.stage!=='command_set') throw reject('component_row_command_unverified')
    const after=await waitFor(read,next=>Boolean(watch.writeReceipt && matches(next)),'component_row_write_unverified')
    outcome.after_rows=after.members!.state.rows
    await recheck()
    await click(page,origin,a,after.members!,{key:'back'})
    const list=(await waitFor(read,listed,'component_row_return_to_list')).list!
    watch.beginCold()
    await click(page,origin,a,list,{key:'open'})
    const cold=await waitFor(read,next=>Boolean(watch.readReceipt && matches(next) && !next.members!.state.sameMount),
      'component_row_cold_readback_unverified')
    await recheck()
    if (!watch.writeReceipt) throw reject('component_row_multiple_writes')
    outcome.status='verified'
    outcome.reopened=true
    outcome.cold_rows=cold.members!.state.rows
  } catch (error) {
    outcome.reason=error instanceof SlotError?error.code:'table_experiment_component_row_failed'
  } finally {
    watch.stop()
    outcome.countWrites=watch.countWrites
    outcome.writeReceipt=watch.writeReceipt
    outcome.readReceipt=watch.readReceipt
    outcome.total_ms=Math.round(performance.now()-started)
  }
  return {...identity,...outcome}
}

export async function runTableExperiment(page: Page, origin: string, a: Authority,
  mode: z.infer<typeof tableMode>, ticket: string | undefined, recheck: (dispatch?: boolean) => Promise<void>) {
  if (mode.startsWith('component-row-')) return runComponentRow(page,origin,a,mode,ticket,recheck)
  if (a.row_test) throw reject('component_row_authority_required')
  if (variableMode(mode)) return runVariableTest(page,origin,a,mode,ticket,recheck)
  if (batchMode(mode)) return runBatchMembers(page, origin, a, mode, ticket, recheck)
  if (a.member_write_mode || a.variable_test) throw reject('batch_original_ticket_required')
  // [伪代码-1] 用同一单调时钟记录原生确认、逐字段持久化和冷读耗时。
  const started = performance.now()
  const timings: Record<string, number> = {}
  let measuredAt = started
  function measure(step: string) {
    const now = performance.now()
    timings[step] = Math.round(now - measuredAt)
    measuredAt = now
  }
  const read = () => readState(page, a, origin)
  const wait = (test: Stage, code: string) => waitFor(read, test, code)
  const identity = {table_target: `business-event:${a.parent_model}/${a.table_name}`, parent_model: a.parent_model, parent_guid: a.parent_guid, parent_id: a.parent_id, table_name: a.table_name, form: a.form}
  const pageAttempts = attempts.get(page)
  const prior = pageAttempts?.get(identity.table_target)
  await recheck()
  if (mode === 'inspect') {
    const view = await read()
    if (absent(view)) return {status: 'absent', ...identity, total: view.list!.state.count, target_count: 0, list_complete: true}
    if (listed(view)) return {status: 'listed', ...identity, total: view.list!.state.count, target_count: 1, list_complete: true}
    if (inMembers(view)) return {status: 'members_visible', ...identity, rows: view.members!.state.rows}
    throw reject('baseline_unverified')
  }

  if (mode === 'observe') {
    if (!prior || prior.ticket !== ticket || !equal(prior.authority, a)) return {status: 'outcome_unknown'}
    if (prior.proof) return {status: 'verified', ...identity, reopened: true, ...prior.proof}
    const view = await read().catch(error => {
      if (error instanceof SlotError) return null
      throw error
    })
    return {status: 'outcome_unknown', ...identity, stage: prior.stage, dispatched: prior.dispatched,
      listed: view ? listed(view) : false, rows: view && inMembers(view) ? view.members!.state.rows : undefined}
  }

  if (!ticket || prior) throw reject('already_attempted')
  const start = await read()
  if (!absent(start)) throw reject('baseline_unverified')
  await click(page, origin, a, start.list!, {key: 'new'})
  let form = (await wait(inForm, 'form_unverified')).form!
  if (form.state.table || form.state.description) throw reject('form_unverified')
  if (!form.state.kind) {
    await click(page, origin, a, form, {key: 'kind'})
    form = (await wait(view => inForm(view) && Boolean(view.form?.state.kind), 'form_kind')).form!
  }
  if (form.state.shape !== a.form) {
    await click(page, origin, a, form, {key: 'shape'})
    const action = {key: 'form-option', value: a.form}
    await options(page, a, origin, form, action)
    await click(page, origin, a, form, action)
  }
  if (form.state.createObject) await click(page, origin, a, form, {key: 'uncheck'})
  await enter(page, origin, a, form, {key: 'table'}, a.table_name)
  if (a.description) await enter(page, origin, a, form, {key: 'description'}, a.description)
  const ready = await wait(view => inForm(view) && view.form?.state.kind === true && view.form.state.shape === a.form &&
    view.form.state.createObject === false && view.form.state.table === a.table_name &&
    view.form.state.description === a.description && view.list?.state.complete === true &&
    view.list.state.count === start.list!.state.count && view.list.state.target === 0, 'form_unverified')
  await control(page, origin, a, ready.form!, {key: 'confirm'})

  // 原理：消费票据前不派发任何业务写入。派发边界后，故障只返回阶段和可观察状态。
  await recheck(true)
  const attempt: Attempt = {authority: a, ticket, dispatched: false, stage: 'confirm'}
  const byTarget = pageAttempts ?? new Map<string, Attempt>()
  byTarget.set(identity.table_target, attempt)
  if (!pageAttempts) attempts.set(page, byTarget)
  try {
    const latest = await read()
    if (!latest.list?.state.complete || latest.list.state.target !== 0 ||
        latest.list.state.count !== start.list!.state.count || !latest.form) throw reject('baseline_unverified')
    const p = await control(page, origin, a, ready.form!, {key: 'confirm'})
    attempt.dispatched = true
    await page.point(p.x, p.y)
    attempt.stage = 'list_readback'
    const list = (await wait(listed, 'create_readback')).list!
    measure('create_and_list')
    await recheck()
    await click(page, origin, a, list, {key: 'open'})
    let members = (await wait(inMembers, 'members_unverified')).members!
    const original = members.state.rows
    if (enteredRows(original).length || systemRows(original).length > 1 ||
        systemRows(original).some(row => row.native_type !== 1 || row.value !== 'false')) throw reject('members_baseline')
    let nativeLabels: string[] | undefined
    const completed: Field[] = []
    for (const field of a.fields) {
      attempt.stage = 'add:' + field.name
      await recheck()
      const before = (await wait(inMembers, 'members_unverified')).members!
      if (before.state.rows.length !== original.length + completed.length ||
          completed.some(item => !matchesField(before.state.rows.find(row => row.name === item.name), item))) {
        throw reject('members_drift')
      }
      await click(page, origin, a, before, {key: 'add'})
      const defaults = (view: View) => view.members?.state.rows.filter(row => /^成员\d+$/.test(row.name)) ?? []
      members = (await wait(view => inMembers(view) && view.members!.state.total === before.state.total + 1 &&
        defaults(view).length === 1, 'add_readback')).members!
      const row = members.state.rows.find(item => /^成员\d+$/.test(item.name))!.name
      attempt.stage = 'rename:' + field.name
      await enter(page, origin, a, members, {key: 'rename', row}, field.name)
      members = (await wait(view => inMembers(view) && Boolean(rowNamed(view, field.name)) && !rowNamed(view, row),
        'rename_readback')).members!
      attempt.stage = 'type:' + field.name
      await click(page, origin, a, members, {key: 'type', row: field.name})
      const chooser = {key: 'type-option', row: field.name}
      const labels = await options(page, a, origin, members, chooser)
      if (!covers(a, labels) || nativeLabels && !equal(nativeLabels, labels)) throw reject('type_coverage')
      nativeLabels = labels
      const display = labels.find(type => lower(type) === lower(field.type))!
      await click(page, origin, a, members, {...chooser, value: display})
      members = (await wait(view => inMembers(view) && rowNamed(view, field.name)?.type.toLowerCase() === lower(field.type),
        'type_readback')).members!
      attempt.stage = 'value:' + field.name
      const valueInput = {key: 'value', row: field.name}
      const current = members.state.rows.find(row => row.name === field.name)!
      if (!sampleMatches(current, field)) {
        switch (lower(field.type)) {
          case 'bool': {
            await click(page, origin, a, members, valueInput)
            const action = {key: 'bool-option', row: field.name, value: field.value}
            await options(page, a, origin, members, action)
            await click(page, origin, a, members, action)
            break
          }
          case 'datetime': {
            await click(page, origin, a, members, valueInput)
            const [day, time] = field.value.split(' ')
            await enter(page, origin, a, members, {key: 'date-day', row: field.name}, day, false)
            await enter(page, origin, a, members, {key: 'date-time', row: field.name}, time, false)
            await click(page, origin, a, members, {key: 'date-confirm', row: field.name})
            break
          }
          default:
            await enter(page, origin, a, members, valueInput, field.value)
        }
      }
      members = (await wait(view => {
        const row = rowNamed(view, field.name)
        return inMembers(view) && row !== undefined && sampleMatches(row, field)
      }, 'value_readback')).members!
      attempt.stage = 'description:' + field.name
      await enter(page, origin, a, members, {key: 'describe', row: field.name}, field.description)
      members = (await wait(view => inMembers(view) && matchesField(rowNamed(view, field.name), field),
        'description_readback')).members!
      completed.push(field)
      measure(field.name)
    }
    attempt.stage = 'reopen'
    if (!nativeLabels || !complete(a, members.state.rows)) throw reject('members_incomplete')
    await recheck()
    await click(page, origin, a, members, {key: 'back'})
    const reopenedList = (await wait(listed, 'return_to_list')).list!
    await click(page, origin, a, reopenedList, {key: 'open'})
    const typesByName = new Map(members.state.rows.map(row => [row.name, row.native_type]))
    const cold = (await wait(view => inMembers(view) && !view.members!.state.sameMount && complete(a, view.members!.state.rows) &&
      view.members!.state.rows.every(row => typesByName.get(row.name) === row.native_type), 'cold_readback')).members!
    await recheck()
    measure('cold_reopen')
    attempt.proof = {rows: cold.state.rows, native_types: nativeLabels}
    return {status: 'verified', ...identity, reopened: true, ...attempt.proof, timings_ms: timings, total_ms: Math.round(performance.now() - started)}
  } catch (error) {
    return {status: 'outcome_unknown', ...identity, stage: attempt.stage, dispatched: attempt.dispatched,
      reason: error instanceof SlotError ? error.code : 'operation_failed'}
  }
}
