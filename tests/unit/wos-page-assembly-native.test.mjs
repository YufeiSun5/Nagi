import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { after, test } from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, server: { middlewareMode: true, watch: null, ws: false } })
after(() => vite.close())
const { assemblyAssets, canonical, componentIndex, hash } = await vite.ssrLoadModule('/src/sites/wos-page-assembly-assets.ts')
const { runPageAssembly } = await vite.ssrLoadModule('/src/sites/wos-page-assembly.ts')
const { activePageEditor, installEvent, readEventDialogFacts } = await vite.ssrLoadModule('/src/sites/wos-page-assembly-dom.ts')
const root = fileURLToPath(new URL('../../../WOS4.5VSY/', import.meta.url))
const origin = 'https://native-editor.fixture'
const ticket = 'a'.repeat(32)
const update = origin + '/api/v1/Update'
const copy = value => JSON.parse(JSON.stringify(value))
const value = (key, kind, data) => ({key,value:{[kind]:data}})
const guid = value => 'k' + value.toString(16).padStart(31,'0')

function nativeEditor(a, assets, fixture={}) {
  let mask, maskRemaining = 0, registration, propertyRemaining = 0
  const eventCalls = {add:0,open:0,nextTick:0,maskRetired:0,registrationReady:0,propertyReady:0}
  let frame = 'initial-frame', uid = 1, selected, modal, written, saveCount = 0
  const operationCounts = { layout: 0, variables: 0, configurations: 0, bindings: 0, events: 0 }
  const journalRows = []
  const registry = new Map(), points = new Map(), children = {}
  const blank = { objects: [{ UIName:'emptyLayer', KSCGUID:guid(2), prototypeName:'layer', object:null }],
    currentLayer:guid(2), pageProperty:{ ...assets.layout.pageProperty }, variable:[], dataLink:[], linkMng:{linkList:[]} }
  const state = { model: { achievements:{ runModelName:a.page_name, type:1005, FUType:'21',
    guidVersion:{id:a.platform_id,guid:a.page_guid,version:0},modeldbrepository:{id:a.page_model_id,guid:a.page_model_guid} } },
    view:{ pageData:copy(blank) } }
  const live = () => state.view.pageData
  const links = () => live().linkMng.linkList
  let requestId = 0

  function node(name, { click, selectors = {}, parent } = {}) {
    const id = points.size + 1
    const item = {
      innerText: name, isConnected: true, parentElement: parent,
      selectors, getClientRects: () => [{}], checkVisibility: () => true,
      getBoundingClientRect: () => ({x:id*10,y:0,width:6,height:6}),
      contains: other => other === item || Boolean(other && item.contains(other.parentElement)),
      matches: selector => selector === '[role=dialog]' && item === modal,
      closest: selector => selector === '.el-dialog' ? modal : selector === 'button' ? item.parentElement : null,
      querySelectorAll: selector => selectors[selector] ?? [],
      querySelector: selector => selectors[selector]?.[0]
    }
    points.set(id, {item,click})
    return item
  }
  const groups = rows => [{children:rows.map(row=>({...row,name:row.linkName??'创建时'}))}]
  const panel = {
    setPageSize_width(){}, setPageSize_height(){},
    variableMng:{getAll:()=>live().variable,objectToJson:()=>live().variable,
      jsonToObject:values=>{ operationCounts.variables++; live().variable=values }},
    linkMng:{ getLinks:links, objectToJson:()=>({linkList:links()}), getLinkById:id=>links().find(row=>row.linkId===id),
      addLinkById:id=>{
        const row={KSCGUID:guid(id),linkId:id,enable:false,script:''}
        eventCalls.add++
        if(fixture.registrationReads)registration={row,remaining:fixture.registrationReads}
        else links().push(row)
        return row
      } },
    linkToPropertyJson:()=>propertyRemaining>0?[]:groups(links()),
    updateDevRenderComs(){
      for(const property of componentIndex(live().objects)){
        const wrapped={propData:property,$el:node(property.UIName),setWidth(){},setHeight(){},
          linkToPropertyJson:()=>groups(property.linkList??[])}
        if(property.prototypeName.startsWith('Element')){
          for(const field of ['uiInputLinkList','uiOutputLinkList']){
            let binding=property[field]
            Object.defineProperty(property,field,{enumerable:true,configurable:true,get:()=>binding,set:data=>{
              if(field==='uiInputLinkList')operationCounts.bindings++
              binding=data
            }})
          }
        }
        registry.set(property.UIName,wrapped)
        children[property.UIName]=wrapped
      }
    }
  }
  registry.set('PageView',panel)
  children.PageView=panel
  const view = {
    get _uid(){return uid},storeName:{dataStore:'model',viewStore:'view'},comMap:{compMap:registry,$Children:children},
    $store:{state,dispatch:async(_,next)=>{operationCounts.layout++;state.view.pageData=next}},
    $nextTick:async()=>{eventCalls.nextTick++},handleSelectItem:target=>{
      selected=target
      if(target===panel)propertyRemaining=fixture.propertyReads??0
    },
    $refs:{PageView:panel,pagePropertyView:{openScriptEditor({linkObj}){
      eventCalls.open++
      assert.equal(mask,undefined)
      assert.equal(registration,undefined)
      assert.equal(propertyRemaining,0)
      modal=node('event dialog')
      const row=(selected===panel?links():selected.propData.linkList).find(row=>row.KSCGUID===linkObj.KSCGUID)
      const ace=addAce(modal,row.script || '')
      modal.__vue__={$options:{_componentTag:'ScriptEditor'},currentLinkObj:linkObj}
      modal.selectors['#SCRIPTEDITOR_COMFIRM']=[node('确认',{parent:modal,click:()=>{
        row.script=ace.getValue();row.enable=Boolean(linkObj.enable);operationCounts.events++;modal=null
        if(operationCounts.events===fixture.maskAfter){
          mask=node('mask')
          mask.getBoundingClientRect=()=>({x:0,y:0,left:0,top:0,right:1920,bottom:1080,width:1920,height:1080})
          mask.checkVisibility=()=>fixture.maskTransparent!==true
          maskRemaining=fixture.maskReads
        }
      }})]
    }}}
  }
  const surface=node('canvas')
  surface.__vue__=view

  function addAce(host, original){
    let source=original
    const ace=node('code',{parent:host})
    const editor = {container:ace,getValue:()=>source,setValue:value=>{source=value}}
    ace.env={editor}
    host.selectors['.ace_editor']=[ace]
    host.selectors['.ace_editor,#SCRIPTEDITOR_COMFIRM']=[ace]
    host.selectors['i.animation-icon-script,#SCRIPTEDITOR_COMFIRM,.ace_editor']=[ace]
    return editor
  }
  const configure=node('configure',{click:()=>{
    modal=node('configuration dialog')
    const host=modal, table=selected.propData.prototypeName==='ElementTable'
    let editor
    const code=node('脚本',{parent:host,click:()=>{
      editor=addAce(host,'')
      base.editor=editor
    }})
    const base={getScript:()=>editor?.getValue(),$el:host}
    const owner={$options:{name:'ITableDataConfig'},$refs:{IScriptBase:base}}
    base.$parent=owner
    host.selectors['i.animation-icon-script']=[node('icon',{parent:code})]
    host.selectors['button.el-tooltip']=[node('应用',{parent:host,click:()=>{
      assert.equal(table,true)
      selected.propData.detailConfig=editor.getValue()
    }})]
    const confirm=node('确认',{parent:host,click:()=>{
      selected.propData.detailConfig=editor.getValue()
      operationCounts.configurations++
      modal=null
    }})
    confirm.__vue__=owner
    host.selectors.button=[confirm]
  }})
  const save=node('save',{click:()=>{
    saveCount++
    written=copy(live())
    const request_id=String(++requestId)
    journalRows.push({kind:'request',frame_id:frame, method:'POST',url:update,request_id},
      {kind:'response',status:200,request_id},{kind:'finished',request_id})
  }})
  const toolkits=assets.catalog.map(({id,type})=>({ id,__vue__:{$props:{toolkit:{prototypeName:type,elementuiType:type,objectType:2}}} }))
  const document = {
    querySelectorAll:selector=>({
      '#page_edit_view_area':[surface],'.el-dialog':modal?[modal]:[],'.v-modal':mask?[mask]:[],'.toolkit_group_item':toolkits,
      'button:has(i.custom-icon-save)':[save],'#propery_item.dataConfig button.propery_config':[configure]
    })[selector]??[],
    elementFromPoint:x=>mask??points.get(Math.floor(x/10))?.item,
    elementsFromPoint:x=>mask?[mask]:[points.get(Math.floor(x/10))?.item]
  }
  const queryPackets = new Map()
  const queryFrames = new Map()
  let querySeq = 0
  const page = {
    id:'bound-root',frameList:async()=>[{id:frame,url:origin+'/editor'}],state:()=>({}),dialog:()=>null,
    sanitizeStateText:text=>text,frameOwnerHit:async(owner,site,point)=>{
      assert.equal(owner,frame);assert.equal(site,origin);return {point}
    },
    requestBelongsToDocument:(reqId,owner)=>queryFrames.get(reqId)===owner,
    evaluateInFrame:async(owner, code)=>{
      assert.equal(owner, frame)
      if(mask&&--maskRemaining===0){mask=undefined;eventCalls.maskRetired++}
      if(registration&&--registration.remaining===0){links().push(registration.row);registration=undefined;eventCalls.registrationReady++}
      if(propertyRemaining>0&&--propertyRemaining===0)eventCalls.propertyReady++
      return runInNewContext(code,{document,location:{origin},performance:{timeOrigin:uid},
        innerWidth:1920,innerHeight:1080,requestAnimationFrame:fn=>fn(),setTimeout})
    },
    point:async x=>points.get(Math.floor(x/10)).click(),
    originalRequestJson:async()=>({header:{dataType:1103},data:{input:{keyValueList:[
      value('modelType','int32Value',1005),value('modelId','uint64Value',a.platform_id),value('version','int32Value',0)
    ]}}}),
    responseBody:async reqId=>{
      if(queryPackets.has(reqId))return {status:'available',encoding:'utf8',body:queryPackets.get(reqId)}
      return {status:'available',encoding:'utf8',body:JSON.stringify({ data:{output:{keyValueList:[
        value('ret','int32Value',0),value('errorcodes','int32ArrayValue',{int32Array:[0]})
      ]}} })}
    }
  }
  return { blank, page, operationCounts, eventCalls, saveCount:()=>saveCount,
    journal:{get cursor(){return journalRows.length},query:(after,_limit,_pageId,kind)=>({
      events:journalRows.slice(after).filter(row=>!kind||row.kind===kind),truncated:false})},
    frame:()=>frame, reopen({reissueEmptyComponentEventGuids=false,dropInputIdsOnDecode=false,tamperInputM1,omitQueryPacket=false,reissueLayoutAndButtonOutput=false}={}){
      assert.ok(written)
      frame=uid===1?'cold-frame':`cold-frame-${uid}`;uid++
      if(dropInputIdsOnDecode&&!omitQueryPacket){
        const reqId=`query-${++querySeq}`
        const compactInputs=componentIndex(written.objects).filter(node=>node.prototypeName==='ElementInput').map((node,idx)=>({
          pn:node.prototypeName,d:node.KSCGUID,b:node.UIName,
          ...(idx===0&&tamperInputM1!==undefined?{m1:tamperInputM1}:typeof node.id==='string'?{m1:node.id}:{})
        }))
        const body=JSON.stringify({
          header:{commandID:516},data:{output:{keyValueList:[
            value('errorcodes','int32ArrayValue',{int32Array:[0]}),
            value('ret','int32Value',0),
            {key:'returndata',value:{dataSet:{fieldNames:['$fileid','$name','$data','$parentid'],fieldValues:[
              {values:[{uint64Value:'721'},{stringValue:'page_data.json'},
                {binaryValue:Buffer.from(JSON.stringify({pageProperty:{name:a.page_name},objects:compactInputs})).toString('base64')},{uint64Value:'0'}]}
            ]}}}
          ]}}
        })
        queryPackets.set(reqId,body)
        queryFrames.set(reqId,frame)
        journalRows.push({kind:'response',page_id:page.id,frame_id:frame,url:origin+'/api/v1/Query',
          status:200,mime_type:'application/json',request_id:reqId})
      }
      state.view.pageData=copy(written)
      if(reissueLayoutAndButtonOutput){
        const layerNode=state.view.pageData.objects[0]
        const rootNode=layerNode.object
        const newLayerGuid=`11111111-2222-4333-8444-${String(uid).padStart(12,'0')}`
        const newRootGuid=guid(8000+uid)
        state.view.pageData.currentLayer=assets.layout.currentLayer
        state.view.pageData.renderComponents=10+uid
        state.view.pageData.updateFlag=uid%2===0
        state.view.pageData.languageRes=uid%2===0?[]:[{key:'筛选缺陷'}]
        layerNode.KSCGUID=newLayerGuid
        rootNode.KSCGUID=newRootGuid
        rootNode.parentGUID=newLayerGuid
        for(const row of rootNode.rowsManager)row.parentGUID=newRootGuid
        let ts=1795848000000+uid*1000
        for(const node of componentIndex(state.view.pageData.objects)){
          if(node.prototypeName==='ElementButton'){
            node.uiOutputLinkList=[{key:'button.trigger.dataSetOutput',enable:false,method:'setButtonOutputData',
              source:[{id:`id-${++ts}`,name:'dataSetLink',guid:'',belongedPage:'',options:{dataSetLinks:[]}}]}]
          }
        }
      }
      if(dropInputIdsOnDecode){
        for(const node of componentIndex(state.view.pageData.objects)){
          if(node.prototypeName==='ElementInput')delete node.id
        }
      }
      if(reissueEmptyComponentEventGuids){
        let reissued=9000
        for(const node of componentIndex(state.view.pageData.objects)){
          if(String(node.prototypeName).startsWith('Element')&&Array.isArray(node.linkList)){
            for(const row of node.linkList){
              if(row&&row.enable!==true&&!row.script)row.KSCGUID=guid(++reissued)
            }
          }
        }
      }
      panel.updateDevRenderComs()
    }, live }
}

const cases = [
  {name:'异常报警', folder:'S01孙宇飞-20261122-异常报警私人蓝端', directory:'assets/alarm-native/ALARM-LIST',
    design:true, totals:[47,45,17,28,17,1,4]},
  {name:'仓储缺料协调_分步_20261122', folder:'S01孙宇飞-20261121-静航检修派工AB验证',
    directory:'assets/shortage-coordination-r13-steps',totals:[14,3,7,10,0,0,0]}
]

for(const scenario of cases)test(`原始${scenario.name}走原生装配执行器、原票续接、一次回执与重开冷读`,async t=>{
  const task = 'wos4-artifacts/tasks/'+scenario.folder, directory = scenario.directory
  const read = file => readFile(root+task+'/'+file,'utf8').then(JSON.parse)
  const manifest = await (scenario.design?read('assets/alarm-native/design-freeze.json').then(data=>data.pages['ALARM-LIST']):
    read(directory+'/assembly-plan.json')).catch(error=>{if(error.code==='ENOENT')return;throw error})
  if(!manifest)return t.skip('本机无相邻 WOS 原始冻结材料')
  const assetHashes = {directory,...Object.fromEntries(Object.entries(manifest.files)
    .filter(([name])=>['layout.json','static.json','bound-static.json','variables.json','behavior.json','bindings.json'].includes(name))
    .map(([name,sha])=>[name.replace('.json','').replace('-','_')+'_sha256',sha]))}
  const a = { page_name:scenario.name, platform_id:'55',page_model_id:'15',page_guid:'file-guid',
    page_model_guid:'model-guid',assets:assetHashes }
  const load = ()=>assemblyAssets(root,task,a)
  const assets = await load()
  const native = nativeEditor(a,assets)
  a.assets.baseline_sha256=hash(canonical(native.blank))
  const scope = (action, key, extra={})=>runPageAssembly(native.page,native.journal,origin,
    {...a,...extra},action,key,async()=>{},load,()=>[])
  assert.equal((await scope('snapshot-blank')).baseline_sha256,a.assets.baseline_sha256)
  let result = await scope('apply',ticket)
  let slices = 1
  while(result.status==='apply-progress'){
    assert.equal(native.saveCount(),0)
    assert.equal(result.resumable,true)
    assert.ok(slices++<10)
    const recovery={frame_id:native.frame()}
    const observed = await scope('observe-apply',ticket,{apply_recovery:recovery})
    assert.equal(observed.prefix_sha256,result.prefix_sha256)
    await assert.rejects(scope('resume-apply',ticket,{apply_recovery:{...recovery,prefix_sha256:'0'.repeat(64)}}),
      {code:'page_assembly_apply_recovery_unverified'})
    result=await scope('resume-apply',ticket,{apply_recovery:{...recovery,prefix_sha256:observed.prefix_sha256}})
  }
  assert.equal(result.status,'applied')
  const counts=['components','variables','connections','table_columns','bound_controls','input_configurations','public_variables']
  assert.deepEqual(counts.map(key=>result.native[key]??0),scenario.totals)
  assert.deepEqual(native.operationCounts,{layout:2,variables:1,bindings:scenario.totals[4],
    configurations:assets.configurations.length+assets.inputs.length,events:scenario.totals[2]})
  assert.ok(slices>1)
  const saved=await scope('save','b'.repeat(32))
  assert.equal(saved.receipt_confirmed,true)
  assert.equal(saved.receipt.model_id,a.platform_id)
  assert.equal((await scope('observe-save','b'.repeat(32))).receipt_confirmed,true)
  await assert.rejects(scope('save','c'.repeat(32)),{code:'page_assembly_save_already_started'})
  assert.equal(native.saveCount(),1)
  native.reopen()
  const cold=await scope('cold-read')
  assert.equal(cold.frame_id,'cold-frame')
  assert.equal(cold.page_guid,a.page_guid)
  assert.equal(cold.content_sha256,saved.content_sha256)
  const table=assets.configurations.find(item=>item.source.includes('function('))
  if(table){
    const control=componentIndex(native.live().objects).find(node=>node.UIName===table.component)
    const original=control.detailConfig
    control.detailConfig=original.replace(/(function\([^)]*\)\{)/,'$1 return false;')
    await assert.rejects(scope('cold-read'),{code:'page_assembly_table_unverified'})
    control.detailConfig=original
  }
  const firstBinding=assets.nativeBindings.keys().next().value
  if(firstBinding){
    const conflict=componentIndex(native.live().objects).find(node=>node.UIName===firstBinding)
    conflict.uiInputLinkList=[]
    await assert.rejects(scope('cold-read'),{code:'page_assembly_bindings_unverified'})
  }
  t.diagnostic(`${slices} 次同票分段，${native.operationCounts.events} 次原生事件确认，${native.saveCount()} 次模拟原生保存；同 GUID 新帧冷读`)
})

test('先保存静态配置，再以独立事件票续批，最终第二次原生保存并冷读', async () => {
  const { folder, directory, name } = cases[0]
  const task = 'wos4-artifacts/tasks/'+folder
  const manifest = JSON.parse(await readFile(root+task+'/assets/alarm-native/design-freeze.json','utf8')).pages['ALARM-LIST']
  const hashes = Object.fromEntries(Object.entries(manifest.files)
    .filter(([name])=>['layout.json','static.json','bound-static.json','variables.json','behavior.json','bindings.json'].includes(name))
    .map(([name,sha])=>[name.replace('.json','').replace('-','_')+'_sha256',sha]))
  const a = { page_name:name, platform_id:'55',page_model_id:'15',page_guid:'file-guid',
    page_model_guid:'model-guid',assets:{ directory,...hashes } }
  const load = ()=>assemblyAssets(root,task,a)
  const assets = await load()
  const native = nativeEditor(a,assets)
  a.assets.baseline_sha256=hash(canonical(native.blank))
  const first = { assembly_part:'static' }
  const call = (action, key, authorization, page=native.page) => runPageAssembly(page,native.journal,origin,
    {...a,...authorization},action,key,async()=>{},load,()=>[])
  const applied = await call('apply',ticket,first)
  assert.equal(applied.status,'applied')
  assert.equal(applied.stages.at(-1).phase,'configuration')
  assert.equal(applied.native.connections,0)
  assert.equal(native.operationCounts.events,0)
  const firstSave = await call('save','b'.repeat(32),first)
  await assert.rejects(call('cold-read',undefined,first), { code:'page_assembly_cold_editor_required' })
  native.reopen()
  const checkpoint = await call('cold-read',undefined,first)
  assert.equal(checkpoint.content_sha256,firstSave.content_sha256)
  const staticCounts = {...native.operationCounts}
  const second = { assembly_part:'events',
    static_checkpoint:{ frame_id:checkpoint.frame_id,content_sha256:checkpoint.content_sha256,section_sha256:checkpoint.section_sha256 } }
  const eventTicket = 'c'.repeat(32)
  await assert.rejects(call('apply',eventTicket,{...second,static_checkpoint:{...second.static_checkpoint,content_sha256:'0'.repeat(64)}}),
    {code:'page_assembly_content_conflict'})
  assert.deepEqual(native.operationCounts,staticCounts)
  let result = await call('apply',eventTicket,second)
  assert.equal(result.status,'apply-progress')
  assert.equal(native.operationCounts.events,5)
  // 模拟应用内存中没有原票，只能按同帧前缀和宿主票恢复。
  const restartedPage = {...native.page}
  const recovery = {frame_id:native.frame()}
  while(result.status==='apply-progress'){
    assert.equal(native.saveCount(),1)
    const observed = await call('observe-apply',eventTicket,{...second,apply_recovery:recovery},restartedPage)
    assert.equal(observed.prefix_sha256,result.prefix_sha256)
    result = await call('resume-apply',eventTicket,
      {...second,apply_recovery:{...recovery,prefix_sha256:observed.prefix_sha256}},restartedPage)
  }
  assert.equal(result.native.connections,assets.events.length)
  assert.deepEqual(native.operationCounts,{...staticCounts,events:assets.events.length})
  const secondSave = await call('save','d'.repeat(32),second,restartedPage)
  assert.equal(native.saveCount(),2)
  assert.notEqual(secondSave.content_sha256,firstSave.content_sha256)
  native.reopen()
  const cold = await call('cold-read',undefined,second,restartedPage)
  assert.notEqual(cold.frame_id,checkpoint.frame_id)
  assert.equal(cold.content_sha256,secondSave.content_sha256)
  assert.deepEqual({...cold.section_sha256,events:checkpoint.section_sha256.events},checkpoint.section_sha256)
})

const isolatedEvents = () => {
  const a={ page_name:'事件夹具',platform_id:'55',page_model_id:'15',page_guid:'file-guid',page_model_guid:'model-guid' }
  const assets={layout:{pageProperty:{name:a.page_name}},catalog:[]}
  const event=(index)=>({file:'Event'+index,component:null,event:'changeTick'+index,
    source:'const result = '+index+';',sourceSha256:hash('const result = '+index+';')})
  return {a,assets,event}
}

test('已提交事件的透明孤层短暂拦截命中时，等退场才处理下一条连接',async()=>{
  const {a,assets,event}=isolatedEvents()
  const fixture=nativeEditor(a,assets,{maskAfter:1,maskTransparent:true,maskReads:9})
  const e=await activePageEditor(fixture.page,a,origin)
  await installEvent(fixture.page,e,a,origin,event(0),0,async()=>{})
  assert.equal(fixture.eventCalls.maskRetired,1)
  await installEvent(fixture.page,e,a,origin,event(1),1,async()=>{})
  assert.equal(fixture.eventCalls.open,2)
  assert.equal(fixture.operationCounts.events,2)
})

test('持久透明孤层留下确认退场阶段和真实拦截计数，未打开下一条事件',async()=>{
  const {a,assets,event}=isolatedEvents()
  const fixture=nativeEditor(a,assets,{maskAfter:1,maskTransparent:true,maskReads:Infinity})
  const e=await activePageEditor(fixture.page,a,origin)
  await assert.rejects(installEvent(fixture.page,e,a,origin,event(0),0,async()=>{}), error=>{
    assert.equal(error.code,'page_assembly_event_surface_obstructed')
    assert.deepEqual(error.details,{stage:'confirm_exit',dialog_count:0,modal_count:1,visible_modal_count:0,
      blocking_modal_count:1,editor_hit:false})
    return true
  })
  const modal=await readEventDialogFacts(fixture.page,e,a,origin,[])
  assert.equal(modal.blocking_modal_count,1)
  assert.equal(modal.editor_hit,false)
  assert.equal(fixture.eventCalls.open,1)
  assert.equal(fixture.operationCounts.events,1)
})

test('第五条动态连接等待原生注册与 Vue 属性组就绪，不依赖续批计数',async()=>{
  const {a,assets,event}=isolatedEvents()
  const fixture=nativeEditor(a,assets,{registrationReads:5,propertyReads:5})
  const e=await activePageEditor(fixture.page,a,origin)
  await installEvent(fixture.page,e,a,origin,event(4),4,async()=>{})
  assert.deepEqual(fixture.eventCalls,{add:1,open:1,nextTick:2,maskRetired:0,registrationReady:1,propertyReady:1})
  assert.equal(fixture.operationCounts.events,1)
})

test('静态保存冷重开后 WOS 重签空按钮事件槽 GUID 且回写 linkObj.enable 时，两段保存和最终冷读仍可通过，linkId 错配则拒绝',async t=>{
  const { folder, directory, name } = cases[0]
  const task = 'wos4-artifacts/tasks/'+folder
  const manifest = await readFile(root+task+'/assets/alarm-native/design-freeze.json','utf8')
    .then(text=>JSON.parse(text).pages['ALARM-LIST']).catch(error=>{if(error.code==='ENOENT')return;throw error})
  if(!manifest)return t.skip('本机无相邻 WOS 原始冻结材料')
  const hashes = Object.fromEntries(Object.entries(manifest.files)
    .filter(([name])=>['layout.json','static.json','bound-static.json','variables.json','behavior.json','bindings.json'].includes(name))
    .map(([name,sha])=>[name.replace('.json','').replace('-','_')+'_sha256',sha]))
  const a = { page_name:name, platform_id:'55',page_model_id:'15',page_guid:'file-guid',
    page_model_guid:'model-guid',assets:{ directory,...hashes } }
  const load = ()=>assemblyAssets(root,task,a)
  const assets = await load()
  const native = nativeEditor(a,assets)
  a.assets.baseline_sha256=hash(canonical(native.blank))
  const first = { assembly_part:'static' }
  const call = (action, key, authorization, page=native.page) => runPageAssembly(page,native.journal,origin,
    {...a,...authorization},action,key,async()=>{},load,()=>[])
  await call('apply',ticket,first)
  await call('save','b'.repeat(32),first)
  // 模拟真实 WOS：静态保存冷重开后重签所有未启用组件空事件槽的 KSCGUID。
  native.reopen({reissueEmptyComponentEventGuids:true})
  const checkpoint = await call('cold-read',undefined,first)
  const second = { assembly_part:'events',
    static_checkpoint:{ frame_id:checkpoint.frame_id,content_sha256:checkpoint.content_sha256,section_sha256:checkpoint.section_sha256 } }
  // 安全边界反例：若按钮原生事件槽 linkId 被篡改，即使允许重签 GUID 也必须拒绝。
  const button = componentIndex(native.live().objects).find(node=>node.prototypeName==='ElementButton'&&Array.isArray(node.linkList)&&node.linkList.length)
  assert.ok(button)
  const origLinkId = button.linkList[0].linkId
  button.linkList[0].linkId = 999999
  const badObserved = await call('observe-apply','e'.repeat(32),{...second,apply_recovery:{frame_id:native.frame()}},{...native.page})
  assert.ok(badObserved.events.includes('conflict'))
  assert.equal(badObserved.resumable,false)
  button.linkList[0].linkId = origLinkId
  // 正常路径：两段事件分批全部装完、确认回写 linkObj.enable=true、第二次保存并冷读通过。
  const eventTicket = 'c'.repeat(32)
  let result = await call('apply',eventTicket,second)
  const recovery = {frame_id:native.frame()}
  while(result.status==='apply-progress'){
    const observed = await call('observe-apply',eventTicket,{...second,apply_recovery:recovery})
    assert.equal(observed.resumable,true)
    assert.equal(observed.stages.components,true)
    result = await call('resume-apply',eventTicket,{...second,apply_recovery:{...recovery,prefix_sha256:observed.prefix_sha256}})
  }
  assert.equal(result.status,'applied')
  assert.equal(result.native.connections,assets.events.length)
  const secondSave = await call('save','d'.repeat(32),second)
  assert.equal(secondSave.receipt_confirmed,true)
  native.reopen()
  const cold = await call('cold-read',undefined,second)
  assert.equal(cold.content_sha256,secondSave.content_sha256)
})

test('两段保存二次落盘后 WOS 省略 ElementInput 的 id/m1 时冷读与恢复可通过，m1 篡改或缺包仍严格拒绝',async t=>{
  const { folder, directory, name } = cases[0]
  const task = 'wos4-artifacts/tasks/'+folder
  const manifest = await readFile(root+task+'/assets/alarm-native/design-freeze.json','utf8')
    .then(text=>JSON.parse(text).pages['ALARM-LIST']).catch(error=>{if(error.code==='ENOENT')return;throw error})
  if(!manifest)return t.skip('本机无相邻 WOS 原始冻结材料')
  const hashes = Object.fromEntries(Object.entries(manifest.files)
    .filter(([name])=>['layout.json','static.json','bound-static.json','variables.json','behavior.json','bindings.json'].includes(name))
    .map(([name,sha])=>[name.replace('.json','').replace('-','_')+'_sha256',sha]))
  const a = { page_name:name, platform_id:'55',page_model_id:'15',page_guid:'file-guid',
    page_model_guid:'model-guid',assets:{ directory,...hashes } }
  const load = ()=>assemblyAssets(root,task,a)
  const assets = await load()
  const native = nativeEditor(a,assets)
  a.assets.baseline_sha256=hash(canonical(native.blank))
  const first = { assembly_part:'static' }
  const call = (action, key, authorization, page=native.page) => runPageAssembly(page,native.journal,origin,
    {...a,...authorization},action,key,async()=>{},load,()=>[])
  await call('apply',ticket,first)
  await call('save','b'.repeat(32),first)
  // 首次冷重开：WOS 解码去掉内存中的 ElementInput.id，page_data.json 仍带 m1。
  native.reopen({reissueEmptyComponentEventGuids:true,dropInputIdsOnDecode:true})
  const checkpoint = await call('cold-read',undefined,first)
  const second = { assembly_part:'events',
    static_checkpoint:{ frame_id:checkpoint.frame_id,content_sha256:checkpoint.content_sha256,section_sha256:checkpoint.section_sha256 } }
  const eventTicket = 'c'.repeat(32)
  let result = await call('apply',eventTicket,second)
  const recovery = {frame_id:native.frame()}
  while(result.status==='apply-progress'){
    const observed = await call('observe-apply',eventTicket,{...second,apply_recovery:recovery})
    assert.equal(observed.resumable,true)
    result = await call('resume-apply',eventTicket,{...second,apply_recovery:{...recovery,prefix_sha256:observed.prefix_sha256}})
  }
  const secondSave = await call('save','d'.repeat(32),second)
  const saveFrame = native.frame()
  // 第二次冷重开：WOS 从已无 id 的内存重存 page_data.json，m1 与 id 同时省略。
  native.reopen({dropInputIdsOnDecode:true})
  const cold = await call('cold-read',undefined,second)
  assert.equal(cold.content_sha256,secondSave.content_sha256)
  // 跨会话恢复冷读（recovered_saved_sha256）同样通过。
  const recovered = await call('cold-read',undefined,{recovered_saved_sha256:secondSave.content_sha256,recovered_previous_frame_id:saveFrame},{...native.page})
  assert.equal(recovered.content_sha256,secondSave.content_sha256)
  // 反例 1：page_data.json 中 m1 被篡改时严格拒绝，诊断标记 mismatch。
  native.reopen({dropInputIdsOnDecode:true,tamperInputM1:'UI_tampered'})
  await assert.rejects(call('cold-read',undefined,second),{code:'page_assembly_content_conflict'})
  const tamperedDiag = await call('inspect-saved',undefined,{saved_inspection:{
    frame_id:native.frame(),previous_frame_id:saveFrame,saved_sha256:secondSave.content_sha256,section_sha256:secondSave.section_sha256}})
  assert.equal(tamperedDiag.diagnostics.strict_error,'page_assembly_content_conflict')
  assert.equal(tamperedDiag.diagnostics.first_control_difference.input_id,'mismatch')
  // 反例 2：缺少 page_data.json 原生查询包时严格拒绝，诊断标记 unavailable。
  native.reopen({dropInputIdsOnDecode:true,omitQueryPacket:true})
  await assert.rejects(call('cold-read',undefined,second),{code:'page_assembly_content_conflict'})
  const missingDiag = await call('inspect-saved',undefined,{saved_inspection:{
    frame_id:native.frame(),previous_frame_id:saveFrame,saved_sha256:secondSave.content_sha256,section_sha256:secondSave.section_sha256}})
  assert.equal(missingDiag.diagnostics.strict_error,'page_assembly_content_conflict')
  assert.equal(missingDiag.diagnostics.first_control_difference.input_id,'unavailable')
})

test('含 ElementInput 且实时 Vue pageData 带非 JSON 函数字段时，revise-text 仍可完成改版、保存与冷读',async t=>{
  const { folder, directory, name } = cases[0]
  const task = 'wos4-artifacts/tasks/'+folder
  const manifest = await readFile(root+task+'/assets/alarm-native/design-freeze.json','utf8')
    .then(text=>JSON.parse(text).pages['ALARM-LIST']).catch(error=>{if(error.code==='ENOENT')return;throw error})
  if(!manifest)return t.skip('本机无相邻 WOS 原始冻结材料')
  const hashes = Object.fromEntries(Object.entries(manifest.files)
    .filter(([name])=>['layout.json','static.json','bound-static.json','variables.json','behavior.json','bindings.json'].includes(name))
    .map(([name,sha])=>[name.replace('.json','').replace('-','_')+'_sha256',sha]))
  const a = { page_name:name, platform_id:'55',page_model_id:'15',page_guid:'file-guid',
    page_model_guid:'model-guid',assets:{ directory,...hashes } }
  const load = ()=>assemblyAssets(root,task,a)
  const assets = await load()
  const button = assets.controls.find(node=>node.prototypeName==='ElementButton'&&typeof node.text==='string'&&node.text.trim()&&Array.isArray(node.langKeys)&&node.langKeys.length===1&&node.langKeys[0]===node.text)
  assert.ok(button)
  const native = nativeEditor(a,assets)
  a.assets.baseline_sha256=hash(canonical(native.blank))
  const call = (action, key, authorization, page=native.page) => runPageAssembly(page,native.journal,origin,
    {...a,...authorization},action,key,async()=>{},load,()=>[])
  let applied = await call('apply',ticket,{})
  while(applied.status==='apply-progress'){
    const obs = await call('observe-apply',ticket,{apply_recovery:{frame_id:native.frame()}})
    applied = await call('resume-apply',ticket,{apply_recovery:{frame_id:native.frame(),prefix_sha256:obs.prefix_sha256}})
  }
  const saved = await call('save','b'.repeat(32),{})
  native.reopen({dropInputIdsOnDecode:true,reissueLayoutAndButtonOutput:true})
  // 模拟真实 WOS 冷开后的 Vue 响应式对象上带非 JSON 函数属性（JSON.stringify 会跳过）。
  native.live().nonJsonHelper = () => 'vue'
  const patch = {
    component:{ name:button.UIName, guid:button.KSCGUID, type:'ElementButton' },
    before:{ text:button.text, langKeys:[button.text] },
    after:{ text:button.text+'改版', langKeys:[button.text+'改版'] }
  }
  const freshPage = {...native.page}
  const base = await call('revision-baseline',undefined,{text_revision:{patch,before_sha256:saved.content_sha256}},freshPage)
  const textRev = {text_revision:{patch,before_sha256:saved.content_sha256,invariant_sha256:base.invariant_sha256}}
  const revised = await call('revise-text','c'.repeat(32),textRev,freshPage)
  assert.equal(revised.status,'revised-text')
  const revSave = await call('save','d'.repeat(32),textRev,freshPage)
  assert.equal(revSave.receipt_confirmed,true)
  // 模拟真实 WOS：保存冷重开后重签 layer/root GUID 与按钮禁用出口 id-<timestamp>，不变量仍一致。
  native.reopen({dropInputIdsOnDecode:true,reissueLayoutAndButtonOutput:true})
  const revCold = await call('cold-read',undefined,textRev,freshPage)
  assert.equal(revCold.content_sha256,revSave.content_sha256)
  // 反例：若非目标按钮被悄悄启用出口，不变量必须报错拒绝。
  const otherButton = componentIndex(native.live().objects).find(node=>node.prototypeName==='ElementButton'&&node.KSCGUID!==button.KSCGUID)
  assert.ok(otherButton)
  otherButton.uiOutputLinkList[0].enable = true
  await assert.rejects(call('cold-read',undefined,{...textRev,recovered_saved_sha256:revSave.content_sha256,recovered_previous_frame_id:'prior-frame'},{...native.page}),
    {code:'page_assembly_bindings_unverified'})
})
