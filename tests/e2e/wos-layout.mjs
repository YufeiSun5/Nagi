import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const binary = resolve(process.env.NAGI_TEST_EXECUTABLE || 'dist/wos-layout-managed/mac-arm64/Nagi.app/Contents/MacOS/Nagi')
const evidence = resolve(process.env.NAGI_TEST_EVIDENCE || 'test-results/wos-layout-managed/managed')
const dataDir = await mkdtemp(join(tmpdir(), 'nagi-layout-test-'))
const root = join(dataDir, 'mock-wos')
const front = () => execFileSync('/usr/bin/lsappinfo', ['front'], { encoding: 'utf8' }).trim()
const foreground = front()
const portable=process.env.NAGI_TEST_LAYOUT_PORTABLE==='1'
const hostRoot=process.env.NAGI_TEST_WOS_HOST_ROOT ? resolve(process.env.NAGI_TEST_WOS_HOST_ROOT) : ''
const id = portable ? '22345678901234567' : '12345678901234567'
const pageGuid = portable ? 'a2ae3d66-585d-45d6-9821-20e8c4b5d9ff' : 'a2ae3d66-585d-45d6-9821-20e8c4b5d9fe'
const repoGuid = '57aa09d4-8ee5-43c2-b0fc-a1553ef47d76', name = portable ? '设备台账布局探针' : '布局探针'
const route = { guidVersion:{id,guid:pageGuid,version:0},runModelName:name }
const initialWidth=Number(process.env.NAGI_TEST_LAYOUT_INITIAL_WIDTH ?? 122)
const requestedWidth=initialWidth+Number(process.env.NAGI_TEST_LAYOUT_INCREMENT ?? 16)
const columnGuid='9f66b265-0805-45d0-9855-74771ec27e1c'
const permit = { object_id:portable?'fixture-device-layout':'fixture-layout', page_id:id,page_guid:pageGuid,model_guid:repoGuid,page_name:name,
  column_name:portable?'fixture_device_summary_slot':'fixture_target_slot',preview_component:portable?'fixture-device-summary':'fixture_target',
  ...(portable?{preview_mode:'component-box',column_guid:columnGuid}:{}),step:1,expected_width:initialWidth,requested_width:requestedWidth,
  breakpoints:['xs','sm','md','lg','xl'],operation:'fixed-column-width',translated_selects:['fixture_select'] }
const layoutTarget = 'page-sprite:fixture/layout/' + name
const request=portable?{layout_column:permit.column_name,layout_delta:requestedWidth-initialWidth,
  layout_operation:'0123456789abcdef0123456789abcdef'}:{}
const tickets={widen:'1'.repeat(32),save:'2'.repeat(32),preview:'3'.repeat(32),recovered:'4'.repeat(32)}
let saved = initialWidth, saves = 0, receivedBytes = 0
const style = '<style>body{margin:0} iframe{border:0;width:1920px;height:1080px;display:block} #row{display:flex;width:1200px;height:70px;margin-top:70px} #row>div{height:70px} button{padding:12px} #tail{background:#ddd} #col0{background:#6ad} #col1{background:#ad6}</style>'
const html = body => '<!doctype html><meta charset=utf-8>' + style + body
const editor = () => html(`<button id="save"><i class="custom-icon-save"></i>保存</button><button id="preview">预览</button><button id="cold">重建夹具编辑实例</button>
<button id="tailToggle">切换夹具末列类型</button>
<div id="page_edit_view_area">
  <div id="row"><div id="col0"></div><div id="col1"></div><div id="tail"></div></div>
</div><div class="el-dialog__wrapper" style="position:absolute;top:85px;left:5px;width:150px;height:70px"><div class="el-dialog">编辑提示</div></div>
<div class="el-tooltip__popper" style="position:absolute;top:8px;left:24px;width:15px;height:30px">提示</div><script>
const name=${JSON.stringify(name)}, route=${JSON.stringify(route)}, guid=${JSON.stringify(repoGuid)}, sizes=['xs','sm','md','lg','xl'];
const editor=document.querySelector('#page_edit_view_area'), rowEl=document.querySelector('#row');
const cols=[${saved},146,900].map((value,i)=>({UIName:i===0?${JSON.stringify(permit.column_name)}:'fixture_col_'+i,
 KSCGUID:i===0?${JSON.stringify(columnGuid)}:'layout-col-'+i,prototypeName:'RCol',sameWidth:true,widthStrategy:i===2?'autosize':'fixedsize',
 ...(i===2 ? {} : Object.fromEntries(sizes.map(k=>[k+'Width',value])))}));
const select={ UIName:'fixture_select',prototypeName:'ElementSelect',KSCGUID:'fixture-select',
 placeholder:'请选择',loadingText:'加载中',noDataText:'无数据',noMatchText:'无匹配数据',selectData:[{label:'请选择'},{label:'甲'}] };
const row={KSCGUID:'fixture-row',prototypeName:'RRow',colsManager:cols};
const nodes=[...rowEl.children];
function geometry(){nodes[0].style.width=cols[0].xlWidth+'px';nodes[1].style.width='146px';nodes[2].style.flex='1'}
geometry();
const methods={setResponseColWidth(bp,w){if(this.col.widthStrategy==='fixedsize' && this.col.sameWidth){
 this.col.xsWidth=w; this.col.smWidth=w; this.col.mdWidth=w; this.col.lgWidth=w; this.col.xlWidth=w;
 this.$emit('calculateRowColsWidth');
 const veil=document.createElement('div');veil.style.cssText='position:absolute;z-index:100;inset:0 auto auto 0;width:65px;height:45px';
 document.body.append(veil);setTimeout(()=>veil.remove(),750);
 }}};
const components=cols.map((col,i)=>({col,$el:nodes[i],$options:{methods}, $emit(){geometry()}}));
for(const col of components) col.setResponseColWidth=methods.setResponseColWidth.bind(col);
editor.__vue__={_uid:1,storeName:{dataStore:'d',viewStore:'v'},comMap:{$Children:[{row,$el:rowEl},...components]},$store:{state:{
 d:{achievements:{...route,modeldbrepository:{guid}}},v:{pageData:{objects:[{row,select}],pageProperty:{name},variable:[{name:'unchanged'}]}}}}};
const field=(key,value)=>({key,value});
document.querySelector('#save').onclick=async()=>{
  await fetch('/api/v1/Update',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
    header:{dataType:1103},data:{input:{keyValueList:[field('modelType',{int32Value:1005}),field('modelId',{uint64Value:route.guidVersion.id}),
    field('version',{int32Value:0}),field('width',{int32Value:cols[0].xlWidth}),field('payload',{stringValue:'x'.repeat(240000)})]}}})});
  select.langKeys=['请选择','加载中','无数据','无匹配数据','甲'];
};
document.querySelector('#preview').onclick=()=>window.open('/preview#/#'+encodeURIComponent(JSON.stringify(route)),'_blank');
document.querySelector('#cold').onclick=()=>location.reload();
document.querySelector('#tailToggle').onclick=()=>{
 const tail=cols[2];tail.widthStrategy=tail.widthStrategy==='autosize'?'fixedsize':'autosize';
 for (const key of sizes) tail[key+'Width']=nodes[2].getBoundingClientRect().width;
};
</script>`)
const server=createServer(async(req,res)=>{
  if(req.url==='/api/v1/Update' && req.method==='POST'){
    let raw=''; for await(const chunk of req) raw+=chunk
    receivedBytes=Buffer.byteLength(raw);const content=JSON.parse(raw)
    saved=content.data.input.keyValueList.find(x=>x.key==='width').value.int32Value;saves++
    res.writeHead(200,{'content-type':'application/json'})
    res.end(JSON.stringify({data:{output:{keyValueList:[{key:'ret',value:{int32Value:0}},
      {key:'errorcodes',value:{int32ArrayValue:{int32Array:[0]}}}]}}}))
    return
  }
  res.writeHead(200,{'content-type':'text/html;charset=utf-8'})
  if(req.url==='/editor') res.end(editor())
  else if(req.url==='/preview') {
    const child=portable?`<div class="${permit.preview_component}" style="width:${saved}px">预览结果</div>`:
      `<div class="${permit.preview_component}"><button style="width:${saved}px">预览结果</button></div>`
    res.end(html(`<main id="pageView">${child}<script>document.querySelector('#pageView').__vue__={data:{pageProperty:{name:${JSON.stringify(name)}}}}</script></main>`))
  }
  else res.end(html('<script>sessionStorage.setItem("username","fixture-user")</script><iframe src="/editor"></iframe>'))
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const origin='http://127.0.0.1:'+server.address().port
const config=join(root,'wos4-artifacts','config'), scripts=join(root,'wos4-artifacts','scripts')
await mkdir(config,{recursive:true});await mkdir(scripts,{recursive:true});await mkdir(evidence,{recursive:true})
await writeFile(join(dataDir,'wos-login.json'),JSON.stringify({wos_root:root,username_selector:'#username',
  password_selector:'#password',submit_selector:'#submit',terminal:{hash:'#/main',selector:'#fixture',text:'WellinFusion'}}),{mode:0o600})
await writeFile(join(config,'wos4.local.ini'),`[wos4]\nurl=${origin}\n[wos4.session.fixture-slot]\naccount=fixture-account\n[wos4.account.fixture-account]\nusername=fixture-user\npassword=fixture-secret\n`,{mode:0o600})
await writeFile(join(config,'developer.local.ini'),'[developer]\ndisplay_name=fixture-developer\n',{mode:0o600})
await writeFile(join(root,'permit.json'),JSON.stringify(permit))
await writeFile(join(scripts,'wos4'),`#!/usr/bin/env python3
import json,sys
from pathlib import Path
r=Path(sys.argv[2])
if sys.argv[-2:]==['lock','Status']:
 print((r/'lock.json').read_text())
 sys.exit()
flags=sys.argv[5:]
dispatch=flags[-1:] == ['--layout-dispatch']
if dispatch:flags=flags[:-1]
args=dict(zip(flags[::2],flags[1::2]))
action=args.get('--layout-action')
if args.get('--wos-scope')!='layout-column-width' or args.get('--layout-target')!=${JSON.stringify(layoutTarget)}:
 sys.exit(1)
intent=args.get('--wos-intent')
if action not in ('inspect','widen','save','preview') or intent!=('Inspect' if action=='inspect' or action=='save' and intent=='Inspect' and not dispatch else 'Operate'):
 sys.exit(1)
claim=json.loads((r/'claim.json').read_text())
for field in ('slot_id','page_id','generation','lease_id','session','owner','context_id','task_path'):
 if args.get('--'+field.replace('_','-'))!=str(claim[field]):sys.exit(1)
tokens=json.loads(${JSON.stringify(JSON.stringify(tickets))})
permit=json.loads((r/('recovery.json' if args.get('--layout-ticket')==tokens['recovered'] else 'permit.json')).read_text())
ticket=tokens.get('recovered' if permit.get('recovered_save') else action,'')
if action!='inspect' and args.get('--layout-ticket')!=ticket:sys.exit(1)
request=json.loads(${JSON.stringify(JSON.stringify(request))})
if any(args.get('--'+key.replace('_','-'))!=str(value) for key,value in request.items()):sys.exit(1)
if action=='save' and intent=='Inspect' and not (r/('used-'+ticket)).is_file():sys.exit(1)
host=${JSON.stringify(hostRoot)}
if host and request:
 sys.path.insert(0, str(Path(host)/'wos4-artifacts/scripts'))
 from wos4_automation.host_nagi_layout_width import adjustment_request, journal_path, layout_authority, read_journal, write_journal
 from wos4_automation.host_runtime import HostError
 request=adjustment_request(args['--layout-column'],int(args['--layout-delta']),args['--layout-operation'])
 subject=dict(json.loads((r/'permit.json').read_text()),**request,steps=1,increment=request['layout_delta'],initial_width=permit['expected_width'])
 lease={field:claim[field] for field in ('session','context_id','lease_id','generation','slot_id','page_id')}
 path=journal_path(r,subject)
 journal=read_journal(path,subject)
 pending=journal.get('pending',{})
 if action!='inspect' and not dispatch and ticket!=pending.get('ticket'):
  if intent=='Inspect':sys.exit(1)
  phase={'widen':'ready','save':'widened','preview':'saved'}[action]
  journal.update(phase=phase,pending=dict(action=action,step=1,ticket=ticket,lease=lease,claimed=False))
  write_journal(r,path,journal)
 if permit.get('recovered_save') and not dispatch and not journal['pending']['claimed']:
  journal['save']=dict(recovered_from_cold=True,state=dict(invariant_sha256=permit['recovered_invariant_sha256']))
  write_journal(r,path,journal)
 try:permit=layout_authority(r,r,subject,action,intent,ticket,lease,dispatch)
 except HostError:sys.exit(1)
if dispatch:(r/('used-'+ticket)).touch(exist_ok=False)
print(json.dumps(dict(status='pass',operator='codex',scope='layout-column-width',session=args['--session'],
 intent=args['--wos-intent'],layout_target=args['--layout-target'],layout_action=action,
 layout_column_width=permit,**request)))
`,{mode:0o700})
const app=spawn(binary,['--background'],{env:{...process.env,NAGI_DATA_DIR:dataDir,NAGI_WOS_LOGIN_CONFIG:join(dataDir,'wos-login.json'),NAGI_MCP_PORT:'0'},stdio:'ignore'})
let mcp, failed=true
async function wait(fn, predicate, label){
 for(let i=0;i<120;i++){const value=await fn();if(predicate(value))return value;await delay(100)}
 throw Error(label+' not ready')
}
async function call(name,args={}, expected){
 const reply=await mcp.callTool({name,arguments:args})
 const text=JSON.parse(reply.content[0].text)
 if(expected) assert.equal(text.code,expected,JSON.stringify(text))
 else assert.ok(!reply.isError,JSON.stringify(text))
 return {text,reply}
}
try{
 const doc=await wait(()=>readFile(join(dataDir,'nagi-ready.json'),'utf8').then(JSON.parse).catch(()=>null),Boolean,'Nagi')
 const token=await readFile(join(dataDir,'mcp.token'),'utf8')
 mcp=new Client({name:'nagi-layout-fixture',version:'1'})
 await mcp.connect(new StreamableHTTPClientTransport(new URL(doc.url),{requestInit:{headers:{Authorization:'Bearer '+token}}}))
 const slot=(await call('start_slot',{profile_id:'Layout fixture',url:origin+'/',ephemeral:true,platform:'wos'})).text
 const target=await wait(async()=>{const {text}=await call('list_slots');return text.slots.find(s=>s.slot_id===slot.slot_id)?.pages[0]},
   page=>page?.ready,'WOS fixture')
 const claim={slot_id:slot.slot_id,page_id:target.page_id,generation:1,lease_id:'fixture-lease',session:'fixture-slot',
   owner:'fixture-owner',context_id:'fixture-context',task_path:'fixture-task'}
 await writeFile(join(root,'claim.json'),JSON.stringify(claim))
 await writeFile(join(root,'lock.json'),JSON.stringify({status:'ok',adapter:'macos-v1',pendingTransaction:false,
   sessions:{'fixture-slot':{account:'fixture-account',execution_context:{kind:'main',state:'active',owner:claim.owner,
     context_id:claim.context_id,lease_id:claim.lease_id,generation:1}}},
   account_locks:{'fixture-account':{state:'locked',session:claim.session,task:claim.task_path,owner:'fixture-developer'}}}))
 const apply=(action, expected, args={})=>call('wos_layout',{...claim,...request,action,layout_target:layoutTarget,
   ...(action==='inspect'?{}:{ticket:tickets[action]}),...args},expected).then(data=>data.text)
 await apply('inspect','layout_authorization_required',{layout_target:'page-sprite:fixture/other'})
 const frames=(await call('list_frames',{slot_id:claim.slot_id,page_id:claim.page_id})).text.frames
 const editorFrame=frames.find(frame=>frame.url.endsWith('/editor'))
 const editorClick=selector=>call('click',{slot_id:claim.slot_id,page_id:claim.page_id,frame_id:editorFrame.id,selector})
 if(portable){
   await apply('inspect','layout_authorization_required',{layout_delta:permit.requested_width})
   await editorClick('#tailToggle')
   await apply('inspect','layout_geometry_unsupported')
   await apply('widen','layout_baseline_conflict')
   await editorClick('#tailToggle')
 }
 assert.deepEqual((await apply('inspect')).widths,Array(5).fill(initialWidth))
 const changed=await apply('widen')
 assert.equal(changed.status,'widened');assert.deepEqual(changed.widths,Array(5).fill(requestedWidth))
 await apply('widen','layout_operation_already_started')
 assert.equal((await apply('save')).receipt_confirmed,true)
 const observed=await apply('observe-save', undefined, {ticket:tickets.save})
 assert.equal(observed.receipt_confirmed,true)
 assert.equal(saves,1);assert.ok(receivedBytes>200000)
 const preview=await apply('preview')
 assert.equal(preview.preview_width_css,requestedWidth);assert.equal(preview.opener_page_id,claim.page_id)
 const image=await call('screenshot',{slot_id:claim.slot_id,page_id:preview.preview_page_id})
 const png=Buffer.from(image.reply.content[1].data,'base64')
 assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[1920,1080])
 await writeFile(join(evidence,'preview.png'),png)
 assert.equal(front(),foreground)
 await editorClick('#cold')
 const cold=await wait(() => apply('inspect').catch(() => null), observed=>observed?.cold===true,'fresh native editor document')
 assert.equal(cold.same_editor,false)
 assert.deepEqual(cold.widths,Array(5).fill(requestedWidth))
 const recovery={...permit,recovered_save:true,recovered_invariant_sha256:cold.invariant_sha256}
 await writeFile(join(root,'recovery.json'),JSON.stringify({...recovery,recovered_invariant_sha256:'0'.repeat(64)}))
 await apply('preview','layout_recovery_unverified',{ticket:tickets.recovered})
 await writeFile(join(root,'recovery.json'),JSON.stringify(recovery))
 const recovered=await apply('preview',undefined,{ticket:tickets.recovered})
 assert.equal(recovered.recovered_save,true);assert.equal(recovered.same_editor,false)
 assert.equal(recovered.preview_width_css,requestedWidth);assert.equal(saves,1)
 assert.deepEqual(await Promise.all(Object.values(tickets).map(ticket=>readFile(join(root,'used-'+ticket),'utf8'))),['','','',''])
 await call('stop_slot',{slot_id:claim.slot_id})
 failed=false
 console.log('PASS scoped width, exactly one large native Update, bound preview, PNG, no focus, cold instance, authorized recovery preview')
} finally {
 const buildSha256=createHash('sha256').update(await readFile(resolve(binary,'../../Resources/app.asar'))).digest('hex')
 await writeFile(join(evidence,'checks.json'),JSON.stringify({packaged:binary,buildSha256,failed, initialWidth, requestedWidth, nativeSaveRequests:saves,
   portable, realHostAuthorization:Boolean(hostRoot && portable), measuredPreview:permit.preview_mode ?? 'component-button',
   checks:failed?[]:[{name:'受管宽度、精确大请求保存、归属预览、无焦点变化的截图及冷读'},
     {name:'恢复预览绑定冷读哈希，仅在正确哈希使用新票据，未重发保存'}]},null,2))
 await mcp?.close().catch(()=>{})
 app.kill()
 await new Promise(resolve=>server.close(resolve))
 await rm(dataDir,{recursive:true,force:true})
}
