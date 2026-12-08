import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { UpdateState } from '../shared/desktop'

const repo = 'YufeiSun5/Nagi'
const release = z.object({
  tag_name: z.string().regex(/^v\d+\.\d+\.\d+$/), draft: z.literal(false), prerelease: z.literal(false),
  body: z.string().nullish(), previous_tags: z.array(z.string().regex(/^v\d+\.\d+\.\d+$/)).max(100).optional(),
  assets: z.array(z.object({ name: z.string(), browser_download_url: z.string(), size: z.number().int(), digest: z.string().nullable().optional() }))
})

function compareVersions(a: string, b: string) {
  const right = b.split('.').map(Number)
  return a.split('.').map((part, i) => Number(part) - right[i]).find(n => n !== 0) ?? 0
}

type Asset = { url: string; digest: string; size: number }
export class ReleaseUpdate {
  private available = new Map<string, Asset>()
  private status: UpdateState
  private directory: string
  private fetcher: (url: string, options?: RequestInit) => Promise<Response>
  constructor(directory: string, current: string, installable: boolean, fetcher: (url: string, options?: RequestInit) => Promise<Response>) {
    this.directory = directory
    this.fetcher = fetcher
    this.status = { current, installable, phase: 'idle', received: 0 }
  }
  state() { return { ...this.status } }

  async check() {
    if (['checking', 'downloading', 'installing'].includes(this.status.phase)) return this.state()
    this.available.clear()
    this.status = { current: this.status.current, installable: this.status.installable, phase: 'checking', received: 0 }
    try {
      const options: RequestInit = { cache: 'no-store', signal: AbortSignal.timeout(25_000) }
      const response = await this.fetcher('https://api.github.com/repos/' + repo + '/releases?per_page=100', {
        ...options, headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Nagi-Desktop' }
      })
      let entries: unknown[]
      if (response.status === 403 || response.status === 429) {
        await response.body?.cancel()
        const manifest = async (tag: string) => {
          const path = tag === 'latest' ? 'latest/download' : 'download/' + tag
          const file = await this.fetcher('https://github.com/' + repo + '/releases/' + path + '/nagi-update.json', options)
          if (!file.ok) throw new Error('无法获取更新清单。')
          const data = release.parse(await file.json())
          if (tag !== 'latest' && data.tag_name !== tag) throw new Error('更新清单版本不符。')
          return data
        }
        const latest = await manifest('latest')
        const otherTags = [...new Set(latest.previous_tags)].filter(tag => compareVersions(tag.slice(1), this.status.current) > 0 &&
          compareVersions(tag.slice(1), latest.tag_name.slice(1)) < 0)
        const others = await Promise.allSettled(otherTags.map(manifest))
        entries = [latest, ...others.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])]
      } else {
        if (!response.ok) throw new Error('无法连接 GitHub。')
        entries = z.array(z.unknown()).parse(await response.json())
      }
      const versions: NonNullable<UpdateState['versions']> = []
      let newerRelease = false
      for (const entry of entries) {
        const parsed = release.safeParse(entry)
        if (!parsed.success) continue
        const data = parsed.data
        const version = data.tag_name.slice(1)
        if (compareVersions(version, this.status.current) <= 0 || this.available.has(version)) continue
        newerRelease = true
        const name = 'Nagi-Setup-' + version + '-x64.exe'
        const url = 'https://github.com/' + repo + '/releases/download/' + data.tag_name + '/' + name
        const asset = data.assets.find(a => a.name === name && a.browser_download_url === url)
        if (!asset?.digest?.match(/^sha256:[a-f0-9]{64}$/) || asset.size <= 0 || asset.size > 512 * 1024 * 1024) continue
        this.available.set(version, { url, digest: asset.digest.slice(7), size: asset.size })
        versions.push({ version, notes: (data.body ?? '').trim() })
      }
      versions.sort((a, b) => compareVersions(b.version, a.version))
      if (!versions.length && newerRelease) throw new Error('暂无可校验的 Windows x64 安装包。')
      this.status.versions = versions
      this.status.latest = versions[0]?.version
      this.status.phase = versions.length ? 'available' : 'current'
    } catch (e) { this.status.phase = 'error'; this.status.error = (e as Error).message }
    return this.state()
  }

  async prepare(version = this.status.latest): Promise<string> {
    const asset = version && this.available.get(version)
    if (!asset || !this.status.installable || this.status.phase !== 'available') throw new Error('请先在 Windows 正式版中检查更新。')
    this.status.total = asset.size
    this.status.phase = 'downloading'
    this.status.received = 0
    this.status.error = undefined
    const tmp = join(this.directory, randomUUID() + '.part')
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      const response = await this.fetcher(asset.url, { signal: AbortSignal.timeout(15 * 60_000) })
      if (!response.ok || !response.body) throw new Error('安装包下载失败（HTTP ' + response.status + '）。')
      const hash = createHash('sha256')
      const file = await open(tmp, 'wx', 0o600)
      const reader = response.body.getReader()
      try {
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          this.status.received += value.length
          if (this.status.received > asset.size) throw new Error('安装包大小不匹配。')
          hash.update(value)
          await file.writeFile(value)
        }
      } finally { await reader.cancel().catch(() => {}); await file.close() }
      if (this.status.received !== asset.size || hash.digest('hex') !== asset.digest) throw new Error('安装包 SHA-256 校验失败，请重新下载。')
      const path = join(this.directory, 'Nagi-Update-x64.exe')
      await rename(tmp, path)
      this.status.phase = 'installing'
      return path
    } catch (e) {
      this.status.phase = 'available'
      this.status.error = (e as Error).message
      throw e
    } finally { await rm(tmp, { force: true }).catch(() => {}) }
  }
}
