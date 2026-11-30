import { setTimeout as delay } from 'node:timers/promises'
import { SlotError } from '../slots/write-gate'
import type { StructurePatch } from './wos-page-structure'
import type { Page } from '../browser/page'
import { eventDialogSurface, nativeCreateEventRows, resolveNativeEventIdentity } from './wos-page-event-identity'
import { AssemblyEventError, assemblyPageSize, blocked, canonical, componentIndex, inputConfiguration, tableConfiguration, type AssemblyAuthority, type AssemblyEvent,
  type AssemblyConfig, type AssemblyInput, type DocumentData, type TextPatch, type VariablePatch } from './wos-page-assembly-assets'

type Point = { x:number;y:number }
type SiteIdentity = {guidVersion:{id:string;guid:string;version:number};modeldbrepository:{id:string;guid:string};
  runModelName:string;type:number;FUType:string}
export type EditorState = { identity:SiteIdentity; document:[number,number]; point:Point; data:DocumentData }
export type Editor = {frame:string;state:EditorState}
const same = (a:unknown,b:unknown)=>canonical(a)===canonical(b)
export const sameEditor = (a:Editor,b:Editor) => a.frame===b.frame && same(a.state.document,b.state.document)
const originOf=(url:string)=>URL.parse(url)?.origin

const dom = (authority:AssemblyAuthority, origin:string, snippet:string, expected?:Editor) => `(async()=>{
  // 原理：所有站点操作先锁死原生文件、仓库和当前 Vue 编辑器实例，再调用有限的原生方法。
  const a=${JSON.stringify(authority)}, expected=${JSON.stringify(expected?.state.document ?? null)};
  if (location.origin!==${JSON.stringify(origin)}) return null;
  const visible=node=>!!(node?.isConnected&&node.getClientRects().length&&node.checkVisibility({visibilityProperty:true,opacityProperty:true}));
  const all=(root,selector)=>[...root.querySelectorAll(selector)].filter(visible);
  const text=node=>node?.innerText?.trim();
  const exact=items=>items.length===1?items[0]:undefined;
  const hit=(node,transparent=false)=>{
    if(!(transparent?node?.isConnected:visible(node))||node.matches(':disabled,[aria-disabled=true]'))return;
    const bounds=node.getBoundingClientRect();
    for(const [fx,fy] of [[.5,.5],[.22,.5],[.78,.5],[.5,.22],[.5,.78]]){
      const x=bounds.x+bounds.width*fx,y=bounds.y+bounds.height*fy;
      if(node.contains(document.elementFromPoint(x,y)))return{x,y};
    }
  };
  const dialogs=()=>all(document,'.el-dialog').filter(node=>!!node.closest('.el-dialog__wrapper')||node.matches('[role=dialog]'));
  // 原理：透明退场遮罩仍可能吃掉指针。可见性和命中栈都在同一原生编辑帧读取。
  const modalNodes=()=>[...document.querySelectorAll('.v-modal')];
  const visibleModalLayers=()=>modalNodes().filter(visible);
  const modalLayers=()=>modalNodes().filter(node=>{
    const r=node.getBoundingClientRect(),left=Math.max(0,r.left),right=Math.min(innerWidth,r.right),
      top=Math.max(0,r.top),bottom=Math.min(innerHeight,r.bottom);
    return right>left&&bottom>top&&[[.5,.5],[.2,.2],[.8,.2],[.2,.8],[.8,.8]].some(([u,v])=>
      document.elementsFromPoint(left+(right-left)*u,top+(bottom-top)*v).includes(node));
  });
  const roots=all(document,'#page_edit_view_area');
  if(roots.length!==1)return null;
  const root=roots[0],v=root.__vue__,store=v?.$store?.state;
  const native=store?.[v?.storeName?.dataStore]?.achievements;
  const data=store?.[v?.storeName?.viewStore]?.pageData;
  const p=v?.$refs?.PageView??v?.comMap?.$Children?.PageView;
  if(native?.type!==1005||native.FUType!=='21'||native.runModelName!==a.page_name||
    String(native.guidVersion?.id)!==a.platform_id||native.guidVersion.guid!==a.page_guid||native.guidVersion.version!==0||
    native.modeldbrepository?.guid!==a.page_model_guid||
    (native.modeldbrepository.id!=null&&String(native.modeldbrepository.id)!==a.page_model_id)||
    data?.pageProperty?.name!==a.page_name||!v?.comMap?.compMap||!p||!Number.isInteger(v._uid))return null;
  const editorDocument=[performance.timeOrigin,v._uid];
  if(expected&&JSON.stringify(expected)!==JSON.stringify(editorDocument))return null;
  const clone=value=>JSON.parse(JSON.stringify(value));
  const scan=(value,into=[])=>{if(value&&typeof value==='object'){
    if(typeof value.prototypeName==='string'&&typeof value.KSCGUID==='string')into.push(value);
    for(const child of Object.values(value))scan(child,into);
  }return into;};
  const storeNodes=()=>scan(data.objects);
  const identify=()=>({guidVersion:{id:a.platform_id,guid:a.page_guid,version:0},
    modeldbrepository:{id:a.page_model_id,guid:a.page_model_guid},runModelName:a.page_name,type:1005,FUType:'21'});
  const saveBtn=()=>exact(all(document,'button:has(i.custom-icon-save)'));
  const previewBtn=()=>exact(all(document,'button').filter(node=>text(node)==='预览'));
  const visualPoint=()=>hit(saveBtn())??hit(previewBtn())??hit(root);
  ${snippet}
})()`

export function scoped<T>(page:Page,current:Editor,authority:AssemblyAuthority,origin:string,snippet:string) {
  return page.evaluateInFrame<T|null>(current.frame,dom(authority,origin,snippet,current))
}

export async function locatePageEditor<T>(page:Page,a:AssemblyAuthority,origin:string,projection:string,inspectModal=false) {
  if(page.state().site_notice?.code==='session_expired') throw blocked('session_expired')
  const ordered=await page.frameList()
  const sameOrigin=new Set<string>()
  for(const row of ordered) if(originOf(row.url)===origin && (!row.parentId||sameOrigin.has(row.parentId))) sameOrigin.add(row.id)
  if(!sameOrigin.has(ordered[0]?.id)||page.dialog()) throw blocked('page_assembly_editor_unverified')
  type Read = {identity:SiteIdentity;document:[number,number];point:Point;data:T}
  const frames=await Promise.all([...sameOrigin].map(async frame=>({frame,state:await page.evaluateInFrame<Read|null>(
    frame,dom(a,origin,`const opened=dialogs();
      const observable=opened.length===1&&opened[0].querySelector('i.animation-icon-script,#SCRIPTEDITOR_COMFIRM,.ace_editor');
      const masks=modalLayers();
      const maskPoint=${inspectModal}&&!opened.length&&masks.length?hit(masks[masks.length-1],true):null;
      const point=maskPoint??(opened.length&&${inspectModal}&&observable ? hit(opened[0]) : visualPoint());
      if(!point||opened.length&&(!${inspectModal}||!observable))return null;
      const projection=(()=>{${projection}})();
      if(projection==null)return null;
      return{identity:identify(),document:editorDocument,point,data:projection};`))
    .catch(error=>{if(error instanceof SlotError&&error.code==='frame_context_missing')return null;throw error})})))
  const eligible:Array<{frame:string;state:Read}>=[]
  for(const entry of frames) if(entry.state && !(await page.frameOwnerHit(entry.frame,origin,entry.state.point)).code)
    eligible.push({frame:entry.frame,state:entry.state})
  if(eligible.length!==1)throw blocked('page_assembly_editor_unverified')
  return eligible[0]
}

export function activePageEditor(page:Page,a:AssemblyAuthority,origin:string,inspectModal=false):Promise<Editor> {
  return locatePageEditor<DocumentData>(page,a,origin,`
    const snapshot=clone(data);
    return JSON.stringify(snapshot).length<=393216?snapshot:null;
  `,inspectModal)
}

export async function nativePress(page:Page,e:Editor,origin:string,point:Point|null|undefined,before?:()=>void){
  if(!point)throw blocked('page_assembly_control_unverified')
  const check=await page.frameOwnerHit(e.frame,origin,point)
  if(check.code||!check.point)throw blocked('page_assembly_control_unverified')
  before?.()
  await page.point(check.point.x,check.point.y)
}
export async function waiting<T>(operation:()=>Promise<T|null|false>, timeout=5500):Promise<T|undefined> {
  const end=Date.now()+timeout
  do{
    const found=await operation()
    if(found!==null&&found!==false)return found
    await delay(45)
  }while(Date.now()<end)
}

type Toolkit = { id:string;type:string }
export function catalogGroupProjection(toolkits:Toolkit[]) {
  // 原理：在原生冷帧内仅查询冻结工具目录，不展开工具箱。歧义模板不能为持久化指纹提供证明。
  const eligible=toolkits.filter(({type})=>type==='ElementInput'||type==='ElementSelect')
  return `
    const catalogGroups={};
    const groupToolkits=${JSON.stringify(eligible)};
    if(groupToolkits.length){
      const palette=[...document.querySelectorAll('.toolkit_group_item')];
      for(const type of new Set(groupToolkits.map(item=>item.type))){
        const keys=[...new Set(groupToolkits.filter(item=>item.type===type).map(item=>item.id))];
        if(keys.length!==1)continue;
        const templates=palette.filter(node=>node.id===keys[0]).map(node=>
          node.__vue__?.$options?.propsData?.toolkit??node.__vue__?.$props?.toolkit??node.__vue__?.toolkit);
        if(!templates.length||templates.some(template=>template?.prototypeName!==type||template.elementuiType!==type||
          template.objectType!==2||typeof template.groupName!=='string'||template.groupName.length>96))continue;
        const values=[...new Set(templates.map(template=>template.groupName))];
        if(values.length===1)catalogGroups[type]=values[0];
      }
    }
  `
}

function toolkitShells(toolkits:Toolkit[]){
  return `
    const catalog=${JSON.stringify(toolkits)};
    const componentsShell=new Map();
    for(const {id,type} of catalog){
      if(componentsShell.has(type))continue;
      const aliases=type==='ElementDateTimePicker'&&['date','datepicker'].includes(id)?['date','datepicker']:[id];
      const matches=[...document.querySelectorAll('.toolkit_group_item')].filter(node=>aliases.includes(node.id)).map(node=>
        node.__vue__?.$options?.propsData?.toolkit??node.__vue__?.$props?.toolkit??node.__vue__?.toolkit);
      if(!matches.length||matches.some(template=>template?.prototypeName!==type||template.elementuiType!==type||template.objectType!==2))
        return null;
      // Only use the platform's declarative component envelope. The frozen material owns identity, properties and links.
      componentsShell.set(type,{elementuiType:type,objectType:2,visible:true,runVisible:true,lock:false,
        leftTopPt:{x:0,y:0},detailConfig:'',styleConfig:''});
    }
  `
}

export function verifyAssemblyToolkits(page:Page,e:Editor,a:AssemblyAuthority,origin:string,toolkits:Toolkit[]){
  if(!toolkits.length)return Promise.resolve(true)
  return scoped<boolean>(page,e,a,origin,toolkitShells(toolkits)+`return true;`)
}

export async function installTree(page:Page,e:Editor,a:AssemblyAuthority,origin:string,candidate:DocumentData,layout:boolean,toolkits:Toolkit[]=[]){
  const size = assemblyPageSize(candidate)
  if (!size) throw blocked('page_assembly_layout_invalid')
  // 原理：静态阶段只派发一次原生 store 更新。注册等待不在站点求值内阻塞渲染。
  const prepared=await scoped<boolean>(page,e,a,origin,toolkitShells(toolkits)+`
    const target=${JSON.stringify(candidate)},layout=${layout};
    const writable=new Set(['ElementButton','ElementText','ElementTable','ElementChart',...componentsShell.keys()]);
    const next=clone(data),lookup=new Map(scan(target.objects).map(node=>[node.UIName,node]));
    if(layout) {
      next.objects=target.objects;next.currentLayer=target.currentLayer;
      next.pageProperty.pageSize=target.pageProperty.pageSize;
    }else{
      for(const col of scan(next.objects).filter(node=>node.prototypeName==='RCol')){
        const source=lookup.get(col.UIName);
        if(!source||!Array.isArray(col.object))return false;
        const controls=source.object.filter(node=>writable.has(node.prototypeName));
        if(controls.length){
          if(col.object.some(node=>String(node.prototypeName).startsWith('Element')))return false;
          col.object=source.object.map(node=>writable.has(node.prototypeName)?
            {...componentsShell.get(node.prototypeName),...node,parentGUID:col.KSCGUID}:
            col.object.find(existing=>existing.KSCGUID===node.KSCGUID));
          if(col.object.some(node=>!node))return false;
        }
      }
    }
    await v.$store.dispatch(v.storeName.viewStore+'/updateData',next);
    await v.$nextTick();p.updateDevRenderComs();await v.$nextTick();
    return true;
  `)
  if(!prepared)return false
  const planned=scanPlan(candidate)
  const mounted=await waiting(()=>readInstalledTree(page,e,a,origin,planned),layout?5500:12000)
  if(!mounted||!layout)return mounted
  return scoped(page,e,a,origin,`
    await Promise.race([new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))),
      new Promise(resolve=>setTimeout(resolve,160))]);await v.$nextTick();
    const actualMap=v.comMap.compMap;
    const plannedNames=new Set(${JSON.stringify(planned.map(node=>node.name))});
    const keep=new Set(['PageView','currentSelectItem']);
    if([...plannedNames].some(name=>!actualMap.has(name)))return false;
    for(const [name,component] of [...actualMap.entries()]){
      if(plannedNames.has(name)||keep.has(name))continue;
      if(component&&component!==p&&typeof component.$destroy==='function'&&!component._isDestroyed)component.$destroy();
      actualMap.delete(name);delete v.comMap.$Children[name];
    }
    // [伪代码-2] 用原生尺寸方法同步当前 PageView 和唯一根容器。
    // 原理：原生 setter 与冻结 pageSize 使用相同的像素值，弹窗重开仍按同尺寸验收。
    const { width, height } = ${JSON.stringify(size)};
    p.setPageSize_width(width);p.setPageSize_height(height);
    const rendered=Object.values(v.comMap.$Children).filter(value=>(value.data??value.propData)?.isRoot);
    if(rendered.length!==1)return false;
    rendered[0].setWidth?.(width);rendered[0].setHeight?.(height);
    await v.$nextTick();
    return ${JSON.stringify(mounted)};
  `)
}

// [伪代码-3] 在同一文档和实际父节点上仅提交目标变化。
// 原理：使用实时页面的副本保留人工字段。原树或目标序列漂移会在唯一一次原生更新前中止。
export async function applyStructurePatch(page:Page,e:Editor,a:AssemblyAuthority,origin:string,patch:StructurePatch,tools:Toolkit[]){
  const result=await scoped<true|'baseline'|'source'|'collision'|'destination'>(page,e,a,origin,toolkitShells(tools)+`
    const op=${JSON.stringify(patch)};
    const ordered=x=>Array.isArray(x)?x.map(ordered):x&&typeof x==='object'?
      Object.fromEntries(Object.keys(x).sort().map(k=>[k,ordered(x[k])])):x;
    if(dialogs().length||JSON.stringify(ordered(clone(data)))!==JSON.stringify(ordered(${JSON.stringify(e.state.data)})))return 'baseline';
    const next=clone(data), nodes=scan(next.objects), find=(id)=>exact(nodes.filter(n=>n.KSCGUID===id));
    const parent=(pos)=>pos.parentRoot?exact(nodes.filter(n=>n.isRoot===true&&n.UIName===pos.parentName)):find(pos.parent);
    const source=op.from&&parent(op.from),dest=op.to&&parent(op.to), node=find(op.guid);
    const ids=children=>children.map(n=>n.KSCGUID);
    if(op.from&&(!source||node?.UIName!==op.name||source[op.from.field]?.[op.from.index]!==node||
      JSON.stringify(ids(source[op.from.field]))!==JSON.stringify(op.from.siblings)))return 'source';
    if(op.kind==='insert'&&node)return 'collision';
    const removed=op.kind==='remove'?scan(node):[];
    const selected=v.comMap.compMap.get('currentSelectItem');
    if(selected&&removed.some(item=>v.comMap.compMap.get(item.UIName)===selected))return 'source';
    if(op.kind==='style'){node.styleConfig=op.style}
    else{
      const sync=(parent,field)=>{
        if(field==='object')return;
        const count=field==='rowsManager'?'rowsNumber':'colsNumber';
        if(Object.hasOwn(parent,count))parent[count]=parent[field].length;
        parent[field].forEach((child,index)=>{if(Object.hasOwn(child,'index'))child.index=index});
      };
      if(op.from){source[op.from.field].splice(op.from.index,1);sync(source,op.from.field)}
      if(op.to){
        if(!dest||!Array.isArray(dest[op.to.field])||JSON.stringify(ids(dest[op.to.field]))!==
          JSON.stringify(op.to.siblings.filter(id=>id!==op.guid)))return 'destination';
        const added=node??clone(op.node);
        if(!node)for(const child of scan(added)){
          if(nodes.some(old=>old.KSCGUID===child.KSCGUID||old.UIName===child.UIName)||v.comMap.compMap.has(child.UIName))return 'collision';
          if(componentsShell.has(child.prototypeName))Object.assign(child,{...componentsShell.get(child.prototypeName),...child});
        }
        added.parentGUID=dest.KSCGUID;dest[op.to.field].splice(op.to.index,0,added);sync(dest,op.to.field);
      }
    }
    await v.$store.dispatch(v.storeName.viewStore+'/updateData',next);
    await v.$nextTick();p.updateDevRenderComs();await v.$nextTick();
    // 原理：部分原生编辑器会保留已卸载控件的同名注册，只清理目标子树内身份吻合的旧项。
    for(const item of removed.reverse()){
      const mounted=v.comMap.compMap.get(item.UIName), child=v.comMap.$Children[item.UIName];
      if(!mounted&&!child)continue;
      if(child&&mounted&&mounted!==child)return 'collision';
      const instance=mounted??child;
      if((instance.propData??instance.data)?.KSCGUID!==item.KSCGUID)return 'collision';
      if(!instance._isDestroyed&&typeof instance.$destroy==='function')instance.$destroy();
      v.comMap.compMap.delete(item.UIName);delete v.comMap.$Children[item.UIName];
    }
    return true;
  `)
  if(result!==true)throw blocked('page_assembly_structure_'+(result??'editor')+'_changed')
  return true
}

const scanPlan=(candidate:DocumentData)=>componentIndex(candidate.objects).map(node=>({
  name:String(node.UIName),guid:String(node.KSCGUID),control:String(node.prototypeName).startsWith('Element')}))

function readInstalledTree(page:Page,e:Editor,a:AssemblyAuthority,origin:string,planned:ReturnType<typeof scanPlan>){
  return scoped<{registry_count:number;controls:number}>(page,e,a,origin,`
    const planned=${JSON.stringify(planned)};
    const live=v.comMap.compMap;
    const installed=planned.every(node=>{
      const component=live.get(node.name);
      if(!component)return false;
      if(!node.control)return true;
      const property=component.propData??component.data;
      return property?.KSCGUID===node.guid&&visible(component.$el);
    });
    if(!installed)return null;
    return {registry_count:planned.length,controls:planned.filter(node=>node.control).length};
  `)
}

export function installVariables(page:Page,e:Editor,a:AssemblyAuthority,origin:string,variables:DocumentData[]){
  return scoped<DocumentData[]>(page,e,a,origin,`
    if(p.variableMng.getAll().length)return null;
    p.variableMng.jsonToObject(${JSON.stringify(variables)});
    return clone(p.variableMng.objectToJson());
  `)
}
// [伪代码-4] 在原生变量就绪后装入经校验的组件绑定，并读取原生属性回执。
// 原理：同页原生序列化读取注册组件的 propData。先核对整批组件，再一次更新已冻结的输入与输出链接。
export function installNativeBindings(page:Page,e:Editor,a:AssemblyAuthority,origin:string,controls:DocumentData[],
  bindings:ReadonlyMap<string,DocumentData>){
  return scoped<boolean>(page,e,a,origin,`
    const desiredBindings=${JSON.stringify(controls.flatMap(control=>{
      const links=bindings.get(String(control.UIName))
      return links?[{name:control.UIName,guid:control.KSCGUID,type:control.prototypeName,links}]:[]
    }))};
    const stored=storeNodes();
    const rows=desiredBindings.map(item=>{
      const target=v.comMap.compMap.get(item.name)?.propData;
      const original=exact(stored.filter(node=>node.UIName===item.name));
      return original?.KSCGUID===item.guid&&target?.KSCGUID===item.guid&&target.prototypeName===item.type?
        {target,links:item.links}:null;
    });
    if(rows.some(row=>!row)||dialogs().length)return false;
    for(const {target,links} of rows){
      target.uiInputLinkList=links.uiInputLinkList;
      target.uiOutputLinkList=links.uiOutputLinkList;
    }
    await v.$nextTick();
    return rows.every(({target,links})=>Object.keys(links).every(key=>JSON.stringify(target[key])===JSON.stringify(links[key])));
  `)
}
export function readBacking(page:Page,e:Editor,a:AssemblyAuthority,origin:string,toolkits:Toolkit[]=[]){
  return scoped<{variables:DocumentData[];links:DocumentData[]|null;components:DocumentData[];
    catalogGroups?:Record<string,string>}>(page,e,a,origin,catalogGroupProjection(toolkits)+`
    const handles=storeNodes().filter(node=>node.prototypeName.startsWith('Element'));
    const live=handles.map(node=>v.comMap.compMap.get(node.UIName)?.propData);
    if(live.some((item,index)=>!item||item.KSCGUID!==handles[index].KSCGUID))return null;
    const components=live.map(clone);
    const serialized=p.linkMng?.objectToJson?.()?.linkList;
    const links=Array.isArray(serialized)?serialized:null;
    return {variables:clone(p.variableMng.objectToJson()),links:clone(links),components,catalogGroups};
  `)
}

export function nativeVariableRevision(page:Page,e:Editor,a:AssemblyAuthority,origin:string,patch:VariablePatch,
  side:'before'|'after',update=false){
  // 原理：核对原生管理器和序列化定义中的唯一同名同 GUID 项，只改字符串默认值和当前值。
  return scoped<{metadata:DocumentData;stored:DocumentData}>(page,e,a,origin,`
    if(dialogs().length)return null;
    const target=${JSON.stringify(patch)}, value=${JSON.stringify(patch[side])};
    const byIdentity=item=>item?.varName===target.name||item?.KSCGUID===target.guid;
    const matchesTarget=item=>item?.varName===target.name&&item?.KSCGUID===target.guid&&
      item?.varType===target.type&&item?.varDefaultValue===value;
    const manager=p.variableMng;
    const item=manager?.getVarByName?.(target.name);
    const entries=manager?.objectToJson?.();
    const metadata=item?.objectToJson?.();
    const serialized=Array.isArray(data.variable)?exact(data.variable.filter(byIdentity)):null;
    if(!Array.isArray(entries)||!matchesTarget(exact(entries.filter(byIdentity)))||!matchesTarget(metadata)||!matchesTarget(serialized)||
      item?.getValue?.()!==value||serialized.varValue!==value||metadata.varValue!==value)return null;
    const unchanged=record=>{
      const {varDefaultValue,varValue,...other}=clone(record);
      return other;
    };
    if(${update}){
      if(typeof item.setVarDefaultValue!=='function'||typeof item.setValue!=='function'||typeof v.setVariable!=='function')return null;
      item.setVarDefaultValue(target.after);
      item.setValue(target.after);
      v.setVariable();
    }
    return {metadata:unchanged(metadata),stored:unchanged(serialized)};
  `)
}

export function reviseNativeText(page:Page,e:Editor,a:AssemblyAuthority,origin:string,patch:TextPatch){
  // [伪代码-1] 在同一编辑器原生属性快照仅修改指定按钮的 text 和 langKeys。
  // 原理：登记项与原生树、注册实例的旧值一致时才触发原生更新，维持既有布局和脚本。
  return scoped<boolean>(page,e,a,origin,`
    const patch=${JSON.stringify(patch)}, prior=${JSON.stringify(e.state.data)};
    const canon=value=>Array.isArray(value)?'['+value.map(canon).join(',')+']':value&&typeof value==='object'
      ?'{'+Object.keys(value).sort().filter(key=>value[key]!==undefined)
        .map(key=>JSON.stringify(key)+':'+canon(value[key])).join(',')+'}':JSON.stringify(value)??'null';
    const next=clone(data);
    if(dialogs().length||canon(next)!==canon(prior))return false;
    const wanted=patch.component;
    const match=node=>node?.UIName===wanted.name&&node?.KSCGUID===wanted.guid&&node?.prototypeName===wanted.type;
    const live=v.comMap.compMap.get(wanted.name)?.propData;
    const target=exact(scan(next.objects).filter(match));
    const baseline=node=>match(node)&&node.text===patch.before.text&&
      JSON.stringify(node.langKeys)===JSON.stringify(patch.before.langKeys);
    if(!baseline(target)||!baseline(live))return false;
    target.text=patch.after.text;target.langKeys=patch.after.langKeys;
    await v.$store.dispatch(v.storeName.viewStore+'/updateData',next);
    await v.$nextTick();p.updateDevRenderComs();await v.$nextTick();
    return true;
  `)
}
const rawConfig = (component:string,type='ElementTable')=>`
    const target=v.comMap.compMap.get(${JSON.stringify(component)});
    if(target?.propData?.prototypeName!==${JSON.stringify(type)})return null;
`
const tableSurface = (component:string,guid?:string)=>`
    const target=v.comMap.compMap.get(${JSON.stringify(component)});
    const stored=exact(storeNodes().filter(node=>node.UIName===${JSON.stringify(component)}&&node.prototypeName==='ElementTable'));
    const sameTable=Boolean(stored&&target?.propData?.prototypeName==='ElementTable'&&
      stored.KSCGUID===target.propData.KSCGUID&&(${JSON.stringify(guid??null)}===null||stored.KSCGUID===${JSON.stringify(guid??null)}));
    const opened=dialogs(),dialog=exact(opened);
    const confirms=dialog?all(dialog,'button').filter(node=>text(node)==='确认'):[],confirm=exact(confirms);
    const aceNodes=dialog?all(dialog,'.ace_editor'):[],ace=exact(aceNodes);
    let host=confirm;
    while(host&&!host.__vue__&&host!==dialog)host=host.parentElement;
    let owner=host?.__vue__;
    for(let depth=0;owner&&(owner.$options?._componentTag||owner.$options?.name)!=='ITableDataConfig'&&depth<24;depth++)owner=owner.$parent;
    if((owner?.$options?._componentTag||owner?.$options?.name)!=='ITableDataConfig')owner=null;
    const base=owner?.$refs?.IScriptBase;
    const editor=base?.editor;
    const nativeRef=Boolean(confirm&&owner&&base&&owner.$refs.IScriptBase===base);
    let editorElement=editor?.container??null;
    try{if(!editorElement&&typeof editor?.getDomNode==='function')editorElement=editor.getDomNode()}catch{}
    const baseElement=base?.$el??null;
    const contains=(holder,child)=>{
      if(!holder||!child||typeof holder.contains!=='function')return false;
      // 原理：逐级将同源子文档上的编辑容器归属到可见的外层 iframe。
      for(let node=child,depth=0;node&&depth<12;depth++){
        try{if(holder.contains(node))return true;node=node.ownerDocument?.defaultView?.frameElement}catch{return false;}
      }
      return false;
    };
    let baseAnc=base?.$parent;
    for(let depth=0;baseAnc&&baseAnc!==owner&&depth<24;depth++)baseAnc=baseAnc.$parent;
    const owned=contains(ace,editorElement);
    const applyButtons=dialog?all(dialog,'button.el-tooltip').filter(button=>text(button)==='应用'):[];
    const scriptApply=exact(applyButtons);
    // 原理：唯一确认按钮的原生配置组件直接持有 IScriptBase。可见 Ace 包装层用于诊断，不决定 ref 的所有权。
    const tablesReady=Boolean(sameTable&&nativeRef&&typeof base.getScript==='function'&&
      typeof editor?.getValue==='function'&&typeof editor?.setValue==='function');
`

const tableDialog = (component:string,guid:string)=>tableSurface(component,guid)+`if(!tablesReady)return null;`

export function tableEditorFacts(page:Page,e:Editor,a:AssemblyAuthority,origin:string,component:string,guid?:string){
  // 原理：配置窗仍打开时，仅返回原生拥有者、DOM 归属、读方法及字符数，不返回源码。
  return scoped<Record<string,boolean|number|null>>(page,e,a,origin,tableSurface(component,guid)+`
    let editorText=null,baseText=null;
    try{if(sameTable&&nativeRef&&typeof editor?.getValue==='function')editorText=editor.getValue()}catch{}
    try{if(sameTable&&nativeRef&&typeof base?.getScript==='function')baseText=base.getScript()}catch{}
    const editorLength=typeof editorText==='string'?Math.min(editorText.length,1000000):null;
    const baseLength=typeof baseText==='string'?Math.min(baseText.length,1000000):null;
    return {same_table:sameTable, dialog_count:opened.length, confirm_count:confirms.length, ace_count:aceNodes.length,
      native_apply_count:applyButtons.length, confirm_has_vue:Boolean(confirm?.__vue__),owner_found:Boolean(owner),
      owner_default_tag:Boolean(owner?.$options?._componentTag==='ITableDataConfig'),
      owner_name_fallback:Boolean(owner&&!owner.$options?._componentTag&&owner.$options?.name==='ITableDataConfig'),
      base_found:Boolean(base),base_editor_found:Boolean(base?.editor),editor_owned_by_ace:owned,
      base_ref_bound:nativeRef,base_vue_descendant:Boolean(owner&&baseAnc===owner),
      editor_container_present:Boolean(editorElement),base_element_present:Boolean(baseElement),
      editor_container_in_dialog:contains(dialog,editorElement),base_element_in_dialog:contains(dialog,baseElement),
      editor_container_contains_ace:contains(editorElement,ace),base_element_contains_editor:contains(baseElement,editorElement),
      editor_contains_base_element:contains(editorElement,baseElement),editor_get_dom_present:typeof editor?.getDomNode==='function',
      editor_getter_present:typeof base?.editor?.getValue==='function',editor_setter_present:typeof base?.editor?.setValue==='function',
      base_getter_present:typeof base?.getScript==='function', editor_length:editorLength,base_length:baseLength,
      reads_agree:editorLength!==null&&baseLength!==null&&editorText===baseText};`)
}

export function readTableConfig(page:Page,e:Editor,a:AssemblyAuthority,origin:string,config:AssemblyConfig,open=false){
  return scoped<{guid:string;stored:string;registered:string;header:string[];stored_columns:boolean;registered_columns:boolean}>(
    page,e,a,origin,rawConfig(config.component)+`
    if(dialogs().length!==${open?1:0})return null;
    const raw=exact(storeNodes().filter(node=>node.UIName===target.propData.UIName));
    if(!raw||raw.KSCGUID!==target.propData.KSCGUID||raw.prototypeName!=='ElementTable')return null;
    const head=target.$el&&all(target.$el,'thead th').map(node=>text(node)).filter(Boolean);
    return {guid:raw.KSCGUID,stored:typeof raw.detailConfig==='string'?raw.detailConfig:'',
      registered:typeof target.propData.detailConfig==='string'?target.propData.detailConfig:'',
      header:head??[],stored_columns:Array.isArray(raw.columns)&&raw.columns.length>0,
      registered_columns:Array.isArray(target.propData.columns)&&target.propData.columns.length>0};`)
}

export function readInputConfig(page:Page,e:Editor,a:AssemblyAuthority,origin:string,config:AssemblyInput){
  return scoped<{guid:string;stored:string;registered:string}>(page,e,a,origin,rawConfig(config.component,'ElementInput')+`
    const raw=exact(storeNodes().filter(node=>node.UIName===target.propData.UIName));
    if(!raw||raw.KSCGUID!==target.propData.KSCGUID||raw.prototypeName!=='ElementInput')return null;
    return {guid:raw.KSCGUID,stored:typeof raw.detailConfig==='string'?raw.detailConfig:'',
      registered:typeof target.propData.detailConfig==='string'?target.propData.detailConfig:''};`)
}

export async function installInput(page:Page,e:Editor,a:AssemblyAuthority,origin:string,config:AssemblyInput,recheck:()=>Promise<void>){
  // [伪代码-5] 通过原生输入数据配置确定按钮保存冻结的回车触发配置。
  // 原理：回车触发存入组件 detailConfig，原生配置窗选择、Ace 原文与组件 GUID 必须一致。
  await recheck()
  const target=rawConfig(config.component,'ElementInput')
  const selected=await scoped<string>(page,e,a,origin,target+`
    const raw=exact(storeNodes().filter(node=>node.UIName===target.propData.UIName));
    if(dialogs().length||!raw||raw.KSCGUID!==target.propData.KSCGUID||
      (raw.detailConfig??'')!==''||(target.propData.detailConfig??'')!=='')return null;
    v.handleSelectItem(target);return raw.KSCGUID;`)
  if(!selected)throw blocked('page_assembly_input_identity_unverified')
  const press=async (source:string,code:string)=>{
    const point=await waiting(()=>scoped<Point>(page,e,a,origin,source))
    if(!point)throw blocked(code)
    await recheck()
    await nativePress(page,e,origin,point)
  }
  await press("return hit(exact(all(document,'#propery_item.dataConfig button.propery_config')))??null;",
    'page_assembly_input_property_control_unverified')
  await press(`const modal=exact(dialogs());const icon=modal&&exact(all(modal,'i.animation-icon-script'));
    return hit(icon?.closest('button'))??null;`,'page_assembly_input_script_control_unverified')
  const editor=target+`
    if(target.propData.KSCGUID!==${JSON.stringify(selected)})return null;
    const dialog=exact(dialogs()), confirm=dialog&&exact(all(dialog,'button').filter(node=>text(node)==='确认'));
    if(!confirm)return null;
    const nodes=[];
    const walk=root=>{
      for(const ace of all(root,'.ace_editor'))nodes.push(ace);
      for(const child of all(root,'iframe'))if(child.contentDocument)walk(child.contentDocument);
    };
    walk(dialog);
    const ace=exact(nodes), api=ace?.ownerDocument?.defaultView?.ace;
    const code=ace?.env?.editor??(ace&&typeof api?.edit==='function'?api.edit(ace):null);
    if(!code||typeof code.setValue!=='function'||typeof code.getValue!=='function')return null;
  `
  const baseline=await waiting(()=>scoped<string>(page,e,a,origin,editor+`return code.getValue();`))
  if(typeof baseline!=='string'||baseline.length>24000)throw blocked('page_assembly_input_baseline_unverified')
  await recheck()
  const applied=await scoped<boolean>(page,e,a,origin,editor+`
    if(code.getValue()!==${JSON.stringify(baseline)})return false;
    code.setValue(${JSON.stringify(config.source)},-1);
    return code.getValue()===${JSON.stringify(config.source)};`)
  if(!applied)throw blocked('page_assembly_input_source_unverified')
  await press(editor+`return code.getValue()===${JSON.stringify(config.source)}?hit(confirm)??null:null;`,
    'page_assembly_input_confirm_unverified')
  if(!await waiting(async()=>{
    const read=await readInputConfig(page,e,a,origin,config)
    return read?.guid===selected&&same(inputConfiguration(read.registered),config.configuration)&&
      read.stored===read.registered||null
  }))throw blocked('page_assembly_input_confirm_readback_unverified')
}

export async function installTable(page:Page,e:Editor,a:AssemblyAuthority,origin:string,config:AssemblyConfig,recheck:()=>Promise<void>,
  previous?:AssemblyConfig){
  const original=previous?await readTableConfig(page,e,a,origin,previous):undefined
  if(previous&&(!original||original.stored!==original.registered||
    !same(tableConfiguration(original.stored),previous.configuration)))throw blocked('page_assembly_table_baseline_conflict')
  await recheck()
  const chosen=await scoped<{baseline:string;guid:string}>(page,e,a,origin,rawConfig(config.component)+`
    const raw=exact(storeNodes().filter(node=>node.UIName===target.propData.UIName));
    const baseline=target.propData.detailConfig??'';
    if(dialogs().length||!raw||raw.KSCGUID!==target.propData.KSCGUID||(raw.detailConfig??'')!==baseline||
      typeof baseline!=='string'||(${JSON.stringify(original?.stored??null)}!==null&&
      baseline!==${JSON.stringify(original?.stored??null)}))return null;
    v.handleSelectItem(target);return {baseline,guid:raw.KSCGUID};`)
  if(!chosen)throw blocked('page_assembly_table_identity_unverified')
  const dialog=tableDialog(config.component,chosen.guid)
  const press=async (source:string, code:string)=>{
    const point=await waiting(()=>scoped<Point>(page,e,a,origin,source))
    if(!point)throw blocked(code)
    await nativePress(page,e,origin,point)
  }
  await press(`return hit(exact(all(document,'#propery_item.dataConfig button.propery_config')))??null;`,
    'page_assembly_table_property_control_unverified')
  await press(`const modal=exact(dialogs());const icon=modal&&exact(all(modal,'i.animation-icon-script'));
    return hit(icon?.closest('button'))??null;`,'page_assembly_table_script_control_unverified')
  // [伪代码-2] 用当前配置窗内部脚本编辑器读写，在代码栏应用并通过外层确认。
  // 原理：原生应用和确认读取 IScriptBase，而全局 Ace 入口可能得到另一实例。
  if(!await waiting(()=>scoped<boolean>(page,e,a,origin,dialog+`return true;`)))
    throw blocked('page_assembly_table_owner_unverified')
  let prior:string|undefined
  const baseline=await waiting(async()=>{
    const script=await scoped<string>(page,e,a,origin,dialog+`try{const scriptText=base.getScript();
      return typeof scriptText==='string'&&base.editor.getValue()===scriptText ? scriptText : null;}catch{return null;}`)
    if(script===null)return null
    const stable=prior===script;prior=script;return stable?script:null
  })
  if(typeof baseline!=='string')throw blocked('page_assembly_table_baseline_unverified')
  if((baseline!==chosen.baseline&&(chosen.baseline!==''||!tableConfiguration(baseline))) ||
      (baseline.trim()!==''&&!tableConfiguration(baseline)))throw blocked('page_assembly_table_baseline_conflict')
  await recheck()
  const written=await scoped<string>(page,e,a,origin,dialog+`try{
      if(base.getScript()!==${JSON.stringify(baseline)}||base.editor.getValue()!==${JSON.stringify(baseline)})return 'changed';
      if(typeof editor.getModel==='function')editor.setValue(${JSON.stringify(config.source)});
      else editor.setValue(${JSON.stringify(config.source)},-1);
      return 'written';
    }catch{return 'failed';}`)
  if(written==='changed')throw blocked('page_assembly_table_baseline_conflict')
  if(written!=='written')throw blocked('page_assembly_table_write_unverified')
  const installed=await waiting(()=>scoped<boolean>(page,e,a,origin,dialog+`
    try{return base.getScript()===${JSON.stringify(config.source)}&&base.editor.getValue()===${JSON.stringify(config.source)};}
    catch{return false;}`))
  if(!installed)throw blocked('page_assembly_table_readback_unverified')
  await recheck()
  await press(dialog+`return base.getScript()===${JSON.stringify(config.source)} ? hit(scriptApply)??null : null;`,
    'page_assembly_table_apply_control_unverified')
  const match=(source:string)=>same(tableConfiguration(source),config.configuration)
  const staged=await waiting(async()=>{
    const read=await readTableConfig(page,e,a,origin,config,true)
    return read?.guid===chosen.guid&&match(read.registered)?read:null
  })
  if(!staged)throw blocked('page_assembly_table_applied_component_unverified')
  const rendered=await scoped<string>(page,e,a,origin,dialog+`return base.getScript();`)
  if(typeof rendered!=='string'||!match(rendered))throw blocked('page_assembly_table_applied_editor_unverified')
  await recheck()
  await press(dialog+`return base.getScript()===${JSON.stringify(rendered)} ? hit(confirm)??null : null;`,
    'page_assembly_table_confirm_control_unverified')
  const final=await waiting(async()=>{
    const read=await readTableConfig(page,e,a,origin,config)
    return read?.guid===chosen.guid&&match(read.registered)&&read.stored===read.registered?read:null
  })
  if(!final)
    throw blocked('page_assembly_table_live_source_unverified')
}

function linkSource(event:AssemblyEvent,index:number,allowReissuedGuid=false) {
  return `const want=${JSON.stringify({component:event.component,event:event.event,index,source:event.source,guid:event.nativeGuid,linkId:event.nativeLinkId,allowReissuedGuid})};
    const target=want.component?v.comMap.compMap.get(want.component):p;
    const manager=want.component?null:p.linkMng;
    const creation=!want.component&&want.event==='创建时';
    const managerLookup=typeof manager?.getLinkById==='function';
    const readId=id=>{try{return{ok:managerLookup,value:managerLookup?manager.getLinkById(id):null}}catch{return{ok:false,value:null}}};
    // 原理：创建时是原生固定 ID。即使当前平台不提供可枚举的通用连接集合，也先读专用连接。
    const initial=creation?readId(0):{ok:true,value:null};
    const named=item=>(item?.linkName||item?.name)===want.event;
    const enumeration=value=>{
      if(Array.isArray(value))return value.length<=512?value:null;
      try{
        if(Number.isSafeInteger(value?.length)&&value.length>=0&&value.length<=512)return Array.from(value);
        const items=value&&typeof value.values==='function'?value.values():value;
        if(!items||typeof items[Symbol.iterator]!=='function')return null;
        const out=[];for(const item of items){if(out.length===512)return null;out.push(item);}
        return out;
      }catch{return null;}
    };
    let links=null;
    try{links=enumeration(want.component?target?.propData?.linkList:manager?.getLinks?.())}catch{}
    const targetVerified=Boolean(target&&(!want.component||storeNodes().filter(node=>node.UIName===want.component&&
      node.KSCGUID===target.propData?.KSCGUID).length===1));
    const matches=links?.filter(item=>named(item)||creation&&(item?.linkId===0||item?.linkId==='0'))??[];
    const selectGuid=item=>typeof item?.KSCGUID==='string'&&item.KSCGUID.trim()!==''?item.KSCGUID:null;
    const pageCreationRows=(${nativeCreateEventRows.toString()});
    let propertyRows=null;
    try{if(creation)propertyRows=pageCreationRows(target?.linkToPropertyJson?.())}catch{}
    const propertyGuid=propertyRows?.length===1?selectGuid(propertyRows[0]):null;
    const guidLookup={supported:Boolean(propertyGuid&&typeof manager?.getLinkByGUID==='function'),value:null,composite:false};
    try{if(guidLookup.supported){
      guidLookup.value=manager.getLinkByGUID(propertyGuid);
      if(!guidLookup.value){
        const keys=[...new Set(matches.filter(item=>selectGuid(item)===propertyGuid&&
          typeof item.KSCLINKGUID==='string'&&item.KSCLINKGUID).map(item=>item.KSCLINKGUID+item.linkId))];
        if(keys.length===1){guidLookup.value=manager.getLinkByGUID(keys[0]);guidLookup.composite=true;}
      }
    }}catch{}
    const identity=(${resolveNativeEventIdentity.toString()})(initial.value,matches,propertyRows,guidLookup);
    const {validDefault,propertySelected,ambiguous,identity_facts}=identity;
    let link=identity.link;
    const next=!want.component&&!link?readId(1001+want.index):{ok:true,value:null};
    const mayCreate=Boolean(!want.component&&targetVerified&&initial.ok&&links&&!link&&!ambiguous&&
      next.ok&&!next.value&&typeof manager?.addLinkById==='function');
    // 原理：静态保存冷重开后，WOS 可能重签组件空事件槽的 KSCGUID；持久化/事件段允许按唯一组件+事件名+原生事件编号认领当前槽位。
    const guidMatch=!want.guid||selectGuid(link)===want.guid||Boolean(want.allowReissuedGuid&&want.component&&
      (want.linkId==null||Number(link?.linkId)===want.linkId));
    const usable=Boolean(targetVerified&&link&&selectGuid(link)&&!ambiguous&&guidMatch);
    const sourcePresent=typeof link?.script==='string'&&link.script.length>0;
    const empty=link?.script==null||link.script===''||link.script===false;
    const state=usable&&link.enable===true&&link.script===want.source?'verified':
      usable&&empty||mayCreate?'pending':'conflict';
  `
}

export function readEventBindings(page:Page,e:Editor,a:AssemblyAuthority,origin:string,events:AssemblyEvent[],allowReissuedGuid=false){
  // [伪代码-12] 对每个登记事件只读取原生连接和源码匹配状态，不选中组件、启用连接或打开编辑器。
  return scoped<Array<{file:string;event:string;state:'verified'|'pending'|'conflict';link_guid:string|null;
    target_verified:boolean;manager_lookup:boolean;enumeration_available:boolean;default_lookup_ok:boolean;default_found:boolean;
    named_found:boolean;guid_available:boolean;enabled:boolean;source_present:boolean;source_exact:boolean;
    ambiguous:boolean;can_create:boolean;lookup_collision:boolean;
    identity_facts:ReturnType<typeof resolveNativeEventIdentity>['identity_facts']}>>(page,e,a,origin,`return [${events.map((event,index)=>
      `(()=>{${linkSource(event,index,allowReissuedGuid)}return {file:${JSON.stringify(event.file)},event:want.event,state,link_guid:selectGuid(link),
        target_verified:targetVerified,manager_lookup:managerLookup,enumeration_available:links!==null,
        default_lookup_ok:creation&&initial.ok,default_found:validDefault,named_found:matches.some(named),
        guid_available:Boolean(selectGuid(link)),enabled:link?.enable===true,source_present:sourcePresent,
        source_exact:sourcePresent&&link.script===want.source,ambiguous,can_create:mayCreate,lookup_collision:Boolean(next.value),identity_facts};})()`
    ).join(',')}];`)
}


export function readEventDialogFacts(page:Page,e:Editor,a:AssemblyAuthority,origin:string,
  expected:Array<{event:string;link_guid:string|null}>){
  // 原理：只读已挂载的 Ace 与 Vue 归属。调用 ace.edit 可能为不匹配的节点创建新实例。
  return scoped<Record<string,boolean|number>>(page,e,a,origin,eventDialogSurface+`
    const expectedEvents=${JSON.stringify(expected)};
    const expectedByGuid=expectedEvents.filter(item=>item.link_guid&&item.link_guid===openedGuid);
    return {dialog_count:openDialogs.length,modal_count:modalNodes().length,visible_modal_count:visibleModalLayers().length,blocking_modal_count:modalLayers().length,editor_hit:Boolean(visualPoint()),confirm_selector_count:confirms.length,ace_count:editors.length,
      script_editor_owner_count:owners.size,script_editor_tag:owner?.$options?._componentTag==='ScriptEditor',
      script_editor_name:owner?.$options?.name==='ScriptEditor',opened_guid_available:typeof openedGuid==='string'&&!!openedGuid,
      opened_guid_matches:expectedByGuid.length===1,opened_name_matches:expectedByGuid.length===1&&expectedByGuid[0].event===openedName,
      ace_attached:attached,ace_getter_present:aceGetter,ace_setter_present:aceSetter};`)
}

export async function installEvent(page:Page,e:Editor,a:AssemblyAuthority,origin:string,event:AssemblyEvent,index:number,recheck:()=>Promise<void>,
  previousSource?:string,allowReissuedGuid=false){
  const lookup=linkSource(event,index,allowReissuedGuid)
  const previous=JSON.stringify(previousSource??'')
  await recheck()
  // [伪代码-1] 等待上一弹窗和拦截指针的遮罩退出，再打开登记事件。
  const surface=async()=>{
    const facts=await scoped<{point:Point|null;dialog_count:number;modal_count:number;visible_modal_count:number;blocking_modal_count:number}>(
      page,e,a,origin,`return {point:visualPoint()??null,dialog_count:dialogs().length,modal_count:modalNodes().length,
        visible_modal_count:visibleModalLayers().length,blocking_modal_count:modalLayers().length};`)
    if(!facts)return null
    const {point,...counts}=facts
    return {...counts,editor_hit:Boolean(point&&!(await page.frameOwnerHit(e.frame,origin,point)).code)}
  }
  const clearSurface=async()=>{
    const facts=await surface()
    return facts&&facts.dialog_count===0&&facts.visible_modal_count===0&&facts.blocking_modal_count===0&&facts.editor_hit
  }
  const fault=async(code:string,stage:AssemblyEventError['details']['stage'])=>
    new AssemblyEventError(code,{stage,...await surface().catch(()=>null)})
  if(!await waiting(clearSurface,2200))throw await fault('page_assembly_event_surface_obstructed','before_event')
  const noOverlay=`if(dialogs().length||visibleModalLayers().length||modalLayers().length||!visualPoint())return null;`
  const expected=await scoped<{guid:string;complete?:true;created?:true}>(page,e,a,origin,lookup+noOverlay+`
    if(${previous}===''){
      if(state==='verified')return {guid:link.KSCGUID,complete:true};
      if(state!=='pending')return null;
    }else if(!usable||!link.enable||link.script!==${previous})return null;
    if(mayCreate&&${previous}===''){
      const added=manager.addLinkById(1001+want.index);
      if(!selectGuid(added))return null;
      added.linkName=want.event;
      await v.$nextTick();
      return {guid:added.KSCGUID,created:true};
    }
    return usable?{guid:link.KSCGUID}:null;`)
  if(!expected)throw await fault('page_assembly_event_link_unverified','prepare_link')
  if(expected.complete)return
  const expectedGuid=JSON.stringify(expected.guid)
  const sameLink=`if(!usable||selectGuid(link)!==${expectedGuid}||
    (${previous}===''?!empty:link.script!==${previous}))return null;
    if(${Boolean(expected.created)}&&selectGuid(readId(1001+want.index).value)!==${expectedGuid})return null;`
  // 只读轮询原生索引和组件事件，避免 addLinkById 尚在注册时重复创建。
  if(!await waiting(()=>scoped<boolean>(page,e,a,origin,lookup+sameLink+`return true;`),2200))
    throw await fault('page_assembly_event_registration_unverified','register_link')
  await recheck()
  if(!await scoped<boolean>(page,e,a,origin,lookup+noOverlay+sameLink+`
    if(typeof v.handleSelectItem!=='function')return null;
    v.handleSelectItem(target);
    await v.$nextTick();
    return true;`))throw await fault('page_assembly_event_link_unverified','select_target')
  const propertyEditor=lookup+noOverlay+sameLink+`
    const property=v.$refs?.pagePropertyView;
    if(typeof property?.openScriptEditor!=='function'||typeof target.linkToPropertyJson!=='function')return null;
    const findGroup=()=>{
      const groups=target.linkToPropertyJson();
      if(!Array.isArray(groups))return null;
      const group=creation&&(validDefault||propertySelected)?exact(pageCreationRows(groups)??[]):
        exact(groups.flatMap(item=>Array.isArray(item?.children)?item.children:[]).filter(item=>item.name===want.event));
      return group&&group.KSCGUID===${expectedGuid}?{groups,group}:null;
    };
    if(!findGroup())return null;`
  // Vue 的属性行在独立读回就绪后才允许打开脚本编辑器，打开只发一次。
  if(!await waiting(()=>scoped<boolean>(page,e,a,origin,propertyEditor+`return true;`),2200))
    throw await fault('page_assembly_event_property_unverified','property_ready')
  await recheck()
  // 原理：必须先启用原生连接再重新生成 linkToPropertyJson，避免旧 enable=false 快照被脚本编辑器确认时回写。
  const opened=await scoped<{guid:string}>(page,e,a,origin,propertyEditor+`
    link.enable=true;
    const live=findGroup();
    if(!live)return null;
    if('enable' in live.group)live.group.enable=true;
    property.openScriptEditor({linkObj:live.group,linkMng:live.groups});
    return {guid:link.KSCGUID};`)
  if(!opened)throw await fault('page_assembly_event_editor_unverified','open_script')
  const ace=eventDialogSurface+`
    if(!confirm||!attached||!aceGetter||!aceSetter||openedGuid!==${JSON.stringify(opened.guid)}||
       openedName!==${JSON.stringify(event.event)})return null;
  `
  await recheck()
  if(!await waiting(()=>scoped<boolean>(page,e,a,origin,ace+`return editor.getValue()===${previous}?true:null;`)))
    throw await fault('page_assembly_event_editor_unverified','ace_ready')
  const written=await scoped<boolean>(page,e,a,origin,ace+`
    if(editor.getValue()!==${previous})return false;
    editor.setValue(${JSON.stringify(event.source)},-1);return true;`)
  if(!written||!await waiting(()=>scoped<boolean>(page,e,a,origin,ace+`
    return editor.getValue()===${JSON.stringify(event.source)}?true:null;`)))
    throw await fault('page_assembly_event_readback_unverified','ace_readback')
  await recheck()
  const point=await waiting(()=>scoped<Point>(page,e,a,origin,ace+`
    if(editor.getValue()!==${JSON.stringify(event.source)})return null;
    return hit(confirm)??null;`))
  if(!point)throw await fault('page_assembly_event_confirm_unverified','confirm_hit')
  await nativePress(page,e,origin,point)
  const verified=await waiting(()=>scoped<boolean>(page,e,a,origin,lookup+`
    return link?.KSCGUID===${JSON.stringify(opened.guid)}&&state==='verified'||null;`))
  if(!verified)throw await fault('page_assembly_event_confirm_readback_unverified','confirm_readback')
  // [伪代码-2] 已确认的事件只观察遮罩退场，超时返回可辨认的重开原因。
  if(!await waiting(clearSurface,2200))throw await fault('page_assembly_event_surface_obstructed','confirm_exit')
}
export const sitePoint=(page:Page,e:Editor,a:AssemblyAuthority,origin:string,action:'save'|'preview')=>
  scoped<Point>(page,e,a,origin,`if(dialogs().length||visibleModalLayers().length||modalLayers().length)return null; return hit(${action==='save'?'saveBtn()':'previewBtn()'})??null;`)
