import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { SlotError } from '../slots/write-gate'
import { nativeCallConfiguration, linkFields, nativeEventIds, verifyBindingRows } from './wos-page-assembly-native'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const id = z.string().regex(/^[1-9][0-9]{0,23}$/)
const localName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/)
const nativeGuid = z.string().regex(/^(?:k[a-f0-9]{31,32}|[a-f0-9_-]{32,36})$/i)
const hashes = z.object({ directory:z.string().min(1).max(512), baseline_sha256:digest.optional(),
  layout_sha256:digest,static_sha256:digest,variables_sha256:digest,behavior_sha256:digest,bindings_sha256:digest,bound_static_sha256:digest.optional() })
const caption = z.object({text:z.string().trim().min(1).max(120),langKeys:z.array(z.string().min(1).max(120)).length(1)})
const textPatch = z.object({component:z.object({name:localName,guid:nativeGuid,type:z.literal('ElementButton')}),
  before:caption,after:caption}).refine(patch=>patch.before.text!==patch.after.text &&
  [patch.before,patch.after].every(side=>side.text===side.langKeys[0]))
export type TextPatch = z.infer<typeof textPatch>
const behaviorChange=z.object({file:localName,before_sha256:digest,source:z.string().min(1).max(24000),
  source_sha256:digest}).strict().refine(change=>change.before_sha256!==change.source_sha256)
const behaviorRevision=z.object({changes:z.array(behaviorChange).min(1).max(8),before_sha256:digest,
  invariant_sha256:digest.optional(),frame_id:z.string().min(1).max(128).optional()}).strict()
  .refine(revision=>new Set(revision.changes.map(change=>change.file)).size===revision.changes.length)
export type BehaviorRevision=z.infer<typeof behaviorRevision>
// 原理：页面字符串可承载结构化配置，按与宿主一致的 UTF-8 字节上限验收。
const variableDefaultText=z.string().refine(value=>Buffer.byteLength(value,'utf8')<=4096)
const variablePatch=z.object({name:localName,guid:nativeGuid,type:z.literal(2),before:variableDefaultText,
  after:variableDefaultText}).strict().refine(patch=>patch.before!==patch.after)
export type VariablePatch=z.infer<typeof variablePatch>
export const assemblyAction = z.enum(['snapshot-blank','apply','save','observe-save','preview','cold-read','verify-static-recovery','inspect-saved',
  'revision-baseline','revise-text','revise-behavior','variable-baseline','revise-variable','structure-baseline','revise-structure','observe-apply','resume-apply'])
const frameId=z.string().min(1).max(128)
export const assemblySectionHashes=z.object({controls:digest,variables:digest,events:digest,tables:digest,page_size:digest,layout:digest}).strict()
export const assemblyAuthority = z.object({
  page_name:z.string().regex(/^[^/\u0000-\u001f]{1,160}$/u), parent_guid:z.uuid(),page_model_id:id,page_model_guid:z.uuid(),
  platform_id:id,page_guid:z.uuid(),assets:hashes.optional(),recovered_saved_sha256:digest.optional(),
  assembly_part:z.enum(['static','events']).optional(),
  static_checkpoint:z.object({frame_id:frameId,content_sha256:digest,section_sha256:assemblySectionHashes}).strict().optional(),
  native_blank_layer:nativeGuid.optional(),
  recovery_frame_id:frameId.optional(),
  recovered_previous_frame_id:z.string().min(1).max(128).optional(),
  saved_inspection:z.object({frame_id:frameId,previous_frame_id:frameId,saved_sha256:digest,
    section_sha256:assemblySectionHashes.optional()}).strict().refine(value=>value.frame_id!==value.previous_frame_id).optional(),
  reset_apply:z.object({previous_frame_id:z.string().min(1).max(128),frame_id:z.string().min(1).max(128),
    observed_blank_sha256:digest,frozen_root_guid:z.string().regex(/^k[0-9a-f]{31}$/i).optional()}).optional(),
  apply_recovery:z.object({frame_id:z.string().min(1).max(128),prefix_sha256:digest.optional()}).optional(),
  text_revision:z.object({patch:textPatch,before_sha256:digest,invariant_sha256:digest.optional()}).optional(),
  behavior_revision:behaviorRevision.optional(),
  structure_revision:z.object({next_assets:hashes,before_sha256:digest,invariant_sha256:digest.optional(),
    frame_id:frameId.optional(),target_guid:nativeGuid.optional()}).strict().optional(),
  variable_revision:z.object({patch:variablePatch,before_sha256:digest,invariant_sha256:digest.optional(),
    frame_id:frameId.optional(),installed_before:variableDefaultText.optional()}).strict().optional()
}).refine(value=>new Set([value.parent_guid,value.page_model_guid,value.page_guid]).size===3 &&
  (value.assembly_part==='events')===Boolean(value.static_checkpoint) &&
  value.page_model_id!==value.platform_id && Boolean(value.recovered_saved_sha256)===Boolean(value.recovered_previous_frame_id) &&
  !(value.structure_revision&&(value.text_revision||value.behavior_revision||value.variable_revision)) &&
  !(value.text_revision&&(value.behavior_revision||value.variable_revision)))
export type AssemblyAuthority = z.infer<typeof assemblyAuthority>
export type AssemblyAction = z.infer<typeof assemblyAction>
export type DocumentData = Record<string,unknown>
const jsonRecord=z.record(z.string(),z.unknown())
const fullPageSize = { width: 1920, height: 1080 }
// [伪代码-1] 校验两份冻结材料共享同一原生画布尺寸。
// 原理：画布属于页面对象，受管浏览器视口仍为 1920×1080。
const pageSize = z.object({
  width: z.number().int().min(1).max(fullPageSize.width),
  height: z.number().int().min(1).max(fullPageSize.height)
}).strict()
export const assemblyPageSize = (data: DocumentData) =>
  pageSize.safeParse((data.pageProperty as DocumentData | undefined)?.pageSize).data
const event=z.object({file:localName,component:localName.nullable(),event:z.union([localName,z.literal('创建时')]),
  source:z.string().min(1).max(24000),sourceSha256:digest})
const table=z.object({file:localName,source:z.string().min(1).max(24000),sourceSha256:digest})
const versions=z.object({variables:z.array(z.object({name:localName,guid:nativeGuid,type:z.number().int(),default:z.unknown()})).min(1).max(64),
  native:z.array(jsonRecord).min(1).max(64)})
const behavior=z.object({events:z.array(event).min(1).max(32),componentConfigs:z.record(localName,table)})
export type AssemblyEvent = z.infer<typeof event> & { nativeGuid?:string; nativeLinkId?:number }
export type AssemblyConfig = z.infer<typeof table> & { component:string; configuration:DocumentData }
export type AssemblyInput = {component:string;source:string; configuration:{changeTrigger:'enter'}}
export const hash = (value:string|Buffer) => createHash('sha256').update(value).digest('hex')
const eventFailureStage=z.enum(['before_event','prepare_link','register_link','select_target','property_ready',
  'open_script','ace_ready','ace_readback','confirm_hit','confirm_readback','confirm_exit'])
const eventCount=z.number().int().min(0).max(4096)
export const assemblyEventFailure=z.object({stage:eventFailureStage,dialog_count:eventCount.optional(),
  modal_count:eventCount.optional(),visible_modal_count:eventCount.optional(),blocking_modal_count:eventCount.optional(),
  editor_hit:z.boolean().optional()})
export class AssemblyEventError extends SlotError {
  constructor(code:string,readonly details:z.infer<typeof assemblyEventFailure>){
    super(code,'The WOS event editor did not reach the expected native state.')
  }
}
export type InvariantDiff = { path: string; kind: 'added' | 'removed' | 'changed' }
export type AssemblyInvariantDetails = {
  kind: 'text_revision' | 'structure_revision'
  baseline_cached: boolean
  total_differences: number
  differences: InvariantDiff[]
}
export class AssemblyInvariantError extends SlotError {
  constructor(code:string,readonly details:AssemblyInvariantDetails){
    super(code,'The WOS page revision invariant did not match the frozen baseline.')
  }
}
const invariantSnapshots = new Map<string, unknown>()
let invariantCacheDir: string | undefined
export function setInvariantCacheDir(dir: string | undefined) {
  invariantCacheDir = dir
}
const invariantCacheFile = (digestHex: string) =>
  invariantCacheDir && /^[0-9a-f]{64}$/.test(digestHex) ? join(invariantCacheDir, `${digestHex}.json`) : undefined
export function cacheInvariantSnapshot(digestHex:string,normalized:unknown){
  if (!invariantSnapshots.has(digestHex)) {
    if (invariantSnapshots.size >= 16) {
      const oldest = invariantSnapshots.keys().next().value
      if (oldest !== undefined) invariantSnapshots.delete(oldest)
    }
    invariantSnapshots.set(digestHex, normalized)
  }
  const file = invariantCacheFile(digestHex)
  if (!file || !invariantCacheDir) return
  try {
    mkdirSync(invariantCacheDir, { recursive: true, mode: 0o700 })
    const tmp = `${file}.tmp.${process.pid}`
    writeFileSync(tmp, JSON.stringify(normalized), { mode: 0o600 })
    renameSync(tmp, file)
    const entries = readdirSync(invariantCacheDir).filter(name => /^[0-9a-f]{64}\.json$/.test(name))
    if (entries.length > 32) {
      entries.map(name => ({ name, mtime: statSync(join(invariantCacheDir!, name)).mtimeMs }))
        .sort((a, b) => a.mtime - b.mtime)
        .slice(0, entries.length - 32)
        .forEach(item => { try { unlinkSync(join(invariantCacheDir!, item.name)) } catch { /* ignore */ } })
    }
  } catch { /* 磁盘缓存失败不影响内存缓存与主流程。 */ }
}
function loadCachedInvariantSnapshot(digestHex: string | undefined): unknown {
  if (!digestHex) return undefined
  if (invariantSnapshots.has(digestHex)) return invariantSnapshots.get(digestHex)
  const file = invariantCacheFile(digestHex)
  if (!file) return undefined
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    invariantSnapshots.set(digestHex, parsed)
    return parsed
  } catch {
    return undefined
  }
}
const safePathSegment = (raw:string) => {
  const cleaned = raw.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 32)
  return cleaned || '_'
}
const arrayItemLabel = (item:unknown, index:number) => {
  if (item && typeof item === 'object' && !Array.isArray(item)) {
    const row = item as Record<string, unknown>
    const tag = typeof row.UIName === 'string' && /^[A-Za-z0-9_.-]{1,32}$/.test(row.UIName) ? row.UIName
      : typeof row.key === 'string' && /^[A-Za-z0-9_.-]{1,32}$/.test(row.key) ? row.key
        : typeof row.varName === 'string' && /^[A-Za-z0-9_.-]{1,32}$/.test(row.varName) ? row.varName
          : typeof row.name === 'string' && /^[A-Za-z0-9_.-]{1,32}$/.test(row.name) ? row.name : ''
    if (tag) return `[${index}:${tag}]`
  }
  return `[${index}]`
}
export function diffNormalizedTree(before:unknown, after:unknown, maxItems = 16){
  const differences: InvariantDiff[] = []
  let total = 0
  const record = (path:string, kind:InvariantDiff['kind']) => {
    total++
    if (differences.length < maxItems) {
      const normalized = (path || '$').replace(/[^A-Za-z0-9_.\[\]:-]/g, '_').slice(0, 128)
      differences.push({ path: normalized || '$', kind })
    }
  }
  const walk = (a:unknown, b:unknown, path:string, depth:number) => {
    if (canonical(a) === canonical(b)) return
    if (depth >= 12) { record(path, 'changed'); return }
    if (Array.isArray(a) && Array.isArray(b)) {
      const len = Math.max(a.length, b.length)
      for (let i = 0; i < len; i++) {
        const seg = arrayItemLabel(i < a.length ? a[i] : b[i], i)
        const nextPath = path ? `${path}${seg}` : seg
        if (i >= a.length) record(nextPath, 'added')
        else if (i >= b.length) record(nextPath, 'removed')
        else walk(a[i], b[i], nextPath, depth + 1)
      }
      return
    }
    if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
      const left = a as Record<string, unknown>, right = b as Record<string, unknown>
      const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()
      for (const key of keys) {
        const seg = safePathSegment(key)
        const nextPath = path ? `${path}.${seg}` : seg
        if (!Object.hasOwn(left, key)) record(nextPath, 'added')
        else if (!Object.hasOwn(right, key)) record(nextPath, 'removed')
        else walk(left[key], right[key], nextPath, depth + 1)
      }
      return
    }
    record(path, 'changed')
  }
  walk(before, after, '', 0)
  return { total, differences }
}
export function explainInvariantMismatch(expectedDigest:string|undefined, actualNormalized:unknown, kind:AssemblyInvariantDetails['kind'],
  fallbackNormalized?:unknown):AssemblyInvariantDetails{
  const before = loadCachedInvariantSnapshot(expectedDigest)
  if (before !== undefined) {
    const diff = diffNormalizedTree(before, actualNormalized)
    return { kind, baseline_cached: true, total_differences: diff.total, differences: diff.differences }
  }
  if (fallbackNormalized !== undefined) {
    const diff = diffNormalizedTree(fallbackNormalized, actualNormalized)
    return { kind, baseline_cached: false, total_differences: diff.total, differences: diff.differences }
  }
  return { kind, baseline_cached: false, total_differences: 0, differences: [] }
}
export const blocked = (code:string) => new SlotError(code,'The scoped WOS page assembly state could not be verified.')
const own = (dir:string,path:string) => {
  const name=relative(dir,path)
  return name!=='' && !name.startsWith('..'+sep) && name!=='..' && !isAbsolute(name)
}
export const canonical = (value:unknown):string => {
  if (Array.isArray(value)) return '['+value.map(canonical).join(',')+']'
  if (value && typeof value==='object') return '{'+Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0)
    .map(([key,child])=>JSON.stringify(key)+':'+canonical(child)).join(',')+'}'
  return JSON.stringify(value) ?? 'null'
}
const childProperty: ReadonlyMap<string, string> = new Map([
  ['layer', 'object'], ['RContainer', 'rowsManager'], ['RRow', 'colsManager'], ['RCol', 'object']
])

export function componentIndex(data: unknown, includeMissingIds = false): DocumentData[] {
  const nodes: DocumentData[] = []
  function visit(item: unknown, declared: boolean) {
    if (Array.isArray(item)) {
      for (const value of item) visit(value, declared)
      return
    }
    if (!item || typeof item !== 'object') return
    const node = item as DocumentData
    const type = node.prototypeName
    if (typeof type === 'string' && (typeof node.KSCGUID === 'string' || (includeMissingIds && declared))) {
      nodes.push(node)
    }
    const child = declared && typeof type === 'string' ? childProperty.get(type) : undefined
    for (const [key, value] of Object.entries(node)) visit(value, key === child)
  }
  visit(data, true)
  return nodes
}

const layoutStrategyFields=['prototypeName','isRoot','widthStrategy','heightStrategy','offset']
const layoutWidthFields=['xsWidth','smWidth','mdWidth','lgWidth','xlWidth']
export const layoutGeometryFields=[...layoutStrategyFields,'height',...layoutWidthFields]
export const layoutGeometry=(node:DocumentData):DocumentData=>({
  ...Object.fromEntries(layoutStrategyFields.map(key=>[key,node[key]??null])),
  height:node.heightStrategy==='fixedsize'?Number(node.height):null,
  ...Object.fromEntries(layoutWidthFields.map(key=>[key,node.widthStrategy==='fixedsize'?Number(node[key]):null]))
})

const geometryStrategies=new Set(['fixedsize','percentage','autosize'])
export function layoutGeometryValue(field:string,value:unknown,sanitize:(text:string)=>string){
  // 原理：保留已知几何类型与数值，任意属性对象、长字符串和隐私值只返回状态。
  if(value==null||typeof value==='number'&&!Number.isFinite(value))return null
  if(typeof value==='boolean'&&field==='isRoot')return value
  const allowedNumber=typeof value==='number'&&Math.abs(value)<=Number.MAX_SAFE_INTEGER
  const allowedText=typeof value==='string'&&((field==='prototypeName'&&childProperty.has(value))||
    ((field==='widthStrategy'||field==='heightStrategy')&&geometryStrategies.has(value))||
    (field==='offset'&&/^-?\d{1,9}(?:\.\d{1,9})?$/.test(value)))
  if(!allowedNumber&&!allowedText)return 'unsupported'
  const text=String(value)
  return sanitize(text)===text?value:'redacted'
}

export function layoutGeometryName(value:unknown,sanitize:(text:string)=>string){
  return typeof value==='string'&&/^[A-Za-z_][A-Za-z0-9_]{0,95}$/.test(value)&&sanitize(value)===value?value:null
}

export function serializedLayoutGeometry(data:DocumentData,query:{component_guid?:string;limit?:number},
  sanitize:(text:string)=>string){
  // 原理：布局结构取同一页的原生序列化子树；未挂载对象不依赖组件实例或任意嵌套属性。
  const nodes:DocumentData[]=[]
  function visit(value:unknown){
    if(Array.isArray(value)){
      for(const node of value)visit(node)
      return
    }
    if(!value||typeof value!=='object')return
    const node=value as DocumentData
    const child=typeof node.prototypeName==='string'&&childProperty.get(node.prototypeName)
    if(!child)return
    nodes.push(node)
    visit(node[child])
  }
  visit(data.objects)
  const indices=nodes.map((_,index)=>index).filter(index=>!query.component_guid||nodes[index].KSCGUID===query.component_guid)
  if(query.component_guid&&(indices.length!==1||!nativeGuid.safeParse(query.component_guid).success||
    componentIndex(data.objects).filter(node=>node.KSCGUID===query.component_guid).length!==1))
    return {state:'unknown' as const,total:indices.length,items:[],truncated:false}
  const items=indices.slice(0,Math.min(query.limit??12,64)).map(index=>{
    const node=nodes[index]
    const guid=nativeGuid.safeParse(node.KSCGUID).data
    const geometry=layoutGeometry(node)
    return {index,component:layoutGeometryName(node.UIName,sanitize),guid:guid&&sanitize(guid)===guid?guid:null,
      fields:Object.fromEntries(layoutGeometryFields.map(field=>[field,layoutGeometryValue(field,geometry[field],sanitize)]))}
  })
  return {state:'verified' as const,total:indices.length,items,truncated:indices.length>items.length}
}

export const staticTypes = new Set(['layer','RContainer','RRow','RCol','ElementText','ElementButton','ElementTable','ElementChart'])
const extraToolkits: Record<string,{id:string;catalogGroup?:string;catalogGroupKey?:string;properties:Record<string,z.ZodType>}> = {
  ElementTree: { id:'tree',properties:{data:z.array(z.unknown()), treeData:z.array(z.unknown()), props:jsonRecord,
    showSearch:z.boolean(),defaultExpandAll:z.boolean(),nodeKey:localName,value:z.unknown(),placeholder:z.string()} },
  ElementInput: { id:'input',catalogGroup:'输入',catalogGroupKey:'PAGE.TOOLKIT.GroupName.input',
    properties:{value:z.string(),placeholder:z.string(),clearable:z.boolean(),disabled:z.boolean(),
    type:z.enum(['text','textarea','number'])} },
  ElementSelect: { id:'select',catalogGroup:'选择',catalogGroupKey:'PAGE.TOOLKIT.GroupName.select',
    properties:{value:z.unknown(),placeholder:z.string(),clearable:z.boolean(),disabled:z.boolean(),
    multiple:z.boolean(),selectData:z.array(z.unknown()),selectValue:z.unknown()} },
  ElementDateTimePicker: { id:'datepicker',properties:{value:z.unknown(),placeholder:z.string(),clearable:z.boolean(),disabled:z.boolean(),
    type:localName,format:z.string(),valueFormat:z.string()} }
}
// 原理：完整模板字段保留。未知属性拒绝，源代码仍从独立配置/事件入口安装。
const templateFields = /^(?:id|UIDesc|icon|groupName|objectType|elementuiType|visible|runVisible|lock|leftTopPt|accessable|operable|langKeys|styleOption|styleConfig|detailConfig)$/
const extraTemplateFields: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['ElementInput', new Set('append autocomplete custom debounce hideLoading highlightFirstItem maxlength max min placement prefixIcon prepend readonly rows selectWhenUnmatched showPassword showWordLimit size step suffixIcon tabindex triggeronFocus'.split(' '))],
  ['ElementSelect', new Set('allowCreate automaticDropdown checkStrictly collapseTags defaultFirstOption filterable isTopMultiple loading loadingText multipleLimit noDataText noMatchText remote reserveKeyword setStrictly source type'.split(' '))],
  ['ElementDateTimePicker', new Set('align defaultTime editable endPlaceholder locationX locationY pickerOptions rangeSeparator readonly show startPlaceholder timeSpan unlinkPanels'.split(' '))]
])
const identityFields = new Set(['UIName','KSCGUID','parentGUID','prototypeName','linkList','uiInputLinkList','uiOutputLinkList'])
const empty = (value:unknown) => value==null||Array.isArray(value)&&value.length===0
const jsonPayload = (value:unknown, depth=0):boolean => depth<=12 && (
  value===null||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value)||
  typeof value==='string'&&value.length<=4096||
  Array.isArray(value)&&value.length<=512&&value.every(item=>jsonPayload(item,depth+1))||
  typeof value==='object'&&!!value&&Object.entries(value).length<=32&&Object.entries(value).every(([key,item])=>
    !/^(?:__proto__|prototype|constructor|script|source|styleConfig|detailConfig|html|formatter)$/i.test(key)&&!/^on[A-Z]/.test(key)&&
    jsonPayload(item,depth+1))
)
const nativeEventSlot=z.object({KSCGUID:z.union([nativeGuid,z.literal('')]),KSCLINKGUID:z.union([nativeGuid,z.literal('')]).optional(),linkName:localName.optional(),name:localName.optional(),
  linkId:z.union([z.number().int(),z.string().regex(/^\d+$/)]),script:z.union([z.literal(''),z.literal(false),z.null()]).optional(),
  enable:z.literal(false)}).strict().refine(value=>Boolean(value.linkName??value.name)&&
    (!value.linkName||!value.name||value.linkName===value.name))
const extraSpec=(node:DocumentData)=>Object.hasOwn(extraToolkits,String(node.prototypeName))?
  extraToolkits[String(node.prototypeName)]:undefined
export const approvedStyle=(value:unknown)=>typeof value==='string'&&value.length<=4096&&
  !/@import|url\s*\(|expression\s*\(|<\/?style/i.test(value)
function declarativeProperty(node:DocumentData,key:string,value:unknown){
  const spec=extraSpec(node)
  if(spec&&Object.hasOwn(spec.properties,key))return spec.properties[key].safeParse(value).success&&jsonPayload(value)
  if(key==='detailConfig')return value===''
  if(key==='styleConfig')return approvedStyle(value)
  if(key==='elementuiType')return value===node.prototypeName
  if(key==='objectType')return value===2
  return (templateFields.test(key)||extraTemplateFields.get(String(node.prototypeName))?.has(key))&&jsonPayload(value)
}

export function extraWidgetProperties(node:DocumentData, expected:DocumentData=node) {
  if(!extraSpec(expected))return
  return Object.fromEntries(Object.entries(expected).filter(([key,value])=>
    !identityFields.has(key)&&key!=='detailConfig'&&declarativeProperty(expected,key,value)).map(([key])=>[key,node[key]]))
}

// [伪代码-11] 在同一原生注册与序列化结果中核对控件派生翻译键。
// 原理：只对已核实的单日期翻译键、下拉占位翻译键和输入 id 使用原生序列化等价规则。
export function persistedExtraWidgetProperties(registered:DocumentData, stored:DocumentData, expected:DocumentData,
  inputIdWitness=false,catalogGroupWitness?:string) {
  const projection=persistedWidgetProjection(registered,stored,expected,inputIdWitness,catalogGroupWitness)
  if(projection&&!projection.registered.length&&!projection.stored.length)return projection.frozen
}

export function persistedWidgetProjection(registered:DocumentData, stored:DocumentData, expected:DocumentData,
  inputIdWitness=false,catalogGroupWitness?:string) {
  const frozen=extraWidgetProperties(expected)
  if(!frozen)return
  const {langKeys,placeholder,type}=frozen
  const date=expected.prototypeName==='ElementDateTimePicker'&&(type==='date'||type==='month')&&
    typeof placeholder==='string'&&!!placeholder&&Array.isArray(langKeys)&&langKeys.length===1&&
    typeof langKeys[0]==='string'&&!!langKeys[0]
  // 原理：ElementSelect 冷开省略占位翻译键，实际占位文案、默认值、选项和绑定仍逐项核验。
  const selectPlaceholder=expected.prototypeName==='ElementSelect'&&typeof placeholder==='string'&&!!placeholder&&
    Array.isArray(langKeys)&&langKeys.length===1&&langKeys[0]===placeholder&&
    registered.placeholder===placeholder&&stored.placeholder===placeholder&&
    !Object.hasOwn(registered,'langKeys')&&!Object.hasOwn(stored,'langKeys')
  const input=expected.prototypeName==='ElementInput'&&inputIdWitness&&
    typeof frozen.id==='string'&&/^UI_[0-9a-f]{32}$/i.test(frozen.id)
  // 原理：原生压缩记录未回存内置工具箱类目。只还原原目录的默认值，保留自定义值及两侧非空异值的逐项比较。
  const {catalogGroup,catalogGroupKey}=extraSpec(expected)!
  const groupIsDefault=(value:unknown)=>value===catalogGroup||value==null||value===''
  // 原理：原生解码从本类型工具箱补齐未压缩类目。仅当同帧原生模板及两侧实际值均为已见本类型翻译键时还原冻结类目。
  const nativeDefault=typeof catalogGroupKey==='string'&&catalogGroupKey===catalogGroupWitness&&
    registered.groupName===catalogGroupKey&&stored.groupName===catalogGroupKey
  const defaultGroup=Boolean(catalogGroup&&frozen.groupName===catalogGroup&&
    (nativeDefault||groupIsDefault(registered.groupName)&&groupIsDefault(stored.groupName)))
  const differences=(node:DocumentData)=>{
    const actual=extraWidgetProperties(node,expected)!
    if(date&&canonical(actual.langKeys)===canonical([placeholder]))actual.langKeys=langKeys
    if(selectPlaceholder)actual.langKeys=langKeys
    if(input&&!Object.hasOwn(node,'id'))actual.id=frozen.id
    if(defaultGroup)actual.groupName=catalogGroup
    const reference={...frozen,objectType:2,elementuiType:expected.prototypeName}
    const observed={...actual,objectType:node.objectType,elementuiType:node.elementuiType}
    return Object.keys(reference).filter(key=>canonical(observed[key as keyof typeof observed])!==
      canonical(reference[key as keyof typeof reference])).sort()
  }
  return {frozen,registered:differences(registered),stored:differences(stored)}
}
function approvedExtra(node:DocumentData,tools:Record<string,string>) {
  const spec=extraSpec(node)
  return Boolean(spec&&(tools[String(node.UIName)]===spec.id||
    node.prototypeName==='ElementDateTimePicker'&&tools[String(node.UIName)]==='date')&&empty(node.uiInputLinkList)&&empty(node.uiOutputLinkList)&&
    Object.entries(node).every(([key,value])=>identityFields.has(key)||declarativeProperty(node,key,value))&&
    (empty(node.linkList)||z.array(nativeEventSlot).max(16).safeParse(node.linkList).success))
}
const noSource = (candidate:unknown):boolean => !candidate || typeof candidate!=='object' ||
  !(candidate as DocumentData).script && !(candidate as DocumentData).detailConfig && Object.values(candidate).every(noSource)
export function tableConfiguration(source:string) {
  const cleaned=source.replace(/^\s*(?:\/\*[\s\S]*?\*\/|\/\/[^\n]*(?:\n|$)|\s+)*/,'')
  const match=/^this\.table\(([\s\S]+)\);?\s*$/.exec(cleaned)
  if (!match) return
  try {
    const parsed=jsonRecord.safeParse(JSON.parse(match[1]))
    if (parsed.success) return parsed.data
  } catch { /* 原生回调通过语法树校验。 */ }
  return nativeCallConfiguration(source,'table')
}

export function inputConfiguration(source: string) {
  return z.object({changeTrigger:z.literal('enter')}).strict().safeParse(nativeCallConfiguration(source,'input')).data
}

// 原理：图表静态配置只能是有限的 JSON 配置，不允许将脚本藏进布局。
export function chartConfiguration(source: unknown) {
  if (typeof source !== 'string' || !source.startsWith('option=') || source.length > 24000) return
  try {
    const checked = jsonRecord.safeParse(JSON.parse(source.slice(7)))
    if (checked.success && Array.isArray(checked.data.series)) return checked.data
  } catch { /* 图表初始配置必须是合法 JSON。 */ }
}
function chartSourceOnly(value:unknown):boolean {
  if (!value || typeof value !== 'object') return true
  const node = value as DocumentData
  return !node.script && (!node.detailConfig || node.prototypeName==='ElementChart' && Boolean(chartConfiguration(node.detailConfig)))
    && Object.values(node).every(chartSourceOnly)
}

type InvalidComponentId = { file: string; index: number; component?: string }
export class AssemblyIdentityError extends SlotError {
  constructor(readonly details: { field: 'KSCGUID'; total: number; invalid: InvalidComponentId[]; expected: string }) {
    super('page_assembly_layout_invalid', 'Invalid native component identifiers in the assembly materials.')
  }
}

function checkedTopology(layout:DocumentData,content:DocumentData,name:string,mode:'table'|'charts'|'general',tools:Record<string,string>) {
  const size = assemblyPageSize(layout)
  if (!size || canonical(size) !== canonical(assemblyPageSize(content)) ||
      (mode !== 'general' && canonical(size) !== canonical(fullPageSize))) {
    throw blocked('page_assembly_layout_invalid')
  }
  const nodes=componentIndex(content.objects, true), layoutNodes=componentIndex(layout.objects, true)
  const invalid: InvalidComponentId[] = []
  for (const [file, components] of [['layout.json', layoutNodes], ['static.json', nodes]] as const) {
    components.forEach((node, index) => {
      if (!nativeGuid.safeParse(node.KSCGUID).success) {
        const name = localName.safeParse(node.UIName)
        invalid.push({ file, index, ...(name.success && { component: name.data }) })
      }
    })
  }
  if (invalid.length) throw new AssemblyIdentityError({ field: 'KSCGUID', total: invalid.length,
    invalid: invalid.slice(0, 24), expected: 'k + 31–32 hex digits, or 32–36 characters from [0-9a-f_-] (case insensitive)' })
  const verify = (page:DocumentData, indexed:DocumentData[]) => {
    const ids=new Set(indexed.map(node=>node.KSCGUID))
    const names=new Set(indexed.map(node=>node.UIName))
    const layer=indexed.filter(node=>node.prototypeName==='layer')
    const roots=indexed.filter(node=>node.prototypeName==='RContainer' && node.isRoot===true)
    const properties=page.pageProperty as DocumentData|undefined
    return Array.isArray(page.objects) && page.objects.length===1 && properties?.name===name &&
      indexed.length>3 && indexed.length<=120 && ids.size===indexed.length && names.size===indexed.length &&
      layer.length===1 && roots.length===1 && page.currentLayer===layer[0].KSCGUID &&
      indexed.every(node=>typeof node.UIName==='string' &&
        (node.prototypeName==='layer' || localName.safeParse(node.UIName).success) &&
        (staticTypes.has(String(node.prototypeName))||mode==='general'&&approvedExtra(node,tools))&&
        (!node.parentGUID || ids.has(node.parentGUID))) &&
      (mode==='table' ? noSource(page.objects) : chartSourceOnly(page.objects))
  }
  if (!verify(layout,layoutNodes) || !verify(content,nodes)) throw blocked('page_assembly_layout_invalid')
  const peel=structuredClone(content.objects)
  for (const node of componentIndex(peel)) if (node.prototypeName==='RCol' && Array.isArray(node.object))
    node.object=node.object.filter(value=>!String(value?.prototypeName).startsWith('Element'))
  if (canonical(peel)!==canonical(layout.objects) || content.currentLayer!==layout.currentLayer) {
    throw blocked('page_assembly_layout_invalid')
  }
  const controls=nodes.filter(node=>String(node.prototypeName).startsWith('Element'))
  const chartCount=controls.filter(node=>node.prototypeName==='ElementChart').length
  const tableCount=controls.filter(node=>node.prototypeName==='ElementTable').length
  if (controls.length>(mode==='general'?64:16)||
      (mode==='charts'&&(chartCount!==2||tableCount!==0))||(mode==='table'&&(chartCount!==0||tableCount!==1)))
    throw blocked('page_assembly_layout_invalid')
  if(mode==='general'){
    const columns=new Map(nodes.filter(node=>node.prototypeName==='RCol').map(node=>[node.KSCGUID,node]))
    if(controls.some(node=>!Array.isArray(columns.get(node.parentGUID)?.object)||
      !(columns.get(node.parentGUID)?.object as DocumentData[]).includes(node)||
      node.prototypeName==='ElementChart'&&!chartConfiguration(node.detailConfig)))throw blocked('page_assembly_layout_invalid')
    if(!Array.isArray(content.dataLink)||content.dataLink.length||controls.some(node=>!empty(node.uiInputLinkList)||
      Array.isArray(node.uiOutputLinkList)&&node.uiOutputLinkList.some(link=>link?.enable===true)))
      throw blocked('page_assembly_bindings_unverified')
  }
  return controls
}

const generalizedRender=z.array(z.object({component:localName,method:z.enum(['SetData','SetOption']),
  input:localName,adapter:localName}).strict()).max(16)
const toolkitMap=z.record(localName,z.string().min(1).max(160))

export async function assemblyAssets(wosRoot:string, taskPath:string, authority:AssemblyAuthority) {
  if (!authority.assets || isAbsolute(taskPath) || isAbsolute(authority.assets.directory)) throw blocked('page_assembly_assets_unverified')
  const tasks=await realpath(join(wosRoot,'wos4-artifacts','tasks'))
  const task=await realpath(resolve(wosRoot,taskPath))
  if (!own(tasks,task)) throw blocked('page_assembly_assets_unverified')
  const assetsRoot=await realpath(join(task,'assets'))
  const storage=await realpath(resolve(task,authority.assets.directory))
  if (!own(assetsRoot,storage)) throw blocked('page_assembly_assets_unverified')
  const checked = async (kind:'layout'|'static'|'variables'|'behavior'|'bindings'|'bound_static') => {
    const expected=join(storage,kind.replace('_','-')+'.json')
    const file=await realpath(expected)
    if (file!==expected || !(await stat(file)).isFile()) throw blocked('page_assembly_assets_unverified')
    if ((await stat(file)).size>524288) throw blocked('page_assembly_assets_unverified')
    const bytes=await readFile(file)
    if (bytes.length>524288 || hash(bytes)!==authority.assets![`${kind}_sha256`]) throw blocked('page_assembly_assets_unverified')
    return JSON.parse(bytes.toString('utf8'))
  }
  // 原理：只在已签发的任务资产目录读取固定文件名，并逐份核对冻结哈希。
  const [layoutRaw,staticRaw,variablesRaw,behaviorRaw,bindings,boundStatic]=await Promise.all([
    checked('layout'),checked('static'),checked('variables'),checked('behavior'),checked('bindings'),
    authority.assets.bound_static_sha256?checked('bound_static'):undefined])
  return parseAssemblyDocuments(authority.page_name, layoutRaw, staticRaw, variablesRaw, behaviorRaw, bindings, boundStatic)
}

export function parseAssemblyDocuments(pageName:string, layoutRaw:unknown, staticRaw:unknown,
  variablesRaw:unknown, behaviorRaw:unknown, bindings:Record<string,any>, boundStatic?:unknown) {
  const layout=jsonRecord.parse(layoutRaw), content=structuredClone(jsonRecord.parse(staticRaw))
  const general=Array.isArray(bindings?.render)
  const chartTrial=!general&&bindings?.render?.method==='SetOption'
  const toolkits=general?toolkitMap.parse(bindings.toolkits??{}):{}
  const controls=checkedTopology(layout,content,pageName,general?'general':chartTrial?'charts':'table',toolkits)
  const { variables,native }=versions.parse(variablesRaw)
  const {events:rawEvents,componentConfigs}=behavior.parse(behaviorRaw)
  const events:AssemblyEvent[]=rawEvents
  const inputs:AssemblyInput[]=[]
  const nativeBindings=new Map<string,DocumentData>()
  if(boundStatic!==undefined){
    if(!general)throw blocked('page_assembly_bindings_unverified')
    // [伪代码-3] 核对绑定版只增加已登记的原生链接，再从同一原始定义派生安装计划。
    // 原理：对照完整冻结对象，连原始未知字段也必须一致，拒绝用绑定材料替换布局或属性。
    const projected=structuredClone(jsonRecord.parse(boundStatic))
    const staticNodes=new Map(controls.map(node=>[node.KSCGUID,node]))
    for(const node of componentIndex(projected.objects)){
      const expected=staticNodes.get(node.KSCGUID)
      if(!expected)continue
      const added=linkFields.some(field=>!empty(node[field]))
      if(added){
        if(!verifyBindingRows(node,variables))throw blocked('page_assembly_bindings_unverified')
        nativeBindings.set(String(node.UIName),Object.fromEntries(linkFields.map(field=>[field,node[field]??[]])))
      }
      for(const field of linkFields){
        if(Object.hasOwn(expected,field))node[field]=expected[field]
        else delete node[field]
      }
    }
    if(canonical(projected)!==canonical(content))throw blocked('page_assembly_bindings_unverified')
  }
  if(general){
    const declarations=z.record(localName,z.object({changeTrigger:z.literal('enter')}).strict())
      .safeParse(bindings.nativeInputOutput)
    if(!declarations.success)throw blocked('page_assembly_assets_invalid')
    for(const [component,configuration] of Object.entries(declarations.data)){
      if(!controls.some(node=>node.UIName===component&&node.prototypeName==='ElementInput')||
        !events.some(event=>event.component===component&&event.event==='Change'))
        throw blocked('page_assembly_bindings_unverified')
      inputs.push({component,configuration,source:'this.input('+JSON.stringify(configuration)+');'})
    }
  }
  const controlByName=new Map(controls.map(node=>[node.UIName,node]))
  const renderable=controls.filter(node=>['ElementTable','ElementChart'].includes(String(node.prototypeName)))
  const renders=general?generalizedRender.parse(bindings.render):[]
  const extra=controls.filter(node=>!staticTypes.has(String(node.prototypeName)))
  const hasVariable=(name:unknown)=>variables.some(item=>item.name===name)
  const renderValid=general
    ? renders.length===renderable.length&&new Set(renders.map(item=>item.component)).size===renders.length&&
      renders.every(item=>hasVariable(item.input)&&
        controlByName.get(item.component)?.prototypeName===(item.method==='SetData'?'ElementTable':'ElementChart')&&
        events.some(event=>event.file===item.adapter&&event.component===null&&event.event===item.input))&&
      Object.keys(toolkits).length===extra.length&&extra.every(node=>approvedExtra(node,toolkits))
    : bindings?.render&&hasVariable(bindings.render.input)&&
      (chartTrial
        ? Array.isArray(bindings.render.components)&&new Set(bindings.render.components).size===2&&
          bindings.render.components.length===2&&
          bindings.render.components.every((name:string)=>controlByName.get(name)?.prototypeName==='ElementChart')
        : controlByName.get(bindings.render.component)?.prototypeName==='ElementTable'&&bindings.render.method==='SetData')&&
      events.some(item=>item.file===bindings.render.adapter&&item.component===null)
  if (!Array.isArray(bindings?.connections) || canonical(bindings.connections)!==canonical(events.map(({file,component,event,sourceSha256})=>({file,component,event,sourceSha256}))) ||
    !renderValid ||
    native.length!==variables.length || new Set(variables.map(value=>value.name)).size!==variables.length ||
    new Set(variables.map(value=>value.guid)).size!==variables.length ||
    !variables.every(value=>native.filter(item=>item.varName===value.name && item.KSCGUID===value.guid &&
      item.varType===value.type && canonical(item.varDefaultValue)===canonical(value.default)).length===1) ||
    events.some(value=>hash(value.source)!==value.sourceSha256 ||
      (value.component ? !general&&(controlByName.get(value.component)?.prototypeName!=='ElementButton' || value.event!=='OnClick')
        : value.event!=='创建时' && !variables.some(item=>item.name===value.event))) ||
    new Set(events.map(value=>JSON.stringify([value.component,value.event]))).size!==events.length) {
    throw blocked('page_assembly_assets_invalid')
  }
  if(general){
    const occupied=new Set([...componentIndex(content.objects).map(node=>node.KSCGUID),...variables.map(item=>item.guid)])
    for(const control of controls)if(Array.isArray(control.linkList))for(const item of control.linkList)
      if(item?.KSCGUID)occupied.add(item.KSCGUID)
    const assigned=new Set<string>()
    for(const candidate of events){
      if(!candidate.component)continue
      const target=controlByName.get(candidate.component)
      if(!target||!empty(target.linkList)&&!Array.isArray(target.linkList))throw blocked('page_assembly_assets_invalid')
      const rows=Array.isArray(target.linkList)?target.linkList:[]
      const matches=rows.filter(row=>(row?.linkName??row?.name)===candidate.event)
      const slot=matches.length===1?nativeEventSlot.safeParse(matches[0]).data:undefined
      if(matches.length>1||matches.length===1&&!slot)throw blocked('page_assembly_assets_invalid')
      const knownLinkId=nativeEventIds.get(String(target.prototypeName))?.get(candidate.event)
      let guid=slot?.KSCGUID
      if(!guid){
        const linkId=knownLinkId
        if(!linkId||slot&&Number(slot.linkId)!==linkId||rows.some(row=>row!==matches[0]&&Number(row?.linkId)===linkId))
          throw blocked('page_assembly_assets_invalid')
        // [伪代码-6] 按已验证原生事件编号与冻结组件身份补齐缺失空槽。
        // 原理：只生成空禁用原生槽。编辑时仍必须从当前原生属性表读回同一 GUID 和事件名。
        guid='k'+hash(canonical([target.KSCGUID,candidate.event,linkId])).slice(0,31)
        if(occupied.has(guid))throw blocked('page_assembly_assets_invalid')
        const emptySlot={KSCGUID:guid,KSCLINKGUID:'',linkName:candidate.event,linkId,enable:false,script:''}
        target.linkList=slot?rows.map(row=>row===matches[0]?{...row,KSCGUID:guid}:row):[...rows,emptySlot]
        occupied.add(guid)
      }
      if(assigned.has(guid))throw blocked('page_assembly_assets_invalid')
      candidate.nativeGuid=guid
      if(knownLinkId!==undefined)candidate.nativeLinkId=knownLinkId
      else if(slot?.linkId!==undefined)candidate.nativeLinkId=Number(slot.linkId)
      assigned.add(guid)
    }
  }
  const configurations:AssemblyConfig[]=Object.entries(componentConfigs).map(([component,config])=>{
    const configuration=tableConfiguration(config.source)
    const limit=general?48:8
    if (controlByName.get(component)?.prototypeName!=='ElementTable' || hash(config.source)!==config.sourceSha256 ||
        !configuration || !Array.isArray(configuration.columns) || configuration.columns.length<1 || configuration.columns.length>limit) {
      throw blocked('page_assembly_assets_invalid')
    }
    return {...config,component,configuration}
  })
  if (configurations.length!==(general?renderable.filter(node=>node.prototypeName==='ElementTable').length:chartTrial?0:1))
    throw blocked('page_assembly_assets_invalid')
  const catalog=extra.map(node=>({id:toolkits[String(node.UIName)],type:String(node.prototypeName)}))
  return { layout,content,variables,native,events,configurations,controls,catalog,inputs,nativeBindings }
}
export type AssemblyAssets = Awaited<ReturnType<typeof assemblyAssets>>
