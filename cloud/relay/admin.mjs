import { randomBytes, randomUUID, scryptSync, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { newPairCode, routePrefix } from './store.mjs'

const derive = promisify(scrypt)
const secret = () => randomBytes(32).toString('base64url')
const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const cookie = '__Host-nagi-relay-admin'
const age = 30 * 60_000

export function provisionAdmin(db, reset, username='admin') {
  if (!/^[a-zA-Z0-9_.@-]{1,64}$/.test(username)) throw Error('Invalid admin username')
  const password=secret(), salt=secret()
  const result=db.prepare('UPDATE settings SET username=?,salt=?,verifier=? WHERE id=1 AND (verifier IS NULL OR ?=1)')
    .run(username,salt,scryptSync(password,salt,32).toString('hex'),reset?1:0)
  return result.changes ? {username,password} : undefined
}

const style = `*{box-sizing:border-box}html{color-scheme:dark}body{margin:0;background:#111417;color:#f1f2f3;font:15px/1.55 system-ui,sans-serif}main{width:min(48rem,94%);margin:8vh auto}header,article,summary,.toolbar{display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap}header{border-bottom:1px solid #38414a;padding-bottom:1rem}h1{font-size:1.45rem}h2{font-size:1rem}section{margin:1.5rem 0;padding:1.25rem;background:#1a2025;border:1px solid #35404a;border-radius:12px}article{border-top:1px solid #35404a;padding:.85rem 0}small,code{display:block;color:#bdc6ce;overflow-wrap:anywhere}button,input{font:inherit;border:1px solid #505f6b;color:inherit;background:#252e36;border-radius:6px;padding:.4rem .75rem}button,summary{cursor:pointer}label{display:grid;gap:.35rem;margin:.8rem 0}button:hover{background:#36424b}button:focus-visible,input:focus-visible,summary:focus-visible{outline:2px solid #ffb697}.login{max-width:26rem;margin:12vh auto}strong{overflow-wrap:anywhere}.toolbar form{margin:0}output{padding:.75rem;display:block;background:#28332e;overflow-wrap:anywhere}`
const hidden=(key,value)=>'<input type="hidden" name="'+key+'" value="'+escape(value)+'">'
function html(res,status,body) {
  res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'same-origin',
    'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"})
  res.end('<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nagi 云中转</title><style>'+style+'</style><main>'+body+'</main></html>')
}
const login = '<section class="login"><h1>Nagi 中转管理</h1><form method="post" action="/admin/login"><label>管理员账号<input required maxlength="64" autocomplete="username" name="username"></label><label>密码<input required type="password" maxlength="128" name="password" autocomplete="current-password"></label><button>登录</button></form></section>'
const redirect=res=>res.writeHead(303,{Location:'/admin','Cache-Control':'no-store'}).end()

export function adminConsole(db, origin, devices, disconnect, read) {
  const sessions=new Map()
  const failures=new Map()
  const dummySalt=secret()
  let hashing=0
  return async function admin(req,res,path) {
    const now=Date.now()
    for(const [key,s] of sessions) if(s.last+age<=now || s.end<=now) sessions.delete(key)
    for(const [key,f] of failures) if(f.end<=now) failures.delete(key)
    const cfg=db.prepare('SELECT paused,username,salt,verifier FROM settings WHERE id=1').get()
    if(!cfg.verifier) return html(res,503,'<h1>尚未初始化云端管理员</h1>')
    const token=/(?:^|;\s*)__Host-nagi-relay-admin=([\w-]{43})(?:;|$)/.exec(req.headers.cookie??'')?.[1]
    const session=sessions.get(token)
    const valid=!!session && session.version===cfg.verifier
    if(req.method==='GET' && ['/admin','/admin/'].includes(path)) {
      if(!valid) return html(res,200,login)
      session.last=now
      const form=(op,text,id='')=>'<form method="post" action="/admin/action">'+hidden('csrf',session.csrf)+hidden('op',op)+hidden('id',id)+'<button>'+text+'</button></form>'
      const rows=db.prepare('SELECT id,name,paused FROM routes ORDER BY rowid').all().map(r=>'<article><div><strong>'+escape(r.name)+'</strong><small>'+(cfg.paused?'全局已暂停':r.paused?'已暂停':devices.has(r.id)?'在线':'离线')+'</small><code>'+escape(origin+routePrefix(r.id)+'/mcp')+'</code></div><div class="toolbar">'+form(r.paused?'resume':'pause',r.paused?'恢复转发':'暂停转发',r.id)+form('pair','获取配对码',r.id)+'</div></article>').join('')
      const notice=session.notice
      delete session.notice
      return html(res,200,'<header><h1>Nagi 中转管理</h1>'+form('logout','退出登录')+'</header>'+(notice?'<output>'+escape(notice)+'</output>':'')+
        '<section><div class="toolbar"><strong>全部转发 · '+(cfg.paused?'已暂停':'已启用')+'</strong>'+form(cfg.paused?'resume-all':'pause-all',cfg.paused?'恢复全局转发':'暂停全部转发')+'</div></section>'+
        '<section><h2>Nagi 设备</h2>'+rows+'<details><summary>添加 Nagi</summary><form method="post" action="/admin/action">'+hidden('csrf',session.csrf)+hidden('op','add')+'<label>设备名称<input required name="name" maxlength="80"></label><button>创建并获取配对码</button></form></details></section>')
    }
    if(req.method!=='POST' || req.headers.origin!==origin || !/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers['content-type']??'')) return html(res,403,'请求未获授权')
    if(path==='/admin/login') {
      const addr=req.socket.remoteAddress
      const f=failures.get(addr)??{count:0,end:now+60_000}
      if(f.count>=8 || hashing>=2)return html(res,429,'请求过多，请稍后重试')
      f.count++;failures.set(addr,f)
      const p=new URLSearchParams(await read(req,2048))
      hashing++
      let matches
      try {
        const user=p.get('username')===cfg.username
        const hash=await derive((p.get('password')??'').slice(0,128),user?cfg.salt:dummySalt,32)
        matches=timingSafeEqual(hash,Buffer.from(cfg.verifier,'hex')) && user
      } finally {hashing--}
      if(!matches)return html(res,401,'<p>账号或密码错误</p>'+login)
      failures.delete(addr)
      const key=secret()
      if(sessions.size>=128)sessions.delete(sessions.keys().next().value)
      sessions.set(key,{csrf:secret(),version:cfg.verifier,last:now,end:now+8*3600_000})
      res.setHeader('Set-Cookie',cookie+'='+key+'; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800')
      return redirect(res)
    }
    if(!valid || path!=='/admin/action') return html(res,403,'请重新登录')
    const p=new URLSearchParams(await read(req,2048))
    if(p.get('csrf')!==session.csrf || sessions.get(token)!==session || session.version!==db.prepare('SELECT verifier FROM settings WHERE id=1').get().verifier)return html(res,403,'请求未获授权')
    session.last=now
    const op=p.get('op'),id=p.get('id')
    if(op==='logout'){
      sessions.delete(token)
      res.setHeader('Set-Cookie',cookie+'=; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=0')
    } else if(op==='pause-all' || op==='resume-all'){
      db.prepare('UPDATE settings SET paused=? WHERE id=1').run(op==='pause-all'?1:0)
      if(op==='pause-all')for(const key of [...devices.keys()])disconnect(key)
    } else if(op==='add'){
      const name=(p.get('name')??'').trim(), key=randomUUID()
      if(!name || name.length>80)return html(res,400,'请输入设备名称')
      db.prepare('INSERT INTO routes(id,name) VALUES(?,?)').run(key,name)
      session.notice=name+' · 配对码（10 分钟有效）：'+newPairCode(db,key)
    } else if(op==='pair' || op==='pause' || op==='resume'){
      const row=db.prepare('SELECT name FROM routes WHERE id=?').get(id)
      if(!row)return html(res,404,'设备不存在')
      if(op==='pair')session.notice=row.name+' · 配对码（10 分钟有效）：'+newPairCode(db,id)
      else {
        db.prepare('UPDATE routes SET paused=? WHERE id=?').run(op==='pause'?1:0,id)
        if(op==='pause')disconnect(id)
      }
    } else return html(res,400,'未知操作')
    redirect(res)
  }
}
