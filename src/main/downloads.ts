import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { DownloadItem, MenuItemConstructorOptions, Session, WebContents } from 'electron'
import type { DownloadInfo } from '../shared/desktop'
import { inspectExtensionArchive, isExtensionArchive } from './extension-archive'

export type DownloadRecord = DownloadInfo & {
  save_path: string
  started_at: number
}

function sanitizeFilename(raw: string): string {
  const cleaned = basename(raw || '')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .replace(/^\.+/, '')
    .trim()
  return cleaned.slice(0, 180) || 'download'
}

function uniqueSavePath(directory: string, filename: string): string {
  mkdirSync(directory, { recursive: true })
  const ext = extname(filename)
  const stem = ext ? filename.slice(0, -ext.length) : filename
  let candidate = join(directory, filename)
  let index = 1
  while (existsSync(candidate)) {
    candidate = join(directory, `${stem} (${index})${ext}`)
    index++
  }
  return candidate
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export class DownloadManager {
  private readonly attached = new WeakSet<Session>()
  private readonly activeItems = new Map<string, DownloadItem>()
  private readonly records: DownloadRecord[] = []

  constructor(
    readonly directory: string,
    private readonly onChange: () => void
  ) {}

  attachSession(browserSession: Session, shouldAccept: (contents: WebContents) => boolean, onFinished: (contents: WebContents) => void) {
    if (this.attached.has(browserSession)) return
    this.attached.add(browserSession)
    browserSession.on('will-download', (_event, item, webContents) => {
      if (!shouldAccept(webContents)) {
        item.cancel()
        return
      }
      const filename = sanitizeFilename(item.getFilename())
      const savePath = uniqueSavePath(this.directory, filename)
      item.setSavePath(savePath)
      const id = randomUUID()
      const record: DownloadRecord = {
        id,
        filename: basename(savePath),
        save_path: savePath,
        received_bytes: item.getReceivedBytes(),
        total_bytes: item.getTotalBytes(),
        state: 'progressing',
        started_at: Date.now()
      }
      this.activeItems.set(id, item)
      this.records.unshift(record)
      if (this.records.length > 40) this.records.length = 40
      this.onChange()

      let lastEmit = Date.now()
      item.on('updated', (_updateEvent, state) => {
        record.received_bytes = item.getReceivedBytes()
        record.total_bytes = item.getTotalBytes()
        if (state === 'interrupted') record.state = 'interrupted'
        const now = Date.now()
        if (now - lastEmit >= 120) {
          lastEmit = now
          this.onChange()
        }
      })
      item.once('done', (_doneEvent, state) => {
        this.activeItems.delete(id)
        record.received_bytes = item.getReceivedBytes()
        record.total_bytes = Math.max(item.getTotalBytes(), record.received_bytes)
        record.state = state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted'
        if (record.state === 'completed' && isExtensionArchive(record.filename)) {
          record.extension = 'checking'
          void this.inspectDownloadedExtension(record)
        }
        this.onChange()
        setImmediate(() => onFinished(webContents))
      })
    })
  }

  private async inspectDownloadedExtension(record: DownloadRecord) {
    try {
      record.extension = await inspectExtensionArchive(record.save_path) ? 'recognized' : 'other'
    } catch {
      record.extension = 'unreadable'
    }
    this.onChange()
  }

  setInstallation(id: string, installation: DownloadInfo['installation']) {
    const record = this.records.find((item) => item.id === id)
    if (!record) return
    record.installation = installation
    this.onChange()
  }

  list(): DownloadRecord[] {
    return this.records.map((item) => ({ ...item }))
  }

  get(id: string): DownloadRecord | undefined {
    const found = this.records.find((item) => item.id === id)
    return found ? { ...found } : undefined
  }

  cancel(id: string) {
    this.activeItems.get(id)?.cancel()
  }

  clearFinished() {
    for (let i = this.records.length - 1; i >= 0; i--) {
      if (this.records[i].state !== 'progressing') this.records.splice(i, 1)
    }
    this.onChange()
  }

  menuTemplate(actions: {
    openFile(path: string): void
    revealFile(path: string): void
    openFolder(): void
    installExtension?(id: string): void
  }): MenuItemConstructorOptions[] {
    const items: MenuItemConstructorOptions[] = []
    if (this.records.length === 0) {
      items.push({ label: '暂无下载记录', enabled: false })
    } else {
      for (const record of this.records.slice(0, 15)) {
        if (record.state === 'progressing') {
          const pct = record.total_bytes > 0 ? Math.min(99, Math.round((record.received_bytes / record.total_bytes) * 100)) : null
          const detail = pct !== null
            ? `${pct}% · ${formatBytes(record.received_bytes)} / ${formatBytes(record.total_bytes)}`
            : formatBytes(record.received_bytes)
          items.push({
            label: `下载中  ${record.filename} (${detail})`,
            submenu: [{ label: '取消下载', click: () => this.cancel(record.id) }]
          })
        } else if (record.state === 'completed') {
          const installable = record.extension === 'recognized' &&
            record.installation?.state !== 'installing' && record.installation?.state !== 'installed'
          items.push({
            label: `${record.filename} (${formatBytes(record.received_bytes)})`,
            submenu: [
              ...(installable && actions.installExtension
                ? [{ label: '安装为 Chrome 扩展', click: () => actions.installExtension!(record.id) }, { type: 'separator' as const }]
                : []),
              { label: '打开文件', click: () => actions.openFile(record.save_path) },
              { label: process.platform === 'win32' ? '在文件管理中显示' : '在访达中显示', click: () => actions.revealFile(record.save_path) }
            ]
          })
        } else {
          items.push({
            label: `${record.state === 'cancelled' ? '已取消' : '下载中断'}  ${record.filename}`,
            enabled: false
          })
        }
      }
    }
    items.push({ type: 'separator' })
    items.push({ label: '打开「下载」文件夹', click: () => actions.openFolder() })
    if (this.records.some((record) => record.state !== 'progressing')) {
      items.push({ label: '清空已完成记录', click: () => this.clearFinished() })
    }
    return items
  }
}
