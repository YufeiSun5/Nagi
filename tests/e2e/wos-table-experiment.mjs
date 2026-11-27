import assert from 'node:assert/strict'
import { launchFrontendFixture } from './fixtures/frontend-workflow.mjs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const workspace = await mkdtemp(join(tmpdir(), 'nagi-table-experiment-'))
const wos = join(workspace, 'host')
const types = ['Bool','Int8','Int16','Int32','Int64','Uint8','Uint16','Uint32','Uint64','Float','Double','Decimal','String','Blob','DateTime']
const values = ['true','-8','-16','-32','-9007199254740993','8','16','32','9007199254740993','1.25','2.125','123','样例','blob 样例','2026-11-20 10:30:45']
const fields = types.map((type, index) => ({name: 'sample_' + type.toLowerCase(), type, value: values[index], description: type + ' 样例'}))
const permit = {group:'盛云_孙宇飞_根组', parent_model:'非生产测试模型', parent_guid:'560ed6c1-d34a-4ac2-8707-035a6699e58c',
  parent_id:'288230376151730751', table_name:'TableExperiment', description:'本地字段测试', form:'计划', non_production:true, fields}
const target = 'business-event:' + permit.parent_model + '/' + permit.table_name
const ticket = '1234'.repeat(8)
const modes = ['valid','wrong-parent','wrong-form','wrong-group','duplicate','incomplete','no-receipt','stale','extra',
  'wrong-active-tab','wrong-remount-guid']
const data = new Map(modes.map(mode => [mode, {listed: mode === 'duplicate', rows: [], writes: [], opens: 0}]))

function documentHtml(body) {
  return '<!doctype html><meta charset=utf-8><style>body{margin:0}iframe{width:1920px;height:1080px;border:0;display:block}section{min-height:130px}button,input,textarea{margin:2px;padding:3px} #form{position:absolute;left:520px;top:20px;background:#ddd;padding:12px} .el-select-dropdown,.el-popper,.el-date-picker{position:fixed;z-index:10;top:0;right:16px;background:#dfd;min-width:135px} .el-select-dropdown li{cursor:pointer} table{table-layout:fixed}td{text-align:center}</style>' + body
}

function fixture(mode) {
  return documentHtml(`<main page-name="建模系统_框架页面">
  <div role="tab" class="is-active">${mode==='wrong-active-tab'?'另一个模型':permit.parent_model}</div>
  <section page-name="管控单元建模" hidden><div id="groups"></div></section>
  <section page-name="${permit.parent_model}"><div page-name="数字孪生模型编辑_框架页面">
  <div id="model-state"></div><div id="view"></div></div></section></main>
<script>
const mode = ${JSON.stringify(mode)}, a = ${JSON.stringify(permit)}, types = ${JSON.stringify(types)};
const view = document.querySelector('#view');
const formPage = '业务数据_新建_页面', memberPage = '业务数据_成员列表_页面';
const memberFrame = 'abcdef12-aaaa-4aaa-aaaa-abcdef123456业务数据_成员框架_页面';
const listPage = a.parent_guid+'业务数据建模_框架页面';
const request = (kind, data) => fetch('/state?mode='+mode,{method:'POST',body:JSON.stringify({kind,data})}).then(r=>r.json());
const vars = (el, values) => {el.__vue__ = {variableMng:{getAll:()=>Object.entries(values).map(([varName,value])=>({
  objectToJson:()=>({varName}),getValue:()=>value}))}};return el};
const state = (el, name, props) => {el.setAttribute('page-name',name);return vars(el,props)};
const groupGuid = '1a028c48-e4d0-44b2-9d85-3dc544f6d1e3';
vars(document.querySelector('#model-state'),{'数字孪生建模时空仓库Name':a.parent_model,
  '数字孪生建模时空仓库GUID':a.parent_guid,'数字孪生建模时空仓库ID':mode==='wrong-parent'?'12':a.parent_id,'分组GUID':groupGuid});
vars(document.querySelector('#groups'),{'当前模型分组名称':mode==='wrong-group'?'其他组':a.group,'当前模型分组guid':groupGuid});
const button = (where, text, click, className='') => {
  const b=where.appendChild(document.createElement('button'));b.textContent=text;b.className=className;b.onclick=click;return b;
};
const input = (where,value,change) => {
  const e=where.appendChild(document.createElement('input'));e.value=value;e.addEventListener('change',()=>change?.(e.value));return e;
};
const select = (where,value,items,change,action) => {
  const e=input(where,value);
  e.readOnly=true;
  e.onclick=()=>{
    document.querySelector('.el-select-dropdown')?.remove();
    const popup=document.body.appendChild(document.createElement('div'));
    const shape=items.includes('历史');
    popup.className=shape?'el-popper':'el-select-dropdown';
    const box=popup.appendChild(document.createElement('ul'));
    box.className='el-select-dropdown__list';
    for(const item of items){
      const option=box.appendChild(document.createElement('li'));
      option.className='el-select-dropdown__item';option.textContent=item;
      option.onclick=()=>{e.value=item;popup.remove();change(item);};
    }
    action?.();
  };
  return e;
};
function table(where, headers, count) {
  where.insertAdjacentHTML('beforeend','<div class="el-table"><div class="el-table__header-wrapper"><table><thead><tr>'+headers.map(h=>'<th>'+h+'</th>').join('')+
    '</tr></thead></table></div><div class="el-table__body-wrapper"><table><tbody></tbody></table></div></div><span class="el-pagination__total">共 '+count+' 条</span>');
  return where.querySelector('tbody');
}
function row(where,count) {
  const tr=where.insertRow();tr.className='el-table__row';
  for(let i=0;i<count;i++)tr.insertCell();
  return tr.cells;
}
async function list() {
  const result=await request('read');
  const remounted=result.opens>0 && ['valid','wrong-remount-guid'].includes(mode);
  const props={'当前数字孪生模型仓库GUID':remounted && mode==='wrong-remount-guid'?'other-guid':a.parent_guid,
    '全部模型成员信息':result.listed?[{name:a.table_name,type:1012,description:a.description,morphology:{value:'计划'}}]:[]};
  const root=state(document.createElement('section'),remounted?'remounted业务数据建模_框架页面':listPage,props);
  view.replaceChildren(root);
  button(root,'新建',()=>form(root));
  const body=table(root,['名称','类型','形态','描述','操作'],mode==='incomplete'?3:props['全部模型成员信息'].length);
  if(result.listed){
    const cells=row(body,5);
    cells[0].textContent=a.table_name;
    button(cells[4],'编辑',async()=>{await request('open');await members();});
  }
}
function form(listRoot) {
  const root=document.createElement('section');root.id='form';view.append(root);
  const props={'业务模型GUID':mode==='wrong-form'?'wrong':a.parent_guid,'模型类型':0};
  state(root,formPage,props);
  button(root,'业务事',()=>{props['模型类型']=3;},'element-card');
  const s=root.appendChild(document.createElement('div'));s.className='el-select';
  const shape=select(s,'实时',['实时','历史','计划'],()=>{});shape.placeholder='请选择';
  const name=input(root,'');name.placeholder='请输入名称';
  const description=root.appendChild(document.createElement('textarea'));
  const checkbox=root.appendChild(document.createElement('label'));checkbox.className='el-checkbox';
  checkbox.innerHTML='<input type="checkbox" checked>创建对象';
  button(root,'确定',async()=>{
    await request('confirm',{kind:props['模型类型'],shape:shape.value,name:name.value,description:description.value,createObject:checkbox.firstChild.checked});
    if(mode!=='no-receipt')await list();
  });
}
let cached;
async function members() {
  const snapshot=await request('read');
  if(mode==='stale' && snapshot.opens===2 && cached){view.replaceChildren(cached);return;}
  const root=state(document.createElement('section'),memberFrame,{'当前行模型信息':{name:a.table_name,type:1012,morphology:{value:'计划'}}});
  view.replaceChildren(root);
  if(mode==='stale')cached=root;
  const reload=async (kind,data)=>{await request(kind,data);if(kind==='add')await new Promise(r=>setTimeout(r,120));await members();};
  button(root,'数据管理',list);
  button(root,'新建',()=>reload('add'));
  const boxed = snapshot.rows.map(r=>({...r,value:{value:r.value}}));
  const inner=state(root.appendChild(document.createElement('section')),memberPage,{'当前模型GUID':a.parent_guid,
    '数据模型名称':a.table_name,'数据模型类型':1012,'全部成员信息':boxed});
  const body=table(inner,['名称','类型','值','描述'],boxed.length);
  for(const item of snapshot.rows) {
    const cells=row(body,4);
    const update=(key,value)=>reload('update',{name:item.name,key,value});
    const name=input(cells[0],item.name,value=>update('name',value));
    name.oninput=e=>{if(!e.isTrusted)throw Error('native input expected')};
    const labels=mode==='extra'?[...types,'TimeSpan']:types;
    select(cells[1],labels[item.valuetype-1],labels,value=>update('valuetype',labels.indexOf(value)+1));
    if(item.valuetype===1) select(cells[2],item.value,['false','true'],value=>update('value',value));
    else if(item.valuetype===15) {
      const dt=input(cells[2],item.value);dt.readOnly=true;
      dt.onclick=()=>{
        const panel=document.body.appendChild(document.createElement('div'));panel.className='el-date-picker el-picker-panel';
        const editor=panel.appendChild(document.createElement('div'));editor.className='el-date-picker__editor-wrap';
        const day=input(editor,''), time=input(editor,'');
        button(panel,'确定',()=>{const value=day.value+' '+time.value;panel.remove();update('value',value);});
      };
    } else input(cells[2],item.value,value=>update('value',value));
    input(cells[3],item.description,value=>update('description',value));
  }
}
list();
</script>`)
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://fixture.invalid')
  const mode = url.searchParams.get('mode') ?? 'valid'
  const state = data.get(mode)
  if (url.pathname === '/state') {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const {kind, data: payload} = JSON.parse(Buffer.concat(chunks).toString())
    if (kind === 'confirm') {
      state.writes.push({kind, payload})
      state.listed = mode !== 'no-receipt'
      if (state.listed) state.rows.push({name:'createObject',valuetype:1,value:'false',description:''})
    } else if (kind === 'open') state.opens++
    else if (kind === 'add') {
      state.writes.push({kind})
      state.rows.push({name:'成员' + (state.rows.length + 1),valuetype:13,value:'',description:''})
    } else if (kind === 'update') {
      state.writes.push({kind, payload})
      state.rows.find(row => row.name === payload.name)[payload.key] = payload.value
    }
    res.setHeader('content-type','application/json')
    res.end(JSON.stringify({listed:state.listed,rows:state.rows,opens:state.opens}))
  } else if (url.pathname === '/model') {
    res.setHeader('content-type','text/html; charset=utf-8')
    res.end(fixture(mode))
  } else {
    res.setHeader('content-type','text/html; charset=utf-8')
    res.end(documentHtml(`<div id="fixture">WellinFusion</div><iframe src="/model?mode=${mode}"></iframe>
      <script>sessionStorage.username='fixture-user';location.hash='/main'</script>`))
  }
})
try {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
} catch (error) {
  await rm(workspace, {recursive:true,force:true})
  throw error
}
const origin = 'http://127.0.0.1:' + server.address().port
const config = join(wos, 'wos4-artifacts','config'), scripts = join(wos, 'wos4-artifacts','scripts')
await mkdir(config, {recursive:true})
await mkdir(scripts, {recursive:true})
const login = join(workspace,'wos-login.json')
await writeFile(login, JSON.stringify({wos_root:wos,username_selector:'#username',password_selector:'#password',
  submit_selector:'#submit',terminal:{hash:'#/main',selector:'#fixture',text:'WellinFusion'}}), {mode:0o600})
await writeFile(join(config,'wos4.local.ini'), `[wos4]\nurl=${origin}\n`+modes
  .map(mode => `[wos4.session.${mode}]\naccount=${mode}\n[wos4.account.${mode}]\nusername=fixture-user\npassword=fixture-secret\n`).join(''), {mode:0o600})
await writeFile(join(config,'developer.local.ini'),'[developer]\ndisplay_name=fixture-developer\n',{mode:0o600})
await writeFile(join(scripts,'wos4'), `#!/usr/bin/env python3
from pathlib import Path
import json,sys
r=Path(sys.argv[2])
if sys.argv[-2:]==['lock','Status']:
 print((r/'locks.json').read_text())
 sys.exit()
flags=sys.argv[5:]
dispatch=flags[-1:]==['--table-dispatch']
if dispatch:flags=flags[:-1]
args=dict(zip(flags[::2],flags[1::2]))
session=args['--session']
claim=json.loads((r/(session+'.claim')).read_text())
for key,expected in claim.items():
 if str(args.get('--'+key.replace('_','-'))) != str(expected):sys.exit(1)
mode=args['--table-mode']
intent=args['--wos-intent']
if args['--wos-scope']!='table-experiment' or args['--table-target']!=${JSON.stringify(target)}:sys.exit(1)
if intent!=('Operate' if mode=='create' else 'Inspect'):sys.exit(1)
if mode!='inspect' and args.get('--table-ticket')!=${JSON.stringify(ticket)}:sys.exit(1)
used=r/(session+'.used')
if mode=='observe' and not used.exists():sys.exit(1)
if dispatch:
 if mode!='create':sys.exit(1)
 used.touch(exist_ok=False)
permit=json.loads(${JSON.stringify(JSON.stringify(permit))})
print(json.dumps(dict(status='pass',operator='codex',scope='table-experiment',session=session,intent=intent,
 table_target=args['--table-target'],table_mode=mode,table_experiment=permit)))
`,{mode:0o700})

const {child: proc} = await launchFrontendFixture(workspace, origin)
let client
const locks={status:'ok',adapter:'macos-v1',pendingTransaction:false,sessions:{},account_locks:{}}
async function settle(fn, predicate) {
  for (let i=0;i<100;i++) {
    const result=await fn()
    if (predicate(result)) return result
    await delay(100)
  }
  throw Error('Fixture did not settle')
}
async function call(name, args={}, error) {
  const raw=await client.callTool({name,arguments:args},undefined,{timeout:150000})
  const result=JSON.parse(raw.content[0].text)
  if (error) assert.equal(result.code,error,JSON.stringify(result))
  else assert.ok(!raw.isError,JSON.stringify(result))
  return result
}
async function seat(branch) {
  const {slot_id}=await call('start_slot',{platform:'wos',ephemeral:true,profile_id:'Table experiment '+branch,url:origin+'/?mode='+branch})
  const {page_id}=await settle(async()=>(await call('list_slots')).slots.find(slot=>slot.slot_id===slot_id)?.pages[0], state=>state?.ready)
  await settle(()=>call('list_frames',{slot_id,page_id}), result=>result.frames.some(frame=>frame.url.endsWith('/model')))
  const context={owner:'fixture-owner',context_id:branch,lease_id:branch+'-lease',generation:1}
  const auth={...context,task_path:'fixture-task',session:branch}
  locks.sessions[branch]={account:branch,execution_context:{...context,kind:'main',state:'active'}}
  locks.account_locks[branch]={state:'locked',owner:'fixture-developer',session:branch,task:auth.task_path}
  await writeFile(join(wos,'locks.json'),JSON.stringify(locks))
  await writeFile(join(wos,branch+'.claim'),JSON.stringify({...auth,slot_id,page_id}))
  return {slot_id,run:(mode,error,override={})=>call('wos_table_experiment',{slot_id,page_id,mode,
    authorization:{...auth,table_target:target,...(mode==='inspect'?{}:{ticket}),...override}},error)}
}

try {
  const ready=await settle(()=>readFile(join(workspace,'nagi-ready.json'),'utf8').then(JSON.parse).catch(()=>null),Boolean)
  const token=await readFile(join(workspace,'mcp.token'),'utf8')
  client=new Client({name:'offline WOS table experiment',version:'1'})
  await client.connect(new StreamableHTTPClientTransport(new URL(ready.url),{requestInit:{headers:{Authorization:'Bearer '+token}}}))
  assert.ok((await client.listTools()).tools.some(tool=>tool.name==='wos_table_experiment'))
  const valid=await seat('valid')
  await valid.run('inspect','table_experiment_authorization_required',{table_target:target+'另一个'})
  assert.equal((await valid.run('inspect')).status,'absent')
  const created=await valid.run('create')
  assert.equal(created.status,'verified',JSON.stringify(created))
  assert.equal(created.reopened,true)
  assert.deepEqual(created.native_types,types)
  assert.deepEqual(created.rows.filter(row=>row.name!=='createObject').map(({native_type, ...sample})=>sample),fields)
  assert.equal(data.get('valid').opens,2)
  assert.equal(data.get('valid').writes.filter(x=>x.kind==='add').length,15)
  assert.deepEqual(data.get('valid').writes.filter(x=>x.kind==='confirm'),[{kind:'confirm',payload:
    {kind:3,shape:'计划',name:permit.table_name,description:permit.description,createObject:false}}])
  await valid.run('create','table_experiment_already_attempted')
  const writes=data.get('valid').writes.length
  const {timings_ms, total_ms, ...proof} = created
  assert.ok(timings_ms.cold_reopen >= 0 && total_ms >= 0)
  assert.deepEqual(await valid.run('observe'),proof)
  assert.equal(data.get('valid').writes.length,writes)
  await call('stop_slot',{slot_id:valid.slot_id})
  for (const [branch,error] of [['wrong-parent','parent_unverified'],['wrong-group','parent_unverified'],['wrong-active-tab','parent_unverified'],
    ['duplicate','baseline_unverified'],['incomplete','baseline_unverified'],['wrong-form','form_unverified']]) {
    const fixture=await seat(branch)
    await fixture.run('create','table_experiment_'+error)
    assert.deepEqual(data.get(branch).writes,[])
    await assert.rejects(readFile(join(wos,branch+'.used')), {code:'ENOENT'})
    await call('stop_slot',{slot_id:fixture.slot_id})
  }
  for (const [branch,stage] of [['no-receipt','list_readback'],['extra','type:sample_bool'],['stale','reopen'],['wrong-remount-guid','reopen']]) {
    const fixture=await seat(branch)
    const result=await fixture.run('create')
    assert.equal(result.status,'outcome_unknown',JSON.stringify(result))
    assert.equal(result.stage,stage,JSON.stringify(result))
    const written=data.get(branch).writes.length
    assert.equal((await fixture.run('observe')).status,'outcome_unknown')
    await fixture.run('create','table_experiment_already_attempted')
    assert.equal(data.get(branch).writes.length,written)
    assert.equal(data.get(branch).writes.filter(x=>x.kind==='confirm').length,1)
    if (branch==='wrong-remount-guid') {
      assert.equal(result.reason,'table_experiment_return_to_list')
      assert.equal(data.get(branch).opens,1)
    }
    await call('stop_slot',{slot_id:fixture.slot_id})
  }
  console.log(`Passed ${modes.length} offline WOS table scenarios, including 15 persisted native types on a cold reopen.`)
} finally {
  await client?.close().catch(()=>{})
  proc.kill()
  if (proc.exitCode === null && proc.signalCode === null) await new Promise(resolve=>proc.once('exit',resolve))
  await new Promise(resolve=>server.close(resolve))
  await rm(workspace,{recursive:true,force:true})
}
