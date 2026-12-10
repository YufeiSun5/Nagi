import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { UpdateState } from '../shared/desktop'

const repo = 'YufeiSun5/Nagi'
const releasesUrl = 'https://github.com/' + repo + '/releases'
const release = z.object({
  tag_name: z.string().regex(/^(?:mac-)?v\d+\.\d+\.\d+$/), draft: z.literal(false), prerelease: z.boolean(),
  body: z.string().nullish(), previous_tags: z.array(z.string().regex(/^(?:mac-)?v\d+\.\d+\.\d+$/)).max(100).optional(),
  assets: z.array(z.object({ name: z.string(), browser_download_url: z.string(), size: z.number().int(), digest: z.string().nullable().optional() }))
})

function compareVersions(a: string, b: string) {
  const right = b.split('.').map(Number)
  return a.split('.').map((part, i) => Number(part) - right[i]).find(n => n !== 0) ?? 0
}

export class UpdateCancelledError extends Error {
  constructor() {
    super('已取消下载。')
    this.name = 'UpdateCancelledError'
  }
}

class StallTimeoutError extends Error {
  constructor() {
    super('下载超时，网络连接中断，请检查网络或切换代理后重试。')
    this.name = 'StallTimeoutError'
  }
}

function parseContentRange(header: string | null, expectedStart: number, expectedTotal: number): boolean {
  if (!header) return false
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(header.trim())
  if (!match) return false
  const start = Number(match[1])
  const total = match[3] === '*' ? expectedTotal : Number(match[3])
  return start === expectedStart && total === expectedTotal
}

async function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return
  await new Promise<void>((resolve) => {
    const onAbort = () => { clearTimeout(timer); resolve() }
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function writeChunk(file: Awaited<ReturnType<typeof open>>, chunk: Uint8Array, position: number): Promise<void> {
  let written = 0
  while (written < chunk.length) {
    const result = await file.write(chunk, written, chunk.length - written, position + written)
    if (result.bytesWritten <= 0) throw new Error('写入更新安装包失败。')
    written += result.bytesWritten
  }
}

type Asset = { url: string; digest: string | null; size: number; filename: string }
type Timing = { idleTimeoutMs?: number; maxAttempts?: number; retryDelayMs?: number }
export type UpdatePlatform = 'win32' | 'darwin'

export class ReleaseUpdate {
  private available = new Map<string, Asset>()
  private status: UpdateState
  private directory: string
  private fetcher: (url: string, options?: RequestInit) => Promise<Response>
  private timing: Required<Timing>
  private platform: UpdatePlatform
  private activeDownload?: { controller: AbortController; cancelled: boolean }

  constructor(
    directory: string,
    current: string,
    installable: boolean,
    fetcher: (url: string, options?: RequestInit) => Promise<Response>,
    timing: Timing = {},
    platform: UpdatePlatform = 'win32'
  ) {
    this.directory = directory
    this.fetcher = fetcher
    this.platform = platform
    this.timing = {
      idleTimeoutMs: timing.idleTimeoutMs ?? 20_000,
      maxAttempts: Math.max(1, timing.maxAttempts ?? 6),
      retryDelayMs: timing.retryDelayMs ?? 1200
    }
    this.status = { current, installable, phase: 'idle', received: 0 }
  }

  state() { return { ...this.status } }

  cancel(): UpdateState {
    if (this.activeDownload && !this.activeDownload.cancelled) {
      this.activeDownload.cancelled = true
      this.activeDownload.controller.abort()
    }
    return this.state()
  }

  private async cleanupStaleParts(keepName?: string) {
    if (!this.directory) return
    const names = await readdir(this.directory).catch(() => [])
    await Promise.all(names
      .filter(name => name.endsWith('.part') && name !== keepName)
      .map(name => rm(join(this.directory, name), { force: true }).catch(() => {})))
  }

  async check() {
    if (['checking', 'downloading', 'installing'].includes(this.status.phase)) return this.state()
    this.available.clear()
    this.status = { current: this.status.current, installable: this.status.installable, phase: 'checking', received: 0 }
    void this.cleanupStaleParts()
    try {
      const isMac = this.platform === 'darwin'
      const tagPrefix = isMac ? 'mac-v' : 'v'
      const options: RequestInit = { cache: 'no-store', signal: AbortSignal.timeout(25_000) }
      const response = await this.fetcher('https://api.github.com/repos/' + repo + '/releases?per_page=100', {
        ...options, headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Nagi-Desktop' }
      })
      let entries: unknown[]
      if (response.status === 403 || response.status === 429) {
        await response.body?.cancel()
        const manifest = async (tag: string) => {
          const path = tag === 'latest' ? 'latest/download' : 'download/' + tag
          const filename = isMac ? 'nagi-mac-update.json' : 'nagi-update.json'
          const file = await this.fetcher(releasesUrl + '/' + path + '/' + filename, options)
          if (!file.ok) throw new Error('无法获取更新清单。')
          const data = release.parse(await file.json())
          if (tag !== 'latest' && data.tag_name !== tag) throw new Error('更新清单版本不符。')
          return data
        }
        if (isMac) {
          const feed = await this.fetcher(releasesUrl + '.atom', options)
          if (!feed.ok) throw new Error('无法获取 macOS 发行列表。')
          const tags = new Set(Array.from((await feed.text()).matchAll(/<id>tag:github\.com,2008:Repository\/\d+\/(mac-v\d+\.\d+\.\d+)<\/id>/g),
            match => match[1]))
          const newer = [...tags].filter(tag => compareVersions(tag.slice(tagPrefix.length), this.status.current) > 0)
          const updates = await Promise.allSettled(newer.map(manifest))
          entries = updates.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
          if (newer.length && !entries.length) throw new Error('无法获取 macOS 更新清单。')
        } else {
          const latest = await manifest('latest')
          const otherTags = [...new Set(latest.previous_tags)].filter(tag => tag.startsWith(tagPrefix) &&
            compareVersions(tag.slice(tagPrefix.length), this.status.current) > 0 &&
            compareVersions(tag.slice(tagPrefix.length), latest.tag_name.slice(tagPrefix.length)) < 0)
          const others = await Promise.allSettled(otherTags.map(manifest))
          entries = [latest, ...others.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])]
        }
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
        if (!isMac && data.prerelease) continue
        if (!data.tag_name.startsWith(tagPrefix)) continue
        const version = data.tag_name.slice(tagPrefix.length)
        if (!/^\d+\.\d+\.\d+$/.test(version)) continue
        if (compareVersions(version, this.status.current) <= 0 || this.available.has(version)) continue
        newerRelease = true
        const name = isMac ? `Nagi-${version}-arm64-mac.zip` : `Nagi-Setup-${version}-x64.exe`
        const url = releasesUrl + '/download/' + data.tag_name + '/' + name
        const asset = data.assets.find(a => a.name === name && a.browser_download_url === url)
        if (!asset || asset.size <= 0 || asset.size > 512 * 1024 * 1024) continue
        const digestMatch = asset.digest?.match(/^sha256:([a-f0-9]{64})$/)
        if ((!isMac || !response.ok) && !digestMatch) continue
        this.available.set(version, {
          url,
          digest: digestMatch ? digestMatch[1] : null,
          size: asset.size,
          filename: isMac ? name : 'Nagi-Update-x64.exe'
        })
        versions.push({ version, notes: (data.body ?? '').trim() })
      }
      versions.sort((a, b) => compareVersions(b.version, a.version))
      if (!versions.length && newerRelease) {
        throw new Error(isMac ? '暂无可校验的 macOS arm64 安装包。' : '暂无可校验的 Windows x64 安装包。')
      }
      this.status.versions = versions
      this.status.latest = versions[0]?.version
      this.status.phase = versions.length ? 'available' : 'current'
    } catch (e) { this.status.phase = 'error'; this.status.error = (e as Error).message }
    return this.state()
  }

  async prepare(version = this.status.latest): Promise<string> {
    const asset = version && this.available.get(version)
    if (!asset || !this.status.installable || this.status.phase !== 'available') throw new Error('请先在正式版中检查更新。')
    this.status.total = asset.size
    this.status.phase = 'downloading'
    this.status.received = 0
    this.status.speed = 0
    this.status.retrying = undefined
    this.status.error = undefined
    const download = { controller: new AbortController(), cancelled: false }
    this.activeDownload = download
    const tmpName = randomUUID() + '.part'
    const tmp = join(this.directory, tmpName)
    let file: Awaited<ReturnType<typeof open>> | undefined
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      await this.cleanupStaleParts(tmpName)
      file = await open(tmp, 'wx', 0o600)
      let hash = createHash('sha256')
      let offset = 0
      const samples: { at: number; bytes: number }[] = []
      const recordSpeed = (bytes: number) => {
        const now = Date.now()
        samples.push({ at: now, bytes })
        const cutoff = now - 2500
        while (samples.length > 1 && samples[0].at < cutoff) samples.shift()
        const span = Math.max(250, now - samples[0].at)
        const totalBytes = samples.reduce((sum, item) => sum + item.bytes, 0)
        this.status.speed = Math.round((totalBytes * 1000) / span)
      }

      for (let attempt = 0; attempt < this.timing.maxAttempts; attempt++) {
        if (download.cancelled) throw new UpdateCancelledError()
        if (attempt > 0) {
          this.status.retrying = attempt
          this.status.speed = 0
          await waitAbortable(this.timing.retryDelayMs, download.controller.signal)
          if (download.cancelled) throw new UpdateCancelledError()
        }

        const attemptController = new AbortController()
        let stalled = false
        let idleTimer: ReturnType<typeof setTimeout> | undefined
        const resetIdle = () => {
          clearTimeout(idleTimer)
          idleTimer = setTimeout(() => {
            stalled = true
            attemptController.abort()
          }, this.timing.idleTimeoutMs)
        }
        const onUserAbort = () => attemptController.abort()
        download.controller.signal.addEventListener('abort', onUserAbort, { once: true })
        resetIdle()

        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
        try {
          const headers: Record<string, string> = {}
          if (offset > 0) headers.Range = `bytes=${offset}-`
          const response = await this.fetcher(asset.url, {
            cache: 'no-store',
            headers: offset > 0 ? headers : undefined,
            signal: attemptController.signal
          })
          resetIdle()
          if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
            await response.body?.cancel().catch(() => {})
            throw Object.assign(new Error('安装包下载失败（HTTP ' + response.status + '）。'), { fatal: true })
          }
          if (!response.ok || !response.body) {
            await response.body?.cancel().catch(() => {})
            throw new Error('安装包下载失败（HTTP ' + response.status + '）。')
          }

          if (offset > 0) {
            if (response.status === 206 && parseContentRange(response.headers.get('content-range'), offset, asset.size)) {
              // Verified partial range — continue appending at exact offset.
            } else if (response.status === 200) {
              offset = 0
              this.status.received = 0
              hash = createHash('sha256')
              samples.length = 0
              await file.truncate(0)
            } else {
              await response.body.cancel().catch(() => {})
              throw new Error('断点续传范围不匹配，正在重试。')
            }
          }

          reader = response.body.getReader()
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            if (!value?.length) continue
            resetIdle()
            this.status.retrying = undefined
            if (offset + value.length > asset.size) {
              throw Object.assign(new Error('安装包大小不匹配。'), { fatal: true })
            }
            await writeChunk(file, value, offset)
            hash.update(value)
            offset += value.length
            this.status.received = offset
            recordSpeed(value.length)
          }

          if (offset === asset.size) break
          if (attempt + 1 >= this.timing.maxAttempts) {
            throw new Error('安装包下载中断，请检查网络或切换代理后重试。')
          }
        } catch (error) {
          if (download.cancelled) throw new UpdateCancelledError()
          const fatal = Boolean((error as { fatal?: boolean } | null)?.fatal)
          const effective = stalled ? new StallTimeoutError() : error
          if (fatal || attempt + 1 >= this.timing.maxAttempts) throw effective
        } finally {
          clearTimeout(idleTimer)
          download.controller.signal.removeEventListener('abort', onUserAbort)
          await reader?.cancel().catch(() => {})
        }
      }

      if (download.cancelled) throw new UpdateCancelledError()
      if (offset !== asset.size || (asset.digest && hash.digest('hex') !== asset.digest)) {
        throw new Error('安装包 SHA-256 校验失败，请重新下载。')
      }
      await file.close()
      file = undefined
      const path = join(this.directory, asset.filename)
      await rename(tmp, path)
      this.status.phase = 'installing'
      this.status.speed = undefined
      this.status.retrying = undefined
      return path
    } catch (e) {
      this.status.phase = 'available'
      this.status.speed = undefined
      this.status.retrying = undefined
      if (e instanceof UpdateCancelledError) {
        this.status.received = 0
        this.status.error = undefined
      } else {
        this.status.error = (e as Error).message
      }
      throw e
    } finally {
      if (this.activeDownload === download) this.activeDownload = undefined
      await file?.close().catch(() => {})
      await rm(tmp, { force: true }).catch(() => {})
    }
  }
}
