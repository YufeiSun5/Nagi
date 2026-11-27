import type { Controller } from '../shared/contracts.ts'

export class SlotError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** One acknowledged write at a time. Only view-handover transitions refuse new writes; AI stays available during human takeover. */
export class WriteGate {
  controller: Controller = 'codex'
  private active?: Promise<unknown>

  async write<T>(operation: () => Promise<T>): Promise<T> {
    if (this.controller === 'handover') {
      throw new SlotError('control_unavailable', 'This slot is handing over.')
    }
    if (this.active) throw new SlotError('slot_busy', 'This slot has a write in progress.')
    const pending = Promise.resolve().then(operation)
    this.active = pending
    try {
      return await pending
    } finally {
      if (this.active === pending) this.active = undefined
    }
  }

  async drain(): Promise<void> {
    await this.active?.catch(() => undefined)
  }
}
