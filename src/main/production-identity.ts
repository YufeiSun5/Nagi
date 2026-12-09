import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { RemoteActor } from '../mcp/production-tasks'

const secret=()=>randomBytes(32).toString('base64url')
const hash=(s:string)=>createHash('sha256').update(s).digest('base64url')
const clock=()=>Math.floor(Date.now()/1000)
const json=(status:number,result:unknown)=>({status,result})
const invalid=()=>json(400,{error:'invalid_grant'})
const userId=z.uuid()
const username=z.string().trim().min(1).max(100).regex(/^[\p{L}\p{N}._@+-]+$/u)
const password=z.string().min(12).max(200)
const actions=z.discriminatedUnion('op',[
  z.object({op:z.literal('list')}),z.object({op:z.literal('create'),username,password}),
  z.object({op:z.enum(['sessions','revoke','disable','enable']),id:userId}),
  z.object({op:z.literal('revoke-session'),id:userId,session:userId})
])
const derive=(value:string,salt:string)=>new Promise<Buffer>((resolve,reject)=>{
  scrypt(value,salt,32,{N:32768,r:8,p:1,maxmem:48*1024*1024},(e,b)=>e?reject(e):resolve(b))
})
function loopbackCallback(raw:string) {
  try {
    const url=new URL(raw)
    return raw.length<=1500 && url.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname) &&
      !url.username && !url.password && !url.hash
  } catch {return false}
}
type Pending={expires:number;origin:string;redirect:string;state:string;challenge:string;client:string;cookie:string;user?:string;revision?:number}
type Member={id:string;username:string;salt:string;verifier:string;enabled:number;temporary:number;revision:number}
type Parameters=Record<string,string>
export class ProductionIdentity {
  private db:DatabaseSync
  private forms=new Map<string,Pending>()
  private codes=new Map<string,Pending>()
  private failed=new Map<string,{since:number;count:number}>()
  private hashing=0
  private readonly dummySalt=secret()
  constructor(file:string) {
    this.db=new DatabaseSync(file)
    this.db.exec(`PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS member(id TEXT PRIMARY KEY,username TEXT UNIQUE COLLATE NOCASE,salt TEXT,verifier TEXT,enabled INTEGER,temporary INTEGER,revision INTEGER);
      CREATE TABLE IF NOT EXISTS login(id TEXT PRIMARY KEY,user TEXT REFERENCES member(id),origin TEXT,client TEXT,access TEXT UNIQUE,access_until INTEGER,
        refresh TEXT UNIQUE,expires INTEGER,start INTEGER,lastAccess INTEGER);
      CREATE INDEX IF NOT EXISTS login_owner ON login(user);
      CREATE TABLE IF NOT EXISTS client(id TEXT PRIMARY KEY,redirects TEXT,created INTEGER);`)
  }
  private sweep() {
    for(const map of [this.forms,this.codes]) for(const [k,v] of map) if(v.expires<=clock()) map.delete(k)
    for(const [k,v] of this.failed) if(v.since+300<=clock()) this.failed.delete(k)
    this.db.prepare('DELETE FROM login WHERE expires<=?').run(clock())
  }
  private async verifier(value:string,salt:string) {
    if(this.hashing>=2) throw Error('Login service busy')
    this.hashing++
    try {return await derive(value,salt)} finally {this.hashing--}
  }
  async users(raw:unknown) {
    const a=actions.parse(raw)
    if(a.op==='list') return this.db.prepare('SELECT id,username,enabled FROM member ORDER BY username').all().map(u=>({...u,enabled:!!u.enabled}))
    if(a.op==='create'){
      const salt=secret(), verifier=await this.verifier(a.password,salt)
      this.db.prepare('INSERT INTO member VALUES(?,?,?,?,1,1,1)').run(randomUUID(),a.username,salt,verifier.toString('hex'))
      return {created:true}
    }
    if(!this.db.prepare('SELECT id FROM member WHERE id=?').get(a.id)) throw Error('Unknown member')
    if(a.op==='sessions')return this.db.prepare('SELECT id,start,lastAccess FROM login WHERE user=? AND expires>?').all(a.id,clock())
    if(a.op==='revoke-session'){
      this.db.prepare('DELETE FROM login WHERE id=? AND user=?').run(a.session,a.id)
    } else {
      if(a.op!=='revoke')this.db.prepare('UPDATE member SET enabled=?,revision=revision+1 WHERE id=?').run(a.op==='enable'?1:0,a.id)
      else this.db.prepare('UPDATE member SET revision=revision+1 WHERE id=?').run(a.id)
      this.db.prepare('DELETE FROM login WHERE user=?').run(a.id)
    }
    return {updated:true}
  }
  actor(origin:string,token:string):RemoteActor|undefined {
    const row=this.db.prepare(`SELECT m.id AS user,m.username AS name,l.id AS session FROM login l JOIN member m ON l.user=m.id
      WHERE l.access=? AND l.origin=? AND l.access_until>? AND l.expires>? AND m.enabled=1`).get(hash(token),origin,clock(),clock())
    if(!row)return
    this.db.prepare('UPDATE login SET lastAccess=? WHERE id=? AND lastAccess<?').run(clock(),row.session,clock()-30)
    return row as unknown as RemoteActor
  }
  private clientAllowed(client:string,redirect:string) {
    if(!loopbackCallback(redirect))return false
    if(client==='nagi-mcp')return true
    const row=this.db.prepare('SELECT redirects FROM client WHERE id=?').get(client)
    return !!row && (JSON.parse(String(row.redirects)) as string[]).includes(redirect)
  }
  private issue(origin:string,client:string,user:string,sid?:string) {
    const access=secret(),refresh=secret(),now=clock()
    if(sid) this.db.prepare('UPDATE login SET access=?,access_until=?,refresh=?,lastAccess=? WHERE id=?')
      .run(hash(access),now+300,hash(refresh),now,sid)
    else this.db.prepare('INSERT INTO login VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(randomUUID(),user,origin,client,hash(access),now+300,hash(refresh),now+86400*7,now,now)
    return json(200,{access_token:access,refresh_token:refresh,expires_in:300,token_type:'Bearer',scope:'nagi'})
  }
  async auth(origin:string,op:string,p:Parameters,cookie:string) {
    this.sweep()
    if(op==='register'){
      const redirects=z.array(z.string().refine(loopbackCallback)).min(1).max(4).safeParse(JSON.parse(p.redirects || 'null'))
      if(!redirects.success || p.method!=='none')return json(400,{error:'invalid_client_metadata'})
      // Reusing a callback set makes registration idempotent and bounds growth.
      const value=JSON.stringify([...new Set(redirects.data)].sort())
      const prior=this.db.prepare('SELECT id FROM client WHERE redirects=?').get(value)
      if(!prior && Number(this.db.prepare('SELECT count(*) AS n FROM client').get()?.n)>=512)return json(429,{error:'registration_limit'})
      const id=prior?.id ?? randomUUID()
      if(!prior)this.db.prepare('INSERT INTO client VALUES(?,?,?)').run(id,value,clock())
      return json(201,{client_id:id,redirect_uris:redirects.data,token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']})
    }
    if(op==='authorize'){
      if(!this.clientAllowed(p.client_id,p.redirect_uri) || p.response_type!=='code' || p.code_challenge_method!=='S256' ||
        !/^[A-Za-z0-9_-]{43}$/.test(p.code_challenge) || (p.state??'').length>1000 ||
        (p.resource && p.resource!==origin+'/mcp') || (p.scope && p.scope!=='nagi'))return json(400,{error:'invalid_request'})
      if(this.forms.size>=256)return json(429,{error:'busy'})
      const flow=secret(), browser=secret()
      this.forms.set(hash(flow),{origin,redirect:p.redirect_uri,client:p.client_id,state:p.state??'',challenge:p.code_challenge,
        cookie:hash(browser),expires:clock()+300})
      return {status:200,view:'login',flow,cookie:browser}
    }
    if(op==='login'){
      const key=hash(p.flow||''), f=this.forms.get(key)
      if(!f || f.origin!==origin || f.cookie!==hash(cookie))return invalid()
      // Consume before any asynchronous password derivation. A repeated form submission cannot mint two grants.
      this.forms.delete(key)
      const repeat=(message:string)=>{
        const flow=secret();this.forms.set(hash(flow),f)
        return {status:200,view:f.user?'password':'login',flow,message}
      }
      let user:Member|undefined
      if(f.user){
        if(!password.safeParse(p.new_password).success || p.new_password!==p.confirm)return repeat('两次输入须一致，密码至少 12 位。')
        const salt=secret(), verifier=await this.verifier(p.new_password,salt)
        const update=this.db.prepare('UPDATE member SET salt=?,verifier=?,temporary=0,revision=revision+1 WHERE id=? AND revision=? AND enabled=1')
          .run(salt,verifier.toString('hex'),f.user,f.revision!)
        if(!update.changes)return invalid()
        user=this.db.prepare('SELECT * FROM member WHERE id=?').get(f.user) as unknown as Member
      } else {
        const name=p.username?.trim()||''
        const attemptKey=hash(name.toLowerCase())
        const attempts=this.failed.get(attemptKey) ?? {since:clock(),count:0}
        if(attempts.count>=6 || this.failed.size>2048 || !name || name.length>100 || !p.password || p.password.length>200)
          return repeat('登录暂不可用，请稍后重试。')
        attempts.count++;this.failed.set(attemptKey,attempts)
        user=this.db.prepare('SELECT * FROM member WHERE username=?').get(name) as unknown as Member|undefined
        const derived=await this.verifier(p.password,user?.salt??this.dummySalt)
        if(!user || !user.enabled || !timingSafeEqual(derived,Buffer.from(user.verifier,'hex')))return repeat('用户名或密码有误。')
        const current=this.db.prepare('SELECT revision,enabled FROM member WHERE id=?').get(user.id)
        if(!current?.enabled || current.revision!==user.revision)return invalid()
        this.failed.delete(attemptKey)
        f.user=user.id; f.revision=user.revision
        if(user.temporary)return repeat('')
      }
      const code=secret()
      this.codes.set(hash(code),{...f,user:user.id,revision:user.revision,expires:clock()+60})
      const redirect=new URL(f.redirect);redirect.searchParams.set('code',code)
      if(f.state)redirect.searchParams.set('state',f.state)
      redirect.searchParams.set('iss',origin)
      return {status:303,location:redirect.href}
    }
    if(op==='token'){
      if(p.resource && p.resource!==origin+'/mcp')return invalid()
      if(p.grant_type==='refresh_token'){
        const row=this.db.prepare('SELECT l.id,l.user FROM login l JOIN member m ON m.id=l.user WHERE refresh=? AND origin=? AND client=? AND expires>? AND m.enabled=1')
          .get(hash(p.refresh_token||''),origin,p.client_id||'',clock())
        return row?this.issue(origin,p.client_id,String(row.user),String(row.id)):invalid()
      }
      const k=hash(p.code||''),f=this.codes.get(k)
      if(p.grant_type!=='authorization_code' || !f || f.client!==p.client_id || f.origin!==origin || f.redirect!==p.redirect_uri ||
        !/^[a-zA-Z0-9._~-]{43,128}$/.test(p.code_verifier) || hash(p.code_verifier)!==f.challenge)return invalid()
      this.codes.delete(k)
      const member=this.db.prepare('SELECT revision,enabled FROM member WHERE id=?').get(f.user!)
      return member?.enabled && member.revision===f.revision ? this.issue(origin,f.client,f.user!):invalid()
    }
    return invalid()
  }
}
