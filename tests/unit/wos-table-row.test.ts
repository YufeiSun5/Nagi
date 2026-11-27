import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import type { Page, SocketFrameObservation } from '../../src/browser/page.ts'
import { runTableExperiment, tableAuthority, tableMode } from '../../src/sites/wos-table-experiment.ts'
import type { z } from 'zod'
import { rowField, rowValue, stageNativeRow, type RowField, type RowTest } from '../../src/sites/wos-table-row.ts'

const first: RowTest = {
  before:{name:'probeLabel',type:'String',value:'private-variable-baseline',description:'隔离字段原始描述'},
  after:{name:'probeMetricOne',type:'Int32',value:'37',description:'组件原生命令四项验证'}
}
const second: RowTest = {
  before:{name:'stationOffset',type:'Int16',value:'-24',description:'工位偏移'},
  after:{name:'stationScale',type:'Double',value:'2.75',description:'工位比例'}
}
const defaultBool: RowTest = {
  before:{name:'成员3',type:'Bool',value:'false',description:''},
  after:{name:'newFlagLabel',type:'String',value:'private-variable-baseline',description:'原生默认行四项验证'}
}

function component(test:RowTest, index:number, beforeType:number, afterType:number) {
  const callback = () => assert.fail('单行写入不应调用值编辑器的失焦回调')
  const row=(field:RowField,rowIndex:string) => ({
    rowIndex,name:field.name,valuetype:beforeType,description:field.description,
    value:beforeType===1 ? {type:'select',value:field.value==='true',blur:callback} :
      {type:'input',uiType:'text',value:field.value,blur:callback},
    unit:{value:0},defaultenable:false
  })
  const rows=Array.from({length:index===0?2:106},(_,position)=>
    row(position===index?test.before:{...test.before,name:'neighbor_'+position},String(position+1)))
  const baseline=rows.map(item=>JSON.parse(JSON.stringify(item)))
  let snapshot: unknown, enabled=false, commands=0
  const patches: Array<string|number>=[]
  const page=index===0?1:2, pages=index===0?1:3
  const table = {
    GetData:()=>rows,
    GetCurrentPageData:()=>rows.slice((page-1)*50,page*50),
    UpdateRow:({rowIndex,rowData}:Parameters<NonNullable<Parameters<typeof stageNativeRow>[0]>['UpdateRow']>[0])=>{
      patches.push(rowIndex)
      Object.assign(rows.find(item=>item.rowIndex===rowIndex)!,rowData)
    }
  }
  const oldVariable={getValue:()=>snapshot,setValue:(value:unknown)=>{snapshot=value}}
  const command={getValue:()=>enabled,setValue:(value:unknown)=>{
    assert.equal(typeof value,'boolean')
    assert.equal((snapshot as {rowIndex:string}).rowIndex,String(index+1))
    assert.equal(rows[index].name,test.after.name)
    enabled=Boolean(value)
    commands++
  }}
  const preview = (visible:boolean, dispatch=false) =>
    stageNativeRow(table,oldVariable,command,baseline,test,beforeType,afterType,visible,page,pages,dispatch)
  return {table, oldVariable, command, baseline, rows, callback, patches, preview,
    snapshot:()=>snapshot, commands:()=>commands}
}

test('单个现有字段四项修改只更新一次原生行并触发一次命令', () => {
  const scope=component(first,0,13,4)
  assert.deepEqual(scope.preview(true),{stage:'ready',index:'1',page:1,pages:1})
  assert.equal(scope.commands(),0)
  assert.deepEqual(scope.patches,[])
  assert.deepEqual(scope.preview(true,true),{stage:'command_set',index:'1',page:1,pages:1})
  assert.deepEqual(scope.patches,['1'])
  assert.equal(scope.commands(),1)
  assert.deepEqual(scope.snapshot(),scope.baseline[0])
  assert.equal(scope.rows[0].valuetype,4)
  assert.equal(scope.rows[0].value.value,'37')
  assert.equal(scope.rows[0].value.blur,scope.callback)
  assert.equal(scope.rows[0].defaultenable,false)
  assert.equal(scope.rows[0].unit.value,0)
  assert.equal(scope.rows[1].name,'neighbor_1')
})

test('独立工位样本第二页实际行索引 58 参与更新，页内第八行不会误写首屏', () => {
  const scope=component(second,57,3,11)
  const stage=vm.runInNewContext('('+stageNativeRow.toString()+')') as typeof stageNativeRow
  assert.equal(scope.preview(false,true).stage,'target_page')
  assert.equal(scope.commands(),0)
  const result=stage(scope.table,scope.oldVariable,scope.command,scope.baseline,second,3,11,true,2,3,true)
  assert.equal(result.stage,'command_set')
  assert.equal(result.index,'58')
  assert.deepEqual(scope.patches,['58'])
  assert.equal(scope.rows[7].name,'neighbor_7')
  assert.equal(scope.rows[6].description,'工位偏移')
  assert.equal(scope.rows[57].value.blur,scope.callback)
  assert.equal(scope.rows[57].value.value,'2.75')
  assert.equal(scope.commands(),1)
})

test('检查拒绝错行索引、索引碰撞、重名、系统名与越界值', () => {
  for (const invalidate of [
    (scope:ReturnType<typeof component>)=>{scope.baseline[0].rowIndex='3'},
    (scope:ReturnType<typeof component>)=>{scope.rows[1].rowIndex='1'},
    (scope:ReturnType<typeof component>)=>{scope.rows[1].name=first.after.name.toUpperCase()}
  ]) {
    const scope=component(first,0,13,4)
    invalidate(scope)
    assert.equal(scope.preview(true,true).stage,'row_identity')
    assert.equal(scope.commands(),0)
    assert.deepEqual(scope.patches,[])
  }
  for (const field of [{...first.before,name:'createObject'},{...first.before,name:'KindIndex'},
    {...first.after,value:'2147483648'},{...first.after,type:'Bool',value:'1'}])
    assert.equal(rowField.safeParse(field).success,false)
  assert.equal(rowValue(second.after),2.75)
})

test('原生新建 Bool 行可以用同一次命令改成文本字段', () => {
  const change=defaultBool
  assert.equal(rowValue(change.before),false)
  const scope=component(change,0,1,13)
  assert.equal(scope.preview(true).stage,'ready')
  assert.equal(scope.preview(true,true).stage,'command_set')
  assert.equal(scope.commands(),1)
  assert.equal(scope.rows[0].value.type,'input')
  assert.equal(scope.rows[0].value.value,change.after.value)
  assert.deepEqual(scope.snapshot(),scope.baseline[0])
})

test('独立第二页文本行支持平台重包装 Bool 选项，且保持原有选项及回调', () => {
  const change:RowTest = {
    before:{name:'inspectionResult',type:'String',value:'',description:''},
    after:{name:'inspectionPassed',type:'Bool',value:'true',description:'巡检状态'},
    expected_page:2
  }
  const options=[{label:'true',value:true},{label:'false',value:false}]
  for (const wrongOptions of [false,true]) {
    const scope=component(change,57,13,1)
    Object.assign(scope.rows[0], {valuetype:1,value:{type:'select',value:false,data:options,change:scope.callback}})
    const update=scope.table.UpdateRow
    scope.table.UpdateRow=({rowIndex,rowData})=>{
      if (rowData.value?.type==='select') {
        const copied=options.map(option=>({...option}))
        if (wrongOptions) copied[0].value=false
        rowData={...rowData,value:{...rowData.value,data:copied} as typeof rowData.value}
      }
      update({rowIndex,rowData})
    }
    const stage=scope.preview(true,true)
    assert.equal(stage.index,'58')
    assert.equal(stage.stage,wrongOptions?'component_readback':'command_set')
    assert.equal(stage.detail,wrongOptions?'editor_config':undefined)
    assert.equal(scope.commands(),wrongOptions?0:1)
    assert.equal(scope.rows[57].name,wrongOptions?change.before.name:change.after.name)
    assert.equal(scope.rows[57].value.value,wrongOptions?'':true)
    assert.equal(scope.rows[0].name,'neighbor_0')
  }
})

test('默认中文名和空描述、完整多页基线只由单行权限接受', () => {
  const authority={group:'盛云_孙宇飞_根组',parent_guid:'560ed6c1-d34a-4ac2-8707-035a6699e58c',
    parent_model:'隔离模型',parent_id:'288230376151730751',table_name:'分页实测',description:'隔离回归',
    form:'计划',non_production:true,field_profile:'business',row_test:{...defaultBool,expected_page:2},
    fields:[defaultBool.before,...Array.from({length:104},(_,i)=>({name:'fixture_'+i,type:'String',value:'',description:''}))]}
  assert.equal(tableAuthority.safeParse(authority).success,true)
  assert.equal(tableAuthority.safeParse({...authority,row_test:undefined}).success,false)
  assert.equal(tableAuthority.safeParse({...authority,row_test:{...authority.row_test,expected_page:0}}).success,false)
})

test('第2页授权拒绝同名可见行出现在另一个活动页', () => {
  const change={...second,expected_page:3}
  const scope=component(change,57,3,11)
  assert.equal(scope.preview(true,true).stage,'target_page')
  assert.equal(scope.commands(),0)
  assert.deepEqual(scope.patches,[])
})

test('组件更新后无法读到候选行或旧快照不生效时不翻转命令', () => {
  const scope=component(first,0,13,4)
  const original=scope.rows[0].value
  scope.table.UpdateRow=({rowData})=>Object.assign(scope.rows[0],rowData,{valuetype:13})
  assert.equal(scope.preview(true,true).stage,'component_readback')
  assert.equal(scope.rows[0].name,first.before.name)
  assert.equal(scope.rows[0].value.value,original.value)
  assert.equal(scope.rows[0].value.blur,original.blur)
  assert.equal(scope.commands(),0)
})

function socketFixture(change:RowTest, options:{wrongWrite?:boolean; duplicate?:boolean; wrongRead?:boolean} = {}) {
  const origin='http://127.0.0.1:41000', ticket='0'.repeat(32)
  const authority=tableAuthority.parse({group:'盛云_孙宇飞_根组',parent_guid:'560ed6c1-d34a-4ac2-8707-035a6699e58c',
    parent_model:'工位配置模型',parent_id:'288230376151730751',table_name:'StationCalibration',description:'校准成员',
    form:'计划',non_production:true,field_profile:'business',fields:[change.before],row_test:change})
  const scope={name:'member',document:19,surface:{x:50,y:50}}
  const nativeType=(type:string)=>({String:13,Int32:4,Int16:3,Double:11}[type]!)
  const member=(field:RowField)=>({...field,native_type:nativeType(field.type)})
  const rows=[member(change.before),{name:'neighbor',type:'String',native_type:13,value:'untouched',description:'保留行'}]
  const after=[rows[1],member(change.after)]
  const buildWire=(value:unknown):unknown=>{
    if (Array.isArray(value)) return {valueArrayValue:{values:value.map(buildWire)}}
    if (value && typeof value==='object') return {stringDictionaryValue:{keyValueList:
      Object.entries(value).map(([key,item])=>({key,value:buildWire(item)}))}}
    return typeof value==='number'?{int32Value:value}:{stringValue:value}
  }
  let visibleRows=rows, view='members', writes=0, dispatches=0, lastAction='', seq=100
  let observer:((frame:SocketFrameObservation)=>void)|undefined
  const emit=(sent:boolean,id:number,commandID:number,packetType:number,data:object)=>{
    observer?.({sent,connection:'local-fixture',opcode:1,payload:JSON.stringify({header:{requestID:id,commandID,packetType},data}),
      diagnostic:{seq:++seq,at:new Date().toISOString()}} as SocketFrameObservation)
  }
  const exchange=(id:number,funcname:string,params:object,records?:object[])=>{
    emit(true,id,28944,1,{input:buildWire({funcname,name:'业务数据建模_配置后台',identifiertype:2,params:[params]})})
    emit(false,id,28944,2,{output:buildWire({ret:0})})
    emit(false,id,28945,3,{input:buildWire({ret:0,returndata:{errorcode:'0',data:records??[]}})})
  }
  const modelKeys={equipmentspacetimeguid:authority.parent_guid,modeltype:1012}
  const page={
    dialog:()=>null,state:()=>({}),frameList:async()=>[{id:'a',url:origin}],
    frameOwnerHit:async (_frame:string,_origin:string,point:object)=>({point}),
    observeSocketFrames:(callback:typeof observer)=>{observer=callback;return ()=>{observer=undefined}},
    evaluateInFrame:async (_frame:string,script:string)=>{
      new vm.Script(script)
      const action=JSON.parse(script.match(/, action = (.*), expected = /)?.[1]??'null')?.key
      if (action) lastAction=action
      if (action==='component-row-command') {
        writes++
        const params={...modelKeys,businessobjectmodelname:authority.table_name,
          oldname:change.before.name,name:change.after.name,valuetype:nativeType(change.after.type),
          value:options.wrongWrite?999:rowValue(change.after),description:change.after.description}
        exchange(11,'IModifyBusObjModelMember',params)
        if (options.duplicate) exchange(12,'IModifyBusObjModelMember',params)
        visibleRows=after
        return {componentRow:{stage:'command_set',page:2,index:'58'}}
      }
      if (action==='component-row-inspect') return {componentRow:{stage:'ready',page:2,index:'58'}}
      return {group:authority.group,parent:true,
        members:view==='members'?{...scope,plan:true,total:visibleRows.length,rows:visibleRows,sameMount:false}:undefined,
        list:view==='list'?{...scope,complete:true,count:1,target:1,planned:true}:undefined,
        target:action?scope.surface:undefined}
    },
    point:async()=>{
      if (lastAction==='back') view='list'
      if (lastAction==='open') {
        view='members'
        exchange(22,'IQueryBusObjModelMember',{...modelKeys,modelname:authority.table_name},[
          {name:'kindIndex'},
          ...after.map(row=>({name:row.name,valuetype:row.native_type,description:row.description,
            value:row.name===change.after.name?options.wrongRead?999:rowValue(change.after):row.value}))
        ])
      }
    }
  } as unknown as Page
  const run=(mode:z.infer<typeof tableMode>,token=ticket) =>
    runTableExperiment(page,origin,authority,mode,mode==='component-row-inspect'?undefined:token,async dispatch=>{
      if (dispatch) dispatches++
    })
  return {run,writes:()=>writes,dispatches:()=>dispatches}
}

test('组件模式仅在一份写回执与独立查询双零后验证，原票只读且禁止重新派发',async()=>{
  const fixture=socketFixture(first)
  assert.equal((await fixture.run('component-row-inspect')).status,'row-ready')
  assert.equal(fixture.dispatches(),0)
  const result=await fixture.run('component-row-probe')
  assert.equal(result.status,'verified')
  assert.ok('writeReceipt' in result && 'readReceipt' in result && 'countWrites' in result)
  assert.equal(result.countWrites,1)
  assert.ok(typeof result.writeReceipt==='object' && result.writeReceipt && 'requestId' in result.writeReceipt && 'errorcode' in result.writeReceipt)
  assert.ok(typeof result.readReceipt==='object' && result.readReceipt && 'requestId' in result.readReceipt && 'ret' in result.readReceipt)
  assert.equal(result.writeReceipt.requestId,'11')
  assert.equal(result.readReceipt.requestId,'22')
  assert.equal(result.writeReceipt.errorcode,'0')
  assert.equal(result.readReceipt.ret,0)
  assert.deepEqual(await fixture.run('component-row-observe'),result)
  assert.equal((await fixture.run('component-row-observe','f'.repeat(32))).status,'outcome_unknown')
  await assert.rejects(fixture.run('component-row-probe'),{code:'table_experiment_component_row_original_ticket_required'})
  assert.equal(fixture.dispatches(),1)
  assert.equal(fixture.writes(),1)
})

test('真实形状的回执夹具拒绝参数值错、重复写及冷读值错',async t=>{
  const realNow=Date.now
  let ticks=0
  t.mock.method(Date,'now',()=>realNow()+50_000*ticks++)
  for (const [options,writes] of [[{wrongWrite:true},1],[{duplicate:true},2],[{wrongRead:true},1]] as const) {
    const fixture=socketFixture(second,options)
    const result=await fixture.run('component-row-probe')
    assert.equal(result.status,'outcome_unknown')
    assert.ok('countWrites' in result && 'readReceipt' in result)
    assert.equal(result.countWrites,writes)
    assert.equal(result.readReceipt,undefined)
    assert.equal(fixture.writes(),1)
    assert.equal(fixture.dispatches(),1)
  }
})
