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

const binary=resolve(process.env.NAGI_TEST_EXECUTABLE ?? 'dist/wos-page-create/mac-arm64/Nagi.app/Contents/MacOS/Nagi')
const evidence=resolve(process.env.NAGI_TEST_EVIDENCE ?? 'test-results/wos-page-create')
const workspace=await mkdtemp(join(tmpdir(),'nagi-page-create-'))
const wos=join(workspace,'host')
const parentGuid='560ed6c1-d34a-4ac2-8707-035a6699e58c'
const modelGuid='89dfa539-b1ba-4a99-9a51-f8542bfea617', nativeGuid='893aee06-8d3f-4507-afbf-f9348c6be9ef'
const modelID='1441151880758560180', nativeID='1441151880758560181'
const name='待办夹具', parentModel='页面资产库测试父模型', desc='同一模型内的独立测试页'
const listPage=parentGuid+'页面精灵图管理_框架页面'
const target='page-sprite:夹具组/'+parentModel+'/'+name
const ticket='1234'.repeat(8)
const baseAuthority={page_name:name,parent_model:parentModel,parent_guid:parentGuid,description:desc,page_type:'21',model_type:1005}
const modelIdentity={page_model_id:modelID,page_model_guid:modelGuid}
const payload=(keys,values)=>({keyValueList:keys.map((key,index)=>({key,value:values[index]}))})
const fields=['$name','$description','$parentguid','$label1','$label2','$label3','$auType','$webAuType']
const requests=[]
const checks=[]
let failed=true
const front=()=>execFileSync('/usr/bin/lsappinfo',['front'],{encoding:'utf8'}).trim()
const foreground=front()
const html=(child)=>'<!doctype html><meta charset=utf-8><style>body{margin:0} iframe{border:0;width:1920px;height:1080px;display:block} button,input,textarea{padding:10px} .el-table{min-height:36px} .el-pagination__total{display:inline-block} #form{position:absolute;left:400px;top:100px;background:white;width:520px;padding:30px} #page_edit_view_area{width:800px;height:500px;background:#dde4e8}</style>'+child

const listing=mode=>html(`<section id="list" page-name="${listPage}"><h1>精灵图列表</h1><button id="create">新建</button><input id="search" type="search"><div class="el-table"><div class="el-table__body-wrapper"><table><tbody id="rows"></tbody></table></div></div><span class="el-pagination__total"></span></section>
<section id="form" page-name="页面精灵图_新建" hidden><div id="pageView"></div><label>名称<input id="name" type="text"></label><label>描述<textarea id="description"></textarea></label><button id="confirm">确认</button></section>
<script>
const mode=${JSON.stringify(mode)}, list=document.querySelector('#list'), form=document.querySelector('#form'),
  rows=document.querySelector('#rows'), table=list.querySelector('.el-table'), total=list.querySelector('.el-pagination__total');
const approved=${JSON.stringify(baseAuthority)}, fields=${JSON.stringify(fields)};
const record={'$name':approved.page_name,'$id':${JSON.stringify(modelID)},'$guid':${JSON.stringify(modelGuid)}};
const values={name:'',description:''};
document.querySelector('#name').oninput=event=>{values.name=event.target.value};
document.querySelector('#description').oninput=event=>{values.description=event.target.value};
form.querySelector('#pageView').__vue__={$Variable:{currentType:'page',
 '当前数字孪生模型仓库GUID':mode==='wrong-form'?'unrelated':approved.parent_guid}};
function render(created){
  const filler=['valid','rebind'].includes(mode) && created
    ? Array.from({length:48},(_,index)=>({'$name':'其他页面 '+index,'$id':String(index+1),'$guid':record.$guid})) : [];
  const records=created?[...filler,record]:[];
  if(filler.length)Object.assign(table.querySelector('.el-table__body-wrapper').style,{height:'230px',overflow:'auto'});
  if(mode==='rebind' && created){
    const nativeScroll=Element.prototype.scrollIntoView, scroller=table.querySelector('.el-table__body-wrapper');
    Element.prototype.scrollIntoView=function(options){
      nativeScroll.call(this,options);
      if(scroller.contains(this) && scroller.scrollTop>0){
        table.__vue__.data.at(-1)['$guid']='090f4d79-90cd-4af3-95f5-825ac7992cd2';
      }
    };
  }
  table.__vue__={data:records};
  total.innerText='共 '+(mode==='incomplete'?99:records.length)+' 条';
  rows.replaceChildren();
  for(const item of records){
    const row=document.createElement('tr'); row.className='el-table__row';
    const cell=document.createElement('td');cell.innerHTML='<div class="cell"></div>';cell.firstChild.textContent=item.$name;
    const actions=document.createElement('td');const edit=document.createElement('button');edit.textContent='编辑';
    edit.onclick=()=>{const frame=document.createElement('iframe');frame.src='/native-editor?mode='+(item===record?mode:'wrong-row');document.body.append(frame);list.hidden=true};
    actions.append(edit);row.append(cell,actions);rows.append(row);
  }
}
render(mode==='duplicate');
if(mode==='filtered')document.querySelector('#search').value='旧条件';
document.querySelector('#create').onclick=()=>{form.hidden=false};
document.querySelector('#confirm').onclick=async()=>{
  if(mode==='expired') top.document.body.insertAdjacentHTML('afterbegin','<div class="el-message-box" style="position:absolute;z-index:10;background:white;padding:24px">会话失效或无法连接到云，是否退出登录页面？</div>');
  const row=[values.name,values.description,approved.parent_guid,JSON.stringify({FUType:'21',type:1005}),'','','',''];
  const data={header:{commandID:513,dataType:1001},data:{input:{keyValueList:[
      {key:'datafields',value:{stringArrayValue:{stringArray:fields}}},
      {key:'datavalues',value:{valueArray2DValue:{arrays:[{values:row.map(stringValue=>({stringValue}))}]}}}
  ]}}};
  const response=await parent.fetch('/api/v1/Create',{method:'POST',body:JSON.stringify(data),headers:{'content-type':'application/json','x-fixture-mode':mode}});
  await response.json();
  if(mode!=='expired'){render(true);form.hidden=true;}
};
</script>`)
const editor=mode=>html(`<button><i class="custom-icon-save"></i>保存</button><main id="page_edit_view_area"></main><script>
const id=${JSON.stringify(nativeID)}, guid=${JSON.stringify(nativeGuid)}, page=${JSON.stringify(name)};
document.querySelector('#page_edit_view_area').__vue__={_uid:1,storeName:{dataStore:'d',viewStore:'v'},$store:{state:{
  d:{achievements:{type:1005,FUType:'21',runModelName:page,guidVersion:{id,guid,version:0},modeldbrepository:{id:${JSON.stringify(modelID)},guid:${JSON.stringify(modelGuid)}}}},
  v:{pageData:{objects:[{prototypeName:'layer',object:{prototypeName:'RContainer'}}],linkMng:{linkList:[]},variable:[],dataLink:[],
    pageProperty:{name:page,pageSize:{width:1920,height:1080},windowStyle:'ratating'}}}
}}};
</script>`)
const server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://fixture.invalid')
  const mode=url.searchParams.get('mode') ?? 'valid'
  if (url.pathname==='/api/v1/Create' && req.method==='POST') {
    let raw='';for await(const block of req)raw+=block
    const branch=req.headers['x-fixture-mode']
    requests.push({mode:branch,request:JSON.parse(raw)})
    if(branch==='expired')await delay(150)
    const good=branch!=='unknown'
    const values=[{int32Value:good?0:1},{int32ArrayValue:{int32Array:[good?0:1]}},
      {uint64ArrayValue:{uint64Array:[modelID]}},{stringArrayValue:{stringArray:[modelGuid]}}]
    res.writeHead(200,{'content-type':'application/json'})
    res.end(JSON.stringify({header:{commandID:513},data:{output:payload(['ret','errorcodes','ids','guids'],values)}}))
    return
  }
  res.writeHead(200,{'content-type':'text/html;charset=utf-8'})
  if(url.pathname==='/list')res.end(listing(mode))
  else if(url.pathname==='/model')res.end(html(`<iframe src="/list?mode=${mode}"></iframe>`))
  else if(url.pathname==='/native-editor')res.end(editor(mode))
  else res.end(html(`<script>sessionStorage.setItem('username','fixture-user')</script><iframe src="/model?mode=${mode}"></iframe>`))
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const origin='http://127.0.0.1:'+server.address().port
const config=join(wos,'wos4-artifacts','config'), scripts=join(wos,'wos4-artifacts','scripts')
await mkdir(config,{recursive:true});await mkdir(scripts,{recursive:true});await mkdir(evidence,{recursive:true})
await writeFile(join(workspace,'wos-login.json'),JSON.stringify({wos_root:wos,username_selector:'#username',
  password_selector:'#password',submit_selector:'#submit',terminal:{hash:'#/main',selector:'#fixture',text:'WellinFusion'}}),{mode:0o600})
await writeFile(join(config,'wos4.local.ini'),`[wos4]\nurl=${origin}\n`+['valid','rebind','wrong-form','incomplete','unknown','duplicate','filtered','expired']
  .map(mode=>`[wos4.session.${mode}]\naccount=${mode}\n[wos4.account.${mode}]\nusername=fixture-user\npassword=fixture-secret\n`).join(''),{mode:0o600})
await writeFile(join(config,'developer.local.ini'),'[developer]\ndisplay_name=fixture-developer\n',{mode:0o600})
await writeFile(join(scripts,'wos4'),`#!/usr/bin/env python3
from pathlib import Path
import json,sys
r=Path(sys.argv[2])
if sys.argv[-2:]==['lock','Status']:
 print((r/'locks.json').read_text())
 sys.exit()
flags=sys.argv[5:]
dispatch=flags[-1:]==['--page-create-dispatch']
if dispatch:flags=flags[:-1]
args=dict(zip(flags[::2],flags[1::2]))
session=args['--session']
claim=json.loads((r/(session+'.claim')).read_text())
for key,expected in claim.items():
 if str(args.get('--'+key.replace('_','-'))) != str(expected):sys.exit(1)
action=args.get('--page-create-action')
intent=args.get('--wos-intent')
if (args.get('--wos-scope'),args.get('--page-create-target'))!=('page-create',${JSON.stringify(target)}):sys.exit(1)
if action not in ('inspect','create','reopen'):sys.exit(1)
if action=='create' and args.get('--page-create-ticket')!=${JSON.stringify(ticket)}:sys.exit(1)
used=r/(session+'.used')
if action=='create' and intent=='Inspect' and not used.exists():sys.exit(1)
if dispatch:
 if action!='create' or intent!='Operate':sys.exit(1)
 used.touch(exist_ok=False)
permit=json.loads(${JSON.stringify(JSON.stringify(baseAuthority))})
if action=='reopen' or action=='inspect' and used.exists():
 permit.update(json.loads(${JSON.stringify(JSON.stringify(modelIdentity))}))
print(json.dumps(dict(status='pass',operator='codex',scope='page-create',session=session,intent=intent,
 page_create_target=args['--page-create-target'],page_create_action=action,page_create=permit)))
`,{mode:0o700})
const app=spawn(binary,['--background'],{stdio:'ignore',env:{...process.env,NAGI_DATA_DIR:workspace,NAGI_MCP_PORT:'0',
  NAGI_WOS_LOGIN_CONFIG:join(workspace,'wos-login.json')}})
let mcp
const container={status:'ok',adapter:'macos-v1',pendingTransaction:false,sessions:{},account_locks:{}}
async function settle(fn,predicate) {
  for(let round=0;round<110;round++){
    const value=await fn()
    if(predicate(value)) return value
    await delay(100)
  }
  throw Error('fixture did not settle')
}
async function call(name,arguments_={},expected) {
  const raw=await mcp.callTool({name,arguments:arguments_})
  const result=JSON.parse(raw.content[0].text)
  if(expected)assert.equal(result.code,expected,JSON.stringify(result))
  else assert.ok(!raw.isError,JSON.stringify(result))
  return result
}
async function isolated(mode){
  const seat=await call('start_slot',{platform:'wos',ephemeral:true,profile_id:'Page create '+mode,url:origin+'/?mode='+mode})
  const page=await settle(async()=> (await call('list_slots')).slots.find(s=>s.slot_id===seat.slot_id)?.pages[0], state=>state?.ready)
  await settle(async()=>call('list_frames',{slot_id:seat.slot_id,page_id:page.page_id}),value=>value.frames.some(f=>f.url.endsWith('/list')))
  const ctx={owner:'fixture-owner',context_id:mode,lease_id:mode+'-lease',generation:1}
  const claim={...ctx,slot_id:seat.slot_id,page_id:page.page_id,session:mode,task_path:'fixture-task'}
  container.sessions[mode]={account:mode,execution_context:{...ctx,kind:'main',state:'active'}}
  container.account_locks[mode]={state:'locked',owner:'fixture-developer',session:mode,task:claim.task_path}
  await writeFile(join(wos,'locks.json'),JSON.stringify(container))
  await writeFile(join(wos,mode+'.claim'),JSON.stringify(claim))
  return {seat,page,run:(action,expected,override={})=>call('wos_page_create',{...claim,create_target:target,action,
    ...(['create','observe'].includes(action)?{ticket}:{}),...override},expected)}
}
try{
  const ready=await settle(()=>readFile(join(workspace,'nagi-ready.json'),'utf8').then(JSON.parse).catch(()=>null),Boolean)
  const key=await readFile(join(workspace,'mcp.token'),'utf8')
  mcp=new Client({name:'Nagi native create fixture',version:'1'})
  await mcp.connect(new StreamableHTTPClientTransport(new URL(ready.url),{requestInit:{headers:{Authorization:'Bearer '+key}}}))
  const valid=await isolated('valid')
  await valid.run('inspect','page_create_authorization_required',{create_target:target+'错误'})
  const before=await valid.run('inspect')
  assert.equal(before.status,'absent');assert.equal(before.total,0);assert.equal(before.target_count,0);assert.equal(before.list_complete,true)
  assert.equal(before.parent_guid,parentGuid);assert.equal(before.list_page,listPage)
  const created=await valid.run('create')
  assert.equal(created.status,'created',JSON.stringify(created));assert.equal(created.receipt_confirmed,true)
  assert.equal(created.page_model_id,modelID);assert.equal(created.page_model_guid,modelGuid)
  assert.equal(created.receipt.command_id,513);assert.deepEqual(created.receipt.errorcodes,[0])
  await valid.run('create','page_create_already_attempted')
  assert.equal((await valid.run('observe')).status,'created')
  const longList=await valid.run('inspect')
  assert.equal(longList.status,'listed');assert.equal(longList.total,49);assert.equal(longList.target_count,1)
  const opened=await valid.run('reopen')
  assert.equal(opened.status,'opened',JSON.stringify(opened));assert.equal(opened.dispatched,true)
  const cold=await valid.run('inspect')
  assert.equal(cold.status,'opened');assert.equal(cold.page_model_guid,modelGuid)
  assert.equal(cold.page_guid,nativeGuid);assert.equal(cold.platform_id,nativeID);assert.equal(cold.version,0);assert.equal(cold.blank,true)
  assert.deepEqual(cold.properties,{width:1920,height:1080,window_style:'ratating'})
  assert.equal(front(),foreground)
  checks.push('完整首读、原生表单、同席 SDK 归属回执、独立原生列表及空白编辑器冷读')
  checks.push('同模型49行滚动列表中只命中底部精确编辑行')
  await call('stop_slot',{slot_id:valid.seat.slot_id})
  const rebind=await isolated('rebind')
  await rebind.run('inspect')
  assert.equal((await rebind.run('create')).status,'created')
  const nativeBefore=await rebind.run('inspect')
  assert.equal(nativeBefore.page_model_guid,modelGuid)
  await rebind.run('reopen','page_create_control_unverified')
  const remaining=await call('list_frames',{slot_id:rebind.seat.slot_id,page_id:rebind.page.page_id})
  assert.ok(remaining.frames.every(frame=>!frame.url.includes('/native-editor')))
  await call('stop_slot',{slot_id:rebind.seat.slot_id})
  checks.push('滚动后同名原生行 GUID 已变时拒绝点击且不挂载编辑器')
  for(const mode of ['incomplete','filtered','duplicate']){
    const negative=await isolated(mode)
    if(mode==='duplicate')assert.equal((await negative.run('inspect')).status,'listed')
    else await negative.run('inspect','page_create_list_unverified')
    await negative.run('create','page_create_baseline_conflict')
    await call('stop_slot',{slot_id:negative.seat.slot_id})
  }
  checks.push('不完整列表、非空查询筛选和同名冲突均无法建立不存在基线')
  const wrong=await isolated('wrong-form')
  assert.equal((await wrong.run('inspect')).status,'absent')
  await wrong.run('create','page_create_form_unverified')
  await call('stop_slot',{slot_id:wrong.seat.slot_id})
  checks.push('原生新建表单的父模型不一致时不消费票据且不提交')
  const unknown=await isolated('unknown')
  assert.equal((await unknown.run('inspect')).status,'absent')
  assert.equal((await unknown.run('create')).status,'outcome_unknown')
  assert.equal((await unknown.run('observe')).status,'outcome_unknown')
  await unknown.run('create','page_create_already_attempted')
  await call('stop_slot',{slot_id:unknown.seat.slot_id})
  checks.push('失败回执保留未知，原票据后续只观察，不重放表单')
  const expired=await isolated('expired')
  assert.equal((await expired.run('inspect')).status,'absent')
  const retained=await expired.run('create')
  assert.equal(retained.status,'receipt_only');assert.equal(retained.list_verified,false)
  await expired.run('inspect','session_expired')
  const observed=await expired.run('observe')
  assert.equal(observed.status,'receipt_only');assert.equal(observed.receipt_only,true)
  assert.equal(observed.receipt_confirmed,true);assert.equal(observed.receipt.page_model_id,modelID)
  assert.equal(observed.list_verified,false);assert.equal(observed.platform_id,undefined)
  await expired.run('reopen','session_expired')
  await call('stop_slot',{slot_id:expired.seat.slot_id})
  assert.deepEqual(requests.map(value=>value.mode),['valid','rebind','unknown','expired'])
  checks.push('会话失效用原票据仅认已关联的回执，不返回旧列表或冷开证明')
  failed=false
  console.log(JSON.stringify({passed:checks.length,requests:requests.length}))
} finally {
  const buildSha256=createHash('sha256').update(await readFile(resolve(binary,'../../Resources/app.asar'))).digest('hex')
  await writeFile(join(evidence,'checks.json'),JSON.stringify({buildSha256,failed,checks,requests:requests.map(value=>value.mode)},null,2))
  await mcp?.close().catch(()=>{})
  app.kill()
  await new Promise(resolve=>server.close(resolve))
  await rm(workspace,{recursive:true,force:true})
}
