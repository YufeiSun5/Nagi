import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { WebSocketServer, WebSocket } from 'ws'
import { adminConsole, provisionAdmin } from './admin.mjs'
import { connectStore, connectedRoute, routeState, routePrefix, primary, newPairCode, pair } from './store.mjs'

const db=connectStore(process.env.NAGI_STATE_DIR ?? '/data')
if(process.argv[2]==='pair-code'){console.log(newPairCode(db));process.exit(0)}
if(['admin-init','admin-reset'].includes(process.argv[2])){
  const credentials=provisionAdmin(db,process.argv[2]==='admin-reset',process.argv[3])
  if(credentials)console.log('Administrator: '+credentials.username+'\nPassword: '+credentials.password)
  else console.log('Administrator already initialized.')
  process.exit(0)
}
const origin=new URL(process.env.NAGI_PUBLIC_ORIGIN).origin
if(!origin.startsWith('https://')) throw Error('Public HTTPS origin required')
const metadata=issuer=>({issuer,authorization_endpoint:issuer+'/oauth/authorize',token_endpoint:issuer+'/oauth/token',
  registration_endpoint:issuer+'/oauth/register',scopes_supported:['nagi'],response_types_supported:['code'],
  grant_types_supported:['authorization_code','refresh_token'],code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none']})
const sockets=new WebSocketServer({noServer:true,maxPayload:16*1024*1024,perMessageDeflate:false})
const pending=new Map()
const devices=new Map()
function disconnect(id) {
  const ws=devices.get(id)
  devices.delete(id)
  ws?.terminate()
}
const admin=adminConsole(db,origin,devices,disconnect,read)
const routeId='[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}'
const namespace=new RegExp('^/nagi/('+routeId+')(/.*)$')
const discovery=new RegExp('^(/\\.well-known/oauth-(?:authorization-server|protected-resource))/nagi/('+routeId+')(/mcp)?$')
const rpcMethods=new Set(['initialize','ping','notifications/initialized','tools/list','tools/call'])
const bearer=req=>/^Bearer ([^\s]{1,256})$/i.exec(req.headers.authorization??'')?.[1]??''
function json(res,status,data){
  if(status===401)res.setHeader('WWW-Authenticate','Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource'+(res.routePrefix??'')+'/mcp"')
  res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'})
  res.end(data===undefined?undefined:JSON.stringify(data))
}
async function read(req,limit){
  let length=0
  const parts=[]
  for await(const part of req){
    length+=part.length
    if(length>limit)throw Error('oversize')
    parts.push(part)
  }
  return Buffer.concat(parts).toString('utf8')
}
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
function result(res,kind,msg){
  if(kind==='auth' && (msg.view==='login'||msg.view==='password') && /^[a-zA-Z0-9_-]{43}$/.test(msg.flow)){
    if(msg.cookie && /^[a-zA-Z0-9_-]{43}$/.test(msg.cookie))res.setHeader('Set-Cookie','__Host-nagi-flow'+(res.routePrefix??'').replaceAll('/','-')+'='+msg.cookie+'; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=300')
    const rotate=msg.view==='password'
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'same-origin',
      'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self' http://127.0.0.1:* http://localhost:* http://[::1]:*; frame-ancestors 'none'; base-uri 'none'"})
    const fields=rotate?'<label>新密码<input id="password-new" name="new_password" type="password" minlength="12" maxlength="200" autocomplete="new-password" required></label><label>确认新密码<input id="password-confirm" name="confirm" type="password" autocomplete="new-password" required></label>':
      '<label>用户名<input id="username" name="username" maxlength="100" autocomplete="username" required autofocus></label><label>密码<input id="password" name="password" type="password" maxlength="200" autocomplete="current-password" required></label>'
    res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nagi · 登录</title><style>*{box-sizing:border-box}body{background:#121518;color:#eceeed;font:16px system-ui;min-height:95vh;display:grid;place-items:center;margin:0}main{max-width:25rem;width:92%;padding:2rem}b{letter-spacing:.2em}label,input,button{display:block;width:100%}label{margin:1rem 0;color:#c3c6c5}input,button{margin:.4rem 0;padding:.75rem;border:1px solid #59605f;border-radius:.5rem;background:#202526;color:inherit;font:inherit}button{margin-top:1.4rem;background:#efbaa2;color:#241813;border:0;cursor:pointer}small{color:#abb2b0}</style><main><b>NAGI</b><h1>'+(rotate?'设置新密码':'登录 Nagi')+'</h1><small>'+esc(origin)+'</small><p>'+esc(msg.message||'')+'</p><form method="post" action="'+(res.routePrefix??'')+'/oauth/login"><input type="hidden" name="flow" value="'+esc(msg.flow)+'">'+fields+'<button id="kc-login" type="submit">'+(rotate?'保存并授权':'登录并授权 MCP 客户端')+'</button></form></main></html>')
    return
  }
  if(kind==='auth' && msg.status===303){
    const u=new URL(msg.location)
    if(u.protocol!=='http:' || !['localhost','127.0.0.1','[::1]'].includes(u.hostname) || u.username || u.password)throw Error('Invalid callback')
    res.writeHead(303,{Location:u.href,'Cache-Control':'no-store','Referrer-Policy':'no-referrer',
      'Set-Cookie':'__Host-nagi-flow'+(res.routePrefix??'').replaceAll('/','-')+'=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0'}).end()
    return
  }
  const status=[200,201,202,400,401,403,409,429,503,504].includes(msg.status)?msg.status:502
  json(res,status,msg.result)
}
function forward(res,message){
  if(routeState(db,res.routeId)?.paused)return json(res,503,{error:'forwarding_paused'})
  const device=devices.get(res.routeId)
  if(device?.readyState!==WebSocket.OPEN)return json(res,503,{error:'device_offline'})
  const deviceBusy=[...pending.values()].filter(request=>request.socket===device).length>=32
  if(deviceBusy || pending.size>=256 || device.bufferedAmount>2*1024*1024)return json(res,429,{error:'device_busy'})
  const id=randomUUID(),socket=device
  const finish=reply=>{
    if(!pending.delete(id))return
    clearTimeout(timer)
    if(!res.destroyed){
      try{result(res,message.kind,reply)}catch{json(res,502,{error:'invalid_device_reply'})}
    }
  }
  const timer=setTimeout(()=>finish({status:504,result:{error:'result_unknown',request_id:id}}),120000)
  pending.set(id,{socket,finish})
  res.once('close',()=>{clearTimeout(timer);pending.delete(id)})
  socket.send(JSON.stringify({id,...message}),err=>{if(err)finish({status:503,result:{error:'result_unknown',request_id:id}})})
}
const server=createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://relay.invalid')
    if(req.headers.origin && req.headers.origin!==origin)return json(res,403,{error:'origin_denied'})
    if(url.pathname==='/admin' || url.pathname.startsWith('/admin/')) return await admin(req,res,url.pathname)
    const scoped=namespace.exec(url.pathname), wellKnown=discovery.exec(url.pathname)
    const id=scoped?.[1]??wellKnown?.[2]??primary
    if(id!==primary && !routeState(db,id))return json(res,404,{error:'unknown_device'})
    const path=scoped?.[2]??(wellKnown?wellKnown[1]+(wellKnown[3]??''):url.pathname)
    res.routeId=id
    res.routePrefix=routePrefix(id)
    const issuer=origin+res.routePrefix
    if(req.method==='GET'){
      if(path==='/health')return json(res,200,{status:'ready'})
      if(path==='/.well-known/oauth-protected-resource/mcp'||path==='/.well-known/oauth-protected-resource')
        return json(res,200,{resource:issuer+'/mcp',authorization_servers:[issuer],scopes_supported:['nagi'],bearer_methods_supported:['header']})
      if(path==='/.well-known/oauth-authorization-server')return json(res,200,metadata(issuer))
      if(path==='/oauth/authorize')return forward(res,{kind:'auth',op:'authorize',p:Object.fromEntries(url.searchParams),cookie:''})
    }
    if(req.method!=='POST')return json(res,path==='/mcp'?405:404,{error:'unsupported'})
    if(path==='/oauth/token'||path==='/oauth/login'){
      if(!(req.headers['content-type']??'').startsWith('application/x-www-form-urlencoded'))return json(res,415,{error:'expected_form'})
      if(path==='/oauth/login' && req.headers.origin!==origin)return json(res,403,{error:'origin_denied'})
      const cookie=new RegExp('(?:^|;\\s*)__Host-nagi-flow'+res.routePrefix.replaceAll('/','-')+'=([a-zA-Z0-9_-]{43})(?:;|$)').exec(req.headers.cookie??'')?.[1]??''
      return forward(res,{kind:'auth',op:path.slice(7),p:Object.fromEntries(new URLSearchParams(await read(req,16384))),cookie})
    }
    if(!(req.headers['content-type']??'').startsWith('application/json'))return json(res,415,{error:'expected_json'})
    if(url.pathname==='/device/pair'){
      const request=JSON.parse(await read(req,512))
      const credentials=pair(db,request.code,request.namedRoutes===true)
      if(!credentials)return json(res,403,{error:'invalid_pairing_code'})
      disconnect(credentials.id)
      return json(res,200,{token:credentials.token,prefix:routePrefix(credentials.id)})
    }
    if(path==='/oauth/register'){
      const c=JSON.parse(await read(req,8192))
      return forward(res,{kind:'auth',op:'register',p:{redirects:JSON.stringify(c.redirect_uris??[]),method:String(c.token_endpoint_auth_method??'none')},cookie:''})
    }
    if(path!=='/mcp')return json(res,404,{error:'not_found'})
    if(!bearer(req))return json(res,401,{error:'unauthorized'})
    const rpc=JSON.parse(await read(req,1024*1024))
    if(rpc?.jsonrpc!=='2.0'||!rpcMethods.has(rpc.method))return json(res,400,{error:'unsupported_rpc'})
    forward(res,{kind:'mcp',bearer:bearer(req),rpc})
  }catch{if(!res.headersSent)json(res,400,{error:'invalid_request'})}
})
server.on('upgrade',(req,socket,head)=>{
  const id=connectedRoute(db,bearer(req))
  if(req.url!=='/device/connect'||req.headers.origin||!id){
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return
  }
  sockets.handleUpgrade(req,socket,head,ws=>{
    disconnect(id);devices.set(id,ws)
    let alive=true
    ws.on('pong',()=>{alive=true})
    const heartbeat=setInterval(()=>{if(!alive)return ws.terminate();alive=false;ws.ping()},20000)
    ws.on('message',data=>{
      try{const msg=JSON.parse(data.toString()),p=pending.get(msg.id);if(devices.get(id)===ws && p?.socket===ws)p.finish(msg)}
      catch{ws.close(1003)}
    })
    ws.on('error',()=>ws.terminate())
    ws.on('close',()=>{
      clearInterval(heartbeat)
      if(devices.get(id)===ws)devices.delete(id)
      for(const [id,p] of pending)if(p.socket===ws)p.finish({status:503,result:{error:'result_unknown',request_id:id}})
    })
  })
})
server.listen(Number(process.env.PORT??8080),process.env.BIND_HOST??'0.0.0.0')
