import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify, TextDecoder } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import { z } from 'zod'
import { compatibilityForProduct, productForPack, type PackArchiveCompatibility, type PackProduct } from './product.ts'
import { noteText, noteToolName, toolNoteCandidates, type ToolNoteCandidates } from './tool-notes.ts'
import type { PackManifest } from './types'

export { productForPack, type PackProduct, type PackArchivePreview, type PackArchiveImport } from './product.ts'

export const PACK_ARCHIVE_UNPACK_BYTES = 256 * 1024 * 1024
const unpackLimit = PACK_ARCHIVE_UNPACK_BYTES
const archiveLimit = 128 * 1024 * 1024
const entryLimit = 4096
const blockSize = 512
const safeUtf8 = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true})
const decompress = promisify(gunzip)
const compress = promisify(gzip)
const idSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/)
const versionSchema = z.string().min(5).max(80).regex(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9._-]+)?$/)
const shaSchema = z.string().regex(/^[a-f0-9]{64}$/)
const notesName = 'nagi-share-tool-notes.json'
const candidateNotesName = 'nagi-share-tool-note-candidates.json'
const notesSchema = z.record(noteToolName,noteText)
const envelopeSchema = z.strictObject({
  format:z.literal('nagi-product/1'),
  product:z.strictObject({id:idSchema,name:z.string().min(1).max(120),description:z.string().max(400)}),
  packs:z.array(z.strictObject({id:idSchema,version:versionSchema,manifestSha256:shaSchema})).min(1),
  toolNotes:notesSchema.optional(),
  compatibility:z.strictObject({productId:idSchema,coreApiVersion:z.number().int().positive(),
    compatibleWith:z.array(idSchema).min(1)}).optional(),
  toolNoteCandidates:toolNoteCandidates.optional()
})

type ArchiveFiles = Map<string, Buffer>
type ParseManifest = (raw: unknown) => PackManifest
export type VerifiedPackFiles = {manifest: PackManifest; files: ArchiveFiles}
export type LoadedPackArchive = {
  kind: 'product' | 'pack'
  product?: PackProduct
  packs: VerifiedPackFiles[]
  toolNotes?: Record<string,string>
  compatibility?: PackArchiveCompatibility
  toolNoteCandidates?: ToolNoteCandidates
  sha256: string
}

export function digest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function safePath(path: string): string {
  const segments = path.split('/')
  const invalid = segments.some(name => !name || name === '.' || name === '..' || /[\\:<>"|?*\u0000-\u001f\u007f]/u.test(name) ||
    /[. ]$/u.test(name) || /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(name))
  if (invalid || path.normalize('NFC') !== path || Buffer.byteLength(path) > 255)
    throw Error('Toolset归档含不安全的文件路径。')
  return path
}

function samePath(path: string): string { return path.toLocaleLowerCase('en-US') }

async function boundedArchiveRead(path: string): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY)
  try {
    const before = await file.stat()
    if (!before.isFile() || before.size < 20 || before.size > archiveLimit)
      throw Error('Toolset归档大小无效。')
    const result = Buffer.alloc(before.size)
    let offset = 0
    while (offset < result.length) {
      const {bytesRead} = await file.read(result,offset,result.length - offset,offset)
      if (!bytesRead) throw Error('读取期间Toolset归档发生变化。')
      offset += bytesRead
    }
    const after = await file.stat()
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs)
      throw Error('读取期间Toolset归档发生变化。')
    return result
  } finally { await file.close() }
}

function field(bytes: Buffer, offset: number, length: number) {
  const part = bytes.subarray(offset,offset + length)
  const end = part.indexOf(0)
  return safeUtf8.decode(end < 0 ? part : part.subarray(0,end))
}

function octal(value: string) {
  if (!/^[0-7]+$/u.test(value.trim())) throw Error('Toolset归档包含无效的 TAR 标头。')
  return Number.parseInt(value.trim(),8)
}

function ensureAliases(paths: string[], files: ArchiveFiles) {
  const nodes = new Map<string, string>()
  for (const path of paths) {
    const parts = path.split('/')
    for (let i = 1; i <= parts.length; i++) {
      const current = parts.slice(0,i).join('/')
      const key = samePath(current)
      const earlier = nodes.get(key)
      if ((earlier !== undefined && earlier !== current) || (i < parts.length && files.has(current)))
        throw Error('Toolset归档包含冲突的文件路径。')
      nodes.set(key,current)
    }
  }
}

// Older bsdtar releases use POSIX extended headers for long names and timestamps.
function paxPath(body: Buffer) {
  let result: string | undefined
  let offset = 0
  const keys = new Set<string>()
  while (offset < body.length) {
    const space = body.indexOf(32,offset)
    if (space < 0 || space - offset > 5) throw Error('Toolset的 PAX 标头无效。')
    const length = body.toString('ascii',offset,space)
    const end = offset + Number(length)
    if (!/^[1-9][0-9]*$/u.test(length) || end <= space + 2 || end > body.length || body[end - 1] !== 10)
      throw Error('Toolset的 PAX 标头无效。')
    const record = safeUtf8.decode(body.subarray(space + 1,end - 1))
    const separator = record.indexOf('=')
    const key = record.slice(0,separator)
    if (separator < 1 || keys.has(key) || !/^(?:path|mtime|atime|ctime|uid|gid|uname|gname|charset|comment)$/u.test(key))
      throw Error('Toolset归档含不受支持的扩展文件属性。')
    keys.add(key)
    if (key === 'path') result = record.slice(separator + 1)
    offset = end
  }
  return result
}

async function parseTar(archive: Buffer): Promise<ArchiveFiles> {
  let bytes: Buffer
  try { bytes = await decompress(archive, {maxOutputLength:unpackLimit}) }
  catch { throw Error('Toolset归档不是受支持的 gzip TAR，或解压后超过大小上限。') }
  const paths = new Map<string, boolean>()
  const files: ArchiveFiles = new Map()
  let offset = 0
  let entries = 0
  let extended: {path?: string} | undefined
  while (offset + blockSize <= bytes.length) {
    const head = bytes.subarray(offset,offset + blockSize)
    if (head.every(byte => byte === 0)) {
      if (extended || bytes.length - offset < 2 * blockSize || bytes.subarray(offset).some(byte => byte !== 0))
        throw Error('Toolset归档尾部不完整。')
      ensureAliases([...paths.keys()],files)
      return files
    }
    const checksum = octal(field(head,148,8))
    const actual = head.reduce((sum,byte,i) => sum + (i >= 148 && i < 156 ? 32 : byte),0)
    if (checksum !== actual || ++entries > entryLimit) throw Error('Toolset归档标头校验失败。')
    const size = octal(field(head,124,12))
    const type = head[156]
    const directory = type === 53
    const regular = type === 48 || type === 0
    const begin = offset + blockSize
    offset = begin + Math.ceil(size / blockSize) * blockSize
    if (!Number.isSafeInteger(size) || offset > bytes.length) throw Error('Toolset归档的数据不完整。')
    if (type === 120 || type === 76) {
      if (extended || !size || size > 16 * 1024) throw Error('Toolset的扩展归档头部无效。')
      const body = bytes.subarray(begin,begin + size)
      extended = {path:type === 120 ? paxPath(body) : field(body,0,body.length)}
      continue
    }
    if ((!directory && !regular) || (directory && size !== 0))
      throw Error('Toolset归档只允许普通文件及目录。')
    const prefix = field(head,257,6) === 'ustar' ? field(head,345,155) : ''
    const name = field(head,0,100)
    let path = (extended?.path ?? (prefix ? prefix + '/' + name : name)).replace(/^\.\//u,'')
    extended = undefined
    if (directory) path = path.replace(/\/$/u,'')
    if (directory && (path === '.' || path === '')) continue
    safePath(path)
    if (paths.has(path)) throw Error('Toolset归档包含重复的文件路径。')
    paths.set(path,directory)
    if (regular) files.set(path,bytes.subarray(begin,begin + size))
  }
  throw Error('Toolset归档缺少 TAR 结束标记。')
}

function json(bytes: Buffer | undefined, name: string): unknown {
  if (!bytes || bytes.length > 1024 * 1024) throw Error('Toolset缺少有效的 ' + name + '。')
  try { return JSON.parse(safeUtf8.decode(bytes).replace(/^\ufeff/u,'')) }
  catch { throw Error('Toolset缺少有效的 ' + name + '。') }
}

function verifyFiles(files: ArchiveFiles, parseManifest: ParseManifest): VerifiedPackFiles {
  const manifest = parseManifest(json(files.get('manifest.json'),'manifest.json'))
  if (manifest.id === 'core') throw Error('无法替换预装的基础Toolset。')
  safePath(manifest.id)
  safePath(manifest.version)
  const hashes = Object.entries(manifest.files ?? {})
  if (files.size !== hashes.length + 1 || (manifest.entry && !Object.hasOwn(manifest.files ?? {},manifest.entry)))
    throw Error('Toolset归档必须为每个普通文件声明完整性哈希。')
  for (const [path,hash] of hashes) {
    const contents = files.get(safePath(path))
    if (!contents || path === 'manifest.json' || digest(contents) !== hash)
      throw Error('Toolset文件 SHA-256 校验失败。')
  }
  return {manifest,files}
}

export async function readPackArchive(path: string, parseManifest: ParseManifest, expectedSha256?: string): Promise<LoadedPackArchive> {
  const bytes = await boundedArchiveRead(path)
  const sha256 = digest(bytes)
  if (expectedSha256 !== undefined && sha256 !== expectedSha256) throw Error('Toolset归档与预览不一致。')
  const files = await parseTar(bytes)
  if (files.has('manifest.json') || !files.has('product.json')) {
    const manifest = parseManifest(json(files.get('manifest.json'),'manifest.json'))
    const notes = files.get(notesName)
    const candidates = files.get(candidateNotesName)
    let toolNotes: Record<string,string> | undefined
    let toolNoteCandidates: ToolNoteCandidates | undefined
    if (notes && !Object.hasOwn(manifest.files ?? {},notesName)) {
      files.delete(notesName)
      toolNotes = validateScopedNotes(json(notes,notesName),[manifest])
    }
    if (candidates && !Object.hasOwn(manifest.files ?? {},candidateNotesName)) {
      files.delete(candidateNotesName)
      toolNoteCandidates = validateCandidateNotes(json(candidates,candidateNotesName),[manifest])
    }
    return {kind:'pack', packs:[verifyFiles(files,parseManifest)],toolNotes,toolNoteCandidates,sha256}
  }

  const envelope = envelopeSchema.parse(json(files.get('product.json'),'product.json'))
  const byId = new Map<string, {version:string; manifestSha256:string; files:ArchiveFiles}>()
  for (const member of envelope.packs) {
    safePath(member.id)
    safePath(member.version)
    if (byId.has(member.id)) throw Error('产品归档包含重复的Toolset。')
    byId.set(member.id,{...member,files:new Map()})
  }
  for (const [path,body] of files) {
    if (path === 'product.json') continue
    const [prefix,id,version,...memberPath] = path.split('/')
    const member = byId.get(id)
    if (prefix !== 'packs' || !member || member.version !== version || !memberPath.length)
      throw Error('产品归档含未声明的Toolset文件。')
    member.files.set(memberPath.join('/'),body)
  }
  const packs = [...byId].map(([id,member]) => {
    const {manifest} = verifyFiles(member.files,parseManifest)
    if (id !== manifest.id || member.version !== manifest.version ||
        productForPack(manifest)?.id !== envelope.product.id ||
        digest(member.files.get('manifest.json')!) !== member.manifestSha256)
      throw Error('产品归档与所声明的Toolset或产品不一致。')
    return {manifest,files:member.files}
  })
  const toolNotes = validateScopedNotes(envelope.toolNotes,packs.map(pack => pack.manifest))
  const toolNoteCandidates = validateCandidateNotes(envelope.toolNoteCandidates,packs.map(pack => pack.manifest))
  return {kind:'product',product:envelope.product,packs,toolNotes,toolNoteCandidates,sha256,
    compatibility:envelope.compatibility ?? compatibilityForProduct(envelope.product)}
}

function validateCandidateNotes(value:unknown, manifests:PackManifest[]) {
  if (value === undefined) return undefined
  const notes = toolNoteCandidates.parse(value)
  const members = new Map(manifests.map(manifest => [manifest.id,manifest]))
  const groups = Object.entries(notes).map(([id,values]) => {
    const pack = members.get(id)
    if (!pack?.entry) throw Error('归档内含不属于已选可执行Toolset的候选工具注释。')
    const declared = new Set(pack.tools ?? [])
    const candidates = Object.fromEntries(Object.entries(values).filter(([name,note]) => note && !declared.has(name)))
    return [id,candidates] as const
  })
  return Object.fromEntries(groups.filter(([,notes]) => Object.keys(notes).length))
}

function validateScopedNotes(value: unknown, manifests: PackManifest[]) {
  if (value === undefined) return undefined
  const notes = notesSchema.parse(value)
  const known = new Set(manifests.flatMap(manifest => manifest.tools ?? []))
  if (Object.keys(notes).some(name => !known.has(name))) throw Error('归档内含不属于所选Toolset的工具注释。')
  return Object.fromEntries(Object.entries(notes).filter(([,note]) => note))
}

export async function readInstalledPack(dir: string, parseManifest: ParseManifest, byteBudget = unpackLimit): Promise<VerifiedPackFiles> {
  let consumed = 0
  const acquireFile = async (path: string) => {
    const parts = safePath(path).split('/')
    let current = dir
    for (const parent of parts.slice(0,-1)) {
      current = join(current,parent)
      if (!(await lstat(current)).isDirectory()) throw Error('已安装Toolset的文件目录不安全。')
    }
    const target = join(current,parts.at(-1)!)
    const st = await lstat(target)
    if (!st.isFile() || st.size > archiveLimit || consumed + st.size > byteBudget)
      throw Error('已安装Toolset含无效的普通文件或超过导出大小上限。')
    const bytes = await readFile(target)
    if (st.size !== bytes.length) throw Error('读取期间安装的Toolset文件发生变化。')
    consumed += bytes.length
    return bytes
  }
  if (!(await lstat(dir)).isDirectory()) throw Error('Toolset安装目录无效。')
  const file = await acquireFile('manifest.json')
  const manifest = parseManifest(json(file,'manifest.json'))
  const files: ArchiveFiles = new Map([['manifest.json',file]])
  for (const path of Object.keys(manifest.files ?? {})) {
    if (files.has(path) || files.size >= entryLimit) throw Error('Toolset清单包含无效的文件名或文件数。')
    const bytes = await acquireFile(path)
    files.set(path,bytes)
  }
  ensureAliases([...files.keys()],files)
  return verifyFiles(files,parseManifest)
}

export async function writePackFiles(dir: string, files: ArchiveFiles): Promise<void> {
  for (const [path,bytes] of files) {
    const target = join(dir,safePath(path))
    await mkdir(dirname(target),{recursive:true,mode:0o700})
    await writeFile(target,bytes,{flag:'wx',mode:0o600})
  }
}

function tarHeader(path: string, size: number) {
  const header = Buffer.alloc(blockSize)
  const parts = path.split('/')
  const separator = parts.findIndex((_,i) => i > 0 && Buffer.byteLength(parts.slice(i).join('/')) <= 100 &&
    Buffer.byteLength(parts.slice(0,i).join('/')) <= 155)
  const wholeName = Buffer.byteLength(path) <= 100
  if (!wholeName && separator < 0) throw Error('Toolset文件路径无法写入 TAR。')
  const name = wholeName ? path : parts.slice(separator).join('/')
  const prefix = wholeName ? '' : parts.slice(0,separator).join('/')
  header.write(name,0,100,'utf8')
  header.write('0000600\0',100)
  header.write('0000000\0',108)
  header.write('0000000\0',116)
  header.write(size.toString(8).padStart(11,'0') + '\0',124)
  header.write('00000000000\0',136)
  header.fill(32,148,156)
  header[156] = 48
  header.write('ustar\0',257)
  header.write('00',263)
  header.write(prefix,345,155,'utf8')
  const sum = header.reduce((total,byte) => total + byte,0)
  header.write(sum.toString(8).padStart(6,'0') + '\0 ',148)
  return header
}

export function createPackArchive(pack: VerifiedPackFiles, notes?: Record<string,string>,
  candidates?:ToolNoteCandidates): Promise<Buffer> {
  const annotation = validateScopedNotes(notes,[pack.manifest])
  const dynamic = validateCandidateNotes(candidates,[pack.manifest])
  const files = new Map(pack.files)
  for (const [path,values] of [[notesName,annotation],[candidateNotesName,dynamic]] as const) {
    if (!values || !Object.keys(values).length) continue
    if (files.has(path)) throw Error('Toolset文件名与分享注释保留名冲突。')
    const bytes = Buffer.from(JSON.stringify(values) + '\n')
    if (bytes.length > 1024 * 1024) throw Error('工具注释超过归档大小上限。')
    files.set(path,bytes)
  }
  return encodeTar(files)
}

export async function createProductArchive(product: PackProduct, members: VerifiedPackFiles[], notes?: Record<string,string>,
  candidates?:ToolNoteCandidates): Promise<Buffer> {
  const manifests = members.map(member => member.manifest)
  const toolNotes = validateScopedNotes(notes,manifests)
  const toolNoteCandidates = validateCandidateNotes(candidates,manifests)
  const meta = envelopeSchema.parse({format:'nagi-product/1',product,compatibility:compatibilityForProduct(product),packs:members.map(({manifest,files}) =>
    ({id:manifest.id,version:manifest.version,manifestSha256:digest(files.get('manifest.json')!)})),
    ...(toolNotes && Object.keys(toolNotes).length && {toolNotes}),
    ...(toolNoteCandidates && Object.keys(toolNoteCandidates).length && {toolNoteCandidates})})
  const metadata = Buffer.from(JSON.stringify(meta) + '\n')
  if (metadata.length > 1024 * 1024) throw Error('产品分享说明和工具注释超过大小上限。')
  const files: ArchiveFiles = new Map([['product.json',metadata]])
  for (const {manifest,files:contents} of members) {
    for (const [path,bytes] of contents) files.set(safePath(['packs',manifest.id,manifest.version,path].join('/')),bytes)
  }
  return encodeTar(files)
}

async function encodeTar(files: ArchiveFiles): Promise<Buffer> {
  ensureAliases([...files.keys()],files)
  if (files.size > entryLimit) throw Error('Toolset归档包含的文件数超过上限。')
  const chunks: Buffer[] = []
  let total = 2 * blockSize
  for (const [path,bytes] of files) {
    const padding = (blockSize - bytes.length % blockSize) % blockSize
    total += blockSize + bytes.length + padding
    if (total > unpackLimit) throw Error('产品归档的文件总大小超过上限。')
    chunks.push(tarHeader(path,bytes.length),bytes,Buffer.alloc(padding))
  }
  chunks.push(Buffer.alloc(2 * blockSize))
  const result = await compress(Buffer.concat(chunks,total))
  if (result.length > archiveLimit) throw Error('产品归档超过大小上限。')
  return result
}
