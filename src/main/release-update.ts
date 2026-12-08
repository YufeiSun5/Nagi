import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { UpdateState } from '../shared/desktop'

const repo = 'YufeiSun5/Nagi'
const release = z.object({
  tag_name: z.string().regex(/^v\d+\.\d+\.\d+$/), draft: z.literal(false), prerelease: z.literal(false),
  assets: z.array(z.object({ name: z.string(), browser_download_url: z.string(), size: z.number().int(), digest: z.string().nullable().optional() }))
})

export class ReleaseUpdate {
  private available?: { url: string; digest: string; size: number }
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
    this.available = undefined
    this.status = { current: this.status.current, installable: this.status.installable, phase: 'checking', received: 0 }
    try {
      let response = await this.fetcher('https://api.github.com/repos/' + repo + '/releases/latest', {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Nagi-Desktop' },
        cache: 'no-store', signal: AbortSignal.timeout(25_000)
      })
      if (response.status === 403 || response.status === 429) {
        await response.body?.cancel()
        response = await this.fetcher('https://github.com/' + repo + '/releases/latest/download/nagi-update.json', {
          cache: 'no-store', signal: AbortSignal.timeout(25_000)
        })
      }
      if (!response.ok) throw new Error('GitHub 版本查询失败（HTTP ' + response.status + '）。')
      const data = release.parse(await response.json())
      const latest = data.tag_name.slice(1)
      this.status.latest = latest
      const currentParts = this.status.current.split('.').map(Number)
      const differences = latest.split('.').map((part, i) => Number(part) - currentParts[i])
      if ((differences.find(v => v !== 0) ?? 0) <= 0) {
        this.status.phase = 'current'
      } else {
        const name = 'Nagi-Setup-' + latest + '-x64.exe'
        const url = 'https://github.com/' + repo + '/releases/download/' + data.tag_name + '/' + name
        const asset = data.assets.find(a => a.name === name && a.browser_download_url === url)
        if (!asset?.digest?.match(/^sha256:[a-f0-9]{64}$/) || asset.size <= 0 || asset.size > 512 * 1024 * 1024) {
          throw new Error('该发行版尚无可校验的 Windows x64 安装包。')
        }
        this.available = { url, digest: asset.digest.slice(7), size: asset.size }
        this.status.total = asset.size
        this.status.phase = 'available'
      }
    } catch (e) { this.status.phase = 'error'; this.status.error = (e as Error).message }
    return this.state()
  }

  async prepare(): Promise<string> {
    const asset = this.available
    if (!asset || !this.status.installable || this.status.phase !== 'available') throw new Error('请先在 Windows 正式版中检查更新。')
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
