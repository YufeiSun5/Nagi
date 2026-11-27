import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import type { Page } from '../../src/browser/page'
import { runTableExperiment, tableAuthority } from '../../src/sites/wos-table-experiment.ts'
import { WriteGate } from '../../src/slots/write-gate.ts'

const types = ['Bool','Int8','Int16','Int32','Int64','Uint8','Uint16','Uint32','Uint64',
  'Float','Double','Decimal','String','Blob','DateTime']
const samples = ['true','-8','-16','-32','-9007199254740993','8','16','32','9007199254740993',
  '1.25','2.125','123','样例','blob 样例','2026-11-20 10:30:45']
const fields = types.map((type, i) => ({type, name: 'sample_' + type.toLowerCase(), value: samples[i], description: type}))
const permit = tableAuthority.parse({group:'盛云_孙宇飞_根组', parent_model:'测试模型',
  parent_guid:'560ed6c1-d34a-4ac2-8707-035a6699e58c', parent_id:'288230376151730751',
  table_name:'NativeSamples', description:'样例', form:'计划', non_production:true, fields})
const origin = 'http://127.0.0.1:41000'
const ticket = 'a'.repeat(32)

test('表实验授权固定根组、计划形态、非生产及唯一类型，保留宽整数文本', () => {
  assert.equal(permit.fields[8].value, '9007199254740993')
  for (const input of [
    {...permit, group:'其他组'}, {...permit, form:'实时'}, {...permit, non_production:false},
    {...permit, fields:[...fields.slice(0,-1), {...fields[0], name:'different'}]},
    {...permit, fields:[...fields.slice(0,-1), {...fields[14], value:'2026-11-20'}]}
  ]) assert.equal(tableAuthority.safeParse(input).success, false)
})

type Control = {key:string; row?:string; value?:string; selectText?:boolean}

// 在无 HTTP 监听环境下模拟 CDP 和异步原生读回。完整 MCP 与 Chromium 另由应用夹具验证。
function fixture(options: {business?:boolean; extra?:string; blockedFrame?:boolean; wrongParent?:boolean; extraSample?:boolean} = {}) {
  const labels = [...types,...(options.extra?[options.extra]:[])]
  const authority = options.business ? tableAuthority.parse({...permit,field_profile:'business',fields:[
    {...fields[12],name:'orderNo'}, {...fields[12],name:'equipment'}, {...fields[3],name:'minutes'}
  ]}) : options.extraSample && options.extra ? tableAuthority.parse({...permit, fields:[...fields,
    {name:'sample_extra',type:options.extra,value:'00:00:15',description:'原生新增类型'}]}) : permit
  const calls: string[] = []
  let view = 'list'
  let exists = false
  let selected: Control | undefined
  const form = {parent:true,kind:false,shape:'实时',createObject:true,table:'',description:''}
  const rows = [{name:'createObject',type:'Bool',value:'false',description:'',native_type:1}]
  const scope = {name:'fixture',document:1,surface:{x:20,y:20}}
  let day = '', time = ''
  const getRow = (row?: string) => rows.find(item=>item.name===row)!
  const page = {
    dialog: () => null,
    state: () => ({}),
    frameList: async () => [{id:'a',url:origin}],
    frameOwnerHit: async (_frame:string,_origin:string,point:{x:number;y:number}) => options.blockedFrame ? {code:'obscured'} : {point},
    evaluateInFrame: async (_frame:string, script:string) => {
      new vm.Script(script)
      const input = script.match(/, action = (.*), expected = /)?.[1]
      const action = JSON.parse(input ?? 'null') as Control | null
      if (action) selected = action
      return {
        group:permit.group,parent:!options.wrongParent,
        list:view==='list'||view==='form' ? {...scope,complete:true,count:Number(exists),target:Number(exists),planned:exists} : undefined,
        form:view==='form' ? {...scope,...form} : undefined,
        members:view==='members' ? {...scope,rows:structuredClone(rows),total:rows.length,plan:true,sameMount:false} : undefined,
        target:action ? {x:20,y:20} : undefined, selected:action?.selectText,
        options:action?.key==='type-option' ? labels : ['true','false','计划']
      }
    },
    point: async () => {
      const action = selected!
      calls.push(action.key)
      switch (action.key) {
        case 'new': view='form'; break
        case 'kind': form.kind=true; break
        case 'form-option': form.shape=action.value!; break
        case 'uncheck': form.createObject=false; break
        case 'confirm': exists=true; view='list'; break
        case 'open': view='members'; break
        case 'back': view='list'; break
        case 'add': rows.push({name:'成员'+rows.length,type:'String',value:'',description:'',native_type:13}); break
        case 'type-option':
          getRow(action.row).type=action.value!
          getRow(action.row).native_type=labels.indexOf(action.value!)+1
          break
        case 'bool-option': getRow(action.row).value=action.value!; break
        case 'date-confirm': getRow(action.row).value=day+' '+time; break
      }
    },
    type: async (value:string) => {
      const action = selected!
      switch (action.key) {
        case 'table': form.table=value; break
        case 'description': form.description=value; break
        case 'rename': getRow(action.row).name=value; break
        case 'describe': getRow(action.row).description=value; break
        case 'value': getRow(action.row).value=value; break
        case 'date-day': day=value; break
        case 'date-time': time=value; break
      }
    },
    key: async (key:string) => { assert.equal(key,'Tab') }
  } as unknown as Page
  let dispatches = 0
  const gate = new WriteGate()
  const run = (mode:'inspect'|'create'|'observe', token=ticket) => gate.write(() =>
    runTableExperiment(page,origin,authority,mode,mode==='inspect'?undefined:token,async dispatch => {
      if (dispatch) dispatches++
    }))
  return { calls, run, gate, dispatches:()=>dispatches }
}

test('业务表按实际需要建列，同类型列分别冷读', async () => {
  const context = fixture({business:true})
  const result = await context.run('create')
  assert.equal(result.status,'verified')
  assert.ok('rows' in result && result.rows)
  assert.deepEqual(result.rows.filter(row=>row.name!=='createObject').map(row=>row.name),
    ['orderNo','equipment','minutes'])
  assert.equal(context.dispatches(),1)
})

test('15 种字段样例逐列核对，重开读回后原票观察不写，重放和人工控制均被拦截', async () => {
  const context = fixture()
  const before = await context.run('inspect')
  assert.equal(before.status,'absent')
  assert.equal(context.calls.length,0)
  const created = await context.run('create')
  assert.equal(created.status,'verified')
  assert.ok('native_types' in created)
  assert.deepEqual(created.native_types,types)
  assert.deepEqual(created.rows?.slice(1).map(({native_type,...row})=>row),fields)
  assert.equal(context.dispatches(),1)
  assert.equal(context.calls.filter(call=>call==='open').length,2)
  assert.equal(context.calls.filter(call=>call==='add').length,15)
  const writes = context.calls.length
  await assert.rejects(context.run('create'),{code:'table_experiment_already_attempted'})
  assert.ok('timings_ms' in created)
  const {timings_ms, total_ms, ...proof} = created
  assert.ok(timings_ms.cold_reopen >= 0 && total_ms >= 0)
  assert.deepEqual(await context.run('observe'),proof)
  assert.deepEqual(await context.run('observe','b'.repeat(32)),{status:'outcome_unknown'})
  assert.equal(context.calls.length,writes)
  context.gate.controller='human'
  assert.deepEqual(await context.run('observe'),proof)
  await assert.rejects(context.run('create'),{code:'table_experiment_already_attempted'})
  context.gate.controller='handover'
  await assert.rejects(context.run('create'),{code:'control_unavailable'})
  await assert.rejects(context.run('observe'),{code:'control_unavailable'})
})

test('父模型或 frame 证据不完整阻断派发，缺失原生类型记录部分状态且不得重试', async () => {
  for (const [settings,code] of [
    [{wrongParent:true},'table_experiment_parent_unverified'],
    [{blockedFrame:true},'table_experiment_baseline_unverified']
  ] as const) {
    const context = fixture(settings)
    await assert.rejects(context.run('create'),{code})
    assert.equal(context.calls.length,0)
    assert.equal(context.dispatches(),0)
  }
  const context=fixture({extra:'TimeSpan'})
  const result=await context.run('create')
  assert.equal(result.status,'outcome_unknown')
  assert.ok('reason' in result)
  assert.equal(result.reason,'table_experiment_type_coverage')
  assert.equal(context.dispatches(),1)
  const actions = context.calls.length
  assert.equal((await context.run('observe')).status,'outcome_unknown')
  await assert.rejects(context.run('create'),{code:'table_experiment_already_attempted'})
  assert.equal(context.calls.length,actions)
})

test('宿主提供原生新增类型的样例时继续写入并核对重开类型编号', async () => {
  const context = fixture({extra:'TimeSpan',extraSample:true})
  const result = await context.run('create')
  assert.equal(result.status,'verified')
  assert.ok('native_types' in result)
  assert.deepEqual(result.native_types,[...types,'TimeSpan'])
  assert.equal(result.rows?.at(-1)?.native_type,16)
  assert.equal(result.rows?.at(-1)?.value,'00:00:15')
})

test('注入脚本从原生变量与中文分页读空列表，部分分页不证明目标不存在', async () => {
  class Element {
    innerText = ''
    __vue__?: object
    selectors = new Map<string, Element[]>()
    owner?: Element
    name: string
    constructor(name = '') { this.name = name }
    getAttribute() { return this.name }
    getClientRects() { return [1] }
    checkVisibility() { return true }
    closest() { return this.owner }
    getBoundingClientRect() { return {left:0,top:0,right:300,bottom:200} }
    querySelectorAll(selector:string) { return this.selectors.get(selector) ?? [] }
  }
  const native = (name:string, vars: Record<string,unknown>) => {
    const element = new Element(name)
    element.__vue__ = {variableMng:{getAll:()=>Object.entries(vars).map(([varName,value]) =>
      ({objectToJson:()=>({varName}),getValue:()=>value}))}}
    return element
  }
  const document = new Element()
  const shell = new Element('建模系统_框架页面')
  const tab = new Element()
  tab.innerText = permit.parent_model
  const groupGuid = '1a028c48-e4d0-44b2-9d85-3dc544f6d1e3'
  const groupData = {'当前模型分组名称':permit.group,'当前模型分组guid':groupGuid}
  const group = native('管控单元建模',groupData)
  const tabPage = new Element(permit.parent_model)
  const identity = {'数字孪生建模时空仓库Name':permit.parent_model,
    '数字孪生建模时空仓库GUID':permit.parent_guid,'数字孪生建模时空仓库ID':permit.parent_id,'分组GUID':groupGuid}
  const model = new Element('数字孪生模型编辑_框架页面')
  const modelState = native('',identity)
  modelState.owner = model
  const listData = {'当前数字孪生模型仓库GUID':permit.parent_guid,'全部模型成员信息':[]}
  const list = native(permit.parent_guid+'业务数据建模_框架页面',listData)
  const total = new Element()
  list.selectors.set('.el-pagination__total',[total])
  model.selectors.set('*',[modelState])
  tabPage.selectors.set('[page-name]',[model,list])
  shell.selectors.set('[role=tab].is-active',[tab])
  shell.selectors.set('[page-name]',[group,tabPage,model,list])
  document.selectors.set('[page-name]',[shell,tabPage,model,list])
  const page = {
    dialog:()=>null, state:()=>({}), frameList:async()=>[{id:'fixture',url:origin}],
    frameOwnerHit:async (_frame:string,_origin:string,point:object)=>({point}),
    evaluateInFrame:async (_frame:string,script:string)=>vm.runInNewContext(script,{
      document:Object.assign(document,{documentElement:{clientWidth:900,clientHeight:600}}),
      location:{origin},performance:{timeOrigin:11}
    })
  } as unknown as Page
  const inspect = () => runTableExperiment(page,origin,permit,'inspect',undefined,async()=>{})
  total.innerText='共 0 条'
  assert.equal((await inspect()).status,'absent')
  list.name = 'remounted业务数据建模_框架页面'
  assert.equal((await inspect()).status,'absent')
  listData['当前数字孪生模型仓库GUID'] = 'wrong'
  await assert.rejects(inspect(),{code:'table_experiment_baseline_unverified'})
  listData['当前数字孪生模型仓库GUID'] = permit.parent_guid
  const duplicate = native('另一个前缀业务数据建模_框架页面',listData)
  tabPage.selectors.set('[page-name]',[model,list,duplicate])
  document.selectors.set('[page-name]',[shell,tabPage,model,list,duplicate])
  await assert.rejects(inspect(),{code:'table_experiment_surface_blocked'})
  tabPage.selectors.set('[page-name]',[model,list])
  document.selectors.set('[page-name]',[shell,tabPage,model,list])
  for (const key of ['数字孪生建模时空仓库Name','数字孪生建模时空仓库GUID','数字孪生建模时空仓库ID','分组GUID'] as const) {
    const original = identity[key]
    identity[key] = 'wrong'
    await assert.rejects(inspect(),{code:'table_experiment_parent_unverified'})
    identity[key] = original
  }
  tab.innerText = permit.parent_model + '后缀'
  await assert.rejects(inspect(),{code:'table_experiment_parent_unverified'})
  tab.innerText = permit.parent_model
  model.selectors.set('*',[])
  await assert.rejects(inspect(),{code:'table_experiment_parent_unverified'})
  model.selectors.set('*',[modelState])
  total.innerText='共 100 条'
  await assert.rejects(inspect(),{code:'table_experiment_baseline_unverified'})
})
