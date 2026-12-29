import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { request } from 'node:http'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

export async function checkProjectTaskOverview({app,manager,userData,mark,evidence}){
  const host=await app.browserWindow(manager)
  await host.evaluate(win=>win.showInactive())
  const folder=join(userData,'project-tasks')
  await mkdir(folder,{recursive:true})
  const id=randomUUID(), start=Date.now()-3600000, file=join(folder,start+'-'+id+'.json')
  const snapshot={schemaVersion:1,id,taskId:'test',title:'Resumed task',project:'timing',status:'running',startedAt:start,total:3,slotIds:[],steps:[]}
  const tasks=manager.locator('.project-tasks')
  const guide=manager.locator('.desk .empty')
  const stageHint=manager.locator('.workspace-stage-glass')
  const mirror=manager.locator('.home-mirror')
  await mirror.evaluate(img => img.decode())
  const background=await mirror.boundingBox()
  await guide.waitFor()
  const search=manager.locator('.home-field')
  const before=await search.boundingBox()
  assert.ok(before)
  await stageHint.waitFor()
  await writeFile(file,JSON.stringify({...snapshot,updatedAt:Date.now()}));await tasks.waitFor()
  assert.equal(await guide.count(),0)
  assert.equal(await stageHint.count(),0)
  await writeFile(file,JSON.stringify({...snapshot,updatedAt:Date.now()-900000}));await tasks.waitFor({state:'hidden'})
  await guide.waitFor()
  await stageHint.waitFor()
  await writeFile(file,JSON.stringify({...snapshot,updatedAt:Date.now()}));await tasks.waitFor()
  assert.equal(await guide.count(),0)
  const finished=Date.now()
  await writeFile(file,JSON.stringify({...snapshot,title:'Completed task',status:'passed',updatedAt:finished,wallMs:694,total:1,
    steps:[{title:'Verified',slotIds:[],status:'passed',elapsedMs:694,finishedAt:finished}]}))
  await tasks.getByText('Completed task',{exact:true}).waitFor()
  assert.equal(await guide.count(),0)
  assert.equal(await stageHint.count(),0)
  assert.deepEqual(await mirror.boundingBox(),background)
  assert.deepEqual(await search.boundingBox(),before)
  await manager.screenshot({path:join(evidence,'project-task-only.png')})
  await unlink(file)
  await guide.waitFor()
  await stageHint.waitFor()
  assert.equal(await tasks.count(),0)
  mark('任务出现、过期、恢复、完成和移除时，总览与分栏引导正确切换')
}

export async function checkConnectors({app,manager,userData,call,mark,evidence}){
  await checkProjectTaskOverview({app,manager,userData,mark,evidence})
  await manager.locator('button.bar-settings[aria-expanded]').click()
  await manager.getByRole('button',{name:/^(连接器|Connectors|コネクター)$/}).click()
  const admin=a=>manager.evaluate(action=>window.nagi.connectorAdmin(action),a)
  const state=()=>manager.evaluate(()=>window.nagi.connectorState())
  assert.equal((await state()).plugins.length,0)
  assert.equal((await state()).gateway.host,'0.0.0.0')
  const catalog=await admin({op:'catalog'})
  assert.deepEqual([...new Set(catalog.map(p=>p.id))].sort(),['mysql','odbc','postgresql'])
  const version=process.env.NAGI_TEST_CONNECTOR_VERSION || '1.0.0'
  await admin({op:'install',plugin:'odbc',version})
  if(process.platform!=='win32')throw Error('Windows Access fixture required for this journey')
  const db=join(userData,'connector-e2e.accdb')
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    "$c=New-Object -ComObject ADOX.Catalog; [void]$c.Create('Provider=Microsoft.ACE.OLEDB.12.0;Data Source='+$env:NAGI_ACCESS_FIXTURE); $c.ActiveConnection.Close()"],
    {windowsHide:true,env:{...process.env,NAGI_ACCESS_FIXTURE:db}})
  const connection={op:'save',plugin:'odbc',version,name:'Fixture',dsn:'Driver={Microsoft Access Driver (*.mdb, *.accdb)};DBQ='+db}
  const first=(await admin(connection)).id, second=(await admin({...connection,name:'Other'})).id
  assert.equal((await admin({op:'ping',id:first})).connected,true)
  const identities=await Promise.all(['Report','Maintain'].map(name=>admin({op:'issue',id:first,name})))
  const probe=createServer()
  await new Promise(ok=>probe.listen(0,'127.0.0.1',ok));const port=probe.address().port
  await new Promise(ok=>probe.close(ok))
  await admin({op:'gateway',host:'0.0.0.0',enabled:true,port})
  const send=(connection,token,input,localAddress='127.0.0.1',hostname='127.0.0.1')=>new Promise((resolve,reject)=>{
    const req=request({hostname,localAddress,port,path:'/v1/connections/'+connection+'/run',method:'POST',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+token}},res=>{
      let s='';res.on('data',b=>s+=b);res.on('end',()=>resolve({code:res.statusCode,...JSON.parse(s)}))
    });req.on('error',reject);req.end(JSON.stringify(input))
  })
  const create=await send(first,identities[0].token,{operation:'execute',statement:'CREATE TABLE checks (n INTEGER)'})
  assert.equal(create.code,200,JSON.stringify(create))
  const lan=(await state()).gateway.addresses[0]
  assert.ok(lan)
  assert.equal((await send(first,identities[0].token,{operation:'ping'},lan.address,lan.address)).code,200)
  mark('HTTP authenticated on the advertised LAN interface',{interface:lan.name,address:lan.address})
  assert.equal((await send(first,identities[0].token,{operation:'execute',statement:'insert into checks (n) values (?)',params:[42]},'127.0.0.2')).result.affected,1)
  const mcp=await call('run_connector_operation',{connection_id:first,operation:'query',statement:'select n from checks'})
  assert.deepEqual(mcp.body.rows,[[42]])
  assert.equal((await call('list_connector_connections')).body.length,2)
  assert.equal((await send(second,identities[0].token,{operation:'ping'})).code,401)
  assert.equal((await send(first,'invalid',{operation:'ping'})).code,401)
  await admin({op:'revoke',id:first,identity:identities[0].id})
  assert.equal((await send(first,identities[0].token,{operation:'ping'})).code,401)
  assert.equal((await send(first,identities[1].token,{operation:'ping'})).code,200)
  await assert.rejects(admin({op:'uninstall',plugin:'odbc',version}))
  for(const plugin of ['postgresql','mysql']){
    const dsn=process.env['NAGI_TEST_'+plugin.toUpperCase()+'_DSN']
    if(!dsn)continue
    await admin({op:'install',plugin,version})
    const {id}=await admin({op:'save',name:'Read-only verification '+plugin,plugin,version,dsn})
    const {token}=await admin({op:'issue',id,name:'Verification'})
    const statement=plugin==='mysql'?'SELECT VERSION()':'SHOW server_version'
    const viaHttp=await send(id,token,{operation:'query',statement})
    assert.equal(viaHttp.code,200,JSON.stringify(viaHttp))
    const viaMcp=(await call('run_connector_operation',{connection_id:id,operation:'query',statement})).body
    assert.deepEqual(viaHttp.result.rows,viaMcp.rows)
    mark(plugin+' actual database version verified through HTTP and MCP',{server:viaMcp.rows[0][0]})
    await admin({op:'remove',id})
  }
  await manager.getByRole('button',{name:/^(MCP 本机接入|Local MCP Access)$/}).click()
  await manager.getByRole('button',{name:/^(连接器|Connectors)$/}).click()
  await manager.locator('.connector-settings details').first().locator('summary').click()
  await manager.locator('.settings-drawer').screenshot({path:join(evidence,'connectors.png')})
  await admin({op:'gateway',host:'127.0.0.1',enabled:false,port})
  mark('Official GitHub install, HTTP writes from two IPs, MCP reads, per-connection identity isolation and revocation')
}
