import { webUrl } from '../shared/contracts'

export type Diagnostic = {
  seq: number
  page_id: string
  at: string
  kind: 'console' | 'request' | 'response' | 'finished' | 'failed' | 'lifecycle' | 'exception' | 'websocket_open' | 'websocket_sent' | 'websocket_received' | 'dialog' | 'site_notice'
  request_id?: string
  url?: string
  method?: string
  frame_id?: string
  resource_type?: string
  bytes?: number
  truncated?: boolean
  status?: number
  mime_type?: string
  message?: string
}

export function safeUrl(raw: string): string {
  const result = webUrl.safeParse(raw)
  if (!result.success) return raw === 'about:blank' ? raw : ''
  const url = new URL(result.data)
  return url.origin + url.pathname
}

export class Diagnostics {
  private readonly noticeWaiters = new Set<(page: string) => void>()
  private sequence = 0
  private events: Diagnostic[] = []

  add(event: Omit<Diagnostic, 'seq' | 'at'>) {
    const recorded = { seq: ++this.sequence, at: new Date().toISOString(), ...event }
    this.events.push(recorded)
    if (event.kind === 'site_notice') for (const wake of this.noticeWaiters) wake(event.page_id)
    if (this.events.length > 1200) this.events.splice(0, this.events.length - 1200)
    return recorded
  }

  async waitForNotice(page: string, after: number, since: string | undefined, timeout: number) {
    const available = this.query(after, 1, page, 'site_notice', since)
    if (available.truncated || available.events.length) return
    await new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); this.noticeWaiters.delete(wake); resolve() }
      const wake = (changed: string) => {
        if (changed === page && this.query(after, 1, page, 'site_notice', since).events.length) finish()
      }
      const timer = setTimeout(finish, timeout)
      this.noticeWaiters.add(wake)
    })
  }

  get cursor() { return this.sequence }

  query(after: number, limit: number, page?: string, kind?: Diagnostic['kind'], since?: string) {
    const events = this.events.filter((event) => event.seq > after &&
      (!page || event.page_id === page) && (!kind || event.kind === kind) && (!since || event.at >= since)).slice(0, limit)
    return {
      cursor: this.cursor,
      truncated: after < (this.events[0]?.seq ?? 1) - 1,
      next_cursor: events.at(-1)?.seq ?? this.cursor,
      events
    }
  }
}
