import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { PackRegistry } from '../packs/registry'

type LanTransfer = {
  productId: string
  acknowledge(): Promise<boolean>
}

type PendingImport = {
  path: string
  sha256: string
  dispose(): Promise<void>
  acknowledge?: LanTransfer['acknowledge']
  timer: NodeJS.Timeout
}

export class ProductImports {
  private readonly pending = new Map<string, PendingImport>()
  private readonly registry: PackRegistry
  private readonly temporary: string

  constructor(registry: PackRegistry, temporary: string) {
    this.registry = registry
    this.temporary = temporary
  }

  async stage(path: string, lan?: LanTransfer, retainCopy = false) {
    const ticket = randomUUID()
    const shouldCopy = Boolean(lan) || retainCopy
    const retained = shouldCopy ? join(this.temporary, 'nagi-product-' + ticket + '.tmp') : path
    const dispose = async () => {
      if (shouldCopy) await unlink(retained).catch(() => undefined)
    }
    if (shouldCopy) await copyFile(path, retained, constants.COPYFILE_EXCL)
    try {
      const preview = await this.registry.previewPackArchive(retained)
      if (lan && (preview.kind !== 'product' || preview.product?.id !== lan.productId)) {
        throw Error('产品与所选分享不一致。')
      }
      const timer = setTimeout(() => { void this.cancel(ticket) }, 5 * 60_000)
      timer.unref()
      this.pending.set(ticket, { path: retained, sha256: preview.sha256, dispose, acknowledge: lan?.acknowledge, timer })
      return { ticket, preview }
    } catch (error) {
      await dispose()
      throw error
    }
  }

  private take(ticket: string) {
    const item = this.pending.get(ticket)
    if (item) {
      this.pending.delete(ticket)
      clearTimeout(item.timer)
    }
    return item
  }

  async cancel(ticket: string) {
    await this.take(ticket)?.dispose()
  }

  async confirm(ticket: string, activatePackIds?: string[]) {
    const item = this.take(ticket)
    if (!item) throw Error('导入预览已失效，请重新选择文件。')
    try {
      const result = await this.registry.importProductArchive(item.path, { expectedSha256: item.sha256, activatePackIds })
      const counted = await item.acknowledge?.().catch(() => false)
      return { ...result, counted }
    } finally {
      await item.dispose()
    }
  }

  async close() {
    await Promise.all([...this.pending.keys()].map(ticket => this.cancel(ticket)))
  }
}
