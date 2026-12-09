import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { z } from 'zod'
import type { RemoteActor } from '../mcp/production-tasks'
import { ProductionIdentity } from './production-identity'

const prefixSchema = z.union([z.literal(''), z.string().regex(/^\/nagi\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/)])
const configSchema = z.object({origin:z.string().url(),token:z.string().regex(/^[a-f0-9]{64}$/),prefix:prefixSchema.default('')})
const envelope = z.discriminatedUnion('kind',[
  z.object({kind:z.literal('mcp'),id:z.uuid(),bearer:z.string().max(256),
    rpc:z.object({jsonrpc:z.literal('2.0'),method:z.enum(['initialize','ping','notifications/initialized','tools/list','tools/call'])}).passthrough()}),
  z.object({kind:z.literal('auth'),id:z.uuid(),op:z.enum(['register','authorize','login','token']),p:z.record(z.string(),z.string().max(8192)),cookie:z.string().max(128)})
])
export type Reply = {status:number;result?:unknown}
export function relayOrigin(input:string) {
  const url = new URL(input)
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw Error('Use an HTTPS host and port')
  return url.origin
}
export class ProductionLink {
  private config?: z.infer<typeof configSchema>
  private ws?:WebSocket
  private timer?:ReturnType<typeof setTimeout>
  private backoff=1000
  private connecting=false
  private stopped=false
  private issue=''
  private seen?:string
  private file:string
  private identity:ProductionIdentity
  constructor(private directory:string,private execute:(actor:RemoteActor,rpc:Record<string,unknown>)=>Promise<Reply>) {
    this.file=join(directory,'production-relay.json')
    this.identity=new ProductionIdentity(join(directory,'production-members.sqlite'))
  }
  async start() {
    try {
      this.config=configSchema.parse(JSON.parse(await readFile(this.file,'utf8')))
      relayOrigin(this.config.origin)
      this.connect()
    } catch(error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.issue='Invalid relay configuration'
      } else if (process.env.NAGI_RELAY_ORIGIN && process.env.NAGI_PAIR_CODE_FILE) {
        try {
          const code = await readFile(process.env.NAGI_PAIR_CODE_FILE,'utf8')
          await this.pair(process.env.NAGI_RELAY_ORIGIN,code.trim())
        } catch {this.issue='Initial pairing failed. Check relay address, TLS trust and pairing code.'}
      }
    }
  }
  state() {
    return {origin:this.config?.origin ?? '',mcpUrl:this.config ? this.config.origin+this.config.prefix+'/mcp' : '',
      online:this.ws?.readyState===WebSocket.OPEN,lastConnected:this.seen,issue:this.issue}
  }
  async pair(input:string,code:string) {
    if (this.connecting) throw Error('Pairing already in progress')
    this.connecting=true
    try {
      const origin=relayOrigin(input)
      const response=await fetch(origin+'/device/pair',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
        headers:{'Content-Type':'application/json'},body:JSON.stringify({code:z.string().min(12).max(128).parse(code),namedRoutes:true})})
      if (!response.ok) throw Error('Device pairing failed ('+response.status+')')
      const reply=await response.json()
      const config=configSchema.parse({origin,token:reply.token,prefix:reply.prefix})
      await mkdir(this.directory,{recursive:true,mode:0o700})
      const temp=this.file+'.'+randomUUID()
      try {
        await writeFile(temp,JSON.stringify(config),{mode:0o600,flag:'wx'})
        await rename(temp,this.file)
      } finally {await rm(temp,{force:true})}
      this.disconnect()
      this.config=config
      this.issue=''
      this.connect()
      return this.state()
    } finally {this.connecting=false}
  }
  async users(action:unknown) {
    return this.identity.users(action)
  }
  private connect() {
    if (!this.config || this.stopped) return
    const ws = new WebSocket(this.config.origin.replace(/^https:/,'wss:')+'/device/connect',{
      headers:{Authorization:'Bearer '+this.config.token},maxPayload:1024*1024+4096,handshakeTimeout:10000,perMessageDeflate:false
    })
    this.ws=ws
    ws.on('open',() => {this.seen=new Date().toISOString();this.issue='';this.backoff=1000})
    ws.on('error',() => {if (ws===this.ws) this.issue='Relay connection failed'})
    ws.on('message',async data => {
      if (this.ws!==ws) return
      try {
        const msg=envelope.parse(JSON.parse(data.toString()))
        const {id}=msg
        let reply
        try {
          const origin=this.config!.origin+this.config!.prefix
          if(msg.kind==='auth') reply=await this.identity.auth(origin,msg.op,msg.p,msg.cookie)
          else {
            const actor=this.identity.actor(origin,msg.bearer)
            reply=actor?await this.execute(actor,msg.rpc):{status:401,result:{error:'unauthorized'}}
          }
        } catch {reply={status:503,result:{error:'request_failed'}}}
        if (ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify({id,...reply}))
      } catch {ws.close(1003)}
    })
    ws.on('close',() => {
      if (ws!==this.ws || this.stopped) return
      this.timer=setTimeout(()=>this.connect(),this.backoff)
      this.backoff=Math.min(this.backoff*2,30000)
    })
  }
  private disconnect() {clearTimeout(this.timer);const ws=this.ws;this.ws=undefined;ws?.terminate()}
  stop() {this.stopped=true;this.disconnect()}
}
