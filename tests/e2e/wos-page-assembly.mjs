import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { exerciseFrontendWorkflow, hostCallback, launchFrontendFixture } from './fixtures/frontend-workflow.mjs'
import { coldStationMaterials, exerciseColdStructure } from './fixtures/cold-structure.mjs'
import { publishedWorkOrderMaterials } from '../fixtures/wos-native-pages/generate-published-workorders.mjs'

const assemblyFlow=process.argv.find(arg=>['--assembly-steps','--assembly-combined','--assembly-continuous'].includes(arg))
const testMixed=process.argv.includes('--frontend-workflow-mixed')
const testDelayedSave=process.argv.includes('--frontend-save-recovery')
const testRenderCountWitness=process.argv.includes('--frontend-render-count-witness')
const testFileWitness=testRenderCountWitness||process.argv.includes('--frontend-file-witness')
const testStructureRevision=process.argv.includes('--frontend-structure-revision')
const testVariableRevision=process.argv.includes('--frontend-variable-revision')
const testBehaviorRevision=process.argv.includes('--frontend-revise-and-save')
const materialsMode=testBehaviorRevision?'inspection':process.argv.includes('--frontend-workflow-materials')?
 process.argv[process.argv.indexOf('--frontend-workflow-materials')+1]:null
if(materialsMode&&!['dispatch','inspection','published-workorders'].includes(materialsMode))
 throw Error('Use dispatch, inspection, or published-workorders fixture materials')
const materialKinds=['layout','static','variables','behavior','bindings']
const materialBytes=materialsMode&&materialsMode!=='published-workorders'?Object.fromEntries(await Promise.all(materialKinds.map(async kind=>
 [kind,await readFile(new URL('../fixtures/wos-native-pages/'+materialsMode+'/'+kind+'.json',import.meta.url))]))):null
const selectedMaterials=testStructureRevision?await coldStationMaterials():materialsMode==='published-workorders'
 ? publishedWorkOrderMaterials({name:'维修工单夹具',namespace:'published-workorders-e2e'})
 : materialBytes?Object.fromEntries(materialKinds.map(kind=>[kind,JSON.parse(materialBytes[kind])])):null
const testWorkflow=Boolean(assemblyFlow)||testMixed||testDelayedSave||testFileWitness||Boolean(materialsMode)||process.argv.includes('--frontend-workflow')
const exe=resolve(process.env.NAGI_TEST_EXECUTABLE||'dist/wos-page-assembly-candidate/mac-arm64/Nagi.app/Contents/MacOS/Nagi')
const output=resolve(process.env.NAGI_TEST_EVIDENCE||(testStructureRevision?'test-results/wos-cold-filter-structure':testBehaviorRevision?'test-results/wos-frontend-revise-and-save':
 materialsMode?'test-results/wos-frontend-workflow-'+materialsMode:
 testMixed?'test-results/wos-frontend-workflow-mixed':testDelayedSave?'test-results/wos-frontend-save-recovery':
 testWorkflow?'test-results/wos-frontend-workflow':testVariableRevision?'test-results/wos-frontend-variable-revision':'test-results/wos-page-assembly'))
const testResume=process.env.NAGI_TEST_APPLY_RECOVERY==='1'
const testOwner=process.env.NAGI_TEST_TABLE_OWNER_OBSERVE==='1'
const testEvents=process.env.NAGI_TEST_EVENT_PREFIX_OBSERVE==='1'
const dir=await mkdtemp(join(tmpdir(),'nagi-assembly-fixture-')), root=join(dir,'host')
const task='wos4-artifacts/tasks/fixture', assets='assets/materials', files=join(root,task,assets)
const name=selectedMaterials?.static.pageProperty.name??'待办夹具', pid='1441151880758560183', mid='288230376151732193'
const pg=materialsMode==='inspection'?'c45016e4-3031-4abe-93ea-893efb387b41':'e4a17416-4b46-41ce-baf1-887c40dcec6c'
const mg='3ba052a6-d16d-4723-bd8d-66bd89dd0b90', parentGuid='d56d476a-dbe5-44fb-aa3c-ee9877aa24e1'
const identity={runModelName:name,guidVersion:{id:pid,guid:pg,version:0},modeldbrepository:{id:mid,guid:mg},type:1005,FUType:'21'}
const authority={page_name:name,platform_id:pid,page_guid:pg,page_model_id:mid,page_model_guid:mg,parent_guid:parentGuid}
const target='page-sprite:fixture/model/'+name
const hash=text=>createHash('sha256').update(text).digest('hex')
const blank={objects:[{UIName:'原空白层',prototypeName:'layer',KSCGUID:'11111111_1111_1111_1111_111111111111',object:null}],
 currentLayer:'11111111_1111_1111_1111_111111111111',variable:[],dataLink:[],linkMng:{linkList:[]},
 pageProperty:{name,pageSize:{width:1920,height:1080},windowStyle:'ratating',pageAdaptiveFlag:'close'}}
if(testStructureRevision) blank.currentLayer=blank.objects[0].KSCGUID=selectedMaterials.static.currentLayer
const kid=number=>'k'+number.toString(16).padStart(32,'0')
const element=(type,name,n,ex={})=>({prototypeName:type,UIName:name,KSCGUID:kid(n),...ex})
const blankGuid='k'+'d'.repeat(31), reopenedBlankGuid='k'+'e'.repeat(31)
blank.objects[0].object={prototypeName:'RContainer',UIName:'RContainer1',isRoot:true,KSCGUID:blankGuid,
 rowsManager:[0,1].map((index)=>element('RRow','blankRow'+index,70+index,{parentGUID:blankGuid}))}
const labels={
 open:'$Variable.todoTick = 0;',
 click:'$Variable.todoTick += 1;',
 render:'todo_table.SetData($Variable.todoTick % 2 ? ["未完成"] : ["已完成", "未完成"]);',
 table:'this.table({"columns":[{"label":"任务","prop":"name"},{"label":"状态","prop":"state"}]});'
}
const source = (file,component,event,key) => ({file,component,event,source:labels[key],sourceSha256:hash(labels[key])})
const behavior={events:[source('TodoOpen',null,'创建时','open'),source('TodoFilter','todo_button','OnClick','click'),
 source('TodoRender',null,'todoTick','render')],componentConfigs:{todo_table:source('TableConfig','todo_table','TableConfig','table')}}
const variables={variables:[{name:'todoTick',guid:kid(21),type:1,default:-1},{name:'rows',guid:kid(22),type:2,default:'[]'}]}
variables.native=variables.variables.map(item=>({KSCGUID:item.guid,varName:item.name,varType:item.type,varDefaultValue:item.default,varValue:item.default}))
const bindings={connections:behavior.events.map(({file,component,event,sourceSha256})=>({file,component,event,sourceSha256})),
 render:{component:'todo_table',method:'SetData',input:'rows',adapter:'TodoRender'},nativeInputOutput:{}}
if(testMixed)bindings.render=[
 {component:'todo_table',method:'SetData',input:'todoTick',adapter:'TodoRender'},
 {component:'chart_status',method:'SetOption',input:'todoTick',adapter:'TodoRender'},
 {component:'chart_open',method:'SetOption',input:'todoTick',adapter:'TodoRender'}
]
const content=structuredClone(blank)
const layer=content.objects[0]
layer.object=element('RContainer','todo_root',3,{isRoot:true,parentGUID:layer.KSCGUID,
 rowsManager:[element('RRow','row',4,{parentGUID:kid(3),heightStrategy:'fixedsize',height:180,
  colsManager:['ElementText','ElementButton','ElementTable'].map((kind,i)=>element('RCol','column'+i,5+i,{
    parentGUID:kid(4),widthStrategy:'autosize',object:[element(kind,['todo_title','todo_button','todo_table'][i],8+i,{
      parentGUID:kid(5+i),value:kind==='ElementText'?name:'',text:kind==='ElementButton'?'只看未完成':'',
      ...(kind==='ElementButton'?{langKeys:['只看未完成']}:{}),
      linkList:kind==='ElementButton'?[{name:'OnClick',linkId:200001,KSCGUID:kid(13),script:'',enable:false}]:[],
      detailConfig:'',columns:[]
    })]}))
 })]})
const layout=structuredClone(content)
if(testMixed){
 const root=content.objects[0].object
 const row=element('RRow','ChartRow',24,{parentGUID:kid(3),heightStrategy:'fixedsize',height:360,colsManager:
   ['chart_status','chart_open'].map((name,i)=>element('RCol','chartCol'+i,25+i,{
     parentGUID:kid(24),widthStrategy:'autosize',object:[element('ElementChart',name,27+i,
       {parentGUID:kid(25+i),detailConfig:'option='+JSON.stringify({series:[{type:i?'line':'bar',data:[1,2]}]})})]
   }))})
 root.rowsManager.push(row)
 layout.objects[0].object.rowsManager.push(structuredClone(row))
}
for(const row of layout.objects[0].object.rowsManager)for(const col of row.colsManager)col.object=[]
let persisted,saves=0,background,recreatedBlank=false,driftedBlank=false
const blankData=()=>{
 const data=structuredClone(blank)
 if(recreatedBlank){
  const root=data.objects[0].object
  root.KSCGUID=reopenedBlankGuid
  for(const row of root.rowsManager)row.parentGUID=reopenedBlankGuid
  if(driftedBlank)root.rowsManager[0].offset=5
 }
 return data
}
const readyLine=()=>execFileSync('/usr/bin/lsappinfo',['front'],{encoding:'utf8'}).trim()
function editorData(){
 if(!persisted)return blankData()
 const data=structuredClone(persisted)
 if(materialsMode){
  const layer=data.objects[0], root=layer.object
  data.currentLayer=blank.currentLayer
  layer.KSCGUID=root.parentGUID='aaaaaaaa_aaaa_4aaa_aaaa_aaaaaaaaaaaa'
  root.KSCGUID=kid(474)
  for(const row of root.rowsManager)row.parentGUID=root.KSCGUID
  if(materialsMode==='published-workorders'){
   for(const row of root.rowsManager)for(const col of row.colsManager)
    for(const component of col.object)if(component.prototypeName==='ElementTable')component.value={rows:[],columns:[]}
  }
 }
 return data
}
const css='<style>body{margin:0} iframe{display:block;border:0;width:1920px;height:1080px} button{padding:9px} #page_edit_view_area{width:1100px;height:600px} .el-dialog__wrapper{position:absolute;left:200px;top:110px;width:800px;height:450px;background:#fff;z-index:2} .ace_editor{min-height:30px}</style>'
const html=inside=>'<!doctype html><meta charset=utf-8>'+css+inside
const rootBrowser=()=>html("<script>sessionStorage.setItem('username','fixture-user')</script><iframe src='/editor'></iframe>"+
 (testWorkflow?`<aside style="position:fixed;top:0;right:0;background:white">
   <button id="fixture-close" class="el-icon-close">关闭</button><button id="fixture-open">重开</button>
   <button id="fixture-open-discard">显示未保存提示</button>
   <div class="el-message-box" hidden><button id="fixture-cancel-discard">取消</button><button id="fixture-discard">否</button></div>
   <div id="fixture-discard-proof">preserved</div>
 </aside>
 <script>
 const find=id=>document.getElementById(id), box=document.querySelector('.el-message-box');
 find('fixture-close').onclick=()=>document.querySelector('iframe').remove();
 find('fixture-open').onclick=()=>{
   const frame=document.createElement('iframe');
   frame.src='/editor';document.body.prepend(frame);
 };
 find('fixture-open-discard').onclick=()=>{box.hidden=false};
 find('fixture-cancel-discard').onclick=()=>{box.hidden=true};
 find('fixture-discard').onclick=()=>{find('fixture-discard-proof').textContent='discarded'};
 </script>`:''))
const editor=()=>html(`<button id="save"><i class="custom-icon-save"></i>保存</button><button id="preview">预览</button>
 <button id="reload">重开测试页</button><div id="propery_item" class="dataConfig"><button class="propery_config">数据配置</button></div>
 ${testFileWitness?'<button id="fixture-layout-sparse">原生布局注册</button><button id="fixture-settle-save">同步已保存内容</button>':''}
 ${testWorkflow||testStructureRevision?`<button id="fixture-edit">改动未保存</button><button id="fixture-restore">恢复原内容</button>
 <aside hidden>${[['text','文本','Text'],['button','按钮','Button'],['table','表格','Table'],['chart/折线图','折线图','Chart'],
   ['text','文本','Text'],...(materialsMode||testStructureRevision?[['tree','树','Tree'],['input','输入框','Input'],['select','选择器','Select'],
     ['datepicker','日期时间选择器','DateTimePicker']]:[])]
   .map(([id,label,type])=>`<div id="${id}" data-type="Element${type}" class="toolkit_group_item">${label}</div>`).join('')}</aside>`:''}
 <main id="page_edit_view_area"></main><script>
 const el=document.querySelector('#page_edit_view_area'), state={view:{pageData:${JSON.stringify(editorData())}},obj:{achievements:${JSON.stringify(identity)}}};
 const current=()=>state.view.pageData;
 const base={editor:null,source:'',kind:'',getScript(){return this.source;}};
 const events=()=>current().linkMng.linkList;
 if(!${testResume}&&!events().some(link=>link.linkId===0))events().push({linkId:0,KSCGUID:${JSON.stringify(kid(50))},linkName:'',script:'',enable:false});
 const compMap=new Map(), children={};
 const scan=(o,out=[])=>{if(o&&typeof o==='object'){if(o.prototypeName)out.push(o);Object.values(o).forEach(x=>scan(x,out))}return out};
 const makeLinks=links=>[{children:links.map(link=>({...link,name:link.name||link.linkName||'创建时'}))}];
 const panel={
  variableMng:{getAll:()=>current().variable,jsonToObject:data=>{current().variable=data},objectToJson:()=>current().variable,
    getVarByName(name){const item=current().variable.find(value=>value.varName===name);
      return item&&{objectToJson:()=>({...item}),getValue:()=>item.varValue,
        setValue:value=>{item.varValue=value},setVarDefaultValue:value=>{item.varDefaultValue=value}};}},
  linkMng:{getLinks:()=>{
    if(events().some(item=>item.linkId===0&&!item.script))return {unavailable:true};
    return new Map(events().map(item=>[item.linkId,item]));
   },objectToJson:()=>current().linkMng,getLinkById:id=>events().find(l=>l.linkId===id),
    addLinkById:id=>{const link={linkId:id,enable:false,script:'',KSCGUID:'k'+id.toString(16).padStart(32,'0')};events().push(link);return link;}},
  linkToPropertyJson:()=>makeLinks(events()),setPageSize_width(){},setPageSize_height(){},
  updateDevRenderComs(){
    el.replaceChildren();
    for(const item of scan(current().objects)){
      const leaf=['ElementInput','ElementDateTimePicker','ElementTree','ElementSelect'].includes(item.prototypeName);
      if(leaf&&(item.objectType!==2||item.elementuiType!==item.prototypeName))continue;
      const mount=()=>{
        const node=document.createElement('div');node.textContent=item.UIName;el.append(node);
        const view={propData:item,$el:node,linkToPropertyJson:()=>makeLinks(item.linkList),setWidth(){},setHeight(){}};
        compMap.set(item.UIName,view);children[item.UIName]=view;
      };
      if(leaf&&${Boolean(materialsMode)})setTimeout(mount,230);else mount();
    }
  }
 };
 compMap.set('PageView',panel);children.PageView=panel;
 let selected=null,modal=null,scriptBase=null,saveNormalization=null;
 function dialog(){
  const wrapper=document.createElement('div');wrapper.className='el-dialog__wrapper';
  wrapper.innerHTML='<div class="el-dialog" role="dialog"></div>';document.body.append(wrapper);
  modal=wrapper;return wrapper.firstChild;
 }
 function closed(){modal.remove();modal=null}
 function mountAce(surface){
  const table=selected?.propData?.prototypeName==='ElementTable';
  const body=document.createElement('div');surface.append(body);
  const area=document.createElement('div');area.className='ace_editor';
  const getter=()=>base.source,setter=value=>{base.source=value};
  base.source=table&&!${testOwner}?'this.table({"columns":[]});':'';
  if(table&&${testResume}){
    const frame=document.createElement('iframe');frame.style.cssText='width:350px;height:80px';body.append(frame);
    const embedded=frame.contentDocument.createElement('div');embedded.className='monaco-editor';
    frame.contentDocument.body.append(embedded);
    base.editor={getDomNode:()=>embedded,getModel:()=>({}),getValue:getter,setValue:setter};
  }else{
    body.append(area);
    const container=table&&${testOwner}?document.createElement('div'):table?body:area;
    if(table&&${testOwner})body.append(container);
    base.editor={container,getValue:getter,setValue:setter};
  }
  base.$el=body;
  if(!table)area.env={editor:base.editor};
  const decoy={container:area,getValue:()=>'',setValue:()=>{}};
  window.ace={edit:node=>node===area?(table?decoy:base.editor):null};
  if(${testOwner}&&table){
    const stage=new XMLHttpRequest();stage.open('POST','/fixture-table-open',false);stage.send();
  }
 }
 const editor={
  $refs:{PageView:panel,pagePropertyView:{openScriptEditor({linkObj}){
    const surface=dialog();mountAce(surface);
    const source=selected===panel?events():selected.propData.linkList;
    const link=source.find(entry=>entry.KSCGUID===linkObj.KSCGUID);
    base.source=typeof link.script==='string'?link.script:'';
    surface.__vue__={$parent:{$parent:{$options:{_componentTag:'ScriptEditor'},currentLinkObj:linkObj}}};
    const button=document.createElement('button');button.id='SCRIPTEDITOR_COMFIRM';button.innerText='确认';
    button.onclick=()=>{
      link.script=base.source;link.enable=Boolean(linkObj.enable);closed();
      if(${testBehaviorRevision||Boolean(assemblyFlow)}){
        const observed=new XMLHttpRequest();observed.open('POST','/fixture-event-confirmed',false);
        observed.send(JSON.stringify({guid:link.KSCGUID,source:link.script}));
      }
      if(${testResume}&&(link.linkId===0||link.linkName==='创建时')){
        const stage=new XMLHttpRequest();stage.open('POST','/fixture-first-event',false);stage.send();
      }
    };surface.append(button);
  }}},
  _uid:1,$store:{state,dispatch:async(key,data)=>{state.view.pageData=data}},storeName:{dataStore:'obj',viewStore:'view'},
  comMap:{compMap,$Children:children},$nextTick:async()=>{},setVariable(){current().variable=structuredClone(current().variable)},
  handleSelectItem(item){selected=item}
 };
 el.__vue__=editor;panel.updateDevRenderComs();
 const control=(name,onClick)=>{const button=document.createElement('button');button.textContent=name;button.onclick=onClick;return button};
 document.querySelector('#propery_item button').onclick=()=>{
  const surface=dialog();
  const owner={$options:{_componentTag:'',name:'ITableDataConfig',methods:{handleApply(){this.stageDraft()},handleConfirm(){this.finishDraft()}}},$refs:{IScriptBase:base}};
  base.$parent=owner;
  const code=control('脚本',()=>mountAce(surface));code.innerHTML='<i class="animation-icon-script">脚本</i>';
  const anotherApply=control('应用',()=>{throw Error('outer apply must not run')});anotherApply.className='el-button';
  const apply=control('应用',()=>{
    const config=JSON.parse(base.source.slice(11,-2));
    base.source='this.table('+JSON.stringify(config)+' )';
    selected.propData={...selected.propData,detailConfig:base.source};delete selected.propData.columns;
    const header=document.createElement('table'), row=header.createTHead().insertRow();
    for(const {label} of config.columns){const cell=document.createElement('th');cell.textContent=label;row.append(cell)}
    selected.$el.append(header);
  });apply.className='el-tooltip';
  const confirm=control('确认',()=>{
    const store=scan(current().objects).find(item=>item.KSCGUID===selected.propData.KSCGUID);
    store.detailConfig=base.source;delete store.columns;closed();
    if(${testEvents}){const lock=new XMLHttpRequest();lock.open('POST','/fixture-before-events',false);lock.send();}
  });confirm.__vue__=owner;
  surface.append(code,anotherApply,apply,confirm);
 };
 document.querySelector('#save').onclick=async()=>{
  if(${testWorkflow}){
   panel.renderComs=scan(current().objects).flatMap(node=>Object.keys(node));
   if(!${testFileWitness})current().renderComponents=panel.renderComs.filter(key=>key==='KSCGUID').length;
  }
  const saved=JSON.parse(JSON.stringify(current()));
  const table=scan(saved.objects).find(item=>item.prototypeName==='ElementTable');
  if(table){table.detailConfig=compMap.get(table.UIName).propData.detailConfig;delete table.columns;}
  if(${testFileWitness}){
   // 模拟保存回执先收到旧计数，编辑器随后按原生控件注册重算其派生值。
   const rendered=panel.renderComs.filter(key=>key==='KSCGUID').length;
   saved.renderComponents=${testRenderCountWitness}?0:rendered;
   saved.nativeSerializationMarker={fromSave:true};
   const normalized=scan(saved.objects).find(node=>node.prototypeName==='ElementButton');
   if(normalized)normalized.nativeSerializationMarker=true;
   saveNormalization=()=>{
    if(normalized)compMap.get(normalized.UIName).propData.nativeSerializationMarker=true;
    Object.assign(current(),saved);
    if(${testRenderCountWitness})current().renderComponents=rendered;
   };
  }
  return fetch('/api/v1/Update',{method:'POST',body:JSON.stringify({
  header:{dataType:1103},data:{input:{keyValueList:[{key:'modelType',value:{int32Value:1005}},
   {key:'modelId',value:{uint64Value:${JSON.stringify(pid)}}},{key:'version',value:{int32Value:0}},
   {key:'fileids',value:{uint64ArrayValue:{uint64Array:['1059']}}},
   {key:'datafields',value:{stringArrayValue:{stringArray:['$data']}}},
   {key:'datavalues',value:{valueArray2DValue:{arrays:[{values:[{binaryValue:
    btoa(Array.from(new TextEncoder().encode(JSON.stringify(saved)),b=>String.fromCharCode(b)).join(''))}]}]}}}]}}
 })});};
 document.querySelector('#reload').onclick=()=>location.reload();
 if(${testFileWitness}){
  document.querySelector('#fixture-layout-sparse').onclick=()=>{
   for(const item of scan(current().objects)){
    if(!['RContainer','RRow','RCol'].includes(item.prototypeName))continue;
    compMap.get(item.UIName)?.$el?.remove();compMap.delete(item.UIName);delete children[item.UIName];
   }
  };
  document.querySelector('#fixture-settle-save').onclick=()=>saveNormalization?.();
 }
 if(${testWorkflow||testStructureRevision}){
   for(const item of document.querySelectorAll('.toolkit_group_item')){
     item.__vue__={$props:{toolkit:{prototypeName:item.dataset.type,elementuiType:item.dataset.type,objectType:2,UIName:item.textContent}}};
   }
   document.querySelector('#fixture-edit').onclick=()=>{current().pageProperty.fixtureNote='independent unsaved edit'};
   document.querySelector('#fixture-restore').onclick=()=>{delete current().pageProperty.fixtureNote};
 }
 document.querySelector('#preview').onclick=()=>window.open('/preview#/#'+encodeURIComponent(JSON.stringify(${JSON.stringify({
  guidVersion:{id:pid,guid:pg,version:0},runModelName:name
 })})),'_blank');
 </script>`)
const preview=()=>selectedMaterials?html(`<main id="pageView"><h1>${name}</h1><div id="rows">原生素材预览归属</div></main>
 <script>document.getElementById('pageView').__vue__={data:${JSON.stringify(persisted||blank)}};</script>`):
 html(`<main id="pageView"><h1>${name}</h1><button class="todo_button">只看未完成</button><div id="rows"></div></main><script>
 const saved=${JSON.stringify(persisted||blank)};
 const root=document.querySelector('#pageView');root.__vue__={data:saved};
 const $Variable={todoTick:-1};const table={SetData(rows){document.querySelector('#rows').replaceChildren(...rows.map(text=>{const e=document.createElement('div');e.innerText=text;return e;}));}};
 const apply=(source)=>new Function('$Variable','todo_table',source)($Variable,table);
 const dataLink=saved.linkMng.linkList.find(e=>e.linkName==='todoTick');
 const open=saved.linkMng.linkList.find(e=>e.linkId===0||e.linkName==='创建时');
 const walk=(node)=>{if(!node||typeof node!=='object')return null;if(node.UIName==='todo_button')return node;return Object.values(node).map(walk).find(Boolean);};
 const click=walk(saved.objects).linkList.find(link=>link.name==='OnClick');
 root.querySelector('button').onclick=()=>{apply(click.script);apply(dataLink.script);};
 apply(open.script);apply(dataLink.script);
 </script>`)
const eventWrites=[]
const server=createServer(async(req,res)=>{
 if(req.url==='/fixture-event-confirmed'&&(testBehaviorRevision||assemblyFlow)){
  let body='';for await(const chunk of req)body+=chunk
  const event=JSON.parse(body)
  eventWrites.push({guid:event.guid,sourceSha256:hash(event.source)})
  res.end('ok');return
 }
 if(req.url==='/fixture-before-events'){
  await writeFile(join(root,'before-events'), 'verified');res.end('ok');return
 }
 if(req.url==='/fixture-table-open'){
  await writeFile(join(root,'table-open'), 'verified');res.end('ok');return
 }
 if(req.url==='/fixture-first-event'){
  await writeFile(join(root,'first-event'), 'verified');res.end('ok');return
 }
 if(req.url==='/api/v1/Update'){
  let body='';for await(const chunk of req)body+=chunk
  const decoded=JSON.parse(body)
  const wire=decoded.data.input.keyValueList.find(item=>item.key==='datavalues').value.valueArray2DValue.arrays[0].values[0].binaryValue
  persisted=JSON.parse(Buffer.from(wire,'base64').toString('utf8'))
  saves++
  if(testDelayedSave) await delay(10500)
  res.writeHead(200,{'content-type':'application/json'})
  res.end(JSON.stringify({data:{output:{keyValueList:[{key:'ret',value:{int32Value:0}},
   {key:'errorcodes',value:{int32ArrayValue:{int32Array:[0]}}}]}}}))
  return
 }
 res.writeHead(200,{'content-type':'text/html;charset=utf-8'})
 res.end(req.url==='/editor'?editor():req.url==='/preview'?preview():rootBrowser())
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const origin='http://127.0.0.1:'+server.address().port
const cdir=join(root,'wos4-artifacts/config'), scripts=join(root,'wos4-artifacts/scripts')
await Promise.all([mkdir(files,{recursive:true}),mkdir(cdir,{recursive:true}),mkdir(scripts,{recursive:true}),mkdir(output,{recursive:true})])
const manifest={directory:assets}
for(const [file,data] of Object.entries(selectedMaterials??{layout,static:content,variables,behavior,bindings})){
 const content=materialBytes?.[file]??JSON.stringify(data)
 manifest[file+'_sha256']=hash(content)
 await writeFile(join(files,file+'.json'),content)
}
await writeFile(join(dir,'wos-login.json'),JSON.stringify({wos_root:root,username_selector:'#username',password_selector:'#password',
 submit_selector:'#submit',terminal:{hash:'#/main',selector:'#fixture',text:'WellinFusion'}}),{mode:0o600})
await writeFile(join(cdir,'developer.local.ini'),'[developer]\ndisplay_name=fixture-dev\n',{mode:0o600})
await writeFile(join(cdir,'wos4.local.ini'),`[wos4]\nurl=${origin}\n[wos4.session.slot1]\naccount=seat\n[wos4.account.seat]\nusername=fixture-user\npassword=fixture-secret\n`,{mode:0o600})
const tokens={apply:'1'.repeat(32),save:'2'.repeat(32),preview:'3'.repeat(32),'revise-text':'4'.repeat(32),'revise-structure':'b'.repeat(32),'revise-variable':'7'.repeat(32),'revise-behavior':'8'.repeat(32)}
await writeFile(join(scripts,'wos4'),`#!/usr/bin/env python3
from pathlib import Path
import json,os,sys
root=Path(sys.argv[2])
if ${testWorkflow?'True':'False'} and sys.argv[3]=='page-assembly':
 os.execv(${JSON.stringify(process.execPath)},[${JSON.stringify(process.execPath)},${JSON.stringify(hostCallback)},str(root),*sys.argv[4:]])
if sys.argv[-2:]==['lock','Status']: print((root/'locks.json').read_text());sys.exit()
flags=sys.argv[5:]
dispatch=flags[-1:]==['--page-assembly-dispatch']
if dispatch:flags=flags[:-1]
args=dict(zip(flags[::2],flags[1::2]))
if (args.get('--wos-scope'),args.get('--page-assembly-target'))!=('page-assembly',${JSON.stringify(target)}):sys.exit(1)
if ${testWorkflow?'True':'False'} and (root/'workflow.json').exists():
 claim=json.loads((root/'workflow.json').read_text())['claim']
 for key,value in claim.items():
  flag='--'+('page_assembly_target' if key=='assembly_target' else key).replace('_','-')
  if args.get(flag)!=str(value):sys.exit(1)
action=args['--page-assembly-action']
intent=args['--wos-intent']
tokens=json.loads(${JSON.stringify(JSON.stringify(tokens))})
if action=='apply' and ((root/'first-event').exists() or (root/'table-open').exists() or (root/'before-events').exists()):sys.exit(1)
revision=root/'revision.json'
variable=root/'variable-revision.json'
behavior=root/'behavior-revision.json'
structure=root/'structure-revision.json'
second=revision.exists() or variable.exists() or behavior.exists() or structure.exists()
third=(variable.exists() and 'installed_before' in json.loads(variable.read_text())) or (${testStructureRevision?'True':'False'} and behavior.exists())
phase_file=root/'workflow-phase.json'
phase=json.loads(phase_file.read_text()) if phase_file.exists() else {}
part=phase.get('part')
if part=='events':tokens.update(apply='7'*32,save='8'*32)
if action=='save' and second:tokens['save']='5'*32
if action=='preview' and second:tokens['preview']='6'*32
if third:
 tokens.update(save='9'*32, **{'revise-variable':'a'*32})
if action in tokens and args.get('--page-assembly-ticket')!=tokens[action]:sys.exit(1)
used=root/(action+('-v3' if third else '-v2' if second else '-events' if part=='events' else '')+'.used')
if action=='save' and intent=='Inspect' and not used.exists():sys.exit(1)
if dispatch:
 if intent!='Operate' or action not in tokens:sys.exit(1)
 used.touch(exist_ok=False)
permit=json.loads(${JSON.stringify(JSON.stringify(authority))})
if part and action!='snapshot-blank':
 permit['assembly_part']=part
 if part=='events':permit['static_checkpoint']=phase['checkpoint']
if action in ('observe-apply','resume-apply'):
 if dispatch or (root/('apply-events.used' if part=='events' else 'apply.used')).exists() is False or args.get('--page-assembly-ticket')!=tokens['apply']:sys.exit(1)
 permit['apply_recovery']=json.loads((root/(action+'.json')).read_text())
if action!='snapshot-blank':permit['assets']=json.loads((root/'assets.json').read_text())
if ${materialsMode?'True':'False'} and (action in ('cold-read','inspect-saved','preview','revision-baseline','revise-behavior') or behavior.exists() or part=='events'):
 permit['native_blank_layer']=${JSON.stringify(blank.currentLayer)}
if action=='inspect-saved':
 proof=json.loads((root/'workflow-phase.json').read_text())
 permit['saved_inspection']=dict(frame_id=proof['reopened'],previous_frame_id=proof['saved']['frame_id'],
   saved_sha256=proof['saved']['content_sha256'])
if revision.exists():permit['text_revision']=json.loads(revision.read_text())
if variable.exists():permit['variable_revision']=json.loads(variable.read_text())
if structure.exists():permit['structure_revision']=json.loads(structure.read_text())
if behavior.exists():permit['behavior_revision']=json.loads(behavior.read_text())
recovery=root/'recovered.json'
if action=='cold-read' and recovery.exists():permit.update(json.loads(recovery.read_text()))
reset=root/'reset.json'
if action=='apply' and reset.exists():permit['reset_apply']=json.loads(reset.read_text())
print(json.dumps(dict(status='pass',operator='codex',scope='page-assembly',session='slot1',intent=intent,
 page_assembly_target=args['--page-assembly-target'],page_assembly_action=action,page_assembly=permit)))
`,{mode:0o700})
const isolated=testWorkflow||testVariableRevision||testStructureRevision?await launchFrontendFixture(dir,origin):null
const app=isolated?.child??spawn(exe,['--background'],{stdio:'ignore',env:{...process.env,NAGI_DATA_DIR:dir,NAGI_MCP_PORT:'0',NAGI_WOS_LOGIN_CONFIG:join(dir,'wos-login.json')}})
const checks=[]
let mcp, failed=true
async function wait(sample,test){
 for(let i=0;i<120;i++){
  const state=await sample()
  if(test(state))return state
  await delay(75)
 }
 throw Error('fixture target did not settle')
}
async function call(name,args,code){
 const r=await mcp.callTool({name,arguments:args})
 const result=JSON.parse(r.content[0].text)
 if(code)assert.equal(result.code,code,JSON.stringify(result))
 else assert.ok(!r.isError,JSON.stringify(result))
 return {result,r}
}
try{
 background=readyLine()
 const ready=await wait(()=>readFile(join(dir,'nagi-ready.json'),'utf8').then(JSON.parse).catch(()=>null),Boolean)
 const token=await readFile(join(dir,'mcp.token'),'utf8')
 mcp=new Client({name:'Scoped assembly fixture',version:'1'})
 await mcp.connect(new StreamableHTTPClientTransport(new URL(ready.url),{requestInit:{headers:{Authorization:'Bearer '+token}}}))
 const {result:seat}=await call('start_slot',{platform:'wos',ephemeral:true,profile_id:'Scoped page assembly',url:origin})
 const entry=await wait(async()=> (await call('list_slots',{})).result.slots.find(s=>s.slot_id===seat.slot_id)?.pages[0],value=>value?.ready)
 const page={slot_id:seat.slot_id,page_id:entry.page_id}
 await wait(async()=> (await call('list_frames',page)).result.frames,frames=>frames.some(f=>f.url.endsWith('/editor')))
 const context={kind:'main',state:'active',owner:'fixture-owner',context_id:'fixture-context',lease_id:'fixture-lease',generation:1}
 const lease={task_path:task,session:'slot1',owner:context.owner,context_id:context.context_id,lease_id:context.lease_id,generation:1}
 await writeFile(join(root,'locks.json'),JSON.stringify({status:'ok',adapter:'macos-v1',pendingTransaction:false,sessions:{slot1:{account:'seat',execution_context:context}},
  account_locks:{seat:{state:'locked',session:'slot1',owner:'fixture-dev',task}}}))
 if(testStructureRevision){
  const invoke=(action,saveTicket)=>call('wos_page_assemble',{...page,...lease,assembly_target:target,action,
    ...(action==='resume-apply'?{ticket:tokens.apply}:tokens[action]?{ticket:saveTicket??tokens[action]}:{})}).then(x=>x.result)
  const evidence=await exerciseColdStructure({materials:selectedMaterials,manifest,root,task,page,call,invoke,
    saves:()=>saves,readPersisted:()=>persisted,wait,checks})
  await writeFile(join(output,'cold-structure.json'),JSON.stringify(evidence,null,2))
  await call('stop_slot',{slot_id:seat.slot_id})
 }else if(testWorkflow){
  await writeFile(join(root,'assets.json'),JSON.stringify(manifest))
  await exerciseFrontendWorkflow({mcp,call,directory:dir,root,page,lease,target,authority,manifest,tokens,saves:()=>saves,checks,
   readPersisted:()=>persisted,readEffectiveEditor:editorData,eventWrites,testMixed,selectedMaterials,
   testDelayedSave,testFileWitness,testBehaviorRevision,assemblyFlow})
  await call('stop_slot',{slot_id:seat.slot_id})
 }else{
 const invoke=(action,code,extra={})=>call('wos_page_assemble',{...page,...lease,assembly_target:target,action,
   ...(action==='observe-save'?{ticket:tokens.save}:['observe-apply','resume-apply'].includes(action)?{ticket:tokens.apply}
      :tokens[action]?{ticket:tokens[action]}:{}),...extra},code).then(x=>x.result)
 await invoke('snapshot-blank','page_assembly_authorization_required',{assembly_target:target+'他'})
 const initial=await invoke('snapshot-blank')
 assert.equal(initial.status,'snapshot-blank')
 assert.deepEqual(initial.snapshot.identity,identity)
 manifest.baseline_sha256=initial.baseline_sha256
 await writeFile(join(root,'assets.json'),JSON.stringify({...manifest,layout_sha256:'0'.repeat(64)}))
 await invoke('apply','page_assembly_assets_unverified')
 await writeFile(join(root,'assets.json'),JSON.stringify(manifest))
 const firstBlankFrame=(await call('list_frames',page)).result.frames.find(f=>f.url.endsWith('/editor')).id
 const reset=async(previous)=>{
  const frame=(await call('list_frames',page)).result.frames.find(f=>f.url.endsWith('/editor')).id
  await call('click',{...page,frame_id:frame,selector:'#reload'})
  return wait(()=>invoke('snapshot-blank').catch(()=>null),x=>x?.baseline_sha256!==previous&&x?.frame_id)
 }
 recreatedBlank=true;driftedBlank=true
 const badBlank=await reset(initial.baseline_sha256)
 await writeFile(join(root,'reset.json'),JSON.stringify({previous_frame_id:firstBlankFrame,frame_id:badBlank.frame_id,
   observed_blank_sha256:badBlank.baseline_sha256,frozen_root_guid:blankGuid}))
 await invoke('apply','page_assembly_baseline_conflict')
 driftedBlank=false
 const acceptedBlank=await reset(badBlank.baseline_sha256)
 await writeFile(join(root,'reset.json'),JSON.stringify({previous_frame_id:firstBlankFrame,frame_id:acceptedBlank.frame_id,
   observed_blank_sha256:acceptedBlank.baseline_sha256,frozen_root_guid:blankGuid}))
 if(testEvents){
  await invoke('apply','page_assembly_authorization_required')
  await writeFile(join(root,'observe-apply.json'),JSON.stringify({frame_id:acceptedBlank.frame_id}))
  const first=await invoke('observe-apply'), second=await invoke('observe-apply')
  assert.equal(first.stages.table,true)
  assert.equal(first.prefix_sha256,second.prefix_sha256)
  assert.deepEqual(first.event_facts,second.event_facts)
  const {identity_facts:identityFacts,...eventFacts}=first.event_facts[0]
  assert.equal(identityFacts.property_guid_agrees,true)
  assert.deepEqual(eventFacts,{file:'TodoOpen',event:'创建时',state:'pending',target_verified:true,manager_lookup:true,
   enumeration_available:false,default_lookup_ok:true,default_found:true,named_found:false,guid_available:true,
   enabled:false,source_present:false,source_exact:false,ambiguous:false,can_create:false,lookup_collision:false})
  assert.equal(saves,0)
  await call('stop_slot',{slot_id:seat.slot_id})
  checks.push('原生连接集合不可读时独立读取创建时默认连接，两遍指纹一致、未启用、未写入、未保存')
 }else if(testOwner){
  await invoke('apply','page_assembly_authorization_required')
  await writeFile(join(root,'observe-apply.json'),JSON.stringify({frame_id:acceptedBlank.frame_id}))
  const observed=await invoke('observe-apply')
  assert.equal(observed.resumable,false)
  const [actual]=observed.table_editor_facts
  assert.equal(actual.dialog_count,1);assert.equal(actual.ace_count,1);assert.equal(actual.native_apply_count,1)
  assert.equal(actual.same_table,true);assert.equal(actual.confirm_has_vue,true)
  assert.equal(actual.owner_found,true);assert.equal(actual.owner_default_tag,false);assert.equal(actual.owner_name_fallback,true)
  assert.equal(actual.base_found,true);assert.equal(actual.editor_owned_by_ace,false);assert.equal(actual.reads_agree,true)
  assert.equal(actual.base_ref_bound,true);assert.equal(actual.base_vue_descendant,true)
  assert.equal(actual.editor_container_in_dialog,true);assert.equal(actual.base_element_contains_editor,true)
  assert.equal(actual.editor_container_contains_ace,false)
  assert.equal(actual.editor_length,0);assert.equal(actual.base_length,0)
  assert.equal(saves,0)
  await call('stop_slot',{slot_id:seat.slot_id})
  checks.push('弹窗保持打开时观察原生拥有者、名称回退、DOM归属及两处源文本字数，无写入保存')
 }else{
 let apply
 if(testResume){
  await invoke('apply','page_assembly_authorization_required')
  const claim={frame_id:acceptedBlank.frame_id}
  await writeFile(join(root,'observe-apply.json'),JSON.stringify(claim))
  const progress=await invoke('observe-apply')
  assert.equal(progress.resumable,true,JSON.stringify(progress))
  assert.deepEqual(progress.events,['verified','pending','pending'])
  assert.equal(progress.prefix_facts.create_default_present,false)
  assert.equal(progress.prefix_facts.create_named_present,true)
  assert.deepEqual(progress.table_facts,[{registered_source_exact:false,stored_source_exact:false,
    registered_source_present:true,stored_source_present:true,rendered_headers_match:true,
    registered_derived_columns:false,stored_derived_columns:false,registered_config_match:true}])
  await writeFile(join(root,'resume-apply.json'),JSON.stringify({...claim,prefix_sha256:'0'.repeat(64)}))
  await invoke('resume-apply','page_assembly_apply_recovery_unverified')
  await writeFile(join(root,'resume-apply.json'),JSON.stringify({...claim,prefix_sha256:progress.prefix_sha256}))
  apply=await invoke('resume-apply')
  assert.equal(apply.resumed,true)
  checks.push('同帧同已领取票只读识别前缀，拒绝错误指纹，只续安装其余两个事件')
 }else apply=await invoke('apply')
 assert.equal(apply.status,'applied');assert.deepEqual(apply.stages.map(stage=>stage.phase),['layout','components','variables','bindings','behavior'])
 checks.push(testResume?'同源iframe中的Monaco由原生IScriptBase拥有和提交':'Ace被原生编辑器外层容器包裹时由原生IScriptBase拥有和提交')
 checks.push(testResume?'缺少默认创建叶时按原生管理器创建并保留原票':'默认创建叶无名称且无法枚举时按固定ID读取、安装并冷读')
 assert.deepEqual(apply.native,{components:3,variables:2,connections:3,table_columns:2})
 await invoke('apply',testResume?'page_assembly_authorization_required':'page_assembly_baseline_conflict')
 const save=await invoke('save')
 assert.equal(save.receipt_confirmed,true);assert.equal(save.receipt.model_id,pid);assert.equal(saves,1)
 const observe=await invoke('observe-save')
 assert.equal(observe.content_sha256,save.content_sha256)
 await invoke('cold-read','page_assembly_cold_editor_required')
 const editorFrame=(await call('list_frames',page)).result.frames.find(f=>f.url.endsWith('/editor'))
 await call('click',{...page,frame_id:editorFrame.id,selector:'#reload'})
 const cold=await wait(()=>invoke('cold-read').catch(()=>null),x=>x?.editor_new===true)
 assert.equal(cold.content_sha256,apply.content_sha256)
 const opened=await invoke('preview')
 assert.equal(opened.opener_page_id,page.page_id)
 const child={...page,page_id:opened.preview_page_id}
 const screenshot=await call('screenshot',child)
 const png=Buffer.from(screenshot.r.content[1].data,'base64')
 assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[1920,1080])
 await writeFile(join(output,'preview.png'),png)
 const inspect=async()=> (await call('inspect_page',{...child,selector:'#rows'})).result.document?.text
 assert.equal(await inspect(),'已完成\n未完成')
 await call('click',{...child,selector:'.todo_button'})
 assert.equal(await inspect(),'未完成')
 await call('click',{...child,selector:'.todo_button'})
 assert.equal(await inspect(),'已完成\n未完成')
 assert.equal(readyLine(),background);assert.equal(saves,1)
 checks.push('租约、冻结文件与空页快照','原生布局、组件、变量、绑定和脚本编辑对话框',
  '一次原生 Update、原票据复核、重开冷读','归属预览和后台 1920 原图','预览筛选恢复两条')
 checks.push('核验冷开根与两处父引用精确重签，其他原生字段漂移阻断领取')
 await call('stop_slot',{slot_id:seat.slot_id})
 const {result:fresh}=await call('start_slot',{platform:'wos',ephemeral:true,profile_id:'Recovered page assembly',url:origin})
 const freshEntry=await wait(async()=> (await call('list_slots',{})).result.slots.find(s=>s.slot_id===fresh.slot_id)?.pages[0],value=>value?.ready)
 const freshPage={slot_id:fresh.slot_id,page_id:freshEntry.page_id}
 await wait(async()=> (await call('list_frames',freshPage)).result.frames,frames=>frames.some(f=>f.url.endsWith('/editor')))
 const freshInspect=(code)=>call('wos_page_assemble',{...freshPage,...lease,assembly_target:target,action:'cold-read'},code)
 await freshInspect('page_assembly_transaction_missing')
 const recovery={recovered_previous_frame_id:apply.frame_id,recovered_saved_sha256:apply.content_sha256}
 await writeFile(join(root,'recovered.json'),JSON.stringify({...recovery,recovered_saved_sha256:'0'.repeat(64)}))
 await freshInspect('page_assembly_recovery_unverified')
 await writeFile(join(root,'recovered.json'),JSON.stringify(recovery))
 const recovered=(await freshInspect()).result
 assert.equal(recovered.recovered_save,true);assert.notEqual(recovered.frame_id,apply.frame_id)
 assert.equal(recovered.content_sha256,recovery.recovered_saved_sha256);assert.equal(saves,1)
 await call('stop_slot',{slot_id:fresh.slot_id})
 checks.push('全新受管打开时，独立冷读精确保存指纹，拒绝错误恢复标记且不重发保存')
 await rm(join(root,'recovered.json'))
 const first=structuredClone(persisted)
 const revision={patch:{component:{name:'todo_button',guid:kid(9),type:'ElementButton'},
   before:{text:'只看未完成',langKeys:['只看未完成']},after:{text:'仅显示未完成项',langKeys:['仅显示未完成项']}},
   before_sha256:cold.content_sha256}
 const revisionSeat=(await call('start_slot',{platform:'wos',ephemeral:true,profile_id:'Second context',url:origin})).result
 const revisionEntry=await wait(async()=> (await call('list_slots',{})).result.slots.find(s=>s.slot_id===revisionSeat.slot_id)?.pages[0],x=>x?.ready)
 let revisionPage={slot_id:revisionSeat.slot_id,page_id:revisionEntry.page_id}
 let revisionContext={...context,context_id:'reviewer-context',lease_id:'reviewer-lease',generation:2}
 const recordRevisionLease=()=>writeFile(join(root,'locks.json'),JSON.stringify({status:'ok',adapter:'macos-v1',pendingTransaction:false,
  sessions:{slot1:{account:'seat',execution_context:revisionContext}},
  account_locks:{seat:{state:'locked',session:'slot1',owner:'fixture-dev',task}}}))
 await recordRevisionLease()
 const revisionCall=(action,code,next=false)=>call('wos_page_assemble',{...revisionPage,...lease,
   context_id:revisionContext.context_id,lease_id:revisionContext.lease_id,generation:revisionContext.generation,
   assembly_target:target,action,...(action==='save'?{ticket:(next?'9':'5').repeat(32)}:
     ['revise-text','revise-variable','revise-structure'].includes(action)?{ticket:next?'a'.repeat(32):tokens[action]}:{})},code).then(x=>x.result)
 const revisionFrame=await wait(async()=> (await call('list_frames',revisionPage)).result.frames.find(f=>f.url.endsWith('/editor')),Boolean)
 if(testVariableRevision){
  const patch={name:'rows',guid:kid(22),type:2,before:'[]',after:'["published-instance"]'}
  const file=join(root,'variable-revision.json')
  await writeFile(file,JSON.stringify({patch:{...patch,guid:kid(21)},before_sha256:cold.content_sha256}))
  await revisionCall('variable-baseline','page_assembly_variable_revision_conflict')
  const authority={patch,before_sha256:cold.content_sha256}
  await writeFile(file,JSON.stringify(authority))
  const initial=await revisionCall('variable-baseline')
  assert.equal(initial.content_sha256,cold.content_sha256)
  await writeFile(file,JSON.stringify({...authority,frame_id:initial.frame_id,invariant_sha256:initial.variable_invariant_sha256}))
  const revised=await revisionCall('revise-variable')
  assert.equal(revised.status,'revised-variable')
  assert.equal(saves,1)
  const receipt=await revisionCall('save')
  assert.equal(receipt.receipt.model_id,pid)
  assert.equal(saves,2)
  await call('click',{...revisionPage,frame_id:revisionFrame.id,selector:'#reload'})
  const final=await wait(()=>revisionCall('cold-read').catch(()=>null),x=>x?.editor_new===true)
  assert.equal(final.content_sha256,revised.content_sha256)
  assert.equal(final.variable_invariant_sha256,initial.variable_invariant_sha256)
  Object.assign(first.variable.find(item=>item.varName===patch.name),{varDefaultValue:patch.after,varValue:patch.after})
  assert.deepEqual(persisted,first)
  await call('stop_slot',{slot_id:revisionSeat.slot_id})
  const nextSeat=(await call('start_slot',{platform:'wos',ephemeral:true,profile_id:'Third context',url:origin})).result
  const nextEntry=await wait(async()=> (await call('list_slots',{})).result.slots.find(s=>s.slot_id===nextSeat.slot_id)?.pages[0],x=>x?.ready)
  revisionPage={slot_id:nextSeat.slot_id,page_id:nextEntry.page_id}
  revisionContext={...context,context_id:'daily-context',lease_id:'daily-lease',generation:3}
  await recordRevisionLease()
  const nextFrame=await wait(async()=> (await call('list_frames',revisionPage)).result.frames.find(f=>f.url.endsWith('/editor')),Boolean)

  const nextPatch={...patch,before:patch.after,after:'["updated-instance"]'}
  const nextAuthority={patch:nextPatch,installed_before:patch.before,before_sha256:final.content_sha256}
  await writeFile(file,JSON.stringify({...nextAuthority,before_sha256:initial.content_sha256}))
  await revisionCall('variable-baseline','page_assembly_variable_revision_conflict')
  await writeFile(file,JSON.stringify(nextAuthority))
  const nextBaseline=await revisionCall('variable-baseline')
  assert.equal(nextBaseline.content_sha256,final.content_sha256)
  assert.notEqual(nextBaseline.frame_id,initial.frame_id)
  await writeFile(file,JSON.stringify({...nextAuthority,frame_id:nextBaseline.frame_id,
    invariant_sha256:nextBaseline.variable_invariant_sha256}))
  const nextRevised=await revisionCall('revise-variable',undefined,true)
  assert.equal(nextRevised.status,'revised-variable')
  assert.equal(saves,2)
  assert.equal((await revisionCall('save',undefined,true)).receipt.model_id,pid)
  assert.equal(saves,3)
  await call('click',{...revisionPage,frame_id:nextFrame.id,selector:'#reload'})
  const nextFinal=await wait(()=>revisionCall('cold-read').catch(()=>null),x=>x?.editor_new===true)
  assert.equal(nextFinal.content_sha256,nextRevised.content_sha256)
  assert.equal(nextFinal.variable_invariant_sha256,nextBaseline.variable_invariant_sha256)
  Object.assign(first.variable.find(item=>item.varName===patch.name),{varDefaultValue:nextPatch.after,varValue:nextPatch.after})
  assert.deepEqual(persisted,first)
  await call('stop_slot',{slot_id:nextSeat.slot_id})
  checks.push('按两次独立保存和重开依次修订同 GUID 字符串变量，拒绝旧指纹，保留其它字段及脚本')
 } else {
 await writeFile(join(root,'revision.json'),JSON.stringify({...revision,patch:{...revision.patch,
   component:{...revision.patch.component,guid:kid(8)}}}))
 await revisionCall('revision-baseline','page_assembly_revision_conflict')
 await writeFile(join(root,'revision.json'),JSON.stringify(revision))
 const beforeRevision=await revisionCall('revision-baseline')
 assert.equal(beforeRevision.content_sha256,cold.content_sha256)
 assert.notEqual(beforeRevision.frame_id,cold.frame_id)
 await writeFile(join(root,'revision.json'),JSON.stringify({...revision,invariant_sha256:beforeRevision.invariant_sha256}))
 const revised=await revisionCall('revise-text')
 assert.equal(revised.status,'revised-text');assert.deepEqual(revised.patch,revision.patch)
 assert.notEqual(revised.content_sha256,cold.content_sha256);assert.equal(saves,1)
 const secondSave=await revisionCall('save')
 assert.equal(secondSave.receipt.model_id,pid);assert.equal(saves,2)
 await revisionCall('save','page_assembly_save_already_started')
 await call('click',{...revisionPage,frame_id:revisionFrame.id,selector:'#reload'})
 const final=await wait(()=>revisionCall('cold-read').catch(()=>null),x=>x?.editor_new===true)
 assert.equal(final.content_sha256,revised.content_sha256)
 assert.equal(final.invariant_sha256,beforeRevision.invariant_sha256)
 Object.assign(first.objects[0].object.rowsManager[0].colsManager[1].object[0],revision.patch.after)
 assert.deepEqual(persisted,first)
 await call('stop_slot',{slot_id:revisionSeat.slot_id})
 checks.push('第二上下文原生冷读、精确 GUID 单按钮改文案、一次保存及新编辑器全量不变量冷读')
 }
 }
 }
 failed=false
 console.log(JSON.stringify({checks:checks.length,saves}))
}finally{
 const buildSha256=isolated?.bundleHash??hash(await readFile(resolve(exe,'../../Resources/app.asar')))
 await writeFile(join(output,'checks.json'),JSON.stringify({buildSha256,failed,checks,saves},null,2))
 await mcp?.close().catch(()=>{})
 app.kill()
 await new Promise(resolve=>server.close(resolve))
 await rm(dir,{recursive:true,force:true})
}
