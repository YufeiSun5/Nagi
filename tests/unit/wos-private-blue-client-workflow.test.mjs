import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createOperationHandler, operationTools, workflowNumber } from '../../scripts/workflow-plugins/wos_private_blue_client.mjs'

const tool = operationTools[0].name
const id = index => `12345678-90ab-4cde-8abc-${String(index).padStart(12,'0')}`
const lease = { task_path:'wos4-artifacts/tasks/独立AU', session:'slot2', owner:'开发者_role', context_id:'context',
  lease_id:'lease', generation:1, slot_id:id(1), page_id:id(2) }
const call = async (handle, fields) => JSON.parse((await handle({name:tool,arguments:{...lease,...fields}})).content[0].text)

test('NAGI-006 启用固定宿主命令并把客户端原票传到现有入口', async () => {
  const calls=[]
  const handle=createOperationHandler('/ignored',{resolveWorkspace:async()=>'/managed',run:async(file,argv,options)=>{
    calls.push({file,argv,options})
    return {stdout:'{"status":"observed-native","releaseAuthority":false}'}
  }})
  assert.equal(workflowNumber,'NAGI-006')
  const result=await call(handle,{action:'observe-client-create',operation_id:id(3)})
  assert.equal(result.status,'observed-native')
  assert.equal(result.releaseAuthority,false)
  assert.equal(calls.length,1)
  assert.equal(calls[0].file,'/managed/wos4-artifacts/scripts/wos4')
  assert.deepEqual(calls[0].argv.slice(0,4),['--repo-root','/managed','private-blue-release','observe-client-create'])
  assert.deepEqual(calls[0].argv.slice(-2),['--operation-id',id(3)])
  assert.ok(calls[0].argv.includes('--nagi-slot-id'))
})

test('拒绝调用者改根目录、公共操作参数、漏原票和任意游标', async () => {
  const handle=createOperationHandler('/ignored',{resolveWorkspace:async()=>assert.fail('不应访问工作区')})
  for (const fields of [{action:'check',workspace:'/other'}, {action:'publish',allowEveryone:true},
    {action:'create-client'}, {action:'prepare-role-bind'}, {action:'verify-role-bind',operation_id:id(3),role:'开发'},
    {action:'observe-client-inventory',after:-1}, {action:'check',task_path:'wos4-artifacts/tasks/..'}]) {
    const result=await call(handle,fields)
    assert.equal(result.status,'blocked')
    assert.equal(result.siteActionsDispatched,0)
  }
})

test('角色绑定准备和验票仅携带工作区受管租约与原票', async () => {
  const calls = []
  const handle = createOperationHandler('/ignored', {resolveWorkspace:async()=>'/managed',run:async(_,argv)=>{
    calls.push(argv)
    return {stdout:'{"status":"role-binding-write-candidate","siteActionsDispatched":0,"releaseAuthority":false}'}
  }})
  for (const action of ['prepare-role-bind','observe-role-bind','verify-role-bind']) {
    const result = await call(handle, {action,operation_id:id(3)})
    assert.equal(result.siteActionsDispatched, 0)
    assert.equal(result.releaseAuthority, false)
    assert.deepEqual(calls.at(-1).slice(2,4), ['private-blue-release',action])
    assert.deepEqual(calls.at(-1).slice(-2), ['--operation-id',id(3)])
  }
})

test('画面挂接核验同时要求原票及原生游标，只调用一次只读宿主入口', async () => {
  const calls = []
  const handle = createOperationHandler('/ignored', {resolveWorkspace:async()=>'/managed',run:async(_,argv)=>{
    calls.push(argv)
    return {stdout:'{"status":"native-screen-bind-receipts-observed","siteActionsDispatched":0,"releaseAuthority":false}'}
  }})
  const action = 'observe-screen-bind'
  assert.equal((await call(handle, {action, operation_id:id(3)})).status, 'blocked')
  assert.equal((await call(handle, {action, after:10})).status, 'blocked')
  assert.equal((await call(handle, {action, operation_id:id(3), after:10})).status, 'native-screen-bind-receipts-observed')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].slice(2,4), ['private-blue-release', action])
  assert.deepEqual(calls[0].slice(-4), ['--operation-id', id(3), '--after', '10'])
})

test('确认前的静航原生勾选核验只转交固定原票', async () => {
  const calls = []
  const handle = createOperationHandler('/ignored', {resolveWorkspace:async()=>'/managed',run:async(_,argv)=>{
    calls.push(argv)
    return {stdout:'{"status":"native-screen-bind-selection-verified","siteActionsDispatched":0}'}
  }})
  const action = 'inspect-screen-bind-selection'
  assert.equal((await call(handle, {action})).status, 'blocked')
  assert.equal((await call(handle, {action, operation_id:id(3), after:10})).status, 'blocked')
  const result = await call(handle, {action, operation_id:id(3)})
  assert.equal(result.status, 'native-screen-bind-selection-verified')
  assert.equal(result.siteActionsDispatched, 0)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].slice(2,4), ['private-blue-release', action])
  assert.deepEqual(calls[0].slice(-2), ['--operation-id', id(3)])
})

test('原生确认由宿主分配游标并保持一次调用，未知状态按原票处理', async () => {
  const calls = []
  const handle = createOperationHandler('/ignored', {resolveWorkspace:async()=>'/managed',run:async(_,argv)=>{
    calls.push(argv)
    return {stdout:'{"status":"native-screen-bind-confirmation-unknown","afterSeq":52}'}
  }})
  const action = 'confirm-screen-bind'
  assert.equal((await call(handle, {action, operation_id:id(3), after:15})).status, 'blocked')
  assert.equal((await call(handle, {action, operation_id:id(3)})).afterSeq, 52)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].slice(-2), ['--operation-id', id(3)])
})

test('宿主原生门禁拒绝和无回执分别保留，不重放', async () => {
  let calls=0
  const handle=createOperationHandler('/ignored',{resolveWorkspace:async()=>'/managed',run:async()=>{
    const error=new Error('native failure')
    if (++calls===1) error.stdout='{"status":"blocked","reason":"private_release_native_owner_role_unverified"}'
    throw error
  }})
  assert.equal((await call(handle,{action:'open',operation_id:id(3)})).reason,'private_release_native_owner_role_unverified')
  assert.equal((await call(handle,{action:'create-client',operation_id:id(3)})).status,'host-outcome-unknown')
  assert.equal(calls,2)
})
