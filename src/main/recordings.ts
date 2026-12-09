import { randomUUID } from 'node:crypto'
import { createWriteStream, type WriteStream } from 'node:fs'
import { mkdir, rename, stat, unlink } from 'node:fs/promises'
import { finished } from 'node:stream/promises'
import { EncodedPacketSink, EncodedVideoPacketSource, FilePathSource, FilePathTarget, Input, MP4, WEBM, Mp4OutputFormat, WebMOutputFormat, Output } from 'mediabunny'
import { basename, join, relative, resolve, sep } from 'node:path'
import type { BrowserWindow, WebContents } from 'electron'
import type { RecordingSavedInfo, RecordingSessionInfo } from '../shared/desktop'

type ShellOps = {
  openPath(path: string): Promise<string>
  showItemInFolder(path: string): void
}

type ActiveRecording = {
  id: string
  owner: BrowserWindow
  windowSource?: BrowserWindow
  label: string
  filename: string
  path: string
  stream: WriteStream
  startedAt: number
  bytes: number
  writeQueue: Promise<void>
}

function formatTimestamp(now: Date) {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

function sanitizeLabel(raw?: string) {
  const cleaned = (raw ?? '')
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36)
  return cleaned || '画面'
}

async function closeStream(stream: WriteStream) {
  const closed = finished(stream)
  stream.end()
  await closed
}

// MediaRecorder emits stream fragments. Build a seekable file from their encoded frames.
async function finalizeVideo(path: string, durationMs: number) {
  const input = new Input({ formats: [MP4, WEBM], source: new FilePathSource(path + '.partial') })
  const output = new Output({
    format: path.endsWith('.webm') ? new WebMOutputFormat() : new Mp4OutputFormat({ fastStart: false }),
    target: new FilePathTarget(path + '.finalizing')
  })
  try {
    const track = await input.getPrimaryVideoTrack()
    const codec = await track?.getCodec()
    const config = await track?.getDecoderConfig()
    if (!track || !codec || !config) throw new Error('录制没有可播放的视频轨道。')
    const source = new EncodedVideoPacketSource(codec)
    output.addVideoTrack(source)
    await output.start()
    const sink = new EncodedPacketSink(track)
    const start = await track.getFirstTimestamp()
    let last, first = true
    for await (const packet of sink.packets()) {
      if (last) {
        await source.add(last, first ? { decoderConfig: config } : undefined)
        first = false
      }
      last = packet.clone({ timestamp: packet.timestamp - start })
    }
    if (!last) throw new Error('未捕获到有效视频帧。')
    const tail = last.clone({ duration: Math.max(last.duration, durationMs / 1000 - last.timestamp, 0.001) })
    await source.add(tail, first ? { decoderConfig: config } : undefined)
    await output.finalize()
    await rename(path + '.finalizing', path)
    return { bytes: (await stat(path)).size, duration_ms: Math.round((tail.timestamp + tail.duration) * 1000) }
  } finally {
    input.dispose()
    if (output.state === 'started') await output.cancel().catch(() => undefined)
    await unlink(path + '.finalizing').catch(() => undefined)
  }
}

export class RecordingManager {
  private readonly active = new Map<string, ActiveRecording>()
  private readonly finishing = new Set<Promise<RecordingSavedInfo>>()
  private readonly directory: string
  private readonly shellOps?: ShellOps

  constructor(directory: string, shellOps?: ShellOps) {
    this.directory = directory
    this.shellOps = shellOps
  }

  private insideDirectory(candidate: string) {
    const root = resolve(this.directory)
    const target = resolve(candidate)
    const rel = relative(root, target)
    return rel !== '' && !rel.startsWith('..') && !rel.includes(sep)
  }

  async begin(
    owner: BrowserWindow,
    source: WebContents,
    options: { label?: string; width: number; height: number; extension?: 'mp4' | 'webm'; captureMode?: 'tab' | 'canvas'; windowSource?: BrowserWindow }
  ): Promise<RecordingSessionInfo> {
    if (owner.isDestroyed() || owner.webContents.isDestroyed() || source.isDestroyed()) {
      throw new Error('当前窗口暂不可录制。')
    }
    await mkdir(this.directory, { recursive: true })
    const id = randomUUID()
    const ext = options.extension === 'webm' ? 'webm' : 'mp4'
    const captureMode = options.windowSource ? 'window' : options.captureMode ?? 'tab'
    const stamp = formatTimestamp(new Date())
    const suffix = id.slice(0, 8)
    const label = sanitizeLabel(options.label)
    const filename = `Nagi-${label}-${stamp}-${suffix}.${ext}`
    const filePath = join(this.directory, filename)
    const sourceId = options.windowSource?.getMediaSourceId() ?? (captureMode === 'canvas' ? '' : source.getMediaSourceId(owner.webContents))
    const stream = createWriteStream(filePath + '.partial', {flags:'wx'})
    stream.on('error', () => undefined)
    this.active.set(id, {
      id,
      owner,
      windowSource: options.windowSource,
      label,
      filename,
      path: filePath,
      stream,
      startedAt: Date.now(),
      bytes: 0,
      writeQueue: Promise.resolve()
    })
    return {
      id,
      capture_mode: captureMode,
      source_id: sourceId,
      width: Math.max(320, Math.min(2560, Math.round(options.width))),
      height: Math.max(240, Math.min(1600, Math.round(options.height))),
      filename,
      path: filePath
    }
  }

  async append(owner: BrowserWindow, id: string, chunk: Uint8Array) {
    const entry = this.active.get(id)
    if (!entry || entry.owner !== owner) throw new Error('录制会话不存在或已结束。')
    if (!chunk.byteLength) return
    const buffer = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    entry.bytes += buffer.byteLength
    entry.writeQueue = entry.writeQueue.then(() => new Promise<void>((resolveWrite, rejectWrite) => {
      if (entry.stream.destroyed) {
        rejectWrite(new Error('录制文件流已关闭。'))
        return
      }
      entry.stream.write(buffer, (error) => error ? rejectWrite(error) : resolveWrite())
    }))
    await entry.writeQueue
  }

  finish(owner: BrowserWindow, id: string, durationMs?: number): Promise<RecordingSavedInfo> {
    const job = this.finishFile(owner, id, durationMs)
    this.finishing.add(job)
    return job.finally(() => this.finishing.delete(job))
  }

  private async finishFile(owner: BrowserWindow, id: string, durationMs?: number): Promise<RecordingSavedInfo> {
    const entry = this.active.get(id)
    if (!entry || entry.owner !== owner) throw new Error('录制会话不存在或已结束。')
    this.active.delete(id)
    const duration = durationMs ?? Math.max(0, Date.now() - entry.startedAt)
    try {
      await entry.writeQueue
      await closeStream(entry.stream)
      if (!entry.bytes) throw new Error('未捕获到有效视频帧，录制未保存。')
      const media = await finalizeVideo(entry.path, duration)
      return { id, filename: entry.filename, path: entry.path, ...media }
    } finally {
      entry.stream.destroy()
      await unlink(entry.path + '.partial').catch(() => undefined)
    }
  }

  async cancel(owner: BrowserWindow, id: string) {
    const entry = this.active.get(id)
    if (!entry || entry.owner !== owner) return
    this.active.delete(id)
    await entry.writeQueue.catch(() => undefined)
    await closeStream(entry.stream).catch(() => undefined)
    await unlink(entry.path + '.partial').catch(() => undefined)
  }

  listActive() {
    const now = Date.now()
    return {
      directory: this.directory,
      active: [...this.active.values()].map((entry) => ({
        recording_id: entry.id,
        label: entry.label,
        filename: entry.filename,
        path: entry.path,
        bytes: entry.bytes,
        duration_ms: Math.max(0, now - entry.startedAt)
      }))
    }
  }

  findActive(id?: string): { id: string; owner: BrowserWindow } | undefined {
    const entry = id ? this.active.get(id) : [...this.active.values()].at(-1)
    return entry ? { id: entry.id, owner: entry.owner } : undefined
  }

  sessionsForWindow(host?: BrowserWindow) {
    return [...this.active.values()].filter(entry => !host || entry.owner === host || entry.windowSource === host)
      .map(({id, owner}) => ({id, owner}))
  }

  async flushForWindow(owner: BrowserWindow) {
    const owned = [...this.active.values()].filter((entry) => entry.owner === owner)
    for (const entry of owned) {
      await this.finish(owner, entry.id).catch(() => undefined)
    }
  }

  async dispose() {
    const pending = [...this.active.values()]
    await Promise.allSettled(pending.map(entry => this.finish(entry.owner, entry.id)))
    await Promise.allSettled(this.finishing)
  }

  async action(kind: 'reveal' | 'open' | 'folder', targetPath?: string) {
    const ops = this.shellOps ?? (await import('electron')).shell
    if (kind === 'folder') {
      await mkdir(this.directory, { recursive: true })
      const problem = await ops.openPath(this.directory)
      if (problem) throw new Error(problem)
      return
    }
    if (!targetPath || !this.insideDirectory(targetPath)) {
      throw new Error('无效的录制文件路径。')
    }
    const safePath = join(this.directory, basename(targetPath))
    if (kind === 'reveal') {
      ops.showItemInFolder(safePath)
      return
    }
    const problem = await ops.openPath(safePath)
    if (problem) throw new Error(problem)
  }
}
