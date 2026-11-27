import { createWriteStream } from 'node:fs'
import { mkdir, open } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fromBuffer, type Entry, type ZipFile } from 'yauzl'
import { z } from 'zod'

const maxArchiveSize = 64 * 1024 * 1024
const maxExpandedSize = 256 * 1024 * 1024
const extensionManifest = z.object({
  manifest_version: z.union([z.literal(2), z.literal(3)]),
  name: z.string().trim().min(1),
  version: z.string().regex(/^\d{1,5}(\.\d{1,5}){0,3}$/)
    .refine((version) => version.split('.').every((part) => Number(part) <= 65535))
}).passthrough()

function readManifest(text: string) {
  try {
    return extensionManifest.safeParse(JSON.parse(text.replace(/^\uFEFF/, ''))).data
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
  }
}

export function parseExtensionManifest(text: string) {
  const manifest = readManifest(text)
  if (!manifest) throw new Error('manifest.json 缺少有效的扩展名称、版本或 manifest_version。')
  return manifest
}

export function isExtensionArchive(path: string) {
  return ['.zip', '.crx'].includes(extname(path).toLowerCase())
}

function crxPayload(bytes: Buffer) {
  if (bytes.length < 12 || bytes.toString('ascii', 0, 4) !== 'Cr24') throw new Error('无效的 CRX 文件。')
  const version = bytes.readUInt32LE(4)
  let offset: number
  if (version === 3) offset = 12 + bytes.readUInt32LE(8)
  else if (version === 2 && bytes.length >= 16) offset = 16 + bytes.readUInt32LE(8) + bytes.readUInt32LE(12)
  else throw new Error('此 CRX 格式不受支持。')
  if (offset + 4 > bytes.length || bytes.readUInt32LE(offset) !== 0x04034b50) throw new Error('CRX 内的 ZIP 数据不完整。')
  return bytes.subarray(offset)
}

async function readArchive(path: string) {
  const file = await open(path, 'r')
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > maxArchiveSize) throw new Error('扩展压缩包不可读或超过 64 MB。')
    const bytes = Buffer.alloc(info.size)
    let position = 0
    while (position < bytes.length) {
      const { bytesRead } = await file.read(bytes, position, bytes.length - position, position)
      if (!bytesRead) throw new Error('扩展压缩包内容已变化。')
      position += bytesRead
    }
    if ((await file.stat()).size !== info.size) throw new Error('扩展压缩包内容已变化。')
    return bytes
  } finally {
    await file.close()
  }
}

function zipFrom(bytes: Buffer): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    fromBuffer(bytes, { lazyEntries: true, autoClose: false, strictFileNames: true }, (error, zip) => {
      if (error || !zip) reject(error ?? new Error('无法读取 ZIP 压缩包。'))
      else resolve(zip)
    })
  })
}

function entriesOf(zip: ZipFile): Promise<Entry[]> {
  return new Promise((resolve, reject) => {
    const entries: Entry[] = []
    const names = new Set<string>()
    let expanded = 0
    zip.on('error', reject)
    zip.once('end', () => resolve(entries))
    zip.on('entry', (entry: Entry) => {
      const name = entry.fileName
      const type = (entry.externalFileAttributes >>> 16) & 0o170000
      const directory = name.endsWith('/')
      const normalized = name.replace(/\/$/, '').normalize('NFC').toLowerCase()
      if (names.has(normalized) || /[\0-\x1f]/.test(name) ||
          !name.replace(/\/$/, '').split('/').every((part) => part && part !== '.' && part !== '..') ||
          (type !== 0 && type !== (directory ? 0o040000 : 0o100000))) {
        reject(new Error('扩展包含有不安全或重名的文件路径。'))
        return
      }
      names.add(normalized)
      expanded += entry.uncompressedSize
      if (names.size > 4096 || expanded > maxExpandedSize) {
        reject(new Error('扩展包解压后的体积或文件数量超出限制。'))
        return
      }
      if (!directory && !name.split('/').some((part) => part === '__MACOSX' || part.startsWith('._'))) entries.push(entry)
      zip.readEntry()
    })
    zip.readEntry()
  })
}

function streamEntry(zip: ZipFile, entry: Entry): Promise<NodeJS.ReadableStream> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error || !stream) reject(error ?? new Error('无法读取压缩包内的文件。'))
      else resolve(stream)
    })
  })
}

async function readEntry(zip: ZipFile, entry: Entry, limit: number) {
  if (entry.uncompressedSize > limit) throw new Error('扩展包内的文件超出识别大小限制。')
  const chunks: Buffer[] = []
  for await (const chunk of await streamEntry(zip, entry)) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

type ArchiveExtension = { zip: ZipFile; entries: Entry[]; root: string; version: string }

async function withExtension<T>(bytes: Buffer, wrapped: boolean,
  use: (extension: ArchiveExtension) => Promise<T>): Promise<T | null> {
  const zip = await zipFrom(bytes)
  try {
    const entries = await entriesOf(zip)
    const candidates = entries.filter((entry) => entry.fileName === 'manifest.json' || entry.fileName.endsWith('/manifest.json'))
    candidates.sort((left, right) => left.fileName.split('/').length - right.fileName.split('/').length)
    let selected: { entry: Entry; version: string; depth: number } | undefined
    for (const entry of candidates) {
      const depth = entry.fileName.split('/').length
      if (selected && depth > selected.depth) break
      if (entry.uncompressedSize > 1024 * 1024) continue
      const meta = readManifest((await readEntry(zip, entry, 1024 * 1024)).toString('utf8'))
      if (!meta) continue
      if (selected) throw new Error('压缩包内有多个扩展清单。')
      selected = { entry, version: meta.version, depth }
    }
    if (selected) return await use({ zip, entries,
      root: selected.entry.fileName.slice(0, -'manifest.json'.length), version: selected.version })
    const inner = wrapped ? entries.filter((entry) => extname(entry.fileName).toLowerCase() === '.crx') : []
    if (inner.length > 1) throw new Error('压缩包内有多个 CRX，请单独选择要安装的扩展。')
    if (inner.length === 1) return await withExtension(crxPayload(await readEntry(zip, inner[0], maxArchiveSize)), false, use)
    return null
  } finally {
    zip.close()
  }
}

async function fromPath<T>(path: string, use: (extension: ArchiveExtension) => Promise<T>) {
  const isCrx = extname(path).toLowerCase() === '.crx'
  const bytes = await readArchive(path)
  return withExtension(isCrx ? crxPayload(bytes) : bytes, !isCrx, use)
}

export async function inspectExtensionArchive(path: string) {
  return fromPath(path, async ({ version }) => ({ version }))
}

export async function unpackExtensionArchive(path: string, destination: string) {
  const extracted = await fromPath(path, async ({ zip, entries, root }) => {
    for (const entry of entries) {
      if (!entry.fileName.startsWith(root)) continue
      const output = join(destination, entry.fileName.slice(root.length))
      await mkdir(dirname(output), { recursive: true })
      await pipeline(await streamEntry(zip, entry), createWriteStream(output, { flags: 'wx', mode: 0o600 }))
    }
    return true
  })
  if (!extracted) throw new Error('压缩包内没有 Chrome 扩展清单或 CRX 文件。')
}
