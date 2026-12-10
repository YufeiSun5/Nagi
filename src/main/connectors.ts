import { DatabaseSync } from 'node:sqlite'
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http'
import { execFile } from 'node:child_process'
import { mkdirSync, existsSync, writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { assetUrl, catalog, digest, download, packageLimit, publisher, unpack } from './connector-pack.ts'
import { lanAddresses } from './connector-addresses.ts'
import type { ConnectorPlugin, ConnectorState } from '../shared/connectors.ts'

const name = z.string().trim().min(1).max(100), id = z.uuid()
export const operation = z.object({operation:z.string().min(1).max(64),statement:z.string().max(100000).optional(),
  params:z.array(z.union([z.string(),z.number(),z.boolean(),z.null()])).max(1000).optional()}).strict()
const actions = z.discriminatedUnion('op',[
  z.object({op:z.literal('catalog')}), z.object({op:z.literal('drivers')}),
  z.object({op:z.enum(['install','uninstall']),plugin:name,version:name}),
  z.object({op:z.literal('save'),id:id.optional(),name,plugin:name,version:name,dsn:z.string().min(1).max(8192).optional()}),
  z.object({op:z.enum(['ping','remove']),id}),z.object({op:z.literal('issue'),id,name}),
  z.object({op:z.enum(['revoke','reveal']),id,identity:id}),
  z.object({op:z.literal('gateway'),enabled:z.boolean(),host:z.enum(['127.0.0.1','0.0.0.0']),port:z.number().int().min(1).max(65535)})
])
type Vault = {seal(s:string):Buffer; open(b:Buffer):string}
type Listen = {enabled:boolean;host:string;port:number}
type Saved = {id:string;name:string;plugin:string;version:string;dsn:Uint8Array;binary:string}
class RequestError extends Error {
  readonly status: number
  constructor(status:number,message:string){super(message);this.status=status}
}

export class Connectors {
  private root: string
  private vault: Vault
  private get: typeof fetch
  private key: string
  private db: DatabaseSync
  private server?: Server
  private error?: string
  private binding:Promise<void> = Promise.resolve()
  private active = new Map<string,number>()
  private jobs = new Set<ReturnType<typeof execFile>>()
  guard: (id:string,work:()=>Promise<unknown>)=>Promise<unknown> = (_id,work)=>work()
  constructor(root:string,vault:Vault,get:typeof fetch=fetch,key=publisher) {
    this.root = root
    this.vault = vault
    this.get = get
    this.key = key
    mkdirSync(root,{recursive:true,mode:0o700})
    this.db = new DatabaseSync(join(root,'connectors.sqlite'))
    this.db.exec(`PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS plugins (id TEXT, version TEXT, name TEXT, example TEXT, binary TEXT NOT NULL, PRIMARY KEY(id,version));
      CREATE TABLE IF NOT EXISTS connections (id TEXT PRIMARY KEY,name TEXT,plugin TEXT,version TEXT,dsn BLOB NOT NULL, FOREIGN KEY(plugin,version) REFERENCES plugins(id,version));
      CREATE TABLE IF NOT EXISTS identities (id TEXT PRIMARY KEY, name TEXT, connection TEXT REFERENCES connections(id) ON DELETE CASCADE, hash TEXT UNIQUE, secret BLOB);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`)
    const idCols = this.db.prepare('PRAGMA table_info(identities)').all() as { name: string }[]
    if (!idCols.some(c => c.name === 'secret')) {
      this.db.exec('ALTER TABLE identities ADD COLUMN secret BLOB')
    }
  }
  private config():Listen {
    const row=this.db.prepare("SELECT value FROM settings WHERE key='gateway'").get()
    return row ? JSON.parse(String(row.value)) : {enabled:false,host:'0.0.0.0',port:8765}
  }
  state():ConnectorState {
    const rows=this.db.prepare('SELECT id,name,plugin,version FROM connections ORDER BY name').all() as Omit<ConnectorState['connections'][number],'identities'>[]
    return {platform:process.platform,arch:process.arch,plugins:this.db.prepare('SELECT id,version,name,example FROM plugins ORDER BY name,version').all() as ConnectorPlugin[],
      connections:rows.map(row=>({...row,identities:this.db.prepare('SELECT id,name FROM identities WHERE connection=? ORDER BY name').all(row.id) as {id:string;name:string}[]})),
      gateway:{...this.config(),addresses:lanAddresses(),online:Boolean(this.server?.listening),error:this.error}}
  }
  private connection(id:string) {
    const result=this.db.prepare('SELECT c.*,p.binary FROM connections c JOIN plugins p ON c.plugin=p.id AND c.version=p.version WHERE c.id=?').get(id) as Saved|undefined
    if (!result) throw new RequestError(404,'Connection not found')
    return result
  }
  install(bytes:Buffer,expected?:{plugin:string;version:string}) {
    const {info,binary}=unpack(bytes,this.key)
    if (expected && (expected.plugin!==info.id || expected.version!==info.version)) throw Error('Unexpected connector identity')
    const old=this.db.prepare('SELECT binary FROM plugins WHERE id=? AND version=?').get(info.id,info.version)
    if (old && old.binary!==info.sha256) throw Error('Installed version has a different digest')
    const path=this.path(info.sha256)
    if (!existsSync(path)) {
      const tmp=path+'.'+randomUUID()
      try {writeFileSync(tmp,binary,{mode:0o700,flag:'wx'});renameSync(tmp,path)}
      finally {if(existsSync(tmp))unlinkSync(tmp)}
    }
    this.db.prepare('INSERT OR IGNORE INTO plugins VALUES(?,?,?,?,?)').run(info.id,info.version,info.name,info.example,info.sha256)
  }
  private path(hash:string){return join(this.root,hash+(process.platform==='win32'?'.exe':''))}
  async importFile(file:string) {
    if ((await stat(file)).size>packageLimit) throw Error('Connector package too large')
    this.install(await readFile(file))
  }
  async admin(raw:unknown):Promise<unknown> {
    const a=actions.parse(raw)
    switch(a.op) {
      case 'catalog':return catalog(this.get)
      case 'install':this.install(await download(assetUrl(a.plugin,a.version),packageLimit,this.get),a);break
      case 'drivers':{
        if (!this.db.prepare("SELECT 1 FROM plugins WHERE id='odbc'").get()) throw Error('Install ODBC first')
        const win=process.platform==='win32'
        const manager=process.platform==='darwin' && existsSync('/opt/homebrew/bin/odbcinst')?'/opt/homebrew/bin/odbcinst':'odbcinst'
        return new Promise<string[]>((resolve,reject)=>execFile(win?'reg.exe':manager,win?
          ['query','HKLM\\SOFTWARE\\ODBC\\ODBCINST.INI\\ODBC Drivers']:['-q','-d'],{timeout:5000,windowsHide:true},(e,out)=>{
          if(e)return reject(Error('ODBC driver manager unavailable'))
          resolve(out.split(/\r?\n/).flatMap(line=>{const m=win?/^\s*(.+?)\s+REG_SZ\s+/i.exec(line):/^\[(.+)\]$/.exec(line);return m?[m[1]]:[]}))
        }))
      }
      case 'uninstall':{
        if(this.db.prepare('SELECT 1 FROM connections WHERE plugin=? AND version=?').get(a.plugin,a.version))throw Error('Connector version is used by a connection')
        const row=this.db.prepare('SELECT binary FROM plugins WHERE id=? AND version=?').get(a.plugin,a.version)
        if(row && this.active.has(String(row.binary)))throw Error('Connector is busy')
        this.db.prepare('DELETE FROM plugins WHERE id=? AND version=?').run(a.plugin,a.version)
        if(row && !this.db.prepare('SELECT 1 FROM plugins WHERE binary=?').get(row.binary) && existsSync(this.path(String(row.binary))))unlinkSync(this.path(String(row.binary)))
        break
      }
      case 'save':{
        const old=a.id?this.connection(a.id):undefined
        if(!a.dsn && !old)throw Error('Connection string required')
        const key=old?.id??randomUUID()
        this.db.prepare('INSERT INTO connections VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,plugin=excluded.plugin,version=excluded.version,dsn=excluded.dsn')
          .run(key,a.name,a.plugin,a.version,a.dsn?this.vault.seal(a.dsn):old!.dsn)
        return {id:key}
      }
      case 'remove':this.db.prepare('DELETE FROM connections WHERE id=?').run(a.id);break
      case 'ping':return this.run(a.id,{operation:'ping'})
      case 'issue':{
        this.connection(a.id)
        const token=randomBytes(32).toString('base64url'),identity=randomUUID()
        this.db.prepare('INSERT INTO identities (id,name,connection,hash,secret) VALUES(?,?,?,?,?)').run(identity,a.name,a.id,digest(token),this.vault.seal(token))
        return {id:identity,token}
      }
      case 'reveal':{
        const row=this.db.prepare('SELECT secret FROM identities WHERE id=? AND connection=?').get(a.identity,a.id) as {secret:Uint8Array|null}|undefined
        if(!row)throw new RequestError(404,'Identity not found')
        if(!row.secret)throw Error('LEGACY_IDENTITY_SECRET_UNAVAILABLE')
        return {token:this.vault.open(Buffer.from(row.secret))}
      }
      case 'revoke':this.db.prepare('DELETE FROM identities WHERE id=? AND connection=?').run(a.identity,a.id);break
      case 'gateway':{
        const update=this.binding.then(()=>this.listen(a))
        this.binding=update.catch(()=>undefined)
        await update;break
      }
    }
  }
  async run(connectionId:string,raw:unknown):Promise<unknown> {
    const input=operation.parse(raw), conn=this.connection(connectionId)
    if(this.jobs.size>=12)throw new RequestError(429,'Connector busy')
    const request=JSON.stringify({...input,dsn:this.vault.open(Buffer.from(conn.dsn))})
    const binary=conn.binary
    this.active.set(binary,(this.active.get(binary)??0)+1)
    try {
      return await new Promise((resolve,reject)=>{
        const child=execFile(this.path(binary),[],{timeout:30000,maxBuffer:4*1024*1024,windowsHide:true},(err,out)=>{
          this.jobs.delete(child)
          if(err)return reject(new RequestError(502,'Connector stopped; check data source before retrying a write'))
          try {
            const reply=JSON.parse(out)
            if(typeof reply.error==='string')return reject(new RequestError(422,reply.error.slice(0,300)))
            if(!Object.hasOwn(reply,'result'))throw Error()
            resolve(reply.result)
          } catch {reject(new RequestError(502,'Invalid connector response'))}
        })
        this.jobs.add(child);child.stdin?.on('error',()=>undefined);child.stdin?.end(request)
      })
    } finally { const count=this.active.get(binary)!-1;if(count)this.active.set(binary,count);else this.active.delete(binary) }
  }
  private async http(req:IncomingMessage,res:ServerResponse) {
    const send=(status:number,body:unknown)=>res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(body))
    try {
      const route=/^\/v1\/connections\/([0-9a-f-]{36})\/run$/.exec(req.url??'')
      if(!route)throw new RequestError(404,'Not found')
      if(req.method!=='POST')throw new RequestError(405,'POST required')
      const token=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization??'')
      const identity=token && this.db.prepare('SELECT id FROM identities WHERE connection=? AND hash=?').get(route[1],digest(token[1]))
      if(!identity)throw new RequestError(401,'Invalid identity')
      if(req.headers['content-type']?.split(';')[0].trim()!=='application/json')throw new RequestError(415,'JSON required')
      const chunks:Buffer[]=[];let size=0
      for await(const chunk of req){size+=chunk.length;if(size>131072)throw new RequestError(413,'Request too large');chunks.push(chunk)}
      const input=operation.safeParse(JSON.parse(Buffer.concat(chunks).toString()))
      if(!input.success)throw new RequestError(400,'Invalid operation')
      if(!this.db.prepare('SELECT 1 FROM identities WHERE id=? AND connection=?').get(identity.id,route[1]))throw new RequestError(401,'Identity revoked')
      send(200,{result:await this.guard(route[1],()=>this.run(route[1],input.data))})
    } catch(e){send(e instanceof RequestError?e.status:e instanceof SyntaxError?400:500,{error:e instanceof RequestError?e.message:'Request failed'})}
  }
  private shutdown(){this.server?.close();this.server?.closeAllConnections();this.server=undefined}
  private async bind(config:Listen) {
    const s=createServer({requestTimeout:15000,headersTimeout:10000},(req,res)=>{void this.http(req,res)})
    await new Promise<void>((resolve,reject)=>{s.once('error',reject);s.listen(config.port,config.host,resolve)})
    this.server=s
  }
  private async listen(config:Listen) {
    const old=this.config();this.shutdown()
    try {
      if(config.enabled)await this.bind(config)
      this.db.prepare("INSERT OR REPLACE INTO settings VALUES('gateway',?)").run(JSON.stringify({enabled:config.enabled,host:config.host,port:config.port}))
      this.error=undefined
    } catch(e){
      this.shutdown()
      if(old.enabled)await this.bind(old).catch(()=>{this.error='Could not restore HTTP listener'})
      throw e
    }
  }
  async start(){const c=this.config();if(c.enabled)await this.bind(c).catch(()=>{this.error='HTTP port unavailable'})}
  close(){this.shutdown();for(const child of this.jobs)child.kill();this.db.close()}
}
