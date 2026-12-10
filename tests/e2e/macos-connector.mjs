import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { chromium } from 'playwright'

const profile = join(homedir(),'Library/Application Support/Nagi')
const debugPort = (await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]
const browser = await chromium.connectOverCDP('http://127.0.0.1:'+debugPort)
const desk = browser.contexts()[0].pages().find(page=>page.url().startsWith('file:'))
assert.ok(desk)
const admin = action=>desk.evaluate(a=>window.nagi.connectorAdmin(a),action)
const state = await desk.evaluate(()=>window.nagi.connectorState())
assert.equal(state.platform,'darwin')
assert.equal(state.arch,'arm64')
const selected=(await admin({op:'catalog'})).filter(p=>p.version==='1.1.0')
assert.deepEqual(selected.map(p=>p.id).sort(),['mysql','odbc','postgresql'])
try {
  await admin({op:'install',plugin:'postgresql',version:'1.1.0'})
  const dsn='postgresql://fixture@127.0.0.1:25432/postgres?sslmode=disable'
  const {id}=await admin({op:'save',name:'Fixture',plugin:'postgresql',version:'1.1.0',dsn})
  const {id:identity,token}=await admin({op:'issue',id,name:'Local test'})
  await desk.reload()
  const revealed = await admin({op:'reveal',id,identity})
  assert.ok(revealed.token === token, 'Stored identity can be read after the renderer reloads')
  const probe=createServer()
  await new Promise(ok=>probe.listen(0,'127.0.0.1',ok))
  const port=probe.address().port
  await new Promise(ok=>probe.close(ok))
  await admin({op:'gateway',host:'127.0.0.1',enabled:true,port})
  const query=()=>fetch('http://127.0.0.1:'+port+'/v1/connections/'+id+'/run',{method:'POST',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({operation:'query',statement:'select 42 as n'})})
  const result=await (await query()).json()
  assert.deepEqual(result.result?.rows,[[42]],JSON.stringify(result))
  await admin({op:'revoke',id,identity})
  assert.equal((await query()).status, 401)
  await admin({op:'remove',id})
  console.log('PASS packaged macOS connector install, encrypted identity readback, PostgreSQL query and revocation')
} finally {await browser.close()}
