import { randomUUID } from 'node:crypto'
import { createWriteStream, type WriteStream } from 'node:fs'
import { mkdir, unlink } from 'node:fs/promises'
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

function closeStream(stream: WriteStream) {
  return new Promise<void>((resolveClose, rejectClose) => {
    if (stream.writableEnded || stream.destroyed) {
      resolveClose()
      return
    }
    stream.once('error', rejectClose)
    stream.end(() => resolveClose())
  })
}

export class RecordingManager {
  private readonly active = new Map<string, ActiveRecording>()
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
    options: { label?: string; width: number; height: number; extension?: 'mp4' | 'webm'; captureMode?: 'tab' | 'canvas' }
  ): Promise<RecordingSessionInfo> {
    if (owner.isDestroyed() || owner.webContents.isDestroyed() || source.isDestroyed()) {
      throw new Error('当前窗口暂不可录制。')
    }
    await mkdir(this.directory, { recursive: true })
    const id = randomUUID()
    const ext = options.extension === 'webm' ? 'webm' : 'mp4'
    const captureMode = options.captureMode === 'canvas' ? 'canvas' : 'tab'
    const stamp = formatTimestamp(new Date())
    const suffix = id.slice(0, 4)
    const label = sanitizeLabel(options.label)
    const filename = `Nagi-${label}-${stamp}-${suffix}.${ext}`
    const filePath = join(this.directory, filename)
    const stream = createWriteStream(filePath)
    stream.on('error', () => undefined)
    const sourceId = captureMode === 'canvas' ? '' : source.getMediaSourceId(owner.webContents)
    this.active.set(id, {
      id,
      owner,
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

  async finish(owner: BrowserWindow, id: string): Promise<RecordingSavedInfo> {
    const entry = this.active.get(id)
    if (!entry || entry.owner !== owner) throw new Error('录制会话不存在或已结束。')
    this.active.delete(id)
    await entry.writeQueue.catch(() => undefined)
    await closeStream(entry.stream).catch(() => undefined)
    if (entry.bytes <= 0) {
      await unlink(entry.path).catch(() => undefined)
      throw new Error('未捕获到有效视频帧，录制未保存。')
    }
    return {
      id,
      filename: entry.filename,
      path: entry.path,
      bytes: entry.bytes,
      duration_ms: Math.max(0, Date.now() - entry.startedAt)
    }
  }

  async cancel(owner: BrowserWindow, id: string) {
    const entry = this.active.get(id)
    if (!entry || entry.owner !== owner) return
    this.active.delete(id)
    await entry.writeQueue.catch(() => undefined)
    await closeStream(entry.stream).catch(() => undefined)
    await unlink(entry.path).catch(() => undefined)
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

  async flushForWindow(owner: BrowserWindow) {
    const owned = [...this.active.values()].filter((entry) => entry.owner === owner)
    for (const entry of owned) {
      this.active.delete(entry.id)
      await entry.writeQueue.catch(() => undefined)
      await closeStream(entry.stream).catch(() => undefined)
      if (entry.bytes <= 0) await unlink(entry.path).catch(() => undefined)
    }
  }

  async dispose() {
    const pending = [...this.active.values()]
    this.active.clear()
    for (const entry of pending) {
      await entry.writeQueue.catch(() => undefined)
      await closeStream(entry.stream).catch(() => undefined)
      if (entry.bytes <= 0) await unlink(entry.path).catch(() => undefined)
    }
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
