import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { ProductionIdentity } from '../../src/main/production-identity.ts'

test('local authorization binds login, redirect, PKCE, resource, refresh and revocation',async()=>{
  const identity=new ProductionIdentity(':memory:')
  const origin='https://nagi.example', redirect='http://127.0.0.1:12345/callback'
  const secret=()=>randomBytes(32).toString('base64url')
  const initial=secret(), next=secret(),verifier=secret()
  await identity.users({op:'create',username:'member',password:initial})
  const raw=async(op:string,p:Record<string,string>,cookie='')=>
    await identity.auth(origin,op,p,cookie) as {status:number;view:string;cookie:string;flow:string;location:string;result:Record<string,string>}
  const start={client_id:'nagi-mcp',code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url'),
    redirect_uri:redirect,response_type:'code',state:secret(),resource:origin+'/mcp'}
  assert.equal((await raw('authorize',{...start,redirect_uri:'https://invalid.example/callback'})).status,400)
  const form=await raw('authorize',start)
  assert.equal((await raw('login',{flow:form.flow,username:'member',password:initial},'wrong')).status,400)
  const change=await raw('login',{flow:form.flow,username:'member',password:initial},form.cookie)
  assert.equal(change.view,'password')
  const approved=await raw('login',{flow:change.flow,new_password:next,confirm:next},form.cookie)
  const target=new URL(approved.location)
  assert.equal(target.searchParams.get('state'),start.state)
  const exchange={grant_type:'authorization_code',client_id:'nagi-mcp',code_verifier:verifier,redirect_uri:redirect,code:target.searchParams.get('code')!}
  assert.equal((await raw('token',{...exchange,code_verifier:secret()})).status,400)
  const tokens=(await raw('token',exchange)).result
  assert.equal((await raw('token',exchange)).status,400)
  const actor=identity.actor(origin,tokens.access_token)!
  assert.equal(actor.name,'member')
  assert.equal(identity.actor('https://other.example',tokens.access_token),undefined)
  const refresh={grant_type:'refresh_token',client_id:'nagi-mcp',refresh_token:tokens.refresh_token}
  const rotated=(await raw('token',refresh)).result
  assert.equal((await raw('token',refresh)).status,400)
  assert.equal(identity.actor(origin,tokens.access_token),undefined)
  assert.equal(identity.actor(origin,rotated.access_token)?.session,actor.session)
  await identity.users({op:'revoke-session',id:actor.user,session:actor.session})
  assert.equal(identity.actor(origin,rotated.access_token),undefined)
  assert.equal((await raw('token',{...refresh,refresh_token:rotated.refresh_token})).status,400)
})
