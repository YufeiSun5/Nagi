// Runs only against the dedicated local Compose test stack and an isolated Electron profile.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID, createHash, X509Certificate } from 'node:crypto'
import tls from 'node:tls'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { chromium, _electron } from 'playwright'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const origin='https://127.0.0.1:28443'
const endpoint=new URL(origin+'/mcp')
const temp=await mkdtemp(join(tmpdir(),'nagi-relay-test-'))
let app, browser
const clients=[]
const nonce=()=>randomBytes(32).toString('base64url')
async function signIn(username,password,metadata) {
  const ctx=await browser.newContext()
  const page=await ctx.newPage()
  page.setDefaultTimeout(12000)
  const verifier=nonce(), state=nonce(), redirect='http://127.0.0.1:19873/callback'
  const params=new URLSearchParams({client_id:'nagi-mcp',redirect_uri:redirect,response_type:'code',
    scope:'nagi',state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'})
  await page.route(redirect+'*',route=>route.fulfill({body:'Signed in'}))
  try {
    await page.goto(metadata.authorization_endpoint+'?'+params)
    await page.locator('#username').fill(username)
    await page.locator('#password').fill(password)
    await page.locator('#kc-login').click()
    for(let i=0;i<3 && !page.url().startsWith(redirect);i++){
      const field=page.locator('#password-new, [name=firstName]').first()
      await Promise.race([field.waitFor(),page.waitForURL(redirect+'*')]).catch(async()=>{
        const fields=await page.locator('input').evaluateAll(items=>items.map(el=>el.name))
        const error=await page.locator('body').innerText()
        const code=/^\{"error":"([a-z_]+)"\}$/.exec(error)?.[1]
        throw Error('Unexpected sign-in step '+new URL(page.url()).pathname+' '+(code??'')+'; fields '+fields.join(','))
      })
      if(page.url().startsWith(redirect)) break
      if(await page.locator('#password-new').isVisible()){
        const changed=nonce()
        await page.locator('#password-new').fill(changed)
        await page.locator('#password-confirm').fill(changed)
      } else {
        await page.locator('[name=firstName]').fill('Test')
        await page.locator('[name=lastName]').fill('User')
        await page.locator('[name=email]').fill(username+'@example.invalid')
      }
      await page.locator('form [type=submit]').first().click()
    }
    await page.waitForURL(redirect+'*')
    const callback=new URL(page.url())
    assert.equal(callback.searchParams.get('state'),state)
    const response=await fetch(metadata.token_endpoint,{method:'POST',body:new URLSearchParams({
      grant_type:'authorization_code',client_id:'nagi-mcp',redirect_uri:redirect,
      code:callback.searchParams.get('code'),code_verifier:verifier})})
    assert.equal(response.status,200)
    return (await response.json()).access_token
  } finally {await ctx.close()}
}
async function client(token) {
  const c=new Client({name:'relay-acceptance',version:'1.0'})
  await c.connect(new StreamableHTTPClientTransport(endpoint,{requestInit:{headers:{Authorization:'Bearer '+token}}}))
  clients.push(c)
  return c
}
const call=async(c,name,args={})=>{
  const reply=await c.callTool({name,arguments:args})
  return JSON.parse(reply.content[0].text)
}
try {
  const challenge=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
  assert.equal(challenge.status,401)
  const resource=await (await fetch(origin+'/.well-known/oauth-protected-resource/mcp')).json()
  assert.equal(resource.resource,endpoint.href)
  const metadata=await (await fetch(resource.authorization_servers[0]+'/.well-known/oauth-authorization-server')).json()
  // Chromium trusts only the test server's leaf key; Node verifies its CA and IP first.
  const pin=await new Promise((ok,fail)=>{
    const s=tls.connect({host:'127.0.0.1',port:28443},()=>{
      try {
        const cert=new X509Certificate(s.getPeerCertificate().raw)
        ok(createHash('sha256').update(cert.publicKey.export({type:'spki',format:'der'})).digest('base64'))
      } finally {s.end()}
    })
    s.on('error',fail)
  })
  browser=await chromium.launch({channel:process.env.NAGI_TEST_BROWSER || 'msedge',args:['--ignore-certificate-errors-spki-list='+pin]})
  const env={...process.env,NAGI_DATA_DIR:temp,NAGI_MCP_PORT:'0'}
  delete env.NAGI_WOS_LOGIN_CONFIG
  const executablePath=process.env.NAGI_TEST_EXECUTABLE
  app=await _electron.launch({executablePath,args:[...(executablePath?[]:[resolve('.')]),'--show-inactive'],env})
  const page=await app.firstWindow()
  await page.waitForFunction(()=>!!window.nagi?.productionStatus)
  const docker=process.env.NAGI_TEST_DOCKER_WSL?['wsl.exe','-d',process.env.NAGI_TEST_DOCKER_WSL,'--exec','docker']:['docker']
  const code=execFileSync(docker[0],[...docker.slice(1),'exec','nagi-relay-acceptance-relay-1','node','server.mjs','pair-code'],{encoding:'utf8'}).trim()
  await page.evaluate(([origin,code])=>window.nagi.productionPair(origin,code),[origin,code])
  await page.waitForFunction(async()=>(await window.nagi.productionStatus()).online)
  const reused=await fetch(origin+'/device/pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code})})
  assert.equal(reused.status,403)
  console.log('PASS verified HTTPS discovery, desktop pairing and one-time code')
  const tokens=[],names=[]
  for(let i=0;i<2;i++){
    const username='qa-'+randomUUID(),password=nonce()
    await page.evaluate(action=>window.nagi.productionUsers(action),{op:'create',username,password})
    tokens.push(await signIn(username,password,metadata))
    names.push(username)
  }
  const [a,b]=await Promise.all(tokens.map(client))
  const catalog=await a.listTools()
  if(process.argv.includes('--connectors')){
    assert.ok(catalog.tools.some(t=>t.name==='run_connector_operation'))
    const admin=action=>page.evaluate(a=>window.nagi.connectorAdmin(a),action)
    const db=join(temp,'cloud-fixture.accdb')
    execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"$c=New-Object -ComObject ADOX.Catalog; [void]$c.Create('Provider=Microsoft.ACE.OLEDB.12.0;Data Source='+$env:NAGI_ACCESS_FIXTURE); $c.ActiveConnection.Close()"],{env:{...process.env,NAGI_ACCESS_FIXTURE:db},windowsHide:true})
    await admin({op:'install',plugin:'odbc',version:'1.1.0'})
    const {id}=await admin({op:'save',name:'Cloud fixture',plugin:'odbc',version:'1.1.0',dsn:'Driver={Microsoft Access Driver (*.mdb, *.accdb)};DBQ='+db})
    const desktop=await page.evaluate(()=>window.nagi.connectorState())
    assert.equal(desktop.gateway.enabled,false)
    assert.deepEqual(desktop.connections[0].identities,[])
    assert.equal((await call(a,'list_connector_connections'))[0].id,id)
    const run=(client,operation,statement,params=[])=>call(client,'run_connector_operation',{connection_id:id,operation,statement,params})
    assert.ok('affected' in await run(a,'execute','CREATE TABLE rows_test (n INTEGER)'))
    assert.equal((await run(a,'execute','INSERT INTO rows_test (n) VALUES (?)',[42])).affected,1)
    assert.deepEqual((await run(b,'query','SELECT n FROM rows_test')).rows,[[42]])
    const task=await call(a,'claim_production_task',{resource:'connection:'+id})
    const op={task_id:task.id,operation_id:randomUUID(),input:{connection_id:id,operation:'execute',statement:'INSERT INTO rows_test (n) VALUES (?)',params:[43]}}
    assert.equal((await call(a,'run_connector_operation',op)).affected,1)
    assert.deepEqual(await call(a,'run_connector_operation',op),{affected:1})
    assert.equal((await run(b,'query','SELECT n FROM rows_test')).code,'resource_busy')
    await call(a,'release_production_task',{task_id:task.id})
    assert.deepEqual((await run(b,'query','SELECT n FROM rows_test ORDER BY n')).rows,[[42],[43]])
    console.log('PASS authenticated relay invokes native MCP connectors with LAN HTTP off and zero identity codes; legacy task and replay preserved')
  } else {
  assert.ok(catalog.tools.some(t=>t.name==='set_capability_tool_note'))
  const {packs}=await call(a,'list_capability_packs')
  const tools=[...new Set(packs.flatMap(p=>p.tools))].slice(0,2)
  assert.equal(tools.length,2)
  const claim=(c,i)=>call(c,'claim_production_task',{resource:'note:'+tools[i]})
  const left=await claim(a,0),right=await claim(b,1)
  assert.equal((await claim(b,0)).code,'resource_busy')
  const update=(c,input)=>call(c,'set_capability_tool_note',input)
  const inputs=[left,right].map((task,i)=>({task_id:task.id,operation_id:randomUUID(),input:{tool_name:tools[i],note:'QA '+i}}))
  const values=await Promise.all([update(a,inputs[0]),update(b,inputs[1])])
  assert.deepEqual(values.map(r=>r.note),['QA 0','QA 1'])
  assert.deepEqual(await update(a,inputs[0]),values[0])
  assert.equal((await update(b,inputs[0])).code,'operation_conflict')
  const notes=await call(b,'read_capability_tool_notes')
  for(const [i,tool] of tools.entries())assert.equal(notes[tool],'QA '+i)
  assert.equal((await call(b,'release_production_task',{task_id:left.id})).code,'task_unavailable')
  assert.equal((await call(a,'release_production_task',{task_id:left.id})).released,true)
  console.log('PASS two independent OAuth/PKCE logins, parallel notes, conflict, replay and ownership')
  }
  const users=await page.evaluate(()=>window.nagi.productionUsers({op:'list'}))
  const target=users.find(u=>u.username===names[1])
  await page.evaluate(id=>window.nagi.productionUsers({op:'revoke',id}),target.id)
  const revoked=await fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+tokens[1],'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'ping'})})
  assert.equal(revoked.status,401)
  await call(a,'list_slots')
  console.log('PASS revoked session rejected and other user retained access')
} finally {
  await Promise.allSettled(clients.map(c=>c.close()))
  await browser?.close()
  await app?.close()
  await rm(temp,{recursive:true,force:true,maxRetries:3})
}
