import { randomUUID } from 'node:crypto'
import type { Page } from '../browser/page'
import type { Diagnostics } from '../browser/diagnostics'
import { exactPreview, nativeUpdateFieldKinds, nativeUpdateFileContent, saveReceipt } from './wos-layout'
import { protectedStructureSnapshot, structurePatch, verifyStructureTarget } from './wos-page-structure'
import { activePageEditor, applyStructurePatch, catalogGroupProjection, installEvent, installInput, installNativeBindings, installTable, installTree, installVariables, nativePress, readBacking, readEventBindings, readEventDialogFacts, readInputConfig, readTableConfig,
  nativeVariableRevision, reviseNativeText, sameEditor, scoped, sitePoint, tableEditorFacts, verifyAssemblyToolkits, waiting, type Editor } from './wos-page-assembly-dom'
import { AssemblyInvariantError, assemblyPageSize, blocked, cacheInvariantSnapshot, canonical, chartConfiguration, componentIndex, explainInvariantMismatch, extraWidgetProperties, hash, inputConfiguration, layoutGeometry,
  layoutGeometryFields, layoutGeometryName, layoutGeometryValue, persistedExtraWidgetProperties, persistedWidgetProjection, tableConfiguration, type AssemblyAction,
  type AssemblyAssets, type AssemblyAuthority, type BehaviorRevision, type DocumentData, type TextPatch, type VariablePatch } from './wos-page-assembly-assets'
import { SlotError } from '../slots/write-gate'
import { assertFrontendEditorChange, assertFrontendEditorExpected, confirmedFrontendSaveVersion, frontendSaveFileWitness, frontendSaveVersion, FrontendReopenConflict, type FrontendEditorGuard } from './wos-frontend-editor'
import { nativePageInputIds } from './wos-page-assembly-native'

type Child = {id:string;ready:boolean;page:Page}
type SectionHashes = NonNullable<NonNullable<AssemblyAuthority['saved_inspection']>['section_sha256']>
type Attempt = { identity:string; stage:'applying'|'applied'|'saving'|'saved'|'previewing'|'previewed';
  original:Editor; latest:Editor; fingerprint?:string; savedSections?:SectionHashes; ticket?:string;
  coldVerified?:boolean; applyTicket?:string; applyCursor?:number; cursor?:number; savedEditor?:FrontendEditorGuard['expected'];
  saveVersion?:Awaited<ReturnType<typeof frontendSaveVersion>>; savedFile?:ReturnType<typeof frontendSaveFileWitness>;
  saveFields?:ReturnType<typeof nativeUpdateFieldKinds>; closeEditor?:FrontendEditorGuard['expected'] }
const attempts=new WeakMap<Page,Attempt>()
const same=(a:unknown,b:unknown)=>canonical(a)===canonical(b)
const authorityIdentity=(a:AssemblyAuthority)=>canonical([a.platform_id,a.page_guid,a.page_model_id,a.page_model_guid,a.parent_guid,a.page_name])
const evidence=(a:AssemblyAuthority,e:Editor)=>({frame_id:e.frame,page_name:a.page_name,platform_id:a.platform_id,page_guid:a.page_guid,
  page_model_id:a.page_model_id,page_model_guid:a.page_model_guid})
const numericVersion=(a:AssemblyAuthority)=>({model_type:1005,version:0,parent_guid:a.parent_guid})

export async function previousAssemblyClosed(page: Page, previous: Attempt | undefined, nextIdentity: string) {
  if (!previous || previous.identity === nextIdentity || !previous.coldVerified ||
      (previous.stage !== 'saved' && previous.stage !== 'previewed')) return false
  const frames = await page.frameList()
  return frames.length > 0 && !frames.some(frame => frame.id === previous.latest.frame || frame.id === previous.original.frame)
}

async function reconcileSavedEditor(page:Page,origin:string,a:AssemblyAuthority,run:Attempt){
  if(!run.saveVersion||run.closeEditor)return
  const before=run.saveVersion
  // The native receipt can arrive while the editor briefly rerenders. Keep the dispatched
  // baseline until a complete editor read proves the same document and saved content.
  const after=await waiting(async()=>{
    try{return await frontendSaveVersion(page,origin,a)}
    catch(error){
      if(error instanceof SlotError&&['page_assembly_editor_unverified','wos_frontend_editor_changed'].includes(error.code))return null
      throw error
    }
  },1400)
  if(after)run.closeEditor=confirmedFrontendSaveVersion(before,after,run.savedFile)
}

async function confirmAssemblySave(page:Page,journal:Diagnostics,origin:string,a:AssemblyAuthority,run:Attempt){
  if(run.cursor===undefined||!await saveReceipt(page,journal,origin,run.latest.frame,a.platform_id,run.cursor,request=>{
    // 原理：仅原生成功的同帧 Update 可提供保存文件见证，重开仍核对文档及当前运行态。
    if(run.saveVersion){
      run.savedFile=frontendSaveFileWitness(nativeUpdateFileContent(request),a.page_name)
      run.saveFields=nativeUpdateFieldKinds(request)
    }
  }))throw blocked('page_assembly_save_outcome_unknown')
  run.stage='saved'
}

export async function assertFrontendEditorSaved(page:Page,origin:string,a:AssemblyAuthority,expected:FrontendEditorGuard['expected']){
  const saved=attempts.get(page)
  if(saved?.stage!=='saved'||saved.identity!==authorityIdentity(a)||!same(saved.savedEditor,expected))
    throw blocked('page_assembly_saved_editor_unverified')
  const current=await frontendSaveVersion(page,origin,a)
  if(current.expected.document!==expected.document)throw blocked('wos_frontend_editor_document_changed')
  if(current.expected.version===(saved.closeEditor??expected).version)return
  const baseline=saved.saveVersion
  // A read at the moment the ACK arrives can still see the dispatch baseline. This is
  // not a second saved version. Accept a later normalization only from the original witness.
  if(baseline&&(!saved.closeEditor||saved.closeEditor.version===baseline.expected.version)){
    const confirmed=confirmedFrontendSaveVersion(baseline,current,saved.savedFile)
    if(confirmed){saved.closeEditor=confirmed;return}
  }
  throw new FrontendReopenConflict({
    changed_sections:baseline ? Object.keys(current.sections).filter(key=>current.sections[key]!==baseline.sections[key]):[],
    request_fields:saved.saveFields??[],
    saved_content_witness:Boolean(saved.savedFile),
    saved_content_matches:saved.savedFile?.exact===current.saved_projection.exact,
    mounted_controls_witness:Boolean(baseline?.controls&&current.controls),
    native_render_count_matches:current.native_count_matches,
    saved_projection_differences:saved.savedFile ? Object.keys(current.saved_projection.sections)
      .filter(key=>current.saved_projection.sections[key]!==saved.savedFile?.sections[key]) : []
  })
}
const blank=(data:DocumentData)=>{
  const occupied=(value:unknown):boolean=>!!value&&typeof value==='object'&&
    (String((value as DocumentData).prototypeName??'').startsWith('Element') ||
      Boolean((value as DocumentData).script) || Object.values(value).some(occupied))
  return Array.isArray(data.objects) && data.objects.length===1 &&
    Array.isArray(data.variable) && data.variable.length===0 && Array.isArray(data.dataLink) && data.dataLink.length===0 &&
    !occupied(data.objects) && !occupied(data.linkMng)
}
const propertyOf=(data:DocumentData)=>data.pageProperty as DocumentData|undefined

function matchesAssemblyBlank(live:Editor,a:AssemblyAuthority){
  // [伪代码-10] 在原生派发前核对当前冷帧原件，并还原三处一致变化的合成根引用。
  // 原理：整份原件指纹必须等于冻结版。已受管重开的同页可以使用新根标识，其他字段不参与替换。
  const data=live.state.data
  const raw=hash(canonical(data))
  const expected=a.assets?.baseline_sha256
  const reset=a.reset_apply
  if(!expected||!blank(data)||(reset&&(live.frame!==reset.frame_id||raw!==reset.observed_blank_sha256)))return false
  if(raw===expected)return true
  if(!reset?.frozen_root_guid)return false
  const normalized=structuredClone(data)
  const layer=(normalized.objects as DocumentData[])[0]
  const root=layer?.object as DocumentData|undefined
  const rows=root?.rowsManager as DocumentData[]|undefined
  const current=root?.KSCGUID
  if(layer?.prototypeName!=='layer'||root?.prototypeName!=='RContainer'||root.isRoot!==true||
    typeof current!=='string'||!/^k[0-9a-f]{31}$/i.test(current)||current===reset.frozen_root_guid||
    !Array.isArray(rows)||rows.length!==2||!rows.every(row=>row?.prototypeName==='RRow'&&row.parentGUID===current))return false
  root.KSCGUID=reset.frozen_root_guid
  for(const row of rows)row.parentGUID=reset.frozen_root_guid
  return hash(canonical(normalized))===expected
}

async function revisionInvariant(page:Page,e:Editor,a:AssemblyAuthority,origin:string,patch:TextPatch,side:'before'|'after'){
  const pageData=structuredClone(e.state.data)
  const backing=await readBacking(page,e,a,origin)
  if(!backing)throw blocked('page_assembly_revision_conflict')
  const root=componentIndex(pageData.objects).filter(node=>node.prototypeName==='RContainer'&&node.isRoot===true)
  if(root.length!==1)throw blocked('page_assembly_revision_conflict')
  for(const nodes of [componentIndex(pageData.objects),backing.components]){
    const candidates=nodes.filter(node=>node.UIName===patch.component.name || node.KSCGUID===patch.component.guid)
    const node=candidates[0]
    if(candidates.length!==1||node.KSCGUID!==patch.component.guid||node.UIName!==patch.component.name||
      node.prototypeName!==patch.component.type||node.text!==patch[side].text||!same(node.langKeys,patch[side].langKeys))
      throw blocked('page_assembly_revision_conflict')
    delete node.text
    delete node.langKeys
  }
  // 原理：原生重挂载可重签图层、根、无脚本禁用连接及按钮禁用出口时间戳；其余节点、变量、绑定和脚本全部参与指纹。
  const layer=Array.isArray(pageData.objects)&&pageData.objects.length===1?(pageData.objects[0] as DocumentData|undefined):undefined
  const layerGuid=layer?.prototypeName==='layer'&&typeof layer.KSCGUID==='string'?layer.KSCGUID:undefined
  const rootGuid=root[0].KSCGUID
  const inactiveLink=(link:unknown)=>link&&typeof link==='object'&&(link as DocumentData).enable===false&&
    !(link as DocumentData).script&&(link as DocumentData).KSCGUID ? {...(link as DocumentData),KSCGUID:'@native-inactive-link'} : link
  const normalize=(value:unknown,isRootPage=false):unknown=>{
    if(Array.isArray(value))return value.map(item=>normalize(item))
    if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,child])=>{
      if(isRootPage&&key==='currentLayer'&&layerGuid)return [key,'@native-layer']
      if((key==='KSCGUID'||key==='parentGUID')&&layerGuid&&child===layerGuid)return [key,'@native-layer']
      if((key==='KSCGUID'||key==='parentGUID')&&child===rootGuid)return [key,'@native-root']
      if(key==='linkList'&&Array.isArray(child))return [key,child.map(link=>normalize(inactiveLink(link)))]
      if(key==='uiOutputLinkList'&&Array.isArray(child))return [key,child.map(row=>{
        if(row&&typeof row==='object'&&row.key==='button.trigger.dataSetOutput'&&row.enable===false&&
          row.method==='setButtonOutputData'&&Array.isArray(row.source)&&row.source.length===1&&
          row.source[0]&&typeof row.source[0]==='object'&&row.source[0].name==='dataSetLink'&&
          typeof row.source[0].id==='string'&&/^id-\d{13}$/.test(row.source[0].id)){
          return normalize({...row,source:[{...row.source[0],id:'@native-button-output-id'}]})
        }
        return normalize(row)
      })]
      return [key,normalize(child)]
    }))
    return value
  }
  const {renderComponents:_rc,updateFlag:_uf,languageRes:_lr,...stablePageData}=pageData
  const normalized={pageData:normalize(stablePageData,true),components:normalize(backing.components),
    variables:normalize(backing.variables),links:Array.isArray(backing.links)?backing.links.map(link=>normalize(inactiveLink(link))):normalize(backing.links)}
  return {digest:hash(canonical(normalized)),normalized}
}

function remount(source:DocumentData,next=randomUUID().replaceAll('-','_')):DocumentData{
  // 原理：旧空页 layer 的 Vue 实例会复用旧根名称。给本次受管原生树新的 layer 身份，组件身份仍来自冻结资产。
  const initial=source.currentLayer
  const map=(value:unknown):unknown=>{
    if(value===initial)return next
    if(Array.isArray(value))return value.map(map)
    if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,child])=>[key,map(child)]))
    return value
  }
  return map(source) as DocumentData
}

const select=(node:DocumentData,keys:string[])=>Object.fromEntries(keys.map(key=>[key,node[key]??null]))
const structureNodes=(data:DocumentData)=>componentIndex(data.objects).filter(node=>!String(node.prototypeName).startsWith('Element'))
const rootGuid=(value:unknown)=>typeof value==='string'&&/^k[0-9a-f]{31,32}$/i.test(value)
const layerGuid=(value:unknown)=>rootGuid(value)||typeof value==='string'&&
  /^[0-9a-f]{8}([-_])[0-9a-f]{4}\1[0-9a-f]{4}\1[0-9a-f]{4}\1[0-9a-f]{12}$/i.test(value)
const guidLength=(value:unknown)=>typeof value==='string'?Math.min(value.length,128):0
export function assemblyLayoutGeometryDifferences(data:DocumentData,source:DocumentData,sanitize:(text:string)=>string){
  // 原理：沿用装配的遍历顺序和几何投影。回执只展示有限的只读差异，不参与任何放行判断。
  const actual=structureNodes(data), expected=structureNodes(source)
  const items=[]
  let total=0
  for(let index=0;index<Math.max(actual.length,expected.length);index++){
    const expectedGeometry=layoutGeometry(expected[index]??{})
    const actualGeometry=layoutGeometry(actual[index]??{})
    const component=layoutGeometryName(expected[index]?.UIName,sanitize)
    for(const field of layoutGeometryFields){
      if(same(expectedGeometry[field],actualGeometry[field]))continue
      total++
      if(items.length<12)items.push({index,component,field,
        expected:layoutGeometryValue(field,expectedGeometry[field],sanitize),
        actual:layoutGeometryValue(field,actualGeometry[field],sanitize)})
    }
  }
  return {total,items}
}

export function assemblyLayoutFacts(data:DocumentData,source:DocumentData,nativeBlankLayer?:string){
  const actual=structureNodes(data)
  const expected=structureNodes(source)
  const layer=actual[0], sourceLayer=expected[0]
  const root=layer?.object as DocumentData|undefined
  const sourceRoot=sourceLayer?.object as DocumentData|undefined
  const rootRows=(node?:DocumentData)=>Array.isArray(node?.rowsManager)&&node.rowsManager.every(row=>
    row?.prototypeName==='RRow'&&row.parentGUID===node.KSCGUID)
  const facts={
    one_layer:Array.isArray(data.objects)&&data.objects.length===1&&layer?.prototypeName==='layer',
    one_root:actual.filter(node=>node.prototypeName==='RContainer'&&node.isRoot===true).length===1&&
      root?.prototypeName==='RContainer'&&root.isRoot===true,
    unique_guids:new Set(actual.map(node=>node.KSCGUID)).size===actual.length,
    selector_matches_layer:data.currentLayer===layer?.KSCGUID,
    selector_matches_frozen:data.currentLayer===source.currentLayer,
    selector_matches_native_blank:layerGuid(nativeBlankLayer)&&data.currentLayer===nativeBlankLayer&&
      !componentIndex(data.objects).some(node=>node!==layer&&node.KSCGUID===nativeBlankLayer),
    layer_guid_valid:layerGuid(layer?.KSCGUID),
    root_guid_valid:rootGuid(root?.KSCGUID),
    root_parent_matches:Boolean(layer&&root?.parentGUID===layer.KSCGUID),
    root_children_match:rootRows(root),
    root_name_matches:Boolean(root&&sourceRoot&&root.UIName===sourceRoot.UIName),
    layer_guid_length:guidLength(layer?.KSCGUID),root_guid_length:guidLength(root?.KSCGUID),
    selector_length:guidLength(data.currentLayer),root_rows:Array.isArray(root?.rowsManager)?root.rowsManager.length:0
  }
  const sourceAnchored=sourceLayer?.prototypeName==='layer'&&source.currentLayer===sourceLayer.KSCGUID&&
    layerGuid(sourceLayer.KSCGUID)&&sourceRoot?.prototypeName==='RContainer'&&sourceRoot.isRoot===true&&
    sourceRoot.parentGUID===sourceLayer.KSCGUID&&rootGuid(sourceRoot.KSCGUID)&&rootRows(sourceRoot)
  // 原生重开可恢复同页空白默认选择器，并重签实体层。仅在唯一实体层、根和子行闭合时规范化。
  const anchored=sourceAnchored&&facts.one_layer&&facts.one_root&&facts.unique_guids&&
    (facts.selector_matches_layer||facts.selector_matches_frozen||facts.selector_matches_native_blank)&&
    facts.layer_guid_valid&&facts.root_guid_valid&&
    facts.root_parent_matches&&facts.root_children_match&&facts.root_name_matches
  // 原理：平台重建当前图层与合成根 ID。只在原生父子引用闭合时对齐这两处，其余 GUID 和遍历顺序仍逐项比较。
  const project=(node:DocumentData)=>{
    if(node===layer)return {...node,KSCGUID:sourceLayer.KSCGUID}
    if(node===root)return {...node,KSCGUID:sourceRoot?.KSCGUID,parentGUID:sourceLayer.KSCGUID}
    if((root?.rowsManager as DocumentData[]).includes(node))return {...node,parentGUID:sourceRoot?.KSCGUID}
    return node
  }
  const normalized=anchored?actual.map(project):actual
  const identity=(nodes:DocumentData[])=>nodes.map(node=>select(node,['KSCGUID','UIName','prototypeName']))
  const parents=(nodes:DocumentData[])=>nodes.map(node=>select(node,['UIName','parentGUID']))
  const names=(nodes:DocumentData[])=>nodes.map(node=>select(node,['UIName','prototypeName']))
  // [伪代码-3] 按冻结画布尺寸核对装配前缀、保存和原生冷读。
  // 原理：重开必须回读同一页面尺寸，统一截图视口不能替代页面自身几何。
  const expectedSize=assemblyPageSize(source)
  return {
    layout_node_identity:anchored&&same(identity(normalized),identity(expected)),
    layout_parent_identity:anchored&&same(parents(normalized),parents(expected)),
    layout_geometry:same(actual.map(layoutGeometry),expected.map(layoutGeometry)),
    layout_page_size:Boolean(expectedSize&&same(propertyOf(data)?.pageSize,expectedSize)),
    layout_node_order:same(names(actual),names(expected)),
    layout_root_anchored:anchored,
    layout_root_guid_reissued:anchored&&root?.KSCGUID!==sourceRoot?.KSCGUID,
    layout_node_count:actual.length,layout_expected_node_count:expected.length,
    layout_guid_mismatch_count:normalized.filter((node,i)=>node.KSCGUID!==expected[i]?.KSCGUID).length,
    layout_parent_mismatch_count:normalized.filter((node,i)=>(node.parentGUID??null)!==(expected[i]?.parentGUID??null)).length,
    anchor_facts:facts
  }
}

const nativeTableOutputs:DocumentData[]=[
  ...['table.current.select.change','table.selection.change'].map(key=>({key,method:'',enable:false,source:[]})),
  ...['rowClick','rowDbClick','rowRightClick'].flatMap(prefix=>[
    {key:prefix+'.trigger.pageJump',method:'pageJump',source:[]},
    {key:prefix+'.dataSet.link',method:'runDataSet',source:[{dataSetLinks:[]}]},
    {key:prefix+'.param.link',method:'',source:[{paramLinks:[]}]}
  ].map(row=>({...row,enable:false,condition:{enable:false,list:[]}}))),
  // 同任务 B17 定版保存前原生导出还包含三项禁用的单元格点击出口。
  {key:'cellClick.trigger.pageJump',method:'pageJump',enable:false,source:[]},
  {key:'cellClick.dataSet.link',method:'runDataSet',enable:false,source:[{dataSetLinks:[]}],condition:{enable:false,list:[]}},
  {key:'cellClick.param.link',method:'',enable:false,source:[{paramLinks:[]}],condition:{enable:false,list:[]}}
]
const emptyList=(value:unknown)=>value==null||(Array.isArray(value)&&value.length===0)

const nativeRecord=(value:unknown):value is DocumentData=>!!value&&typeof value==='object'&&!Array.isArray(value)

function nativeInputsEmpty(node:DocumentData) {
  const list=node.uiInputLinkList
  if(emptyList(list))return true
  if(node.prototypeName!=='ElementDateTimePicker'||!Array.isArray(list)||list.length!==1)return false
  // 原理：原生日期控件默认生成两个空占位，即使包装的 enable 为 true 也没有数据源。
  const {source}=list[0]??{}
  if(!Array.isArray(source)||source.length!==2||source.some(item=>!nativeRecord(item)||typeof item.id!=='string'||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(item.id))||source[0].id===source[1].id)return false
  const common={belongedPage:'',dataSourceType:0,guid:''}
  const time={date:'',dateTime:'',time:''}
  return same(list,[{enable:true,key:'dateTimePicker.trigger.data',method:'setDateTimePickerLinkData',source:[
    {...common,id:source[0].id,name:'',options:{dataTimeMode:0,endTime:time,endTimeMode:0,
      fixedDateTime:{continuousTime:'',continuousUnit:0,dateTime:'',isContinuous:false,mode:0,unit:0},startTime:time,startTimeMode:0}},
    {...common,id:source[1].id,name:'otherConfig',options:{content:''},timeLimit:0}
  ]}])
}

function outputSignature(owner:string, row:DocumentData) {
  if(owner==='ElementTable')return nativeTableOutputs.find(expected=>row.key===expected.key)
  if(owner!=='ElementButton'||row.key!=='button.trigger.dataSetOutput')return
  const item=Array.isArray(row.source)?row.source[0]:undefined
  const id=nativeRecord(item)&&typeof item.id==='string'&&/^id-\d{13}$/.test(item.id)?item.id:null
  return {key:row.key,enable:false,method:'setButtonOutputData',
    source:[{id,name:'dataSetLink',guid:'',belongedPage:'',options:{dataSetLinks:[]}}]}
}

function outputSourceMatches(row:DocumentData,expected:DocumentData) {
  if(row.key==='button.trigger.dataSetOutput'&&
    (!Array.isArray(expected.source)||expected.source[0]?.id===null))return false
  if(same(row.source,expected.source))return true
  // 原理：当前 WOS 静态模块实测两个选择事件使用一条空 prop/link 占位。空数组仍兼容历史导出。
  return (row.key==='table.current.select.change'||row.key==='table.selection.change')&&same(row.source,[{prop:'',link:''}])
}

function inspectOutput(side:'stored'|'registered', node:DocumentData){
  const owner=String(node.prototypeName)
  const list=node.uiOutputLinkList
  if(emptyList(list))return
  const rows=Array.isArray(list)?list:[list]
  const seen=new Set<unknown>()
  const counts={rows:0,recognized:0,enabled:0,source_conflicts:0,condition_conflicts:0,unknown_keys:0,
    method_conflicts:0,extra_fields:0,label_fields:0,name_fields:0,lang_keys_fields:0,malformed_rows:0}
  for(const row of rows.slice(0,120)){
    counts.rows++
    if(!Array.isArray(list)||!nativeRecord(row)){counts.malformed_rows++;continue}
    counts.label_fields+=Number(Object.hasOwn(row,'label'))
    counts.name_fields+=Number(Object.hasOwn(row,'name'))
    counts.lang_keys_fields+=Number(Object.hasOwn(row,'langKeys'))
    const expected=outputSignature(owner,row)
    if(!expected||seen.has(row.key)){counts.unknown_keys++;continue}
    seen.add(row.key)
    const disabled=row.enable===false
    const source=outputSourceMatches(row,expected)
    const condition=same(row.condition,expected.condition)
    const method=row.method===expected.method
    const fields=Object.keys(row).length===Object.keys(expected).length&&Object.keys(row).every(key=>Object.hasOwn(expected,key))
    counts.enabled+=Number(!disabled)
    counts.source_conflicts+=Number(!source)
    counts.condition_conflicts+=Number(!condition)
    counts.method_conflicts+=Number(!method)
    counts.extra_fields+=Number(!fields)
    counts.recognized+=Number(disabled&&source&&condition&&method&&fields)
  }
  return {verified:rows.length===counts.recognized,facts:{side,
    owner:['ElementButton','ElementTable','ElementText'].includes(owner)?owner:'other',...counts}}
}

export function assemblyBindingFacts(data:DocumentData,stored:DocumentData[],registered:DocumentData[]){
  // 原理：只兼容真平台生成的固定空禁用出口，活跃连接及未经验证的附加字段仍冲突。
  const controls=[...stored,...registered]
  const outputs=[...stored.map(node=>inspectOutput('stored',node)),...registered.map(node=>inspectOutput('registered',node))]
    .filter(item=>item!==undefined)
  return {
    bindings_serialized_empty:Array.isArray(data.dataLink)&&data.dataLink.length===0,
    bindings_inputs_empty:controls.every(nativeInputsEmpty),
    bindings_outputs_empty:controls.every(node=>emptyList(node.uiOutputLinkList)),
    bindings_outputs_verified:outputs.every(item=>item.verified),
    bindings_generated_output_count:outputs.reduce((total,item)=>total+item.facts.recognized,0),
    bindings_conflicting_output_owner_count:outputs.filter(item=>!item.verified).length,
    binding_shape_facts:outputs.slice(0,40).map(item=>item.facts)
  }
}

function checkedBindings(data:DocumentData,stored:DocumentData[],registered:DocumentData[],assets:AssemblyAssets,persisted=false) {
  const desired=assets.nativeBindings
  const tracked=(node:DocumentData)=>desired.has(String(node.UIName))
  const unbound=assemblyBindingFacts(data,stored.filter(node=>!tracked(node)),registered.filter(node=>!tracked(node)))
  const clean=unbound.bindings_serialized_empty&&unbound.bindings_inputs_empty&&unbound.bindings_outputs_verified
  const matches=(node:DocumentData,links:DocumentData)=>same({
    uiInputLinkList:node.uiInputLinkList??[],uiOutputLinkList:node.uiOutputLinkList??[]
  },links)
  const exactly=(nodes:DocumentData[],name:string,check:(node:DocumentData)=>boolean)=>{
    const named=nodes.filter(node=>node.UIName===name)
    return named.length===1&&check(named[0])
  }
  const ready=clean&&[...desired].every(([name,links])=>
    exactly(registered,name,node=>matches(node,links))&&exactly(stored,name,node=>matches(node,links)||
      !persisted&&nativeInputsEmpty(node)&&emptyList(node.uiOutputLinkList)))
  const pending=clean&&desired.size>0&&[...desired].every(([name])=>[stored,registered].every(nodes=>
    exactly(nodes,name,node=>nativeInputsEmpty(node)&&emptyList(node.uiOutputLinkList))))
  return {ready,pending}
}

function matchesVariable(item:DocumentData,variable:AssemblyAssets['variables'][number],assets:AssemblyAssets){
  const expected=assets.native.find(value=>value.KSCGUID===variable.guid)
  return item.KSCGUID===variable.guid&&item.varName===variable.name&&item.varType===variable.type&&
    same(item.varDefaultValue,variable.default)&&
    (!expected||!Object.hasOwn(expected,'isPublic')||Boolean(item.isPublic)===expected.isPublic)
}
const digest=(value:unknown)=>hash(canonical(value))
const layoutProjection=(nodes:DocumentData[])=>nodes.filter(node=>['RContainer','RRow','RCol'].includes(String(node.prototypeName)))
  .map(node=>[node.UIName,node.prototypeName,node.widthStrategy??null,node.heightStrategy??null,node.offset??null,
    node.heightStrategy==='fixedsize'?Number(node.height):null,
    node.widthStrategy==='fixedsize'?['xs','sm','md','lg','xl'].map(key=>Number(node[key+'Width'])):null])

function matchesFrozenControl(node:DocumentData,expected:DocumentData) {
  const fields=['KSCGUID','UIName','prototypeName','parentGUID']
  if(!same(select(node,fields),select(expected,fields)))return false
  if(expected.prototypeName==='ElementChart')return same(chartConfiguration(node.detailConfig),chartConfiguration(expected.detailConfig))
  const extra=extraWidgetProperties(expected)
  if(extra)return node.objectType===2&&node.elementuiType===expected.prototypeName&&
    same(extraWidgetProperties(node,expected),extra)
  if(expected.prototypeName==='ElementTable')return true
  const field=expected.prototypeName==='ElementButton'?'text':'value'
  return node[field]===expected[field]
}

function componentSignature(node:DocumentData,expected:DocumentData) {
  const extra=extraWidgetProperties(node,expected)
  const option=expected.prototypeName==='ElementChart'?chartConfiguration(node.detailConfig):undefined
  const field=expected.prototypeName==='ElementButton'?'text':'value'
  // An explicitly empty table seed is defined by the frozen asset. WOS may replace
  // its live value with derived table state after loading the same saved file.
  const emptyTable=expected.prototypeName==='ElementTable'&&Array.isArray(expected.value)&&expected.value.length===0
  const value=extra?digest(extra):option?digest(option):emptyTable?expected.value:node[field]??null
  return [expected.UIName,expected.KSCGUID,expected.prototypeName,value]
}

export function reviseAssemblySources(assets:AssemblyAssets,revision:BehaviorRevision){
  const files=[...assets.events,...assets.configurations]
  const changes=new Map(revision.changes.map(change=>[change.file,change]))
  for(const change of revision.changes){
    const matching=files.filter(item=>item.file===change.file)
    if(matching.length!==1||matching[0].sourceSha256!==change.before_sha256||hash(change.source)!==change.source_sha256)
      throw blocked('page_assembly_behavior_revision_source_conflict')
  }
  const source=<T extends {file:string;source:string;sourceSha256:string}>(item:T):T=>{
    const change=changes.get(item.file)
    return change ? {...item,source:change.source,sourceSha256:change.source_sha256} : item
  }
  return {...assets,events:assets.events.map(source),configurations:assets.configurations.map(item=>{
    if(!changes.has(item.file))return item
    const next=source(item)
    const configuration=tableConfiguration(next.source)
    if(!configuration||!Array.isArray(configuration.columns)||configuration.columns.length<1||configuration.columns.length>24)
      throw blocked('page_assembly_behavior_revision_table_invalid')
    return {...next,configuration}
  })}
}

function behaviorInvariant(sections:SectionHashes,base:AssemblyAssets,updated:AssemblyAssets){
  const {events,tables,...stable}=sections
  return hash(canonical({stable,
    ...(!base.events.some((event,i)=>event.sourceSha256!==updated.events[i].sourceSha256)?{events}:{}),
    ...(!base.configurations.some((config,i)=>config.sourceSha256!==updated.configurations[i].sourceSha256)?{tables}:{})}))
}

function revisedVariableAssets(assets:AssemblyAssets,patch:VariablePatch){
  const matches=assets.variables.filter(row=>row.name===patch.name||row.guid===patch.guid)
  if(matches.length!==1||matches[0].name!==patch.name||matches[0].guid!==patch.guid||
    matches[0].type!==patch.type||matches[0].default!==patch.before)throw blocked('page_assembly_variable_revision_conflict')
  return {...assets,variables:assets.variables.map(row=>row===matches[0]?{...row,default:patch.after}:row)}
}

async function variableInvariant(page:Page,e:Editor,a:AssemblyAuthority,origin:string,sections:SectionHashes,
  patch:VariablePatch,side:'before'|'after'){
  const native=await nativeVariableRevision(page,e,a,origin,patch,side)
  if(!native)throw blocked('page_assembly_variable_revision_conflict')
  const {variables:_variables,...other}=sections
  return hash(canonical({other,native}))
}

const needsNativeInputId=(expected:DocumentData,rows:DocumentData[])=>expected.prototypeName==='ElementInput'&&
  typeof expected.id==='string'&&rows.some(actual=>actual.KSCGUID===expected.KSCGUID&&!Object.hasOwn(actual,'id'))

const inputIdVerified=(input:{name:string;id:string|null}|undefined,expected:DocumentData)=>
  Boolean(input&&input.name===expected.UIName&&(input.id===expected.id||input.id===null))

async function nativeInputIdWitness(page:Page,e:Editor,a:AssemblyAuthority,origin:string,journal?:Diagnostics) {
  const query=origin+'/api/v1/Query'
  const events=journal?.query?.(0,1200,page.id,'response').events??[]
  const candidates=events.filter(event=>event.frame_id===e.frame&&event.url===query&&event.status===200&&
    event.mime_type==='application/json'&&event.request_id)
  const responses=candidates.filter(event=>page.requestBelongsToDocument(event.request_id!,e.frame))
  const facts={observed:candidates.length,document_bound:responses.length,body_available:0,page_packet:0}
  if(responses.length>32)return {facts}
  for(const event of responses.reverse()){
    const id=event.request_id!
    const raw=await page.responseBody(id,768*1024)
    if(raw.status!=='available'||raw.truncated)continue
    facts.body_available++
    if(!raw.body?.includes('page_data.json'))continue
    try {
      const ids=nativePageInputIds(JSON.parse(raw.body),a.page_name)
      if(ids&&page.requestBelongsToDocument(id,e.frame)){
        facts.page_packet++
        return {ids,facts}
      }
    } catch(error) {
      if(!(error instanceof SyntaxError))throw error
    }
  }
  return {facts}
}

async function fingerprint(page:Page,e:Editor,a:AssemblyAuthority,origin:string,assets:AssemblyAssets,persisted=false,legacyTable=false,journal?:Diagnostics,allowPendingEvents=false) {
  const serialized=componentIndex(e.state.data.objects)
  // 原理：冷帧的序列化树可先于原生组件注册就绪。限定同一帧只读等待，不改变页面。
  const backing=()=>readBacking(page,e,a,origin,persisted?assets.catalog:undefined)
  const native=persisted?await waiting(backing):await backing()
  const controls=native?.components
  if(!native||!controls||controls.length!==assets.controls.length)throw blocked('page_assembly_content_conflict')
  const layoutFacts=assemblyLayoutFacts(e.state.data,assets.layout,persisted?a.native_blank_layer:undefined)
  if(!layoutFacts.layout_node_identity||!layoutFacts.layout_parent_identity||!layoutFacts.layout_geometry||!layoutFacts.layout_page_size)
    throw blocked('page_assembly_content_conflict')
  if(!checkedBindings(e.state.data,serialized,controls,assets,persisted).ready)
    throw blocked('page_assembly_bindings_unverified')
  const variables=assets.variables.map(variable=>{
    const verified=native.variables.filter(item=>matchesVariable(item,variable,assets))
    if(verified.length!==1)throw blocked('page_assembly_variable_unverified')
    return [variable.name,variable.guid,variable.type,variable.default]
  })
  if(native.variables.length!==variables.length)throw blocked('page_assembly_variable_unverified')
  const needsInputWitness=persisted&&assets.controls.some(node=>needsNativeInputId(node,controls)||needsNativeInputId(node,serialized))
  const inputIds=needsInputWitness?(await nativeInputIdWitness(page,e,a,origin,journal)).ids:undefined
  const readControls=assets.controls.map(expected=>{
    const registered=controls.filter(node=>node.UIName===expected.UIName&&node.KSCGUID===expected.KSCGUID&&node.prototypeName===expected.prototypeName)
    const stored=serialized.filter(node=>node.UIName===expected.UIName&&node.KSCGUID===expected.KSCGUID&&node.prototypeName===expected.prototypeName)
    if(registered.length!==1||stored.length!==1||registered[0].parentGUID!==expected.parentGUID||
      stored[0].parentGUID!==expected.parentGUID)throw blocked('page_assembly_content_conflict')
    // 原理：冷读必须核对组件注册表与序列化树中的同一 JSON 图表配置。
    if(expected.prototypeName==='ElementChart'){
      const option=chartConfiguration(expected.detailConfig)
      if(!option||!same(chartConfiguration(registered[0].detailConfig),option)||
        !same(chartConfiguration(stored[0].detailConfig),option))throw blocked('page_assembly_chart_options_unverified')
      return componentSignature(registered[0],expected)
    }
    const extra=extraWidgetProperties(expected)
    if(extra){
      if(persisted){
        const input=inputIds?.get(String(expected.KSCGUID))
        if(!persistedExtraWidgetProperties(registered[0],stored[0],expected,
          inputIdVerified(input,expected),
          native.catalogGroups?.[String(expected.prototypeName)]))throw blocked('page_assembly_content_conflict')
        return componentSignature(expected,expected)
      }
      const envelope=(node:DocumentData)=>node.objectType===2&&node.elementuiType===expected.prototypeName
      if(!envelope(registered[0])||!envelope(stored[0])||
        !same(extraWidgetProperties(registered[0],expected),extra)||!same(extraWidgetProperties(stored[0],expected),extra))
        throw blocked('page_assembly_content_conflict')
      return componentSignature(registered[0],expected)
    }
    const field=expected.prototypeName==='ElementButton'?'text':'value'
    if(expected.prototypeName!=='ElementTable' && (registered[0][field]!==expected[field] || stored[0][field]!==expected[field]))
      throw blocked('page_assembly_content_conflict')
    return componentSignature(registered[0],expected)
  })
  const nativeEvents=await readEventBindings(page,e,a,origin,assets.events,persisted||Boolean(a.static_checkpoint||a.text_revision))
  const staticOnly=a.assembly_part==='static'
  if(!nativeEvents||nativeEvents.some(event=>staticOnly ? event.enabled||event.source_present :
    event.state!=='verified'&&!(allowPendingEvents&&event.state==='pending')))
    throw blocked('page_assembly_event_unverified')
  if(staticOnly){
    // 静态保存点须同时证明原生注册表与文件里都没有已启用的事件。
    const fileLinks=(e.state.data.linkMng as DocumentData|undefined)?.linkList
    if(!Array.isArray(fileLinks)||!Array.isArray(native.links)||
      [...fileLinks,...native.links,...[...serialized,...controls].flatMap(node=>Array.isArray(node.linkList)?node.linkList:[])]
        .some(link=>link?.enable===true||Boolean(link?.script)))throw blocked('page_assembly_event_unverified')
  }
  const hasExtended=assets.nativeBindings.size>0||assets.inputs.length>0
  if(hasExtended||a.assembly_part==='events'){
    const verified=new Set(nativeEvents.map(event=>event.link_guid))
    const registeredLinks=[...(native.links??[]),...controls.flatMap(node=>Array.isArray(node.linkList)?node.linkList:[])]
    if(registeredLinks.some(link=>(link?.enable===true||Boolean(link?.script))&&!verified.has(link?.KSCGUID)))
      throw blocked('page_assembly_event_unverified')
    if(persisted&&!staticOnly&&assets.events.some((event,index)=>{
      if(allowPendingEvents&&nativeEvents[index].state==='pending')return false
      const owner=serialized.find(node=>node.UIName===event.component&&String(node.prototypeName).startsWith('Element'))
      const links=event.component?owner?.linkList:(e.state.data.linkMng as DocumentData|undefined)?.linkList
      return !Array.isArray(links)||links.filter(row=>row.KSCGUID===nativeEvents[index].link_guid&&
        row.enable===true&&row.script===event.source).length!==1
    }))throw blocked('page_assembly_event_unverified')
  }
  const connections=(staticOnly?[]:assets.events).map(event=>[event.component,event.event,event.sourceSha256])
  for(const input of assets.inputs){
    const live=controls.find(node=>node.UIName===input.component)
    const raw=serialized.find(node=>node.UIName===input.component)
    if(typeof live?.detailConfig!=='string'||!same(inputConfiguration(live.detailConfig),input.configuration)||
      persisted&&raw?.detailConfig!==live.detailConfig)throw blocked('page_assembly_input_config_unverified')
    const index=readControls.findIndex(row=>row[0]===input.component)
    readControls[index].push(digest(input.configuration))
  }
  for(const [name,links] of assets.nativeBindings)readControls.find(row=>row[0]===name)!.push(digest(links))
  const tables=assets.configurations.map(config=>{
    const inspect=(node?:DocumentData)=>typeof node?.detailConfig==='string' ? tableConfiguration(node.detailConfig) : undefined
    const registered=controls.find(node=>node.UIName===config.component)
    const stored=serialized.find(node=>node.UIName===config.component)
    if(!same(inspect(registered),config.configuration)||persisted&&
      (!same(inspect(stored),config.configuration)||stored?.detailConfig!==registered?.detailConfig)) {
      throw blocked('page_assembly_table_unverified')
    }
    return [config.component,config.configuration,hash(String(registered?.detailConfig))]
  })
  const sourceSize=propertyOf(e.state.data)?.pageSize
  const layout=layoutProjection(serialized)
  const section_sha256={controls:digest(readControls),variables:digest(variables),events:digest(connections),
    tables:digest(tables),page_size:digest(sourceSize),layout:digest(layout)}
  if(a.static_checkpoint&&Object.entries(section_sha256).some(([key,value])=>
    key!=='events'&&a.static_checkpoint!.section_sha256[key as keyof SectionHashes]!==value))
    throw blocked('page_assembly_content_conflict')
  const signature=(controls:unknown)=>digest({readControls:controls,variables,connections,tables,sourceSize,layout})
  // Older builds hashed the derived table value directly. Recompute that exact digest from
  // the same verified page, allowing an absent value when the table was freshly saved.
  const legacy=legacyTable?[null,'registered'].map(mode=>signature(readControls.map((row,index)=>{
    const expected=assets.controls[index]
    if(expected.prototypeName!=='ElementTable'||!Array.isArray(expected.value)||expected.value.length!==0)return row
    const current=controls.find(node=>node.KSCGUID===expected.KSCGUID)
    return [...row.slice(0,3),mode==='registered'?current?.value??null:null]
  }))):undefined
  return {content_sha256:signature(readControls),section_sha256,...(legacy?{legacy_content_sha256:legacy}:{}),
    native:{components:readControls.length,variables:variables.length,connections:connections.length,
      table_columns:assets.configurations.reduce((count,item)=>count+(item.configuration.columns as unknown[]).length,0),
      ...(hasExtended?{bound_controls:assets.nativeBindings.size,input_configurations:assets.inputs.length,
        public_variables:assets.native.filter(item=>item.isPublic===true).length}:{})}}
}

export function catalogGroupEvidence(value:unknown,redact:(text:string)=>string) {
  const type=value===null?'null':Array.isArray(value)?'array':typeof value
  if(type==='undefined')return {type,state:'exact',escaped:'undefined'}
  if(['bigint','symbol','function'].includes(type)||type==='number'&&!Number.isFinite(value))return {type,state:'unavailable'}
  // 原理：保留严格投影实际看到的 JSON 类型。先做同页隐私核验，再仅输出短 ASCII 转义，不暴露其他属性。
  const raw=JSON.stringify(value)
  if(raw===undefined)return {type,state:'unavailable'}
  if(redact(raw)!==raw)return {type,state:'redacted'}
  const escaped=raw.replace(/[^\x20-\x7e]/g,char=>'\\u'+char.charCodeAt(0).toString(16).padStart(4,'0'))
  return escaped.length<=192?{type,state:'exact',escaped}:{type,state:'over-limit'}
}

const savedDiagnosticErrors=new Set(['page_assembly_content_conflict','page_assembly_bindings_unverified',
  'page_assembly_variable_unverified','page_assembly_event_unverified','page_assembly_table_unverified','page_assembly_input_config_unverified','page_assembly_revision_conflict'])
type StrictReader = () => Promise<{content_sha256:string;section_sha256:SectionHashes}>

async function savedDiagnostics(page:Page,live:Editor,a:AssemblyAuthority,origin:string,assets:AssemblyAssets,strict:StrictReader,journal:Diagnostics){
  // 原理：直接读原生注册映射，保留身份不匹配的项用于诊断，避免常规读入口在首个差异处截断。
  const backing=await scoped<{components:DocumentData[];variables:DocumentData[];catalogGroups?:Record<string,string>}>(
    page,live,a,origin,catalogGroupProjection(assets.catalog??[])+`
    const stored=storeNodes().filter(node=>node.prototypeName.startsWith('Element'));
    const registered=[...v.comMap.compMap.entries()].flatMap(([key,component])=>{
      const item=component?.propData;
      if(!stored.some(node=>node.UIName===key)&&!item?.prototypeName?.startsWith('Element'))return [];
      return [{...item,registryKey:key}];
    });
    const variables=p.variableMng?.objectToJson?.();
    if(!Array.isArray(variables)||registered.length>120||variables.length>120)return null;
    const snapshot=clone({components:registered,variables,catalogGroups});
    return JSON.stringify(snapshot).length<=300000?snapshot:null;
  `)
  const data=live.state.data
  const nodes=componentIndex(data.objects)
  const stored=nodes.filter(node=>String(node.prototypeName).startsWith('Element'))
  const registered=backing?.components??[]
  const variables=backing?.variables??[]
  const matchedVariables=assets.variables.filter(expected=>variables.filter(item=>item.KSCGUID===expected.guid&&
    item.varName===expected.name&&item.varType===expected.type&&same(item.varDefaultValue,expected.default)).length===1)
  const observedControls:unknown[][]=[]
  const observedTables:unknown[][]=[]
  const controls=assets.controls.map(expected=>{
    const inspect=(rows:DocumentData[],registry=false)=>{
      const candidates=rows.filter(node=>node.UIName===expected.UIName||node.KSCGUID===expected.KSCGUID||
        (registry&&node.registryKey===expected.UIName))
      const node=candidates.length===1?candidates[0]:undefined
      const guid=Boolean(node&&node.KSCGUID===expected.KSCGUID&&node.UIName===expected.UIName&&
        node.prototypeName===expected.prototypeName&&(!registry||node.registryKey===expected.UIName))
      const field=expected.prototypeName==='ElementButton'?'text':'value'
      return {guid,parent:guid&&node?.parentGUID===expected.parentGUID,
        title:guid&&(expected.prototypeName==='ElementTable'||node?.[field]===expected[field]),node,
        source:guid&&typeof node?.detailConfig==='string'?node.detailConfig:undefined}
    }
    const view=inspect(stored), native=inspect(registered,true)
    const expectedTable=assets.configurations.find(config=>config.component===expected.UIName)
    const configMatches=(source:string|undefined)=>!expectedTable||Boolean(source&&same(tableConfiguration(source),expectedTable.configuration))
    if(native.guid&&native.node)observedControls.push(componentSignature(native.node,expected))
    if(expectedTable&&native.source){
      const value=tableConfiguration(native.source)
      if(value)observedTables.push([expectedTable.component,value,hash(native.source)])
    }
    return {kind:expected.prototypeName,stored_guid:view.guid,stored_parent:view.parent,stored_title:view.title,
      registered_guid:native.guid,registered_parent:native.parent,registered_title:native.title,
      stored_table_config:configMatches(view.source),registered_table_config:configMatches(native.source),
      table_sources_equal:!expectedTable||Boolean(view.source&&view.source===native.source),
      stored_table_source_exact:!expectedTable||view.source===expectedTable.source,
      registered_table_source_exact:!expectedTable||native.source===expectedTable.source}
  })
  const events=await readEventBindings(page,live,a,origin,assets.events,true)
  const binding=assemblyBindingFacts(data,nodes,registered)
  const {anchor_facts:layout_anchor,...layout}=assemblyLayoutFacts(data,assets.layout,a.native_blank_layer)
  let observed:Awaited<ReturnType<StrictReader>>|undefined, failure:string|null=null
  try { observed=await strict() } catch(error) {
    if(!(error instanceof SlotError)||!savedDiagnosticErrors.has(error.code))throw error
    failure=error.code
  }
  const baseline=a.saved_inspection!
  const sections=baseline.section_sha256
  // 原理：严格验收可能在第一处差异结束。仍可独立比较能证明的分段；缺读返回 null。
  const partial:Partial<SectionHashes>={layout:digest(layoutProjection(nodes)),page_size:digest(propertyOf(data)?.pageSize)}
  if(observedControls.length===assets.controls.length&&registered.length===assets.controls.length)
    partial.controls=digest(observedControls)
  if(observedTables.length===assets.configurations.length)partial.tables=digest(observedTables)
  if(matchedVariables.length===assets.variables.length&&variables.length===assets.variables.length)
    partial.variables=digest(assets.variables.map(item=>[item.name,item.guid,item.type,item.default]))
  if(events?.length===assets.events.length&&events.every(item=>item.state==='verified'))
    partial.events=digest(assets.events.map(item=>[item.component,item.event,item.sourceSha256]))
  const sectionHashes=observed?.section_sha256??partial
  // [伪代码-13] 记录首个冷读控件差异与同文档原生响应见证状态。
  // 原理：复用严格属性投影，只返回字段名和受限计数。保留注册和序列化各自的定位，不带业务值。
  let first_control_difference
  const control_differences=[]
  const groupLabel=(value:unknown)=>value===undefined?'[absent]':value===null?'[null]':
    typeof value==='string'&&/^[\p{L}\p{N}_ -]{0,32}$/u.test(value)?value:'[unsupported]'
  if((failure==='page_assembly_content_conflict'||!failure)&&layout.layout_node_identity&&layout.layout_parent_identity&&
    layout.layout_geometry&&layout.layout_page_size&&registered.length===assets.controls.length){
    const needs=failure&&assets.controls.some(node=>needsNativeInputId(node,registered)||needsNativeInputId(node,stored))
    const witness=needs?await nativeInputIdWitness(page,live,a,origin,journal):undefined
    let firstVerified=true
    for(const [index,expected] of assets.controls.entries()){
      const entry=controls[index]
      if(!entry.registered_guid||!entry.stored_guid||!entry.registered_parent||!entry.stored_parent){
        firstVerified=false
        continue
      }
      const liveNode=registered.find(node=>node.KSCGUID===expected.KSCGUID)!
      const savedNode=stored.find(node=>node.KSCGUID===expected.KSCGUID)!
      const input=witness?.ids?.get(String(expected.KSCGUID))
      const exact=inputIdVerified(input,expected)
      const field=expected.prototypeName==='ElementButton'?'text':'value'
      const toolkitGroup=backing?.catalogGroups?.[String(expected.prototypeName)]
      const difference=failure?(persistedWidgetProjection(liveNode,savedNode,expected,exact,toolkitGroup)??
        {registered:entry.registered_title?[]:[field],stored:entry.stored_title?[]:[field]}):{registered:[],stored:[]}
      const properties={index,kind:expected.prototypeName,registered:difference.registered.slice(0,32),
        stored:difference.stored.slice(0,32)}
      const mismatch=properties.registered.length||properties.stored.length
      // 工具箱类目只公开受限标签，便于与原生压缩元数据对照。不公开其他字段的值。
      const groupMismatch=['ElementInput','ElementSelect'].includes(String(expected.prototypeName))&&
        (!same(liveNode.groupName,expected.groupName)||!same(savedNode.groupName,expected.groupName))
      if(mismatch||groupMismatch)control_differences.push({...properties,...(groupMismatch?{
        group_name:[expected.groupName,liveNode.groupName,savedNode.groupName].map(groupLabel),
        group_values:{
          frozen:catalogGroupEvidence(expected.groupName,value=>page.sanitizeStateText(value)),
          registered:catalogGroupEvidence(liveNode.groupName,value=>page.sanitizeStateText(value)),
          stored:catalogGroupEvidence(savedNode.groupName,value=>page.sanitizeStateText(value)),
          ...(toolkitGroup===undefined?{}:{toolkit:catalogGroupEvidence(toolkitGroup,value=>page.sanitizeStateText(value))})
        }}:{})})
      if(failure&&mismatch&&firstVerified&&!first_control_difference){
        const idRequired=needsNativeInputId(expected,[liveNode,savedNode])
        first_control_difference={...properties,input_id:!idRequired?'not_required':exact?'matched':input?'mismatch':'unavailable',
          ...(idRequired&&witness?{response:witness.facts}:{})}
      }
    }
  }
  return {facts:{...layout,registered_available:Boolean(backing),registered_controls:registered.length,serialized_controls:stored.length,
    expected_controls:assets.controls.length,registered_variables:variables.length,expected_variables:assets.variables.length,
    matched_variables:matchedVariables.length,bindings_serialized_empty:binding.bindings_serialized_empty,
    bindings_inputs_empty:binding.bindings_inputs_empty,bindings_outputs_verified:binding.bindings_outputs_verified,
    bindings_generated_output_count:binding.bindings_generated_output_count,
    bindings_conflicting_output_owner_count:binding.bindings_conflicting_output_owner_count,event_read_available:Boolean(events),
    revision_invariant_matches:!a.text_revision||Boolean(observed),
    revision_invariant_checked:!a.text_revision||Boolean(observed)||failure==='page_assembly_revision_conflict'},controls,
    events:assets.events.map((_,index)=>events?.[index]?.state??'unavailable'),strict_error:failure,
    observed_sha256:observed?.content_sha256??null,aggregate_matches:observed?observed.content_sha256===baseline.saved_sha256:null,
    layout_anchor,...(first_control_difference?{first_control_difference}:{}),
    ...(control_differences.length?{control_differences}:{}),section_matches:sections?Object.fromEntries(Object.entries(sections)
      .map(([key,saved])=>{
        const value=sectionHashes[key as keyof SectionHashes]
        return [key,value===undefined?null:saved===value]
      })):null}
}

function mustCurrent(first:Editor,current:Editor) {
  if(!sameEditor(first,current))throw blocked('page_assembly_editor_changed')
}

async function settledEditor(page:Page,a:AssemblyAuthority,origin:string){
  // 原理：最后一次原生确认的遮罩可能正在退场。只等待重读可用，不重放事件。
  const editor=await waiting(async()=>{
    try { return await activePageEditor(page,a,origin) }
    catch(error) {
      if(error instanceof SlotError&&error.code==='page_assembly_editor_unverified')return null
      throw error
    }
  })
  if(!editor)throw blocked('page_assembly_editor_after_events_unverified')
  return editor
}

async function readAppliedPrefix(page:Page,live:Editor,a:AssemblyAuthority,origin:string,assets:AssemblyAssets,journal?:Diagnostics){
  // [伪代码-11] 只读核对冻结布局、控件、变量、连接和已完成脚本，拒绝非连续前缀。
  // 原理：当前编辑器只允许从已证明的原生表格之后继续。未知字段或脚本漂移不打开编辑器写入。
  const record=await readBacking(page,live,a,origin)
  const data=live.state.data
  const nodes=componentIndex(data.objects)
  const expected=typeof data.currentLayer==='string'&&componentIndex(remount(assets.content,data.currentLayer).objects)
  const layoutDetails=assemblyLayoutFacts(data,assets.layout,a.static_checkpoint?a.native_blank_layer:undefined)
  const layout=layoutDetails.layout_node_identity&&layoutDetails.layout_parent_identity&&
    layoutDetails.layout_geometry&&layoutDetails.layout_page_size
  // 原理：已冷读的控件可能经过平台序列化，事件续批沿用冷读指纹的规范化规则。
  let checkpointMatches=false
  if(a.static_checkpoint){
    try{await fingerprint(page,live,a,origin,assets,true,false,journal,true);checkpointMatches=true}
    catch(error){if(!(error instanceof SlotError))throw error}
  }
  const components=a.static_checkpoint?checkpointMatches:Boolean(record&&expected&&record.components.length===assets.controls.length&&
    nodes.filter(node=>String(node.prototypeName).startsWith('Element')).length===assets.controls.length&&
    assets.controls.every(control=>{
      const expectedControl=expected.find(node=>node.KSCGUID===control.KSCGUID)!
      return [record.components,nodes].every(items=>items.filter(item=>matchesFrozenControl(item,expectedControl)).length===1)
    }))
  const variables=Boolean(record&&record.variables.length===assets.variables.length&&assets.variables.every(variable=>
    record.variables.filter(item=>matchesVariable(item,variable,assets)).length===1))
  const bindingDetails=assemblyBindingFacts(data,nodes,record?.components??[])
  const bindingState=checkedBindings(data,nodes,record?.components??[],assets,Boolean(a.static_checkpoint))
  const bindings=Boolean(record&&bindingState.ready)
  const table_editor_facts=await Promise.all(assets.configurations.map(config=>tableEditorFacts(page,live,a,origin,config.component,
    String(assets.controls.find(node=>node.UIName===config.component)?.KSCGUID))))
  const table_facts=await Promise.all(assets.configurations.map(async (config,index)=>{
    const read=await readTableConfig(page,live,a,origin,config,table_editor_facts[index]?.dialog_count===1)
    const columns=config.configuration.columns as DocumentData[]
    const matched=read?.guid===assets.controls.find(node=>node.UIName===config.component)?.KSCGUID
    return {registered_source_exact:read?.registered===config.source,stored_source_exact:read?.stored===config.source,
      registered_config_match:matched&&Boolean(read?.registered&&same(tableConfiguration(read.registered),config.configuration)),
      stored_config_match:matched&&Boolean(read?.stored&&read.stored===read.registered),
      registered_source_present:Boolean(read?.registered),stored_source_present:Boolean(read?.stored),
      rendered_headers_match:Boolean(read?.header.length&&same(read.header,columns.map(column=>column.label).filter(Boolean))),
      registered_derived_columns:read?.registered_columns===true,stored_derived_columns:read?.stored_columns===true}
  }))
  const configStates=table_facts.map(fact=>fact.registered_config_match&&fact.stored_config_match?'verified':
    !fact.registered_source_present&&!fact.stored_source_present?'pending':'conflict')
  for(const input of assets.inputs){
    const read=await readInputConfig(page,live,a,origin,input)
    const found=read?.guid===assets.controls.find(control=>control.UIName===input.component)?.KSCGUID
    configStates.push(found&&read&&same(inputConfiguration(read.registered),input.configuration)&&
      read.registered===read.stored?'verified':found&&read&&!read.registered&&!read.stored?'pending':'conflict')
  }
  const table=configStates.every(state=>state==='verified')
  const currentEvents=await readEventBindings(page,live,a,origin,assets.events,Boolean(a.static_checkpoint))
  const event_modal_facts=await readEventDialogFacts(page,live,a,origin,currentEvents?.map(({event,link_guid})=>({event,link_guid}))??[])
  const firstEvent=currentEvents?.find(event=>event.event==='创建时')
  const createDetails={create_default_present:firstEvent?.default_found===true,create_named_present:firstEvent?.named_found===true,
    create_source_present:firstEvent?.source_present===true,create_enabled:firstEvent?.enabled===true}
  const leaves=assets.events.map((_,index)=>currentEvents?.[index]?.state??'conflict')
  const matchedLinks=new Set(currentEvents?.map(event=>event.link_guid).filter(Boolean))
  const unwanted=!record?.links||[...record.links,...record.components.flatMap(node=>Array.isArray(node.linkList)?node.linkList:[])]
    .some(link=>(link?.enable===true||Boolean(link?.script))&&
      (typeof link?.KSCGUID!=='string'||!matchedLinks.has(link.KSCGUID)))
  const stages={layout,components,variables,bindings,table}
  const consecutive=(items:string[])=>{
    const first=items.indexOf('pending')
    return !items.includes('conflict')&&(first===-1||items.slice(first).every(value=>value==='pending'))
  }
  const clean=table_editor_facts.every(fact=>fact?.dialog_count===0)&&!unwanted&&event_modal_facts?.dialog_count===0&&event_modal_facts?.blocking_modal_count===0&&event_modal_facts?.visible_modal_count===0&&event_modal_facts?.editor_hit===true
  const emptyVariables=record?.variables.length===0&&Array.isArray(data.variable)&&data.variable.length===0
  const beforeConfiguration=configStates.every(state=>state==='pending')&&leaves.every(state=>state==='pending')
  const emptyControls=record?.components.length===0&&nodes.every(node=>!String(node.prototypeName).startsWith('Element'))
  let resume_from:'components'|'variables'|'bindings'|'configuration'|'events'|null=null
  if(clean&&layout&&record){
    if(emptyControls&&emptyVariables&&bindingDetails.bindings_serialized_empty&&
      record.links?.every(link=>link?.enable!==true&&!link?.script))resume_from='components'
    else if(components&&emptyVariables&&(bindings||bindingState.pending)&&beforeConfiguration)resume_from='variables'
    else if(components&&variables&&bindingState.pending&&beforeConfiguration)resume_from='bindings'
    else if(components&&variables&&bindings&&consecutive(configStates)){
      if(table&&consecutive(leaves))resume_from='events'
      else if(leaves.every(state=>state==='pending'))resume_from='configuration'
    }
  }
  const resumable=resume_from!==null
  const prefix_sha256=hash(canonical({data,record,stages,currentEvents,configStates,resume_from,document:live.state.document}))
  const event_facts=currentEvents?.map(({link_guid:_,...facts})=>facts)
  const {layout_node_identity,layout_parent_identity,layout_geometry,layout_page_size,anchor_facts:_anchor,...layout_diagnostics}=layoutDetails
  const {bindings_serialized_empty,bindings_inputs_empty,bindings_outputs_empty,binding_shape_facts,...binding_diagnostics}=bindingDetails
  return {stages,events:leaves,event_facts,event_modal_facts,table_facts:table_facts.map(({stored_config_match:_,...fact})=>fact),table_editor_facts,configurations:configStates,
    prefix_facts:{layout_node_identity,layout_parent_identity,layout_geometry,layout_page_size,
      bindings_serialized_empty,bindings_inputs_empty,bindings_outputs_empty,...createDetails},
    prefix_structure_facts:{...layout_diagnostics,...binding_diagnostics},prefix_binding_facts:binding_shape_facts,
    resumable,resume_from,prefix_sha256}
}

async function applyVariables(page:Page,live:Editor,a:AssemblyAuthority,origin:string,assets:AssemblyAssets){
  const values=await installVariables(page,live,a,origin,assets.native)
  if(!values||values.length!==assets.variables.length||!assets.variables.every(item=>values.some(value=>
    matchesVariable(value,item,assets))))throw blocked('page_assembly_variable_unverified')
}

async function applyBindings(page:Page,live:Editor,a:AssemblyAuthority,origin:string,assets:AssemblyAssets){
  const before=await settledEditor(page,a,origin)
  mustCurrent(live,before)
  const registered=await readBacking(page,before,a,origin)
  const state=checkedBindings(before.state.data,componentIndex(before.state.data.objects),registered?.components??[],assets)
  if(!registered||!state.ready&&!state.pending)throw blocked('page_assembly_bindings_unverified')
  if(state.ready)return
  if(!await installNativeBindings(page,before,a,origin,assets.controls,assets.nativeBindings))
    throw blocked('page_assembly_bindings_unverified')
  const after=await settledEditor(page,a,origin)
  mustCurrent(live,after)
  const actual=await readBacking(page,after,a,origin)
  if(!actual||!checkedBindings(after.state.data,componentIndex(after.state.data.objects),actual.components,assets).ready)
    throw blocked('page_assembly_bindings_unverified')
}

type AppliedPrefix = Awaited<ReturnType<typeof readAppliedPrefix>>
async function applySlice(page:Page,live:Editor,a:AssemblyAuthority,origin:string,assets:AssemblyAssets,
  run:Attempt,recheck:()=>Promise<void>,journal:Diagnostics,prefix?:AppliedPrefix) {
  // [伪代码-7] 沿原装配票逐段处理未完成原生步骤，在已核实的前缀处停下。
  // 原理：每段限定对话操作次数和启动时间。未确认的弹窗保持原样，续接先比对同帧前缀哈希。
  const eventPart=a.assembly_part==='events'
  if(eventPart&&(live.frame!==a.static_checkpoint?.frame_id||prefix&&(!prefix.resumable||prefix.resume_from!=='events')))
    throw blocked('page_assembly_apply_recovery_unverified')
  const deadline=Date.now()+25_000
  const phase=async <T>(name:string,action:()=>Promise<T>)=>{
    await recheck()
    try{return await action()}catch(error){
      if(error instanceof SlotError&&error.code==='page_query_failed')throw blocked('page_assembly_'+name+'_query_failed')
      throw error
    }
  }
  if(!eventPart&&!prefix){
    if(!await phase('layout',()=>installTree(page,live,a,origin,remount(assets.layout),true)))
      throw blocked('page_assembly_layout_unverified')
  }
  if(!eventPart&&(!prefix||prefix.resume_from==='components')){
    const components=await phase('components',()=>installTree(page,live,a,origin,assets.content,false,assets.catalog))
    if(components===undefined)throw blocked('page_assembly_components_registration_pending')
    if(!components)throw blocked('page_assembly_components_unverified')
  }
  if(!eventPart&&(!prefix||['components','variables'].includes(prefix.resume_from??'')))
    await phase('variables',()=>applyVariables(page,live,a,origin,assets))
  if(!eventPart&&(!prefix||['components','variables','bindings'].includes(prefix.resume_from??'')))
    await phase('bindings',()=>applyBindings(page,live,a,origin,assets))

  const steps=[
    ...(eventPart?[]:assets.configurations).map(config=>()=>phase('table',()=>installTable(page,live,a,origin,config,recheck))),
    ...(eventPart?[]:assets.inputs).map(config=>()=>phase('input',()=>installInput(page,live,a,origin,config,recheck))),
    ...(a.assembly_part==='static'?[]:assets.events).map((event,index)=>()=>phase('event',()=>installEvent(page,live,a,origin,event,index,recheck,undefined,Boolean(a.static_checkpoint))))
  ]
  const completed=prefix?(eventPart?prefix.events:[...prefix.configurations,...prefix.events]):[]
  let processed=0
  for(const [index,install] of steps.entries()){
    if(completed[index]==='verified')continue
    if(processed>=5||processed>0&&Date.now()>=deadline){
      const after=await settledEditor(page,a,origin)
      mustCurrent(live,after)
      const observed=await readAppliedPrefix(page,after,a,origin,assets,journal)
      if(!observed.resumable)throw blocked('page_assembly_apply_recovery_unverified')
      await recheck()
      return {status:'apply-progress',...evidence(a,after),...observed}
    }
    await install()
    processed++
  }
  const after=await settledEditor(page,a,origin)
  mustCurrent(live,after)
  const checked=await phase('behavior',()=>fingerprint(page,after,a,origin,assets,Boolean(a.static_checkpoint),false,journal))
  await recheck()
  run.stage='applied';run.latest=after;run.fingerprint=checked.content_sha256
  const stages=['layout','components','variables','bindings',a.assembly_part==='static'?'configuration':'behavior'].map(name=>({
    phase:name,verified:true as const,sha256:hash(canonical([name,checked.content_sha256]))
  }))
  return {status:'applied',...evidence(a,after),...checked,stages,...(prefix?{resumed:true}:{})}
}

async function matchedPreview(child:Child,a:AssemblyAuthority,origin:string) {
  if(!child.ready)return null
  const stamp=child.page.observationStamp()
  if(!stamp.ready||!exactPreview(stamp.url,origin,{page_id:a.platform_id,page_guid:a.page_guid,page_name:a.page_name}))return null
  const view=await child.page.verifiedViewport()
  if(view.width!==1920||view.height!==1080||view.dpr!==1||view.scale!==1)return null
  const frames=await child.page.frameList()
  const ancestry=new Set<string>()
  for(const frame of frames)if(URL.parse(frame.url)?.origin===origin&&(!frame.parentId||ancestry.has(frame.parentId)))ancestry.add(frame.id)
  let count=0
  for(const frame of ancestry){
    const read=await child.page.evaluateInFrame<{x:number;y:number}|null>(frame,`(()=>{
      const visible=node=>node?.getClientRects().length&&node.checkVisibility({visibilityProperty:true,opacityProperty:true});
      const roots=[...document.querySelectorAll('#pageView')].filter(visible);
      if(roots.length!==1||roots[0].__vue__?.data?.pageProperty?.name!==${JSON.stringify(a.page_name)})return null;
      const node=roots[0],r=node.getBoundingClientRect();return {x:r.left+Math.min(12,r.width/2),y:r.top+Math.min(12,r.height/2)};
    })()`).catch(()=>null)
    if(read&&!(await child.page.frameOwnerHit(frame,origin,read)).code)count++
  }
  return count===1 && same(child.page.observationStamp(),stamp) ? child : null
}

export async function runPageAssembly(page:Page,journal:Diagnostics,origin:string,a:AssemblyAuthority,action:AssemblyAction,
  ticket:string|undefined,recheck:(dispatch?:boolean)=>Promise<void>,readAssets:(source?:AssemblyAuthority['assets'])=>Promise<AssemblyAssets>,children:()=>Child[],
  guard?:FrontendEditorGuard){
  await recheck()
  if(guard)assertFrontendEditorChange(a,action,guard.change)
  const authorizeDispatch=async()=>{
    if(guard)await assertFrontendEditorExpected(page,origin,a,guard.expected)
    await recheck(true)
    if(guard)await assertFrontendEditorExpected(page,origin,a,guard.expected)
  }
  if(action==='verify-static-recovery'){
    const live=await activePageEditor(page,a,origin)
    if(!a.recovered_saved_sha256||a.assembly_part!=='static'||live.frame!==a.recovery_frame_id||live.frame===a.recovered_previous_frame_id)
      throw blocked('page_assembly_cold_editor_required')
    const checked=await fingerprint(page,live,a,origin,await readAssets(),true,false,journal)
    if(checked.content_sha256!==a.recovered_saved_sha256)throw blocked('page_assembly_content_conflict')
    await recheck()
    attempts.set(page,{identity:authorityIdentity(a),stage:'saved',coldVerified:true,original:live,latest:live,fingerprint:checked.content_sha256})
    return {status:'cold-read',...evidence(a,live),...numericVersion(a),...checked,editor_new:true}
  }
  if(a.recovered_saved_sha256 && action!=='cold-read')throw blocked('page_assembly_recovery_unverified')
  if(Boolean(a.saved_inspection)!==(action==='inspect-saved'))throw blocked('page_assembly_authorization_required')
  const key=authorityIdentity(a)
  const previous=attempts.get(page)
  // 原理：同一根页会保存多套独立编辑历史。限定原保存票冷读，只有原生帧已全部退出的既有冷验票才可让位。
  const persistedRead=action==='inspect-saved'||action==='cold-read'&&Boolean(a.recovered_saved_sha256)
  const current=persistedRead&&await previousAssemblyClosed(page,previous,key)?undefined:previous
  const revision=a.text_revision
  const behavior=a.behavior_revision
  const structure=a.structure_revision
  const structuralWrite=action==='structure-baseline'||action==='revise-structure'
  if(structuralWrite&&!structure)throw blocked('page_assembly_structure_conflict')
  const variable=a.variable_revision
  const variableWriting=action==='variable-baseline'||action==='revise-variable'
  const behaviorWriting=action==='revision-baseline'||action==='revise-behavior'
  const revised=action!=='revision-baseline'&&action!=='revise-text'&&Boolean(revision)
  const content=async()=>{
    let assets=await readAssets(structure&&!structuralWrite?structure.next_assets:undefined)
    if(behavior&&!behaviorWriting)assets=reviseAssemblySources(assets,behavior)
    if(variable){
      const {patch,installed_before}=variable
      if(!variableWriting)assets=revisedVariableAssets(assets,{...patch,before:installed_before??patch.before})
      else if(installed_before!==undefined)assets=revisedVariableAssets(assets,{...patch,before:installed_before,after:patch.before})
    }
    if(!revised||!revision)return assets
    return {...assets,controls:assets.controls.map(node=>node.KSCGUID===revision.patch.component.guid
      ? {...node,text:revision.patch.after.text} : node)}
  }
  const checkContent=async(e:Editor,assets:AssemblyAssets)=>{
    const checked=await fingerprint(page,e,a,origin,assets,Boolean(revision||behavior||variable||structure||a.static_checkpoint)||action==='cold-read'||action==='preview'||action==='inspect-saved',false,journal)
    if(structure&&!structuralWrite){
      const patch=structurePatch(await readAssets(),assets,structure.target_guid)
      const target_sha256=verifyStructureTarget(e.state.data,assets,patch)
      const snapshot=protectedStructureSnapshot(e.state.data,patch)
      if(snapshot.digest!==structure.invariant_sha256)
        throw new AssemblyInvariantError('page_assembly_structure_invariant_changed',
          explainInvariantMismatch(structure.invariant_sha256,snapshot.normalized,'structure_revision',
            protectedStructureSnapshot(assets.content,patch).normalized))
      return {...checked,invariant_sha256:snapshot.digest,target_sha256,change_kind:patch.kind,target_guid:patch.guid}
    }
    const variable_invariant_sha256=variable&&!variableWriting
      ? await variableInvariant(page,e,a,origin,checked.section_sha256,variable.patch,'after') : undefined
    if(variable_invariant_sha256&&variable_invariant_sha256!==variable?.invariant_sha256)
      throw blocked('page_assembly_variable_revision_conflict')
    const verified=variable_invariant_sha256?{...checked,variable_invariant_sha256}:checked
    if(behavior&&!behaviorWriting){
      const base=await readAssets()
      const oldVariables=()=>digest(base.variables.map(v=>[v.name,v.guid,v.type,v.default]))
      const sections=variable?{...checked.section_sha256,variables:oldVariables()}:checked.section_sha256
      const invariant_sha256=behaviorInvariant(sections,base,assets)
      if(invariant_sha256!==behavior.invariant_sha256)throw blocked('page_assembly_revision_conflict')
      return {...verified,invariant_sha256}
    }
    if(!revised||!revision)return verified
    const snapshot=await revisionInvariant(page,e,a,origin,revision.patch,'after')
    if(snapshot.digest!==revision.invariant_sha256)
      throw new AssemblyInvariantError('page_assembly_revision_conflict',
        explainInvariantMismatch(revision.invariant_sha256,snapshot.normalized,'text_revision'))
    return {...checked,invariant_sha256:snapshot.digest}
  }
  const requireCurrent=()=>{if(!current||current.identity!==key)throw blocked('page_assembly_transaction_missing');return current}
  const receipt={method:'POST',path:'/api/v1/Update',data_type:1103,model_type:1005,model_id:a.platform_id,
    version:0,ret:0,errorcodes:[0],http_status:200,correlated:true}
  if(action==='observe-save'){
    const run=requireCurrent()
    if(!run.fingerprint||run.ticket!==ticket||run.cursor===undefined)throw blocked('page_assembly_save_outcome_unknown')
    if(run.stage==='saving')await confirmAssemblySave(page,journal,origin,a,run)
    if(run.stage!=='saved'&&run.stage!=='previewed')throw blocked('page_assembly_save_outcome_unknown')
    const expired=page.state().site_notice?.code==='session_expired'
    if(!expired){
      const live=await activePageEditor(page,a,origin)
      mustCurrent(run.latest,live)
      if((await checkContent(live,await content())).content_sha256!==run.fingerprint)
        throw blocked('page_assembly_content_conflict')
      await reconcileSavedEditor(page,origin,a,run)
      await recheck()
    }
    return {status:'saved',...evidence(a,run.latest),receipt_confirmed:true,receipt_only:expired,receipt,
      content_sha256:run.fingerprint,section_sha256:run.savedSections}
  }
  const live=await activePageEditor(page,a,origin,action==='observe-apply')
  if(action==='snapshot-blank'){
    const data=live.state.data
    const text=JSON.stringify(data)
    if(!blank(data)||Buffer.byteLength(text)>135000||page.sanitizeStateText(text)!==text)throw blocked('page_assembly_blank_unverified')
    await recheck()
    return {status:'snapshot-blank',...evidence(a,live),...numericVersion(a),baseline_sha256:hash(canonical(data)),
      snapshot:{identity:live.state.identity,pageData:data}}
  }
  const assets=await content()
  if(action==='inspect-saved'){
    const proof=a.saved_inspection!
    if(ticket||live.frame!==proof.frame_id||live.frame===proof.previous_frame_id||
      current&&(current.identity!==key||!['saved','previewed'].includes(current.stage)))
      throw blocked('page_assembly_cold_editor_required')
    const diagnostics=await savedDiagnostics(page,live,a,origin,assets,()=>checkContent(live,assets),journal)
    const confirmed=await activePageEditor(page,a,origin)
    mustCurrent(live,confirmed)
    if(!same(live.state.data,confirmed.state.data))throw blocked('page_assembly_editor_changed')
    await recheck()
    return {status:'inspect-saved',...evidence(a,live),...numericVersion(a),editor_new:true,diagnostics}
  }
  if(action==='observe-apply'||action==='resume-apply'){
    const recovery=a.apply_recovery
    if(!ticket||!recovery||recovery.frame_id!==live.frame||
      current&&(current.identity!==key||!['applying','applied'].includes(current.stage)||
        !sameEditor(current.original,live)||current.applyTicket!==ticket))throw blocked('page_assembly_apply_recovery_unverified')
    const history=journal.query(current?.applyCursor??0,1200,page.id,'request')
    if(history.truncated||history.events.some(event=>event.method==='POST'&&event.url===origin+'/api/v1/Update'&&
      (!a.static_checkpoint||!event.frame_id||event.frame_id===live.frame)))
      throw blocked('page_assembly_apply_recovery_unverified')
    const prefix=await readAppliedPrefix(page,live,a,origin,assets,journal)
    await recheck()
    if(action==='observe-apply'){
      const geometry=prefix.prefix_facts.layout_geometry?undefined:
        assemblyLayoutGeometryDifferences(live.state.data,assets.layout,text=>page.sanitizeStateText(text))
      return {status:'apply-progress',...evidence(a,live),...prefix,...(geometry&&{layout_geometry_differences:geometry})}
    }
    if(!prefix.resumable||prefix.prefix_sha256!==recovery.prefix_sha256)throw blocked('page_assembly_apply_recovery_unverified')
    const fresh=await activePageEditor(page,a,origin)
    mustCurrent(live,fresh)
    if((await readAppliedPrefix(page,fresh,a,origin,assets,journal)).prefix_sha256!==prefix.prefix_sha256)
      throw blocked('page_assembly_apply_recovery_unverified')
    if(guard)await assertFrontendEditorExpected(page,origin,a,guard.expected)
    const run:Attempt=current??{identity:key,stage:'applying',original:live,latest:live,applyTicket:ticket,applyCursor:journal.cursor}
    attempts.set(page,run)
    return applySlice(page,live,a,origin,assets,run,recheck,journal,prefix)
  }
  if(structure&&structuralWrite){
    // [伪代码-4] 比较已保存原页、冻结版本和非目标指纹，原票只允许一次结构写入。
    if(current&&(current.identity!==key||!['saved','previewed'].includes(current.stage)))
      throw blocked('page_assembly_structure_conflict')
    const next=await readAssets(structure.next_assets)
    const patch=structurePatch(assets,next,structure.target_guid)
    const before=await fingerprint(page,live,a,origin,assets,true,true,journal)
    if(before.content_sha256!==structure.before_sha256&&!before.legacy_content_sha256?.includes(structure.before_sha256))
      throw blocked('page_assembly_structure_baseline_drift')
    const originalTarget=verifyStructureTarget(live.state.data,assets,patch)
    const beforeStructure=protectedStructureSnapshot(live.state.data,patch)
    const invariant_sha256=beforeStructure.digest
    cacheInvariantSnapshot(invariant_sha256,beforeStructure.normalized)
    if(action==='structure-baseline'){
      await recheck()
      return {status:'structure-baseline',...evidence(a,live),...numericVersion(a),...before,invariant_sha256,prior_sha256:structure.before_sha256,
        change_kind:patch.kind,target_guid:patch.guid,target_sha256:originalTarget}
    }
    if(!ticket||structure.frame_id!==live.frame||structure.invariant_sha256!==invariant_sha256)
      throw blocked('page_assembly_structure_baseline_drift')
    if(!await verifyAssemblyToolkits(page,live,a,origin,next.catalog))throw blocked('page_assembly_component_catalog_unverified')
    await authorizeDispatch()
    const run:Attempt={identity:key,stage:'applying',original:live,latest:live}
    attempts.set(page,run)
    if(!await applyStructurePatch(page,live,a,origin,patch,next.catalog))throw blocked('page_assembly_structure_write_unverified')
    // 原理：仅新控件按已核验的工具箱、变量和输入配置接线，原有事件、公开变量及绑定保持原位。
    const existing=new Set(assets.controls.map(node=>node.KSCGUID))
    const added=next.controls.filter(node=>!existing.has(node.KSCGUID))
    if(added.length){
      const mounted=await waiting(async()=>{
        const backing=await readBacking(page,live,a,origin)
        return backing&&added.every(node=>backing.components.some(item=>item.KSCGUID===node.KSCGUID&&item.UIName===node.UIName))
      })
      if(!mounted)throw blocked('page_assembly_components_registration_pending')
      if(added.some(node=>next.nativeBindings.has(String(node.UIName)))){
        await recheck()
        if(!await installNativeBindings(page,live,a,origin,added,next.nativeBindings))throw blocked('page_assembly_bindings_unverified')
      }
      for(const input of next.inputs)if(added.some(node=>node.UIName===input.component))
        await installInput(page,live,a,origin,input,recheck)
    }
    const after=await settledEditor(page,a,origin)
    mustCurrent(live,after)
    const target_sha256=verifyStructureTarget(after.state.data,next,patch)
    if(target_sha256===originalTarget)throw blocked('page_assembly_structure_target_unchanged')
    const checked=await fingerprint(page,after,a,origin,next,true,false,journal)
    const afterStructure=protectedStructureSnapshot(after.state.data,patch)
    if(afterStructure.digest!==invariant_sha256)
      throw new AssemblyInvariantError('page_assembly_structure_invariant_changed',
        explainInvariantMismatch(invariant_sha256,afterStructure.normalized,'structure_revision'))
    await recheck()
    run.stage='applied';run.latest=after;run.fingerprint=checked.content_sha256
    return {status:'revised-structure',...evidence(a,after),...numericVersion(a),...checked,invariant_sha256,change_kind:patch.kind,target_guid:patch.guid,target_sha256}
  }
  if(behavior&&behaviorWriting){
    if(current&&current.stage!=='saved')throw blocked('page_assembly_revision_conflict')
    const updated=reviseAssemblySources(assets,behavior)
    const before=await fingerprint(page,live,a,origin,assets,true,true,journal)
    if(before.content_sha256!==behavior.before_sha256&&!before.legacy_content_sha256?.includes(behavior.before_sha256))
      throw blocked('page_assembly_revision_conflict')
    const invariant=behaviorInvariant(before.section_sha256,assets,updated)
    if(action==='revision-baseline'){
      await recheck()
      return {status:'revision-baseline',...evidence(a,live),...numericVersion(a),...before,
        prior_sha256:behavior.before_sha256,invariant_sha256:invariant}
    }
    if(!ticket||live.frame!==behavior.frame_id||invariant!==behavior.invariant_sha256)
      throw blocked('page_assembly_revision_baseline_drift')
    await authorizeDispatch()
    const run:Attempt={identity:key,stage:'applying',original:live,latest:live}
    attempts.set(page,run)
    for(const [index,event] of updated.events.entries()){
      const previous=assets.events[index]
      if(event.sourceSha256!==previous.sourceSha256)await installEvent(page,live,a,origin,event,index,recheck,previous.source,true)
    }
    for(const [index,config] of updated.configurations.entries()){
      const previous=assets.configurations[index]
      if(config.sourceSha256!==previous.sourceSha256)await installTable(page,live,a,origin,config,recheck,previous)
    }
    const after=await settledEditor(page,a,origin)
    mustCurrent(live,after)
    const checked=await fingerprint(page,after,a,origin,updated,true,false,journal)
    if(behaviorInvariant(checked.section_sha256,assets,updated)!==invariant||checked.content_sha256===before.content_sha256)
      throw blocked('page_assembly_revision_invariant_changed')
    await recheck()
    run.stage='applied';run.latest=after;run.fingerprint=checked.content_sha256
    return {status:'revised-behavior',...evidence(a,after),...checked,invariant_sha256:invariant,
      changes:behavior.changes.map(({file,before_sha256,source_sha256})=>({file,before_sha256,source_sha256}))}
  }
  if(variable&&variableWriting){
    if(current&&current.stage!=='saved')throw blocked('page_assembly_variable_revision_conflict')
    const updated=revisedVariableAssets(assets,variable.patch)
    const before=await checkContent(live,assets)
    if(before.content_sha256!==variable.before_sha256)throw blocked('page_assembly_variable_revision_conflict')
    const invariant=await variableInvariant(page,live,a,origin,before.section_sha256,variable.patch,'before')
    if(action==='variable-baseline'){
      await recheck()
      return {status:'variable-baseline',...evidence(a,live),...numericVersion(a),...before,variable_invariant_sha256:invariant}
    }
    if(!ticket||live.frame!==variable.frame_id||invariant!==variable.invariant_sha256)
      throw blocked('page_assembly_variable_revision_conflict')
    await authorizeDispatch()
    const run:Attempt={identity:key,stage:'applying',original:live,latest:live}
    attempts.set(page,run)
    if(!await nativeVariableRevision(page,live,a,origin,variable.patch,'before',true))
      throw blocked('page_assembly_variable_revision_native_unverified')
    const after=await settledEditor(page,a,origin)
    mustCurrent(live,after)
    const checked=await fingerprint(page,after,a,origin,updated,true,false,journal)
    if(await variableInvariant(page,after,a,origin,checked.section_sha256,variable.patch,'after')!==invariant ||
        checked.content_sha256===before.content_sha256)throw blocked('page_assembly_variable_revision_conflict')
    await recheck()
    run.stage='applied';run.latest=after;run.fingerprint=checked.content_sha256
    return {status:'revised-variable',...evidence(a,after),...checked,variable_invariant_sha256:invariant}
  }
  if(action==='revision-baseline'||action==='revise-text'){
    if(!revision||current)throw blocked('page_assembly_revision_conflict')
    const target=assets.controls.filter(node=>node.KSCGUID===revision.patch.component.guid&&
      node.UIName===revision.patch.component.name&&node.prototypeName===revision.patch.component.type)
    if(target.length!==1||target[0].text!==revision.patch.before.text)throw blocked('page_assembly_revision_conflict')
    const before=await fingerprint(page,live,a,origin,assets,true,false,journal)
    const beforeInvariant=await revisionInvariant(page,live,a,origin,revision.patch,'before')
    const invariant=beforeInvariant.digest
    cacheInvariantSnapshot(invariant,beforeInvariant.normalized)
    if(before.content_sha256!==revision.before_sha256)throw blocked('page_assembly_revision_conflict')
    if(action==='revision-baseline'){
      await recheck()
      return {status:'revision-baseline',...evidence(a,live),...numericVersion(a),...before,invariant_sha256:invariant}
    }
    if(!ticket||invariant!==revision.invariant_sha256)throw blocked('page_assembly_revision_baseline_drift')
    await authorizeDispatch()
    const run:Attempt={identity:key,stage:'applying',original:live,latest:live}
    attempts.set(page,run)
    if(!await reviseNativeText(page,live,a,origin,revision.patch))throw blocked('page_assembly_revision_native_write_unverified')
    const after=await activePageEditor(page,a,origin)
    mustCurrent(live,after)
    const updated=await fingerprint(page,after,a,origin,{...assets,controls:assets.controls.map(node=>
      node.KSCGUID===revision.patch.component.guid ? {...node,text:revision.patch.after.text} : node)},true,false,journal)
    const afterInvariant=await revisionInvariant(page,after,a,origin,revision.patch,'after')
    if(afterInvariant.digest!==invariant)
      throw new AssemblyInvariantError('page_assembly_revision_invariant_changed',
        explainInvariantMismatch(invariant,afterInvariant.normalized,'text_revision'))
    await recheck()
    run.stage='applied';run.latest=after;run.fingerprint=updated.content_sha256
    return {status:'revised-text',...evidence(a,after),...updated,invariant_sha256:invariant,patch:revision.patch}
  }
  if(action==='apply'&&a.assembly_part==='events'){
    // [伪代码-7] 沿原装配票逐段处理未完成原生步骤，在已核实的前缀处停下。
    // 原理：事件写入只从同页已保存且冷读的静态版本开始，绝不重装布局、绑定或表格。
    const checkpoint=a.static_checkpoint
    if(!ticket||!checkpoint||live.frame!==checkpoint.frame_id||current&&
      (current.identity!==key||current.stage!=='saved'||!current.coldVerified||!sameEditor(current.latest,live)))
      throw blocked('page_assembly_cold_editor_required')
    const before=await fingerprint(page,live,{...a,assembly_part:'static',static_checkpoint:undefined},origin,assets,true,false,journal)
    if(before.content_sha256!==checkpoint.content_sha256||!same(before.section_sha256,checkpoint.section_sha256))
      throw blocked('page_assembly_content_conflict')
    // 创建时可能先于其余页面连接就绪。逐个安装器在自己的派发点核对原生注册。
    await authorizeDispatch()
    const run:Attempt={identity:key,stage:'applying',original:live,latest:live,applyTicket:ticket,applyCursor:journal.cursor}
    attempts.set(page,run)
    return applySlice(page,live,a,origin,assets,run,recheck,journal)
  }
  if(action==='apply'){
    const reset=a.reset_apply
    const resetCurrent=current&&reset&&current.identity===key&&current.stage==='applying'&&
      current.original.frame===reset.previous_frame_id&&live.frame===reset.frame_id&&!sameEditor(current.original,live)
    // Several editors share a single root tab. A finished, closed editor must not reserve the next blank file.
    const closedPrevious=await previousAssemblyClosed(page,current,key)
    if((current&&!resetCurrent&&!closedPrevious)||!matchesAssemblyBlank(live,a)||!ticket)throw blocked('page_assembly_baseline_conflict')
    const refreshed=await activePageEditor(page,a,origin)
    mustCurrent(live,refreshed)
    if(!same(live.state.data,refreshed.state.data))throw blocked('page_assembly_baseline_conflict')
    const catalog=assets.catalog??[]
    if(!await verifyAssemblyToolkits(page,live,a,origin,catalog))throw blocked('page_assembly_component_catalog_unverified')
    await authorizeDispatch()
    const next:Attempt={identity:key,stage:'applying',original:live,latest:live,applyTicket:ticket,applyCursor:journal.cursor}
    attempts.set(page,next)
    return applySlice(page,live,a,origin,assets,next,recheck,journal)
  }
  if(action==='cold-read'&&current&&((!current.coldVerified&&sameEditor(current.original,live))||!['saved','previewed'].includes(current.stage)))
    throw blocked('page_assembly_cold_editor_required')
  const checked=await checkContent(live,assets)
  if(action==='cold-read'&&!current&&a.recovered_saved_sha256){
    if(live.frame===a.recovered_previous_frame_id||checked.content_sha256!==a.recovered_saved_sha256)
      throw blocked('page_assembly_recovery_unverified')
    await recheck()
    attempts.set(page,{identity:key,stage:'saved',coldVerified:true,original:live,latest:live,fingerprint:checked.content_sha256})
    return {status:'cold-read',...evidence(a,live),...numericVersion(a),...checked,editor_new:true,recovered_save:true}
  }
  const run=requireCurrent()
  if(checked.content_sha256!==run.fingerprint)throw blocked('page_assembly_content_conflict')
  if(action==='cold-read'){
    await recheck()
    run.latest=live
    run.coldVerified=true
    return {status:'cold-read',...evidence(a,live),...numericVersion(a),...checked,editor_new:true}
  }
  mustCurrent(run.latest,live)
  if(action==='save'){
    if(run.stage!=='applied'||!ticket)throw blocked('page_assembly_save_already_started')
    const point=()=>waiting(()=>sitePoint(page,live,a,origin,'save'),3500)
    if(!await point())throw blocked('page_assembly_control_unverified')
    await authorizeDispatch()
    run.ticket=ticket;run.stage='saving'
    const adjusted=await activePageEditor(page,a,origin)
    mustCurrent(live,adjusted)
    const saving=await checkContent(adjusted,assets)
    if(saving.content_sha256!==run.fingerprint)
      throw blocked('page_assembly_content_conflict')
    const before=guard?await frontendSaveVersion(page,origin,a):undefined
    if(before&&!same(before.expected,guard?.expected))throw blocked('wos_frontend_editor_version_changed')
    run.savedSections=saving.section_sha256
    await nativePress(page,live,origin,await point(),()=>{
      run.cursor=journal.cursor
      run.savedEditor=guard?.expected
      run.saveVersion=before
    })
    await confirmAssemblySave(page,journal,origin,a,run)
    if(page.state().site_notice?.code==='session_expired')
      return {status:'saved',...evidence(a,live),receipt_confirmed:true,receipt_only:true,receipt,...checked}
    await reconcileSavedEditor(page,origin,a,run)
    await recheck()
    return {status:'saved',...evidence(a,live),receipt_confirmed:true,receipt,...checked}
  }
  if(action==='preview'){
    if(run.stage!=='saved'||!ticket)throw blocked('page_assembly_preview_unverified')
    const prior=new Set(children().map(child=>child.id))
    if(prior.size>=2)throw blocked('page_assembly_preview_limit')
    await authorizeDispatch()
    run.stage='previewing'
    await nativePress(page,live,origin,await waiting(()=>sitePoint(page,live,a,origin,'preview'),3500))
    const preview=await waiting(async()=>{
      const newPages=children().filter(child=>!prior.has(child.id))
      if(newPages.length>1)throw blocked('page_assembly_preview_unverified')
      return newPages.length===1?matchedPreview(newPages[0],a,origin):null
    },10000)
    if(!preview)throw blocked('page_assembly_preview_unverified')
    await recheck()
    run.stage='previewed'
    return {status:'previewed',...evidence(a,live),...checked,preview_page_id:preview.id,opener_page_id:page.id}
  }
  throw blocked('page_assembly_scope_invalid')
}
