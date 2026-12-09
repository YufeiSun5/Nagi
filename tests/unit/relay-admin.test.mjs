import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import WebSocket from 'ws'
import { connectStore } from '../../cloud/relay/store.mjs'
import { provisionAdmin } from '../../cloud/relay/admin.mjs'

test('cloud admin pairs two devices, controls forwarding independently and preserves legacy pairing', {timeout:25_000}, async()=>{
  const directory=await mkdtemp(join(tmpdir(),'nagi-admin-'))
  const old=new DatabaseSync(join(directory,'relay.sqlite'))
  const legacyToken='a'.repeat(64)
  old.exec('CREATE TABLE device(id INTEGER PRIMARY KEY,code TEXT,expires INTEGER,credential TEXT)')
  old.prepare('INSERT INTO device VALUES(1,NULL,NULL,?)').run(createHash('sha256').update(legacyToken).digest('hex'))
  old.close()
  const db=connectStore(directory), wsList=[]
  const reserved=createServer()
  reserved.listen(0,'127.0.0.1')
  await once(reserved,'listening')
  const port=reserved.address().port
  await new Promise(ok=>reserved.close(ok))
  const base='http://127.0.0.1:'+port, origin='https://127.0.0.1:'+port
  let proc
  async function start() {
    proc=spawn(process.execPath,['cloud/relay/server.mjs'],{stdio:'ignore',env:{...process.env,PORT:String(port),BIND_HOST:'127.0.0.1',NAGI_STATE_DIR:directory,NAGI_PUBLIC_ORIGIN:origin}})
    for(let n=0;n<100;n++){
      if(proc.exitCode!==null)throw Error('Relay failed to start')
      if(await fetch(base+'/health').then(r=>r.ok).catch(()=>false))return
      await delay(25)
    }
    throw Error('Relay readiness timeout')
  }
  async function stop() {
    if(proc && proc.exitCode===null && !proc.signalCode){const done=once(proc,'exit');proc.kill();await done}
  }
  const post=(path,data,headers={})=>fetch(base+path,{method:'POST',body:new URLSearchParams(data),redirect:'manual',headers:{Origin:origin,...headers}})
  const pair=async(code,namedRoutes)=>fetch(base+'/device/pair',{method:'POST',body:JSON.stringify({code,namedRoutes}),headers:{'content-type':'application/json'}})
  async function connect(token,label) {
    const ws=new WebSocket('ws://127.0.0.1:'+port+'/device/connect',{headers:{Authorization:'Bearer '+token}})
    wsList.push(ws)
    await once(ws,'open')
    ws.on('message',msg=>{const {id}=JSON.parse(msg);ws.send(JSON.stringify({id,status:200,result:{label}}))})
    return ws
  }
  const rpc=prefix=>fetch(base+prefix+'/mcp',{method:'POST',headers:{'content-type':'application/json',Authorization:'Bearer fixture'},body:JSON.stringify({jsonrpc:'2.0',method:'ping'})})
  try {
    await start()
    const a=await connect(legacyToken,'A')
    assert.equal((await fetch(base+'/admin')).status,503)
    const admin=provisionAdmin(db,false,'operator')
    assert.equal(admin.password.length,43)
    assert.equal(provisionAdmin(db,false),undefined)
    assert.equal((await fetch(base+'/admin')).headers.get('referrer-policy'),'same-origin')
    assert.equal((await post('/admin/action',{op:'pause-all'})).status,403)
    assert.equal((await post('/admin/login',{username:admin.username,password:'wrong'})).status,401)
    const login=await post('/admin/login',admin)
    assert.equal(login.status,303)
    const cookie=login.headers.get('set-cookie').split(';')[0]
    assert.match(login.headers.get('set-cookie'),/HttpOnly; SameSite=Strict/)
    const page=()=>fetch(base+'/admin',{headers:{cookie}}).then(r=>r.text())
    const csrf=/name="csrf" value="([\w-]+)"/.exec(await page())[1]
    const action=(op,args={})=>post('/admin/action',{op,csrf,...args},{cookie})
    assert.equal((await action('pause-all',{csrf:'incorrect'})).status,403)
    assert.equal((await post('/admin/action',{op:'pause-all',csrf},{cookie,Origin:'https://other.invalid'})).status,403)
    assert.equal((await action('add',{name:'B'})).status,303)
    const code=html=>/配对码（10 分钟有效）：([\w-]+)/.exec(html)[1]
    const first=code(await page())
    const id=db.prepare("SELECT id FROM routes WHERE name='B'").get().id
    assert.equal((await action('pair',{id})).status,303)
    const second=code(await page())
    assert.equal((await pair(first,true)).status,403)
    assert.equal((await pair(second,false)).status,403)
    const {token,prefix}=await (await pair(second,true)).json()
    assert.equal(prefix,'/nagi/'+id)
    assert.equal((await pair(second,true)).status,403)
    const b=await connect(token,'B')
    assert.deepEqual(await (await rpc('')).json(),{label:'A'})
    assert.deepEqual(await (await rpc(prefix)).json(),{label:'B'})
    const resource=await (await fetch(base+'/.well-known/oauth-protected-resource'+prefix+'/mcp')).json()
    assert.equal(resource.resource,origin+prefix+'/mcp')
    const issuer=await (await fetch(base+'/.well-known/oauth-authorization-server'+prefix)).json()
    assert.equal(issuer.issuer,origin+prefix)
    assert.equal(issuer.token_endpoint,origin+prefix+'/oauth/token')
    const closeB=once(b,'close')
    await action('pause',{id})
    await closeB
    assert.equal((await rpc(prefix)).status,503)
    await assert.rejects(connect(token,'B'),/403/)
    assert.deepEqual(await (await rpc('')).json(),{label:'A'})
    const closeA=once(a,'close')
    await action('pause-all')
    await closeA
    assert.equal((await rpc('')).status,503)
    await stop();await start()
    await assert.rejects(connect(legacyToken,'A'),/403/)
    assert.match(await page(),/管理员账号/)
    const renewed=await post('/admin/login',admin)
    const fresh=renewed.headers.get('set-cookie').split(';')[0]
    const consoleHtml=await (await fetch(base+'/admin',{headers:{cookie:fresh}})).text()
    const newCsrf=/name="csrf" value="([\w-]+)"/.exec(consoleHtml)[1]
    const resume=(op,more={})=>post('/admin/action',{op,csrf:newCsrf,...more},{cookie:fresh})
    await resume('resume-all')
    await connect(legacyToken,'A')
    await assert.rejects(connect(token,'B'),/403/)
    await resume('resume',{id});await connect(token,'B')
    assert.deepEqual(await (await rpc(prefix)).json(),{label:'B'})
    provisionAdmin(db,true,'operator')
    assert.equal((await resume('pause-all')).status,403)
    for(let i=0;i<8;i++)assert.equal((await post('/admin/login',{username:'operator',password:'wrong'})).status,401)
    assert.equal((await post('/admin/login',admin)).status,429)
  } finally {
    for(const ws of wsList) if(ws.readyState===WebSocket.OPEN)ws.terminate()
    await stop();db.close();await rm(directory,{recursive:true,force:true})
  }
})
