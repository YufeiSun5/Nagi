import { z } from 'zod'
import type { Page } from '../browser/page'
import { SlotError } from '../slots/write-gate'
import { locatePageEditor } from './wos-page-assembly-dom'
import { canonical, chartConfiguration, componentIndex, hash, serializedLayoutGeometry, tableConfiguration, type AssemblyAuthority } from './wos-page-assembly-assets'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const nativeId = z.string().min(1).max(128).regex(/^[\w-]+$/)
export const frontendEditorQuery = z.object({
  toolkit_id: nativeId.optional(),
  component_guid: nativeId.optional(),
  event: z.object({ component_guid: nativeId.optional(), link_guid: nativeId, include_source: z.boolean().optional() }).strict().optional(),
  layout_geometry: z.boolean().optional(),
  limit: z.number().int().min(1).max(120).optional()
}).strict()
type Query = z.infer<typeof frontendEditorQuery>
export const frontendEditorExpected = z.object({ page_guid: z.uuid(), document: digest, version: digest }).strict()
type Expected = z.infer<typeof frontendEditorExpected>
const assetHashes = {
  layout_sha256: digest, static_sha256: digest, variables_sha256: digest, behavior_sha256: digest, bindings_sha256: digest,
  bound_static_sha256: digest.optional()
}
const buttonCaption = z.string().trim().min(1).max(120)
export const frontendEditorChange = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('structure'), ...assetHashes }).strict(),
  z.object({ kind: z.literal('assembly'), ...assetHashes }).strict(),
  z.object({ kind: z.literal('button-text'), component_guid: nativeId, before: buttonCaption, after: buttonCaption }).strict(),
  z.object({ kind: z.literal('behavior'), files: z.array(z.object({
    file: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/), before_sha256: digest, source_sha256: digest
  }).strict()).min(1).max(8) }).strict()
])
export const frontendEditorGuard = z.object({
  expected: frontendEditorExpected, change: frontendEditorChange.optional()
}).strict()
export type FrontendEditorGuard = z.infer<typeof frontendEditorGuard>

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type NativeLink = { link_guid: string; name: string | null; enabled: boolean | null; source: string | null }
type Detail = {
  guid: string; name: string; type: string; parent_guid: string | null; registered: boolean
  properties: Record<string, Json>; detail_config: string | null; property_keys: string[]
  bindings: Json; events: NativeLink[] | null; event_count: number | null
}
type Component = Pick<Detail, 'guid' | 'name' | 'type' | 'parent_guid' | 'registered'>
type LocatedRead = {
  toolkit?: Json
  save_control_handles?: Component[]
  revision: {data:Record<string, Json>;[key:string]:Json}
  native_render_count: number | null
  canvas: { layer_guid: string | null; page_size: Json; variable_count: number | null; binding_count: number | null }
  components: Component[]
  component_count: number
  available_types: { state: 'visible' | 'mounted' | 'unknown'; types: string[];
    items: Array<{ id: string; type: string; name: string | null; visible: boolean; available: boolean }>; truncated: boolean }
  selection: { state: 'component' | 'canvas' | 'unknown'; component: Component | null }
  component: Detail | null
  component_state: 'verified' | 'unknown' | 'no-selection'
  event: { state: 'verified'; record: NativeLink } | { state: 'unknown' } | null
  page_events: NativeLink[] | null
  controls: Record<'save' | 'preview', 'available' | 'blocked' | 'unknown'>
}

const failure = (code: string) => new SlotError(code, 'The scoped WOS frontend editor state could not be verified.')
const layoutTypes = ['RContainer', 'RRow', 'RCol']

function projection(query: Query, saveControls: boolean) {
  return `
    const query=${JSON.stringify(query)}, limit=query.limit??60;
    const bounded=(value,max=160)=>typeof value==='string'&&value.length<=max&&value.trim()?value:null;
    const scalar=value=>typeof value==='number'&&Number.isFinite(value)||typeof value==='boolean'?value:bounded(value,160);
    const nodes=storeNodes();
    if(!Array.isArray(data.objects)||nodes.length>2000)return null;
    const byGuid=new Map(), byName=new Map();
    for(const node of nodes){
      byGuid.set(node.KSCGUID,(byGuid.get(node.KSCGUID)??0)+1);
      byName.set(node.UIName,(byName.get(node.UIName)??0)+1);
    }
    const handles=nodes.filter(node=>{
      if(node.prototypeName==='layer')return false;
      if(node.prototypeName.startsWith('Element')||${JSON.stringify(layoutTypes)}.includes(node.prototypeName))return true;
      // Custom, mobile and data-grid controls use other prefixes. Their live instance proves they are canvas controls.
      const prop=v.comMap.compMap.get(node.UIName)?.propData;
      return prop?.KSCGUID===node.KSCGUID&&prop?.prototypeName===node.prototypeName&&prop?.UIName===node.UIName;
    })
      .filter(node=>bounded(node.UIName)&&bounded(node.KSCGUID,128)&&bounded(node.prototypeName)).map(node=>{
        const instance=v.comMap.compMap.get(node.UIName);
        const registered=Boolean(byGuid.get(node.KSCGUID)===1&&byName.get(node.UIName)===1&&
          instance?.propData?.KSCGUID===node.KSCGUID&&instance.propData?.UIName===node.UIName&&
          instance.propData?.prototypeName===node.prototypeName);
        const summary={guid:node.KSCGUID,name:node.UIName,type:node.prototypeName,parent_guid:bounded(node.parentGUID,128),registered};
        return {summary,live:registered?instance.propData:null,instance:registered?instance:null};
      });
    const nonemptyList=value=>Array.isArray(value)&&value.length>0;
    const current=[
      v.comMap.$Children?.currentSelectItem,
      v.comMap.compMap.get('currentSelectItem')
    ].filter(value=>value!=null);
    const selected=current.length&&new Set(current).size===1?
      exact(handles.filter(item=>item.instance===current[0])):null;
    const selectedPage=current.length>0&&current.every(value=>value===p);
    const detail=query.component_guid?exact(handles.filter(item=>item.summary.guid===query.component_guid&&item.live)):selected;
    const links=(source, fallbackName=null)=>{
      if(!Array.isArray(source)||source.length>512)return null;
      return source.map(link=>{
        const guid=bounded(link?.KSCGUID,128);
        if(!guid)return null;
        const script=link.script;
        return {link_guid:guid,name:bounded(link.linkName||link.name)||fallbackName,enabled:typeof link.enable==='boolean'?link.enable:null,
          source:typeof script==='string'?script:script==null||script===false?'':null};
      }).filter(Boolean);
    };
    let nativePageLinks=null;
    try{nativePageLinks=p.linkMng?.objectToJson?.()?.linkList}catch{}
    const pageLinks=links(nativePageLinks);
    // The WOS native creation row may exist only through getLinkById(0).
    try{
      const creation=p.linkMng?.getLinkById?.(0);
      const observed=links(creation?[creation]:[], '创建时')?.[0];
      const matching=pageLinks?.filter(item=>item.link_guid===observed?.link_guid);
      if(observed&&pageLinks&&matching?.length===0)pageLinks.push(observed);
      if(observed&&matching?.length===1){
        const item=matching[0];
        if(item.source!==observed.source||item.enabled!==observed.enabled)pageLinks.push(observed);
        else item.name??=observed.name;
      }
    }catch{}
    const describeBindings=value=>{
      if(value==null)return null;
      if(!Array.isArray(value))return {state:'unknown'};
      return {state:'observed',count:value.length,items:value.slice(0,20).map(row=>({
        key:bounded(row?.key??row?.prop??row?.name),method:bounded(row?.method),enabled:typeof row?.enable==='boolean'?row.enable:null,
        source_count:Array.isArray(row?.source)?row.source.length:null,
        linked:typeof row?.link==='string'?!!row.link:row?.link==null?null:nonemptyList(row.link)
      })),truncated:value.length>20};
    };
    const properties=['text','value','label','title','placeholder','disabled','visible','show','width','height','widthStrategy',
      'heightStrategy','xsWidth','smWidth','mdWidth','lgWidth','xlWidth','offset','color','fontSize','fontWeight','textAlign','backgroundColor'];
    const describe=item=>{
      const prop=item.live;
      const eventList=links(prop.linkList);
      return {...item.summary, properties:Object.fromEntries(properties.filter(key=>Object.hasOwn(prop,key)).map(key=>[key,scalar(prop[key])])),
        property_keys:Object.keys(prop).filter(key=>key.length<=120).sort().slice(0,80),
        detail_config:typeof prop.detailConfig==='string'?prop.detailConfig:null,
        bindings:{input:describeBindings(prop.uiInputLinkList),output:describeBindings(prop.uiOutputLinkList)},
        events:eventList?.slice(0,20)??null,event_count:Array.isArray(prop.linkList)?prop.linkList.length:null};
    };
    const eventOwner=query.event?.component_guid?exact(handles.filter(item=>item.summary.guid===query.event.component_guid&&item.live)):null;
    const eventLinks=query.event?.component_guid?links(eventOwner?.live?.linkList):pageLinks;
    const found=query.event?exact(eventLinks?.filter(item=>item.link_guid===query.event.link_guid)??[]):null;
    const obstructed=dialogs().length>0;
    // WOS keeps toolkits for collapsed groups mounted with zero geometry. Their Vue props prove type, while hit-testing proves availability.
    const palette=new Map();
    const requestedTemplates=new Set();
    for(const node of document.querySelectorAll('.toolkit_group_item')){
      const item=node.__vue__?.$options?.propsData?.toolkit??node.__vue__?.$props?.toolkit??node.__vue__?.toolkit;
      const id=bounded(node.id), type=bounded(item?.prototypeName);
      if(!id||!type||!/^[A-Za-z][A-Za-z0-9_]*$/.test(type))continue;
      const key=id+'\\n'+type;
      const entry=palette.get(key)??{id,type,names:new Set(),visible:0,hits:0};
      const name=bounded(item.UIName||item.componentName||item.uiName||item.name);
      if(name)entry.names.add(name);
      if(visible(node))entry.visible++;
      if(!obstructed&&hit(node))entry.hits++;
      palette.set(key,entry);
      if(query.toolkit_id===id){
        const slots=Array.isArray(item.linkList)?item.linkList.slice(0,32).map(link=>({
          name:bounded(link?.linkName||link?.name),id:Number.isSafeInteger(link?.linkId)?link.linkId:null
        })).filter(slot=>slot.name):null;
        const fields=Object.keys(item).filter(key=>/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(key)).sort();
        requestedTemplates.add(JSON.stringify({id,type,object_type:Number.isSafeInteger(item.objectType)?item.objectType:null,
          elementui_type:bounded(item.elementuiType),fields:fields.slice(0,96),fields_truncated:fields.length>96,
          event_slots:slots,events_truncated:Array.isArray(item.linkList)&&item.linkList.length>32}));
      }
    }
    const distinct=[...palette.values()].map(({id,type,names,visible,hits})=>({
      id,type,name:names.size===1?[...names][0]:null,visible:visible>0,available:hits===1
    })).sort((first,second)=>Number(second.available)-Number(first.available)||Number(second.visible)-Number(first.visible));
    const control=button=>!button?'unknown':!obstructed&&hit(button)?'available':'blocked';
    const pageSize=data.pageProperty?.pageSize;
    const size=Number.isFinite(pageSize?.width)&&Number.isFinite(pageSize?.height)?
      {width:pageSize.width,height:pageSize.height}:null;
    let nativeVariables=null;
    try{nativeVariables=p.variableMng?.objectToJson?.()??null}catch{}
    const revision=clone({data,live:handles.map(item=>item.live),pageLinks,nativePageLinks,nativeVariables});
    if(JSON.stringify(revision).length>1048576)return null;
    const componentList=handles.map(item=>item.summary);
    return {
      ...(query.toolkit_id&&{toolkit:requestedTemplates.size===1?
        {state:'verified',...JSON.parse([...requestedTemplates][0])}:{state:requestedTemplates.size?'ambiguous':'unavailable'}}),
      ${saveControls ? 'save_control_handles:componentList,' : ''}
      native_render_count:Array.isArray(p.renderComs)&&p.renderComs.length<=65536&&
        p.renderComs.every(key=>typeof key==='string')?JSON.stringify(p.renderComs).split('KSCGUID').length-1:null,
      revision,canvas:{layer_guid:bounded(data.currentLayer,128),page_size:size,
        variable_count:Array.isArray(nativeVariables)?nativeVariables.length:null,
        binding_count:Array.isArray(data.dataLink)?data.dataLink.length:null},
      components:componentList.slice(0,limit),component_count:componentList.length,
      available_types:{state:distinct.some(item=>item.visible)?'visible':distinct.length?'mounted':'unknown',
        types:[...new Set(distinct.map(item=>item.type))],items:distinct.slice(0,limit),truncated:distinct.length>limit},
      selection:{state:selected?'component':selectedPage?'canvas':'unknown',component:selected?.summary??null},
      component:detail?describe(detail):null,component_state:detail?'verified':!query.component_guid&&selectedPage?'no-selection':'unknown',
      event:query.event?(found?{state:'verified',record:found}:{state:'unknown'}):null,page_events:pageLinks?.slice(0,20)??null,
      controls:{save:control(saveBtn()),preview:control(previewBtn())}
    };
  `
}

function briefLink(link: NativeLink, sourceRedactor?: (source: string) => string) {
  const { source, ...identity } = link
  const bytes = source == null ? null : Buffer.byteLength(source, 'utf8')
  const summary = { ...identity, source_present: bytes == null ? null : bytes > 0, source_bytes: bytes,
    source_sha256: source == null ? null : hash(source) }
  if (!sourceRedactor) return summary
  const source_status = source === null || bytes === null ? 'unknown' : bytes > 24000 ? 'over-limit' :
    sourceRedactor(source) === source ? 'available' : 'redacted'
  return { ...summary, source_status, source: source_status === 'available' ? source : null }
}

async function readEditor(page: Page, origin: string, authority: AssemblyAuthority, query: Query, inspectModal = false, saveControls = false) {
  const stamp = page.observationStamp()
  const located = await locatePageEditor<LocatedRead>(page, authority, origin, projection(query, saveControls), inspectModal)
  if (canonical(stamp) !== canonical(page.observationStamp())) throw failure('wos_frontend_editor_changed')
  const { revision, native_render_count, save_control_handles, ...read } = located.state.data
  return {
    read, stamp, frame_id: located.frame, revision, native_render_count, save_control_handles,
    expected: {
      page_guid: authority.page_guid,
      document: hash(canonical([page.id, located.frame, located.state.document, located.state.identity, stamp.navigation])),
      version: hash(canonical(revision))
    }
  }
}

export async function inspectFrontendEditor(page: Page, origin: string, authority: AssemblyAuthority,
  query: Query | undefined, recheck: () => Promise<void>, checkBefore = recheck) {
  await checkBefore()
  const { read, stamp, frame_id, expected, revision } = await readEditor(page, origin, authority, query ?? {}, true)
  await recheck()
  if (canonical(stamp) !== canonical(page.observationStamp())) throw failure('wos_frontend_editor_changed')
  const { component, event, page_events, ...overview } = read
  const componentProps = component ? (() => {
    const { detail_config, events, ...info } = component
    const table = info.type === 'ElementTable' && detail_config !== null ? tableConfiguration(detail_config) : undefined
    const chart = info.type === 'ElementChart' ? chartConfiguration(detail_config) : undefined
    return { ...info, events: events?.map(link => briefLink(link)) ?? null,
      detail_config: typeof detail_config === 'string' ? { bytes: Buffer.byteLength(detail_config), sha256: hash(detail_config),
        table_columns: Array.isArray(table?.columns) ? table.columns.length : null,
        chart_series: Array.isArray(chart?.series) ? chart.series.length : null } : null }
  })() : null
  const output = {
    status: 'ready', frame_id,
    object: { page_name: authority.page_name, page_guid: authority.page_guid, platform_id: authority.platform_id,
      page_model_id: authority.page_model_id, page_model_guid: authority.page_model_guid, parent_guid: authority.parent_guid, model_version: 0 },
    document: expected.document, version: expected.version,
    ...overview, components_truncated: overview.component_count > overview.components.length,
    ...(query?.layout_geometry && {
      layout_geometry: serializedLayoutGeometry(revision.data, query, text => page.sanitizeStateText(text))
    }),
    component: componentProps, page_events: page_events?.map(link => briefLink(link)) ?? null,
    event: event?.state === 'verified' ? { state: event.state, component_guid: query?.event?.component_guid ?? null,
      ...briefLink(event.record, query?.event?.include_source ? source => page.sanitizeStateText(source) : undefined) } : event
  }
  // Redact values individually so the policy cannot corrupt structured response fields.
  const safe = (value: unknown): unknown => {
    if (typeof value === 'string') return page.sanitizeStateText(value)
    if (Array.isArray(value)) return value.map(safe)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, safe(child)]))
    return value
  }
  return safe(output) as typeof output
}

export async function assertFrontendEditorExpected(page: Page, origin: string, authority: AssemblyAuthority, expected: Expected) {
  if (expected.page_guid !== authority.page_guid) throw failure('wos_frontend_editor_target_mismatch')
  const current = await readEditor(page, origin, authority, { limit: 1 })
  if (current.expected.document !== expected.document) throw failure('wos_frontend_editor_document_changed')
  if (current.expected.version !== expected.version) throw failure('wos_frontend_editor_version_changed')
}

function mountedFileControls(live: Json, objects: Json, handles: Component[] | undefined) {
  if (!Array.isArray(live) || !live.length || !handles || live.length !== handles.length) return
  const nodes = componentIndex(objects)
  const byId = new Map(nodes.map(node => [node.KSCGUID, node]))
  if (byId.size !== nodes.length) return
  const seen = new Set<string>()
  const controls = []
  for (const [index, props] of live.entries()) {
    const handle = handles[index]
    const node = byId.get(handle.guid)
    if (!node || seen.has(handle.guid) || node.UIName !== handle.name || node.prototypeName !== handle.type) return
    const parent = node.parentGUID ?? null
    if ((parent === '' ? null : parent) !== handle.parent_guid) return
    seen.add(handle.guid)
    const identity = canonical([handle.guid, handle.name, handle.type, parent])
    if (props === null && !handle.registered && layoutTypes.includes(handle.type)) {
      // Native layout containers can exist in the stored tree without an entry in compMap.
      controls.push({ identity, mounted: null, file: hash(canonical(node)) })
      continue
    }
    if (!handle.registered || !props || typeof props !== 'object' || Array.isArray(props) ||
        props.KSCGUID !== handle.guid || props.UIName !== node.UIName || props.prototypeName !== node.prototypeName ||
        props.parentGUID !== node.parentGUID) return
    controls.push({ identity, mounted: hash(canonical(props)), file: hash(canonical(node)) })
  }
  return controls.some(control => control.mounted !== null) ? controls : undefined
}

// updateDevRenderComs writes a derived counter into pageData immediately before the WOS save.
// Keep the normal editor version strict. Only a confirmed save can reconcile this specific write.
export async function frontendSaveVersion(page: Page, origin: string, authority: AssemblyAuthority) {
  const { expected, revision, native_render_count, save_control_handles } =
    await readEditor(page, origin, authority, { limit: 1 }, false, true)
  const { data: serialized, ...native } = revision
  const { renderComponents, ...data } = serialized
  const { live, ...managers } = native
  const savedProjection = serializedPageWitness(serialized)
  return { expected, content: hash(canonical({ ...native, data })),
    controls: mountedFileControls(live, serialized.objects, save_control_handles), managers_sha256: hash(canonical(managers)),
    saved_projection: savedProjection, native_sha256: hash(canonical(native)),
    sections: Object.fromEntries(Object.entries({ ...native, serialized }).map(([key, value]) => [key, hash(canonical(value))])),
    native_count_matches: native_render_count !== null && renderComponents === native_render_count }
}

type SaveVersion = Awaited<ReturnType<typeof frontendSaveVersion>>

export class FrontendReopenConflict extends SlotError {
  constructor(readonly details: {
    changed_sections: string[]
    request_fields: { key: string; kinds: string[] }[]
    saved_content_witness: boolean
    saved_content_matches: boolean
    mounted_controls_witness: boolean
    native_render_count_matches: boolean
    saved_projection_differences: string[]
  }) {
    super('wos_frontend_editor_version_changed', 'The current editor differs from the confirmed native save.')
  }
}


const serializedSaveSections = ['objects', 'currentLayer', 'pageProperty', 'dataLink', 'linkMng', 'variable', 'renderComponents'] as const

function serializedPageWitness(data: Record<string, Json>) {
  const { renderComponents: _renderCount, ...withoutRenderCount } = data
  const known = new Set<string>(serializedSaveSections)
  const other = Object.fromEntries(Object.entries(data).filter(([key]) => !known.has(key)))
  const sections: Record<string, string> = Object.fromEntries(serializedSaveSections.map(key =>
    [key, hash(canonical([Object.hasOwn(data, key), data[key] ?? null]))]))
  sections.other = hash(canonical(other))
  return {
    exact: hash(canonical(data)),
    without_render_count: hash(canonical(withoutRenderCount)),
    sections
  }
}

export function frontendSaveFileWitness(content: unknown, pageName: string) {
  if (typeof content !== 'string' || !content || Buffer.byteLength(content) > 1_048_576) return
  try {
    const file = JSON.parse(content)
    if (file && !Array.isArray(file) && Array.isArray(file.objects) && typeof file.currentLayer === 'string' &&
        Array.isArray(file.dataLink) && file.pageProperty?.name === pageName) return serializedPageWitness(file)
  } catch { /* 原生回执未提供可用的页面序列化见证。 */ }
}

type SaveFileWitness = ReturnType<typeof frontendSaveFileWitness>

export function confirmedFrontendSaveVersion(before: SaveVersion, after: SaveVersion, savedFile?: SaveFileWitness): Expected | undefined {
  if (before.expected.document !== after.expected.document || before.expected.page_guid !== after.expected.page_guid) return
  // [伪代码-1] 用原生确认的页面文件及当前渲染计数核对保存后的同一编辑器。
  // 原理：渲染计数有独立实测，除此以外的页面文件字段必须逐一一致。
  const fileMatches = savedFile !== undefined && (savedFile.exact === after.saved_projection.exact ||
    (after.native_count_matches && savedFile.without_render_count === after.saved_projection.without_render_count))
  // 原理：带变化的运行态控件还必须完全等于保存见证中的同一序列化节点。
  if (fileMatches && before.managers_sha256 === after.managers_sha256 &&
      after.native_count_matches && before.controls && after.controls && before.controls.length === after.controls.length) {
    const previous = before.controls
    if (after.controls.every((control, index) => control.identity === previous[index].identity &&
        (control.mounted === previous[index].mounted || (previous[index].mounted !== null &&
          control.mounted === control.file)))) return after.expected
  }
  if (before.expected.version === after.expected.version ||
      (before.content === after.content && after.native_count_matches) ||
      (fileMatches && before.native_sha256 === after.native_sha256)) return after.expected
}

export function assertFrontendEditorChange(authority: AssemblyAuthority, action: string, change: FrontendEditorGuard['change']) {
  if (action === 'apply' && change?.kind === 'assembly' && authority.assets &&
      Object.keys(assetHashes).every(key => change[key as keyof typeof assetHashes] === authority.assets?.[key as keyof typeof assetHashes])) return
  if (action === 'revise-structure' && change?.kind === 'structure' && authority.structure_revision &&
      Object.keys(assetHashes).every(key => change[key as keyof typeof assetHashes] ===
        authority.structure_revision?.next_assets[key as keyof typeof assetHashes])) return
  const patch = authority.text_revision?.patch
  if (action === 'revise-text' && change?.kind === 'button-text' && patch && change.component_guid === patch.component.guid &&
      change.before === patch.before.text && change.after === patch.after.text) return
  if (action === 'revise-behavior' && change?.kind === 'behavior') {
    const approved = authority.behavior_revision?.changes
    if (approved?.length === change.files.length && approved.every((entry, index) => {
      const requested = change.files[index]
      return entry.file === requested.file && entry.before_sha256 === requested.before_sha256 &&
        entry.source_sha256 === requested.source_sha256
    })) return
  }
  if (['resume-apply', 'save', 'preview'].includes(action) && change === undefined) return
  throw failure('wos_frontend_editor_change_unverified')
}
