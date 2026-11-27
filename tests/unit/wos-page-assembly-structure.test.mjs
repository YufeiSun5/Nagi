import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { after, test } from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({configFile:false,server:{middlewareMode:true,watch:null,ws:false}})
after(() => vite.close())
const { assemblyBindingFacts, assemblyLayoutFacts, assemblyLayoutGeometryDifferences, catalogGroupEvidence, reviseAssemblySources, runPageAssembly } = await vite.ssrLoadModule('/src/sites/wos-page-assembly.ts')
const kid = digit => 'k' + digit.repeat(31)
const layerId = digit => [8,4,4,4,12].map(length => digit.repeat(length)).join('_')

test('冷读目录属性保留准确类型和短转义，隐私值只报告状态', () => {
  const plain = value => value
  assert.deepEqual(catalogGroupEvidence('选择/\n\u200b',plain),
    {type:'string',state:'exact',escaped:'"\\u9009\\u62e9/\\n\\u200b"'})
  assert.deepEqual(catalogGroupEvidence(false,plain),{type:'boolean',state:'exact',escaped:'false'})
  assert.deepEqual(catalogGroupEvidence(['选择'],plain),{type:'array',state:'exact',escaped:'["\\u9009\\u62e9"]'})
  assert.deepEqual(catalogGroupEvidence(null,plain),{type:'null',state:'exact',escaped:'null'})
  assert.deepEqual(catalogGroupEvidence(undefined,plain),{type:'undefined',state:'exact',escaped:'undefined'})
  assert.deepEqual(catalogGroupEvidence('x'.repeat(193),plain),{type:'string',state:'over-limit'})
  assert.deepEqual(catalogGroupEvidence({name:'sensitive'},value=>value.replace('sensitive','[redacted]')),
    {type:'object',state:'redacted'})
})

test('behavior revisions replace source under the same event and table identities', () => {
  const hash = source => createHash('sha256').update(source).digest('hex')
  const event = {file:'onSelect',component:'example',event:'OnClick',nativeGuid:kid('a'),source:'old()',sourceSha256:hash('old()')}
  const source = 'this.table({"columns":[{"prop":"id"}]});'
  const config = {file:'columns',component:'data',configuration:{columns:[{prop:'id'}]},source,sourceSha256:hash(source)}
  const base = {events:[event],configurations:[config]}
  const change = {file:event.file,before_sha256:event.sourceSha256,source:'newSource()',source_sha256:hash('newSource()')}
  const changed = reviseAssemblySources(base, {changes:[change]})
  assert.deepEqual(changed.events,[{...event,source:change.source,sourceSha256:change.source_sha256}])
  assert.equal(changed.configurations[0],config)
  assert.equal(base.events[0],event)
  assert.throws(()=>reviseAssemblySources(base,{changes:[{...change,file:'absent'}]}),{code:'page_assembly_behavior_revision_source_conflict'})
  assert.throws(()=>reviseAssemblySources(base,{changes:[{...change,before_sha256:hash('stale')}]}),{code:'page_assembly_behavior_revision_source_conflict'})
})

const fixture = () => {
  const layer = layerId('1')
  const root = kid('2')
  return {
    currentLayer:layer, pageProperty:{pageSize:{width:1920,height:1080}}, dataLink:[],
    objects:[{prototypeName:'layer',UIName:'图层一',KSCGUID:layer,object:{
      prototypeName:'RContainer',isRoot:true,UIName:'taskRoot',KSCGUID:root,parentGUID:layer,
      rowsManager:[
        {prototypeName:'RRow',UIName:'rowOne',KSCGUID:kid('3'),parentGUID:root,heightStrategy:'fixedsize',height:180,
          colsManager:[{prototypeName:'RCol',UIName:'tableSlot',KSCGUID:kid('4'),parentGUID:kid('3'),object:[]}]},
        {prototypeName:'RRow',UIName:'rowTwo',KSCGUID:kid('5'),parentGUID:root,heightStrategy:'fixedsize',height:180}
      ]
    }}]
  }
}

test('仅闭合的原生图层与合成根重签可与原对象布局匹配', () => {
  const expected = fixture(), mounted = fixture()
  const layer = mounted.objects[0], root = layer.object
  mounted.currentLayer = layer.KSCGUID = root.parentGUID = layerId('a')
  root.KSCGUID = kid('b')
  root.rowsManager.forEach(row => { row.parentGUID = root.KSCGUID })
  const facts = assemblyLayoutFacts(mounted, expected)
  assert.equal(facts.layout_node_identity, true)
  assert.equal(facts.layout_parent_identity, true)
  assert.equal(facts.layout_geometry, true)
  assert.equal(facts.layout_page_size, true)
  assert.equal(facts.layout_node_order, true)
  assert.equal(facts.layout_root_guid_reissued, true)
  assert.equal(facts.layout_guid_mismatch_count, 0)
  assert.equal(facts.layout_parent_mismatch_count, 0)

  root.rowsManager[0].parentGUID = kid('2')
  assert.equal(assemblyLayoutFacts(mounted, expected).layout_root_anchored, false)
  assert.equal(assemblyLayoutFacts(mounted, expected).layout_parent_identity, false)
})

test('同几何的节点移位、普通节点换 GUID 和父引用漂移均不会放行', () => {
  const expected = fixture()
  const reordered = fixture()
  reordered.objects[0].object.rowsManager.reverse()
  assert.equal(assemblyLayoutFacts(reordered, expected).layout_node_order, false)
  assert.equal(assemblyLayoutFacts(reordered, expected).layout_node_identity, false)
  const moved = fixture()
  moved.objects[0].object.rowsManager[0].colsManager[0].parentGUID = kid('5')
  assert.equal(assemblyLayoutFacts(moved, expected).layout_parent_identity, false)
  const replaced = fixture()
  replaced.objects[0].object.rowsManager[0].colsManager[0].KSCGUID = kid('b')
  assert.equal(assemblyLayoutFacts(replaced, expected).layout_geometry, true)
  assert.equal(assemblyLayoutFacts(replaced, expected).layout_guid_mismatch_count, 1)
  assert.equal(assemblyLayoutFacts(replaced, expected).layout_node_identity, false)
})

test('装配几何诊断按同一比较投影给出固定行高、宽度和偏移的差异', () => {
  const expected=fixture(), live=fixture()
  const baseRow=expected.objects[0].object.rowsManager[0], row=live.objects[0].object.rowsManager[0]
  Object.assign(baseRow.colsManager[0],{widthStrategy:'fixedsize',xlWidth:'354',offset:0})
  Object.assign(row.colsManager[0],{widthStrategy:'fixedsize',xlWidth:353,offset:'0'})
  row.height=184
  assert.equal(assemblyLayoutFacts(live,expected).layout_geometry,false)
  assert.deepEqual(assemblyLayoutGeometryDifferences(live,expected,value=>value),{total:3,items:[
    {index:2,component:'rowOne',field:'height',expected:180,actual:184},
    {index:3,component:'tableSlot',field:'offset',expected:0,actual:'0'},
    {index:3,component:'tableSlot',field:'xlWidth',expected:354,actual:353}
  ]})

  row.height='180'
  row.colsManager[0].offset=0
  row.colsManager[0].xlWidth='354'
  assert.equal(assemblyLayoutFacts(live,expected).layout_geometry,true)
  assert.deepEqual(assemblyLayoutGeometryDifferences(live,expected,value=>value),{total:0,items:[]})
})

test('装配只读几何差异限制数量，不回传动态名称和任意页面属性值', () => {
  const expected=fixture(), live=fixture()
  const baseRows=expected.objects[0].object.rowsManager, liveRows=live.objects[0].object.rowsManager
  baseRows[0].UIName='privateAccount'
  liveRows[0].UIName='arbitraryLiveTitle'
  liveRows[0].detailConfig='arbitrarySource'
  liveRows[0].height=185
  liveRows[0].colsManager[0].offset={payload:'arbitraryValue'}
  for(let index=0;index<15;index++){
    const row={prototypeName:'RRow',UIName:'row'+index,KSCGUID:'k'+index.toString(16).padStart(31,'0'),
      heightStrategy:'fixedsize',height:180}
    baseRows.push(row)
    liveRows.push({...row,height:190})
  }
  const sanitize=value=>value==='privateAccount'||value==='185'?'[redacted]':value
  const result=assemblyLayoutGeometryDifferences(live,expected,sanitize)
  assert.equal(result.total,17)
  assert.equal(result.items.length,12)
  assert.deepEqual(result.items[0],{index:2,component:null,field:'height',expected:180,actual:'redacted'})
  assert.deepEqual(result.items[1],{index:3,component:'tableSlot',field:'offset',expected:null,actual:'unsupported'})
  assert.doesNotMatch(JSON.stringify(result),/privateAccount|arbitrary/)
})

test('冷读只接受同一空白原件已证明的默认层选择器', () => {
  const expected=fixture(), cold=fixture(), initialSelector=layerId('c')
  const layer=cold.objects[0], root=layer.object
  cold.currentLayer=initialSelector
  layer.KSCGUID=root.parentGUID=layerId('a')
  root.KSCGUID=kid('b')
  root.rowsManager.forEach(row=>{row.parentGUID=root.KSCGUID})
  assert.equal(assemblyLayoutFacts(cold,expected).layout_root_anchored,false)
  assert.equal(assemblyLayoutFacts(cold,expected,layerId('d')).layout_root_anchored,false)
  const verified=assemblyLayoutFacts(cold,expected,initialSelector)
  assert.equal(verified.anchor_facts.selector_matches_native_blank,true)
  assert.equal(verified.layout_node_identity,true)
  assert.equal(verified.layout_parent_identity,true)
  root.rowsManager[1].parentGUID=kid('2')
  assert.equal(assemblyLayoutFacts(cold,expected,initialSelector).layout_root_anchored,false)
})

const outputs = [
  {enable:false,key:'table.current.select.change',method:'',source:[]},
  {enable:false,key:'rowClick.dataSet.link',method:'runDataSet',source:[{dataSetLinks:[]}],condition:{enable:false,list:[]}},
  {enable:false,key:'rowRightClick.param.link',method:'',source:[{paramLinks:[]}],condition:{enable:false,list:[]}}
]
const table = uiOutputLinkList => ({prototypeName:'ElementTable',uiInputLinkList:[],uiOutputLinkList})

test('只兼容在历史原生 ElementTable 上实测的空禁用出口', () => {
  const facts = assemblyBindingFacts({dataLink:[]},[table(outputs)],[table(outputs)])
  assert.equal(facts.bindings_outputs_empty, false)
  assert.equal(facts.bindings_outputs_verified, true)
  assert.equal(facts.bindings_generated_output_count, 6)
  const wrongOwner = { ...table(outputs), prototypeName:'ElementButton' }
  assert.equal(assemblyBindingFacts({dataLink:[]},[],[wrongOwner]).bindings_outputs_verified, false)
  const duplicate = [...outputs, outputs[0]]
  assert.equal(assemblyBindingFacts({dataLink:[]},[],[table(duplicate)]).bindings_outputs_verified, false)
})

test('拒绝实际绑定、扩展字段、启用出口及非空条件', () => {
  for (const mutate of [
    value => { value.enable = true },
    value => { value.source[0].dataSetLinks.push({guid:kid('8')}) },
    value => { value.condition.list.push({guid:kid('8')}) },
    value => { value.condition.enable = true },
    value => { value.method = 'other' },
    value => { value.extra = '' }
  ]) {
    const changed = structuredClone(outputs)
    mutate(changed[1])
    const facts = assemblyBindingFacts({dataLink:[]}, [table(changed)], [table(outputs)])
    assert.equal(facts.bindings_outputs_verified, false)
    assert.equal(facts.bindings_conflicting_output_owner_count, 1)
  }
  const active = assemblyBindingFacts({dataLink:[{target:'pageVariable'}]},[],[{...table([]),uiInputLinkList:[{}]}])
  assert.equal(active.bindings_serialized_empty, false)
  assert.equal(active.bindings_inputs_empty, false)
})

test('原生日期控件的默认输入外壳必须完全空置', () => {
  const time = { date: '', dateTime: '', time: '' }
  const native = { prototypeName: 'ElementDateTimePicker', uiInputLinkList: [{
    enable: true, key: 'dateTimePicker.trigger.data', method: 'setDateTimePickerLinkData', source: [{
      belongedPage: '', dataSourceType: 0, guid: '', id: 'eceb61f3-1f8c-4efc-a73b-5dbd4ecac9d2', name: '',
      options: { dataTimeMode: 0, startTimeMode: 0, endTimeMode: 0, startTime: time, endTime: time,
        fixedDateTime: { continuousTime: '', continuousUnit: 0, dateTime: '', isContinuous: false, mode: 0, unit: 0 } }
    }, {
      belongedPage: '', dataSourceType: 0, guid: '', id: '2c9d385d-aacd-4474-90a6-b5f12296eda0', name: 'otherConfig',
      options: { content: '' }, timeLimit: 0
    }]
  }] }
  const empty = node => assemblyBindingFacts({ dataLink: [] }, [node], []).bindings_inputs_empty
  assert.equal(empty(native), true)
  for (const change of [row => { row.source[0].guid = 'linked-data' }, row => { row.source[1].options.content = 'custom' },
    row => { row.enable = false }, row => { row.source[1].id = row.source[0].id }]) {
    const changed = structuredClone(native)
    change(changed.uiInputLinkList[0])
    assert.equal(empty(changed), false)
  }
  assert.equal(empty({ ...native, prototypeName: 'ElementInput' }), false)
})

test('支持历史原生按钮及当前版表格和已留证的单元格点击空出口', () => {
  const button = {prototypeName:'ElementButton',uiOutputLinkList:[{
    enable:false,key:'button.trigger.dataSetOutput',method:'setButtonOutputData',
    source:[{id:'id-1792079813970',name:'dataSetLink',guid:'',belongedPage:'',options:{dataSetLinks:[]}}]
  }]}
  const currentTable = table([
    {...outputs[0],source:[{prop:'',link:''}]},
    {enable:false,key:'cellClick.trigger.pageJump',method:'pageJump',source:[]}
  ])
  const known = assemblyBindingFacts({dataLink:[]},[button],[currentTable])
  assert.equal(known.bindings_outputs_verified,true)
  assert.equal(known.bindings_generated_output_count,3)
  assert.deepEqual(known.binding_shape_facts.map(({side,owner,rows,recognized})=>({side,owner,rows,recognized})), [
    {side:'stored',owner:'ElementButton',rows:1,recognized:1},
    {side:'registered',owner:'ElementTable',rows:2,recognized:2}
  ])
  for(const mutate of [
    row=>{row.source[0].guid=kid('1')}, row=>{row.source[0].belongedPage='anotherPage'},
    row=>{row.source[0].options.dataSetLinks.push({guid:kid('1')})},
    row=>{row.source[0].id='manual-id'}, row=>{row.label='未验证的字段'}
  ]){
    const modified=structuredClone(button)
    mutate(modified.uiOutputLinkList[0])
    assert.equal(assemblyBindingFacts({dataLink:[]},[modified],[]).bindings_outputs_verified,false)
  }
  currentTable.uiOutputLinkList[0].source[0].prop='testBinding'
  currentTable.uiOutputLinkList[0].label='未验证的字段'
  const conflict=assemblyBindingFacts({dataLink:[]},[],[currentTable]).binding_shape_facts[0]
  assert.equal(conflict.source_conflicts,1)
  assert.equal(conflict.label_fields,1)
  assert.equal(conflict.extra_fields,1)
  assert.equal(JSON.stringify(conflict).includes('testBinding'),false)
})

test('已保存诊断只读本次重开帧，能区分表配置一致与存储源码格式差异', async () => {
  const layout = fixture()
  const data = fixture()
  const stored = {prototypeName:'ElementTable',UIName:'private_table',KSCGUID:kid('7'),parentGUID:kid('4'),
    detailConfig:'this.table( {"columns":[{"label":"任务"}]} );'}
  const registered = {...stored,detailConfig:'this.table({"columns":[{"label":"任务"}]});'}
  data.objects[0].object.rowsManager[0].colsManager[0].object.push(stored)
  const authority = {platform_id:'55',page_guid:'file-guid',page_model_id:'15',page_model_guid:'model-guid',
    page_name:'private page',parent_guid:'parent-guid',
    saved_inspection:{frame_id:'after',previous_frame_id:'before',saved_sha256:'a'.repeat(64),
      section_sha256:Object.fromEntries(['controls','variables','events','tables','page_size','layout'].map(key=>[key,'a'.repeat(64)]))}}
  const runtime = {identity:{},document:[1,2],point:{x:1,y:1},data}
  const assets = {layout,controls:[stored],variables:[],native:[],nativeBindings:new Map(),inputs:[],events:[{file:'fixture',component:null,event:'创建时',source:'private-script',sourceSha256:'a'.repeat(64)}],
    configurations:[{component:stored.UIName,source:registered.detailConfig,configuration:{columns:[{label:'任务'}]}}]}
  let checks=0, mainReads=0
  const page = {
    state:()=>({}),dialog:()=>null,frameOwnerHit:async()=>({}),
    frameList:async()=>[{id:'after',url:'https://fixture.test/preview'}],
    evaluateInFrame:async(frame,script)=>{
      assert.equal(frame,'after')
      if(script.includes('const opened=dialogs();')){mainReads++;return runtime}
      if(script.includes('const registered=[...v.comMap'))return {components:[{...registered,registryKey:stored.UIName}],variables:[]}
      if(script.includes('const handles=storeNodes'))return {components:[registered],variables:[],links:[]}
      if(script.includes('return [(()=>'))return [{state:'verified'}]
      assert.fail('意外的脚本派发')
    }
  }
  const call=(a,ticket)=>runPageAssembly(page,{},'https://fixture.test',a,'inspect-saved',ticket,async()=>{checks++},async()=>assets,()=>[])
  const inspection=await call(authority)
  assert.equal(inspection.frame_id,'after')
  assert.equal(inspection.diagnostics.strict_error,'page_assembly_table_unverified')
  assert.equal(inspection.diagnostics.controls[0].stored_table_config,true)
  assert.equal(inspection.diagnostics.controls[0].registered_table_config,true)
  assert.equal(inspection.diagnostics.controls[0].table_sources_equal,false)
  assert.equal(inspection.diagnostics.section_matches.tables,false)
  assert.equal(inspection.diagnostics.observed_sha256,null)
  assert.doesNotMatch(JSON.stringify(inspection.diagnostics),/private|this\.table/)
  assert.equal(checks,2)
  assert.equal(mainReads,2)
  await assert.rejects(call({...authority,saved_inspection:{...authority.saved_inspection,frame_id:'other'}}),
    error=>error.code==='page_assembly_cold_editor_required')
  await assert.rejects(call(authority,'armed-ticket'),error=>error.code==='page_assembly_cold_editor_required')
})

test('冷读按冻结顺序只报告首个控件及两侧差异，不输出值', async () => {
  const layout=fixture(), data=fixture()
  const input=(digit, name)=>({prototypeName:'ElementInput',UIName:name,KSCGUID:kid(digit),parentGUID:kid('4'),
    objectType:2,elementuiType:'ElementInput',type:'text',placeholder:'私域内容',value:'',
    id:'UI_'+digit.repeat(32)})
  const first=input('6','first'), second=input('7','second')
  const {id:_nativeId,...missingId}=first
  const serializedFirst={...first,placeholder:'存储侧更改'}
  const serializedSecond={...second,placeholder:'后续更改'}
  data.objects[0].object.rowsManager[0].colsManager[0].object.push(serializedFirst,serializedSecond)
  const authority={platform_id:'55',page_guid:'file-guid',page_model_id:'15',page_model_guid:'model-guid',
    page_name:'private page',parent_guid:'parent-guid',
    saved_inspection:{frame_id:'after',previous_frame_id:'before',saved_sha256:'a'.repeat(64)}}
  const page={
    state:()=>({}),dialog:()=>null,frameOwnerHit:async()=>({}),
    frameList:async()=>[{id:'after',url:'https://fixture.test/preview'}],
    evaluateInFrame:async(_frame,script)=>{
      if(script.includes('const opened=dialogs();'))return {identity:{},document:[1,2],point:{x:1,y:1},data}
      if(script.includes('const registered=[...v.comMap'))return {
        components:[{...missingId,registryKey:first.UIName},{...second,registryKey:second.UIName}],variables:[]}
      if(script.includes('const handles=storeNodes'))return {components:[missingId,second],variables:[],links:[]}
      if(script.includes('return [];'))return []
      assert.fail('意外的脚本派发')
    }
  }
  const assets={layout,controls:[first,second],variables:[],native:[],nativeBindings:new Map(),inputs:[],events:[],configurations:[]}
  const result=await runPageAssembly(page,{},'https://fixture.test',authority,'inspect-saved',undefined,async(dispatch)=>{
    assert.equal(dispatch,undefined)
  },async()=>assets,()=>[])
  assert.equal(result.diagnostics.strict_error,'page_assembly_content_conflict')
  assert.deepEqual(result.diagnostics.first_control_difference,{index:0,kind:'ElementInput',registered:['id'],
    stored:['placeholder'],input_id:'unavailable',response:{observed:0,document_bound:0,body_available:0,page_packet:0}})
  assert.deepEqual(result.diagnostics.control_differences,[
    {index:0,kind:'ElementInput',registered:['id'],stored:['placeholder']},
    {index:1,kind:'ElementInput',registered:[],stored:['placeholder']}
  ])
  assert.doesNotMatch(JSON.stringify(result.diagnostics),/私域内容|存储侧更改|后续更改|UI_6666/)
})
