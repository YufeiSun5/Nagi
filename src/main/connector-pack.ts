import { createHash, verify } from 'node:crypto'
import { z } from 'zod'

export const repository = 'https://github.com/YufeiSun5/nagi-connectors'
export const publisher = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAD4PYGu3+Z0s7I7P9I9Nx/ZEX9zqmJTLrNxJMW2iUSNA=
-----END PUBLIC KEY-----`
const identifier = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/)
const version = z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/)
const entry = z.object({id:identifier,version,name:z.string().min(1).max(100),example:z.string().max(1000),
  platform:z.enum(['win32','linux','darwin']),arch:z.enum(['x64','arm64'])})
export const packageLimit = 32 * 1024 * 1024
const manifest = entry.extend({ format:z.literal(1), sha256:z.string().regex(/^[a-f0-9]{64}$/) })
const envelope = z.object({manifest:z.string().max(8192),signature:z.string().max(128),data:z.string().min(1)})
export const digest = (data:Buffer|string) => createHash('sha256').update(data).digest('hex')

export function unpack(bytes:Buffer, key=publisher) {
  if (bytes.length > packageLimit) throw Error('Connector package too large')
  const pack = envelope.parse(JSON.parse(bytes.toString('utf8')))
  const metadata = Buffer.from(pack.manifest,'base64')
  if (!verify(null,metadata,key,Buffer.from(pack.signature,'base64'))) throw Error('Invalid official connector signature')
  const info = manifest.parse(JSON.parse(metadata.toString('utf8')))
  if (info.platform !== process.platform || info.arch !== process.arch) throw Error('Connector is for another platform')
  const binary = Buffer.from(pack.data,'base64')
  if (!binary.length || digest(binary) !== info.sha256) throw Error('Connector digest mismatch')
  return {info,binary}
}

export async function download(url:string, limit:number, get:typeof fetch) {
  const response = await get(url,{signal:AbortSignal.timeout(120000)})
  if (!response.ok || !response.body) throw Error('GitHub HTTP ' + response.status)
  const reader = response.body.getReader(), chunks:Buffer[] = []
  let size = 0
  try {
    for (;;) {
      const {value,done} = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw Error('GitHub file exceeds size limit')
      chunks.push(Buffer.from(value))
    }
  } finally { await reader.cancel().catch(()=>undefined) }
  return Buffer.concat(chunks,size)
}

export async function catalog(get:typeof fetch) {
  const bytes = await download('https://raw.githubusercontent.com/YufeiSun5/nagi-connectors/main/catalog.json',512*1024,get)
  return z.array(entry).max(2000).parse(JSON.parse(bytes.toString('utf8')))
    .filter(item=>item.platform===process.platform && item.arch===process.arch)
    .sort((a,b)=>a.id.localeCompare(b.id) || b.version.localeCompare(a.version,'en',{numeric:true}))
}
export function assetUrl(id:string,v:string) {
  identifier.parse(id); version.parse(v)
  return repository+'/releases/download/v'+v+'/'+[id,v,process.platform,process.arch].join('-')+'.nagi-connector'
}
