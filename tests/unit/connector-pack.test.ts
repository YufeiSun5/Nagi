import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { digest, unpack } from '../../src/main/connector-pack.ts'

test('connector install verifies publisher, target and exact executable bytes',()=>{
  const keys=generateKeyPairSync('ed25519'), publicKey=keys.publicKey.export({format:'pem',type:'spki'}).toString()
  const binary=Buffer.from('test worker')
  function pack(platform:string=process.platform,data=binary){
    const manifest=Buffer.from(JSON.stringify({format:1,id:'fixture',name:'Fixture',example:'dsn',version:'1.0.0',platform,arch:process.arch,sha256:digest(binary)}))
    return Buffer.from(JSON.stringify({manifest:manifest.toString('base64'),signature:sign(null,manifest,keys.privateKey).toString('base64'),data:data.toString('base64')}))
  }
  assert.deepEqual(unpack(pack(),publicKey).binary,binary)
  assert.throws(()=>unpack(pack()),/signature/)
  assert.throws(()=>unpack(pack(process.platform==='linux'?'win32':'linux'),publicKey),/platform/)
  assert.throws(()=>unpack(pack(process.platform,Buffer.from('edited')),publicKey),/digest/)
})
