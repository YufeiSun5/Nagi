import { createHash, randomUUID } from 'node:crypto'
import { BaseWindow, View, WebContentsView, nativeImage, type Session, type WebContents } from 'electron'
import type { Area, PageState, Viewport } from '../shared/contracts'
import { webUrl } from '../shared/contracts'
import { SlotError } from '../slots/write-gate'
import { noticeBinding, noticeLabels, noticeSource, noticeWorld, type NoticeCode, type SiteNotice } from './site-notice'
import { LoginNetwork } from './login-network'
import { Diagnostics, safeUrl } from './diagnostics'
import { pageStateSource, recoverPageState, stateBinding, stateWorld, type StateGuard, type StateOperation } from './page-state-world'

type Frame = { id: string; url: string; name?: string; loaderId?: string; parentId?: string }
type FrameTree = { frame: Frame; childFrames?: FrameTree[] }
type RemoteResult<T> = { result: { value?: T }; exceptionDetails?: unknown }
type Rect = { x: number; y: number; width: number; height: number }
export type InputPrecondition = { selector: string; value: string }
export type SocketFrameObservation = { connection: string; sent: boolean; opcode: number; payload: string;
  diagnostic?: { requestId: string; seq: number; at: string } }

export type VisibleTarget = {
  selector?: string
  text: string
  role?: 'button' | 'link' | 'tab' | 'menuitem' | 'heading'
  within?: { row_selector: string; cell_selector: string; cell_text: string } |
    { anchor: { selector: string; text: string }; fence_selector: string }
}

export function visibleTargetQuery(target: VisibleTarget) {
  const roles = { button: 'button, input[type=button], input[type=submit]', link: 'a[href]',
    tab: '', menuitem: '', heading: 'h1, h2, h3, h4, h5, h6' }
  return `(() => {
    const { selector, text, role, within } = ${JSON.stringify(target)}
    const defaults = ${JSON.stringify(roles)}
    const native = role ? defaults[role] : ''
    const explicit = role ? '[role="' + role + '"]' : ''
    const normalize = value => value?.trim().replace(/\\s+/g, ' ')
    const visible = element => element.getClientRects().length &&
      !element.closest('[hidden],[aria-hidden="true"]') &&
      element.checkVisibility({visibilityProperty: true, opacityProperty: true})
    const target = selector || [explicit, native].filter(Boolean).join(',')
    const matches = element => {
      if (!element.checkVisibility({visibilityProperty: true, opacityProperty: true})) return false
      const actualRole = element.getAttribute('role')?.trim().split(/\\s+/)[0]
      if (role && (actualRole ? actualRole !== role : !native || !element.matches(native))) return false
      return [element.innerText, element.getAttribute('aria-label'),
        element.matches('input[type=button], input[type=submit]') ? element.value : null]
        .some(value => normalize(value) === normalize(text))
    }
    if (within?.anchor) {
      const anchors = [...document.querySelectorAll(within.anchor.selector)].filter(node => visible(node) &&
        normalize(node.innerText) === normalize(within.anchor.text) && visible(node.closest(within.fence_selector) ?? node) &&
        node.closest(within.fence_selector))
      if (anchors.length !== 1) return []
      const fence = anchors[0].closest(within.fence_selector)
      for (let owner = anchors[0]; owner && fence.contains(owner); owner = owner.parentElement) {
        const candidates = [...owner.querySelectorAll(target)].filter(node => visible(node) &&
          node.closest(within.fence_selector) === fence && matches(node))
        if (candidates.length) return candidates.length === 1 ? candidates : []
      }
      return []
    }
    let row
    if (within) {
      const rows = [...document.querySelectorAll(within.row_selector)].filter(candidate =>
        visible(candidate) && [...candidate.querySelectorAll(within.cell_selector)].some(cell =>
          cell.closest(within.row_selector) === candidate && visible(cell) &&
          normalize(cell.innerText) === normalize(within.cell_text)))
      if (rows.length !== 1) return []
      row = rows[0]
    }
    const candidates = (row ?? document).querySelectorAll(target)
    return [...candidates].filter(element =>
      (!within || (element.closest(within.row_selector) === row && visible(element))) && matches(element))
  })()`
}

export class Page {
  readonly id = randomUUID()
  readonly view: WebContentsView
  readonly contents: WebContents
  private readonly parking: BaseWindow
  private desktopHost?: BaseWindow
  private viewportClip?: View
  readonly listening: Promise<void>
  ready = false
  private closing = false
  private pendingPersonalUrl?: string
  private url = ''
  private title = ''
  private readonly update: () => void
  private readonly remove: () => void
  private surfaceScale = 1
  private popupMetricsRepair?: Promise<void>
  private viewportMode: 'fixed' | 'adaptive' = 'fixed'
  private fixedScale: number | 'fit' | 'fill' = 'fit'
  private adaptiveZoom = 1
  private activeViewport: Viewport
  private metricsViewport?: Viewport
  private lastArea: Area | null = null
  private nativeViewport = false
  private surfaceRevision = 0
  private expectedBounds?: Area
  private preparingMount = false
  private inputSurfaceRevision = -1
  private parkingUsers = 0
  private readonly parkedCaptures = new Set<Promise<unknown>>()
  private parkedOpacity = 1
  private faviconUrl?: string
  private faviconDataUrl?: string
  private faviconFetchId = 0
  private readonly requestIds = new Map<string, { url: string; method?: string; headers?: Record<string, string>; frame_id?: string; postData?: string; loaderId?: string;
    raw: string; session?: string }>()
  private readonly knownResponses = new Map<string, { raw: string; session?: string }>()
  private readonly contexts = new Map<string, { id: number; uniqueId?: string }>()
  private privateJournal?: Diagnostics
  private loginNetwork?: LoginNetwork
  private readonly privateSockets = new Set<string>()
  private readonly socketObservers = new Set<(frame: SocketFrameObservation) => void>()
  private readonly privateCrossOrigin = new Set<string>()
  private privateRevision = 0
  private navigationRevision = 0
  rootNavigationRevision = 0
  private noticeContext?: number
  private siteNotice?: SiteNotice
  private rootFrameId?: string
  private readonly frameLoaders = new Map<string, string>()
  private readonly stateContexts = new Map<string, { loader: string; context: number }>()
  private readonly screenshots = new Map<string, { rect: Rect; expires: number; navigation: number; surface: number }>()
  private readonly protectedRequests = new Set<string>()
  private readonly privateValues = new Set<string>()
  private pendingDialog: { kind: string; message: string; url: string } | null = null
  private managedDialog: { resolve: (accept: boolean, promptText?: string) => void } | null = null

  constructor(
    session: Session,
    readonly openerId: string | null,
    readonly viewport: Viewport,
    private readonly diagnostics: Diagnostics,
    openPopup: (opener: Page, guest: WebContents, url: string) => Page,
    onChange: () => void,
    onClose: (page: Page) => void,
    guest?: WebContents,
    private readonly wosNotices = false,
    private readonly personal = false
  ) {
    this.viewportMode = personal ? 'adaptive' : 'fixed'
    this.activeViewport = { ...viewport }
    this.metricsViewport = { ...viewport }
    this.view = new WebContentsView(guest ? { webContents: guest } : {
      webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false,
        nodeIntegrationInSubFrames: true, backgroundThrottling: false, webSecurity: true }
    })
    this.contents = this.view.webContents
    // Native window.open guests retain their own throttling preference when wrapped.
    if (guest) this.contents.setBackgroundThrottling(false)
    const allowedExtensionUrl = (raw: string) => {
      if (!this.personal || !raw.startsWith('chrome-extension://')) return false
      try {
        const host = new URL(raw).hostname
        return session.extensions.getAllExtensions().some((ext) => ext.id === host)
      } catch {
        return false
      }
    }
    const allowedUrl = (raw: string) => webUrl.safeParse(raw).success || allowedExtensionUrl(raw)
    // Give detached pages a compositor host without making that host visible or focusable.
    this.parking = new BaseWindow({ show: false, focusable: false, skipTaskbar: true, frame: false,
      width: viewport.width, height: viewport.height })
    if (process.platform === 'win32') this.parking.setIgnoreMouseEvents(true)
    this.parking.contentView.addChildView(this.view)
    this.update = () => {
      if (this.closing || this.contents.isDestroyed()) return
      const current = this.contents.getURL()
      this.url = allowedExtensionUrl(current) ? current.split(/[?#]/, 1)[0] : this.redact(safeUrl(current))
      this.title = this.redact(this.contents.getTitle())
      onChange()
    }
    this.remove = () => {
      if (this.closing) return
      this.closing = true
      this.ready = false
      if (this.managedDialog) {
        const { resolve } = this.managedDialog
        this.managedDialog = null
        this.pendingDialog = null
        resolve(false)
      }
      onClose(this)
    }
    this.view.setBounds({ x: 0, y: 0, ...viewport })
    if (process.platform === 'win32') {
      // A native resize can arrive after a DPI or host change, without a window resize.
      // Reconcile against the latest layout, never a stale rectangle from the event.
      this.view.on('bounds-changed', () => {
        if (this.desktopHost) queueMicrotask(() => this.restoreSurfaceBounds())
      })
    }
    this.contents.setWindowOpenHandler(({ url }) => {
      if (url !== 'about:blank' && !allowedUrl(url)) return { action: 'deny' }
      return {
        action: 'allow',
        outlivesOpener: true,
        overrideBrowserWindowOptions: {
          webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false,
            nodeIntegrationInSubFrames: true, backgroundThrottling: false, webSecurity: true }
        },
        createWindow: (options) => {
          const nativeGuest = (options as typeof options & { webContents: WebContents }).webContents
          return openPopup(this, nativeGuest, url).contents
        }
      }
    })
    this.contents.on('will-navigate', (event, url) => {
      if (!allowedUrl(typeof url === 'string' ? url : event.url)) event.preventDefault()
    })
    this.contents.on('will-redirect', (event, url) => {
      if (!allowedUrl(typeof url === 'string' ? url : event.url)) event.preventDefault()
    })
    this.contents.on('page-title-updated', this.update)
    this.contents.on('page-favicon-updated', (_event, favicons) => {
      if (this.closing || this.contents.isDestroyed()) return
      const candidate = favicons.find((href) => /^https?:\/\//i.test(href) || /^data:image\/(png|jpeg|jpg|webp|gif|x-icon|vnd\.microsoft\.icon);base64,/i.test(href))
      if (!candidate || candidate === this.faviconUrl) return
      this.faviconUrl = candidate
      if (candidate.startsWith('data:image/')) {
        if (candidate.length <= 48_000) {
          this.faviconDataUrl = candidate
          this.update()
        }
        return
      }
      const fetchId = ++this.faviconFetchId
      void this.contents.session.fetch(candidate, { signal: AbortSignal.timeout(3000) })
        .then(async (res) => {
          if (!res.ok) return null
          const buf = Buffer.from(await res.arrayBuffer())
          if (buf.length === 0 || buf.length > 262_144) return null
          const img = nativeImage.createFromBuffer(buf)
          if (img.isEmpty()) return null
          const size = img.getSize()
          const resized = size.width > 32 || size.height > 32 ? img.resize({ width: 32, height: 32, quality: 'good' }) : img
          return resized.toDataURL()
        })
        .then((dataUrl) => {
          if (!dataUrl || this.closing || this.contents.isDestroyed() || this.faviconFetchId !== fetchId) return
          if (this.faviconDataUrl !== dataUrl) {
            this.faviconDataUrl = dataUrl
            this.update()
          }
        })
        .catch(() => {})
    })
    this.contents.on('did-start-navigation', (event) => {
      this.navigationRevision++
      if (event.isMainFrame) this.rootNavigationRevision++
      if (event.isMainFrame && !event.isSameDocument) {
        this.ready = false
        this.surfaceRevision++
        this.faviconUrl = undefined
        this.faviconDataUrl = undefined
        this.faviconFetchId++
      }
      this.update()
    })
    this.contents.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
      this.navigationRevision++
      if (isMainFrame) this.rootNavigationRevision++
      this.update()
    })
    const finishPendingNavigation = () => {
      if (!this.pendingPersonalUrl || this.closing || this.contents.isDestroyed()) return
      this.pendingPersonalUrl = undefined
      this.view.setVisible(true)
    }
    this.contents.on('did-navigate', () => {
      finishPendingNavigation()
      this.update()
    })
    this.contents.on('did-stop-loading', () => {
      if (this.pendingPersonalUrl && !this.contents.isDestroyed() && !this.contents.isLoadingMainFrame()) {
        finishPendingNavigation()
        this.update()
      }
    })
    this.contents.on('did-finish-load', () => {
      if (this.closing || this.contents.isDestroyed()) return
      this.ready = (this.personal || this.contents.getURL() !== 'about:blank') && this.contents.debugger.isAttached()
      this.update()
    })
    this.contents.on('did-fail-load', (_event, code, _description, url, mainFrame) => {
      if (this.closing || !mainFrame || code === -3) return
      finishPendingNavigation()
      this.ready = false
      this.record({ kind: 'lifecycle', url: safeUrl(url), message: 'Navigation failed (' + code + ')' })
      this.update()
    })
    this.contents.on('render-process-gone', () => {
      if (this.closing) return
      finishPendingNavigation()
      this.ready = false
      this.record({ kind: 'lifecycle', message: 'Renderer ended' })
      onChange()
    })
    this.contents.once('destroyed', () => {
      this.remove()
      if (!this.parking.isDestroyed()) this.parking.destroy()
    })
    this.contents.debugger.on('message', (_event, method, params, sessionId) => {
      if (!this.closing) this.observe(method, params, sessionId)
    })
    this.contents.debugger.on('detach', (_event, reason) => {
      if (this.closing || this.contents.isDestroyed()) return
      this.ready = false
      this.record({ kind: 'lifecycle', message: 'CDP disconnected: ' + reason })
      onChange()
    })
    this.contents.on('console-message', ({ level, message }) => {
      if (!this.closing) this.record({ kind: 'console', message: '[' + level + '] ' + message.slice(0, 1200) })
    })
    this.listening = this.initialize(guest !== undefined)
    // Popup creation is synchronous in Electron. Report early setup failures and let callers
    // await the same promise when they first use the new page.
    void this.listening.catch((error: Error) => {
      if (this.closing) return
      this.ready = false
      this.record({ kind: 'lifecycle', message: error.message })
      onChange()
    })
  }


  private async initialize(nativePopup: boolean) {
    this.contents.debugger.attach('1.3')
    if (!nativePopup) await this.contents.loadURL('about:blank')
    await Promise.all([
      this.command('Network.enable', {
        maxTotalBufferSize: 4 * 1024 * 1024, maxResourceBufferSize: 512 * 1024, maxPostDataSize: 192 * 1024
      }),
      this.command('Page.enable'),
      this.command('Runtime.enable'),
      this.applyMetrics()
    ])
    await this.command('Runtime.addBinding', { name: noticeBinding, executionContextName: noticeWorld })
    await this.command('Page.addScriptToEvaluateOnNewDocument', { source: noticeSource(this.wosNotices), worldName: noticeWorld, runImmediately: true })
    await this.command('Page.addScriptToEvaluateOnNewDocument', { source: pageStateSource, worldName: stateWorld, runImmediately: true })
  }

  private record(event: Omit<Parameters<Diagnostics['add']>[0], 'page_id'>) {
    const pageEvent = { page_id: this.id, ...event }
    if (this.privateJournal) {
      if (event.kind === 'console' || event.kind === 'exception') this.loginNetwork?.noteScript(event.kind, event.message ?? '')
      else this.privateJournal.add(pageEvent)
    }
    else if (!event.request_id || !this.protectedRequests.has(event.request_id)) {
      return this.diagnostics.add({ ...pageEvent, url: event.url && this.redact(event.url), message: event.message && this.redact(event.message) })
    }
  }

  private setNotice(code?: NoticeCode) {
    if (this.siteNotice?.code === code) return
    this.siteNotice = code ? { code, blocking: code !== 'notification' } : undefined
    this.record({ kind: 'site_notice', message: code ?? 'cleared' })
    this.update()
  }

  private observe(method: string, params: Record<string, unknown>, sessionId?: string) {
    const rawId = String(params.requestId ?? '')
    const request_id = sessionId ? sessionId + ':' + rawId : rawId
    switch (method) {
      case 'Page.frameNavigated': {
        this.navigationRevision++
        const frame = params.frame as Frame & { parentId?: string }
        if (frame.loaderId) this.frameLoaders.set(frame.id, frame.loaderId)
        if (!sessionId && !frame.parentId) this.rootFrameId = frame.id
        break
      }
      case 'Page.frameDetached':
        this.frameLoaders.delete(String(params.frameId))
        this.stateContexts.delete(String(params.frameId))
        this.navigationRevision++
        break
      case 'Network.requestWillBeSent': {
        const request = params.request as { url: string; method: string; headers?: Record<string, unknown>; postData?: string }
        const frame_id = params.frameId as string | undefined
        if (this.privateJournal) {
          this.protectedRequests.add(request_id)
          if (this.protectedRequests.size > 2000) this.protectedRequests.delete(this.protectedRequests.values().next().value!)
        }
        if (this.loginNetwork?.crossOriginRequest(request_id, request.url, params.type)) {
          this.privateCrossOrigin.add(request_id)
          return
        }
        const safeHeaders: Record<string, string> = {}
        if (!this.privateJournal && request.headers && typeof request.headers === 'object') {
          for (const [k, v] of Object.entries(request.headers)) {
            if (typeof v === 'string') safeHeaders[k] = v.slice(0, 1024)
          }
        }
        this.requestIds.set(request_id, { url: safeUrl(request.url), method: request.method,
          headers: Object.keys(safeHeaders).length ? safeHeaders : undefined,
          frame_id, loaderId: params.loaderId as string | undefined,
          raw: rawId, session: sessionId || undefined,
          postData: this.privateJournal ? undefined : request.postData?.slice(0, 200_000) })
        if (this.requestIds.size > 2000) this.requestIds.delete(this.requestIds.keys().next().value!)
        this.record({ kind: 'request', request_id, url: safeUrl(request.url), method: request.method,
          frame_id, resource_type: params.type as string | undefined })
        break
      }
      case 'Network.responseReceived': {
        if (this.privateCrossOrigin.has(request_id)) return
        const response = params.response as { url: string; status: number; mimeType: string }
        this.knownResponses.set(request_id, { raw: rawId, session: sessionId || undefined })
        if (this.knownResponses.size > 1200) this.knownResponses.delete(this.knownResponses.keys().next().value!)
        this.record({ kind: 'response', request_id, url: safeUrl(response.url),
          frame_id: this.requestIds.get(request_id)?.frame_id, resource_type: params.type as string | undefined,
          status: response.status, mime_type: response.mimeType })
        break
      }
      case 'Network.loadingFinished':
      case 'Network.loadingFailed': {
        if (this.privateCrossOrigin.delete(request_id)) {
          if (method === 'Network.loadingFailed') this.loginNetwork?.failed(request_id, params)
          else this.loginNetwork?.finished(request_id)
          break
        }
        this.record({ kind: method.endsWith('Finished') ? 'finished' : 'failed', request_id,
          url: this.requestIds.get(request_id)?.url, message: params.errorText as string | undefined,
          bytes: Number.isSafeInteger(params.encodedDataLength) ? params.encodedDataLength as number : undefined })
        break
      }
      case 'Runtime.exceptionThrown': {
        const details = params.exceptionDetails as { text?: string; exception?: { description?: string } }
        this.record({ kind: 'exception', message: (details.exception?.description ?? details.text ?? 'Script exception').slice(0, 1500) })
        break
      }
      case 'Runtime.executionContextCreated': {
        const context = params.context as { id: number; uniqueId?: string; auxData?: { frameId?: string; isDefault?: boolean } }
        if (!sessionId && (params.context as { name?: string }).name === noticeWorld &&
            context.auxData?.frameId && context.auxData.frameId === this.rootFrameId) this.noticeContext = context.id
        if (context.auxData?.isDefault && context.auxData.frameId) this.contexts.set(context.auxData.frameId, context)
        break
      }
      case 'Runtime.bindingCalled':
        if (!sessionId && params.name === noticeBinding && this.noticeContext !== undefined &&
            params.executionContextId === this.noticeContext && typeof params.payload === 'string' &&
            (params.payload === '' || Object.hasOwn(noticeLabels, params.payload))) {
          this.setNotice((params.payload || undefined) as NoticeCode | undefined)
        }
        break
      case 'Runtime.executionContextDestroyed':
        if (!sessionId && this.noticeContext === params.executionContextId) {
          this.noticeContext = undefined
          this.setNotice()
        }
        for (const [frame, context] of this.contexts) {
          if (context.id === params.executionContextId) this.contexts.delete(frame)
        }
        for (const [frame, context] of this.stateContexts) {
          if (context.context === params.executionContextId) this.stateContexts.delete(frame)
        }
        break
      case 'Runtime.executionContextsCleared':
        if (!sessionId) { this.noticeContext = undefined; this.setNotice() }
        this.contexts.clear()
        this.stateContexts.clear()
        break
      case 'Network.webSocketCreated':
        if (this.loginNetwork) {
          this.privateSockets.add(request_id)
          this.loginNetwork.socketCreated(request_id, String(params.url ?? ''))
          break
        }
        this.record({ kind: 'websocket_open', request_id, url: safeUrl(String(params.url ?? '').replace(/^ws/, 'http')) })
        break
      case 'Network.webSocketHandshakeResponseReceived': {
        const response = params.response as { status?: number }
        if (response.status === 101) this.loginNetwork?.socketEvent(request_id, 'opened')
        break
      }
      case 'Network.webSocketClosed':
        this.loginNetwork?.socketEvent(request_id, 'closed')
        this.privateSockets.delete(request_id)
        break
      case 'Network.webSocketFrameSent':
      case 'Network.webSocketFrameReceived': {
        const sent = method.endsWith('Sent')
        if (this.loginNetwork) {
          this.privateSockets.add(request_id)
          this.loginNetwork.socketEvent(request_id, sent ? 'sent' : 'received')
        }
        const response = params.response as { payloadData?: string; opcode: number }
        const payload = response.payloadData ?? ''
        const recorded = this.privateSockets.has(request_id) ? undefined : this.record({
          kind: sent ? 'websocket_sent' : 'websocket_received', request_id,
          bytes: Buffer.byteLength(payload), truncated: payload.length > 4096, message: payload.slice(0, 4096)
        })
        const diagnostic = recorded && { requestId: request_id, seq: recorded.seq, at: recorded.at }
        if (!this.loginNetwork && payload.length <= 262_144) {
          for (const observer of this.socketObservers) {
            try { observer({ connection: `${sessionId ?? ''}:${request_id}`, sent, opcode: response.opcode, payload, diagnostic }) } catch { /* 观察失败不能干扰页面。 */ }
          }
        }
        break
      }
      case 'Page.javascriptDialogOpening':
        this.pendingDialog = { kind: String(params.type), message: this.redact(String(params.message).slice(0, 1000)),
          url: safeUrl(String(params.url)) }
        if (this.privateJournal) this.pendingDialog = { kind: this.pendingDialog.kind, message: '', url: '' }
        this.record({ kind: 'dialog', message: this.pendingDialog.kind + ': ' + this.pendingDialog.message })
        break
      case 'Page.javascriptDialogClosed':
        this.pendingDialog = null
        break
    }
  }

  async command<T = unknown>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    if (this.closing || this.contents.isDestroyed() || !this.contents.debugger.isAttached()) {
      throw new SlotError('page_unavailable', 'The target page is no longer connected.')
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        this.contents.debugger.sendCommand(method, params, sessionId || undefined),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new SlotError('result_unknown', method + ' did not acknowledge. Inspect the page before retrying.')), 5000)
        })
      ]) as T
    } finally {
      clearTimeout(timer)
    }
  }

  permitsHarnessEvent(params: unknown) {
    if (this.privateJournal) return false
    const requestId = (params as { requestId?: unknown } | undefined)?.requestId
    if (typeof requestId === 'string' && this.protectedRequests.has(requestId)) return false
    const serialized = this.privateValues.size ? JSON.stringify(params) : undefined
    return !serialized || serialized === this.redact(serialized)
  }

  dialog() { return this.privateJournal ? null : this.pendingDialog }

  beginManagedDialog(
    dialog: { kind: 'alert' | 'confirm' | 'prompt'; message: string; url: string },
    resolve: (accept: boolean, promptText?: string) => void
  ) {
    this.pendingDialog = this.privateJournal
      ? { kind: dialog.kind, message: '', url: '' }
      : { kind: dialog.kind, message: this.redact(dialog.message.slice(0, 1000)), url: safeUrl(dialog.url) }
    this.managedDialog = { resolve }
    this.record({ kind: 'dialog', message: this.pendingDialog.kind + ': ' + this.pendingDialog.message })
  }

  endManagedDialog(resolve: (accept: boolean, promptText?: string) => void) {
    if (this.managedDialog?.resolve !== resolve) return
    this.managedDialog = null
    this.pendingDialog = null
  }

  async resolveDialog(accept: boolean, promptText?: string) {
    if (!this.pendingDialog) throw new SlotError('dialog_not_found', 'No native JavaScript dialog is pending.')
    if (this.managedDialog) {
      const { resolve } = this.managedDialog
      this.managedDialog = null
      this.pendingDialog = null
      resolve(accept, promptText)
      return
    }
    await this.command('Page.handleJavaScriptDialog', { accept, promptText })
  }

  observeSocketFrames(observer: (frame: SocketFrameObservation) => void) {
    this.rejectPrivateObservation()
    this.socketObservers.add(observer)
    return () => { this.socketObservers.delete(observer) }
  }

  requestJson(requestId: string): unknown {
    try { return JSON.parse(this.requestIds.get(requestId)?.postData ?? '') }
    catch { return null }
  }

  async originalRequestJson(requestId: string, frameId: string): Promise<unknown> {
    const current = this.requestIds.get(requestId)
    if (this.privateJournal || this.protectedRequests.has(requestId) || !current ||
      !this.requestBelongsToDocument(requestId, frameId)) return null
    const cached = this.requestJson(requestId)
    if (cached !== null) return cached
    // 原理：大请求可能超出被动保留上限，只对当前已归属文档的原始请求 ID 冷读完整业务键。
    try {
      const { postData } = await this.command<{ postData: string }>('Network.getRequestPostData',
        { requestId: current.raw }, current.session)
      if (this.requestIds.get(requestId) !== current || this.privateJournal || this.protectedRequests.has(requestId) ||
          !this.requestBelongsToDocument(requestId, frameId) || Buffer.byteLength(postData) > 2_000_000 ||
          this.redact(postData) !== postData) return null
      return JSON.parse(postData)
    } catch { return null }
  }

  private isSensitiveFieldName(name: string): boolean {
    const lower = name.toLowerCase().trim()
    if (/(?:_hint|_count|_length|_len|_type|_format|_mode|_name|_id|public_key|username|user_name)$/.test(lower)) {
      if (!/(?:session_?id|api_?key|access_?key|secret|token|password|passwd|credential|authorization|cookie)/.test(lower)) {
        return false
      }
      if (/(?:password_hint|token_count|public_key_id)$/.test(lower)) return false
    }
    return /(?:password|passwd|pwd|secret|token|session_?id|authorization|cookie|api_?key|access_?key|private_?key|credential|auth_?key|x-api-key|x-auth-token)/.test(lower)
  }

  private sanitizeHeaders(headers?: Record<string, string>): { headers: Record<string, string>; redacted: boolean } {
    const out: Record<string, string> = {}
    let redacted = false
    if (!headers) return { headers: out, redacted }
    for (const [key, rawVal] of Object.entries(headers)) {
      if (this.isSensitiveFieldName(key)) {
        out[key] = /^Bearer\s+/i.test(rawVal) ? 'Bearer [REDACTED]' : '[REDACTED]'
        redacted = true
      } else {
        const cleaned = this.redact(rawVal).replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]')
        if (cleaned !== rawVal) redacted = true
        out[key] = cleaned
      }
    }
    return { headers: out, redacted }
  }

  private sanitizeRequestText(raw: string): { text: string; redacted: boolean } {
    let text = this.redact(raw)
    text = text.replace(/"([^"\\]{1,80})"(\s*:\s*)"(?:[^"\\]|\\.)*"/g, (full, key: string, sep: string) =>
      this.isSensitiveFieldName(key) ? `"${key}"${sep}"[REDACTED]"` : full
    )
    text = text.replace(/(^|[&?])([^=&?\s]{1,80})=([^&\s]*)/g, (full, prefix: string, key: string) =>
      this.isSensitiveFieldName(key) ? `${prefix}${key}=[REDACTED]` : full
    )
    text = text.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]')
    return { text, redacted: text !== raw }
  }

  async requestBody(request_id: string, maximum: number) {
    if (this.privateJournal || this.protectedRequests.has(request_id)) {
      return { request_id, status: 'unknown_or_expired' as const }
    }
    const entry = this.requestIds.get(request_id)
    if (!entry) return { request_id, status: 'unknown_or_expired' as const }
    const headerInfo = this.sanitizeHeaders(entry.headers)
    let raw = entry.postData
    if (raw === undefined) {
      try {
        const res = await this.command<{ postData?: string }>('Network.getRequestPostData',
          { requestId: entry.raw }, entry.session)
        raw = res?.postData ?? ''
      } catch {
        raw = ''
      }
    }
    if (!raw) {
      return {
        request_id,
        method: entry.method ?? '',
        url: entry.url,
        headers: headerInfo.headers,
        status: 'empty' as const,
        body: '',
        bytes: 0,
        truncated: false,
        redacted: headerInfo.redacted
      }
    }
    const { text, redacted } = this.sanitizeRequestText(raw)
    const buf = Buffer.from(text, 'utf8')
    const retained = buf.subarray(0, maximum)
    return {
      request_id,
      method: entry.method ?? '',
      url: entry.url,
      headers: headerInfo.headers,
      status: 'available' as const,
      body: retained.toString('utf8'),
      bytes: buf.length,
      truncated: buf.length > maximum,
      redacted: redacted || headerInfo.redacted
    }
  }

  async responseBody(request_id: string, maximum: number, privateJournal?: Diagnostics) {
    if ((this.privateJournal || this.protectedRequests.has(request_id)) &&
        (!privateJournal || privateJournal !== this.privateJournal)) return { request_id, status: 'unknown_or_expired' as const }
    const response = this.knownResponses.get(request_id)
    if (!response) return { request_id, status: 'unknown_or_expired' as const }
    try {
      const { body, base64Encoded } = await this.command<{ body: string; base64Encoded: boolean }>(
        'Network.getResponseBody', { requestId: response.raw }, response.session)
      const raw = Buffer.from(body, base64Encoded ? 'base64' : 'utf8')
      const text = raw.toString('utf8')
      if (!privateJournal && this.privateValues.size && text !== this.redact(text)) {
        return { request_id, status: 'unknown_or_expired' as const }
      }
      const retained = raw.subarray(0, maximum)
      return { request_id, status: 'available' as const, encoding: base64Encoded ? 'base64' : 'utf8',
        body: retained.toString(base64Encoded ? 'base64' : 'utf8'), bytes: raw.length, truncated: raw.length > maximum }
    } catch (error) {
      return { request_id, status: 'unavailable_or_expired' as const,
        reason: error instanceof Error ? error.message.slice(0, 150) : 'CDP body unavailable' }
    }
  }

  async evaluateInFrame<T>(frameId: string, expression: string): Promise<T> {
    await this.listening
    if (!(await this.frameList()).some((frame) => frame.id === frameId)) {
      throw new SlotError('frame_not_found', 'The frame does not belong to this page.')
    }
    const context = this.contexts.get(frameId)
    if (!context) throw new SlotError('frame_context_missing', 'The frame’s default execution context is unavailable.')
    const contextSelector = context.uniqueId ? { uniqueContextId: context.uniqueId } : { contextId: context.id }
    const response = await this.command<RemoteResult<T>>('Runtime.evaluate', {
      ...contextSelector, expression, returnByValue: true, awaitPromise: true, userGesture: false
    })
    if (response.exceptionDetails) throw new SlotError('page_query_failed', 'The page query failed in its owning frame.')
    return response.result.value as T
  }

  async visibleFrameNodeIdentity(frameId: string, selector: string, privateOwner?: Diagnostics) {
    // 私密身份探查只对原保护回调持有的活动日志开放；结果仍是节点摘要，不返回页面内容。
    const privateProbe = privateOwner !== undefined
    if (privateProbe && !/^:root(?: > :nth-child\([1-9][0-9]{0,9}\)){1,64}$/.test(selector)) return null
    const currentStamp = () => {
      if (!privateProbe) return this.observationStamp()
      return this.privateJournal === privateOwner ? this.frameIdentityStamp() : null
    }
    const stamp = currentStamp()
    if (!stamp?.ready || !(await this.frameList()).some(frame => frame.id === frameId)) return null
    const context = this.contexts.get(frameId)
    // 原理：每个异步边界都会让导航、执行上下文或私密回调失效，任何一次失效都不得继续读节点或返回摘要。
    const sameDocument = () => {
      const current = currentStamp()
      return current?.ready && this.contexts.get(frameId) === context && stamp.url === current.url &&
        stamp.navigation === current.navigation && stamp.privacy === current.privacy
    }
    if (!context || !sameDocument()) return null
    const result = await this.command<{ result: { objectId?: string; subtype?: string }; exceptionDetails?: unknown }>(
      'Runtime.evaluate', { ...(context.uniqueId ? { uniqueContextId: context.uniqueId } : { contextId: context.id }),
        expression: `(() => {
          const nodes = [...document.querySelectorAll(${JSON.stringify(selector)})].filter(node => node.getClientRects().length &&
            node.checkVisibility({visibilityProperty: true, opacityProperty: true}) && !node.closest('[hidden],[aria-hidden=true]'));
          return nodes.length === 1 ? nodes[0] : null;
        })()`, returnByValue: false, silent: true, userGesture: false })
    const objectId = result.result?.objectId
    if (!objectId) return null
    let backendNodeId: number
    try {
      if (!sameDocument() || result.exceptionDetails || result.result.subtype !== 'node') return null
      const { node } = await this.command<{ node: { backendNodeId: number } }>('DOM.describeNode', { objectId, depth: 0 })
      backendNodeId = node?.backendNodeId
    } finally {
      await this.command('Runtime.releaseObject', { objectId }).catch(() => undefined)
    }
    if (!sameDocument() || !Number.isInteger(backendNodeId) || backendNodeId <= 0) return null
    return createHash('sha256').update(JSON.stringify([this.id, frameId, context.uniqueId ?? context.id, backendNodeId])).digest('hex')
  }

  async prepareBlank() {
    await this.listening
    if (this.closing || this.contents.isDestroyed()) return
    this.url = 'about:blank'
    this.ready = this.contents.debugger.isAttached()
    this.update()
  }

  async navigateExtension(url: string) {
    if (!this.personal || !url.startsWith('chrome-extension://')) {
      throw new SlotError('navigation_failed', 'Extension navigation is not allowed on this page.')
    }
    await this.listening
    this.ready = false
    await this.contents.loadURL(url)
    this.ready = this.contents.debugger.isAttached()
    this.update()
  }

  // Only interactive personal browsing may mount a loading Chromium view.
  // Automation and capture still require the document's real ready state.
  get canTakeOver() {
    return this.ready || (this.personal && !this.closing &&
      !this.contents.isDestroyed() && this.contents.debugger.isAttached() && !this.contents.isCrashed() &&
      (!!this.pendingPersonalUrl || this.contents.isLoadingMainFrame()))
  }

  async navigatePersonal(url: string) {
    if (!this.personal || !webUrl.safeParse(url).success) {
      throw new SlotError('navigation_failed', 'Invalid personal browser destination.')
    }
    await this.listening
    // Prepare the native viewport while the initial blank document is responsive.
    // A pending navigation can also delay the CDP resize acknowledgment.
    if (this.viewportMode === 'adaptive') await this.ensureNativeViewport()
    this.ready = false
    this.pendingPersonalUrl = this.redact(safeUrl(url))
    // Leave the shell's loading indicator visible until the first page commits.
    // Keep an existing document visible when navigating away from it.
    if (this.contents.getURL() === 'about:blank') this.view.setVisible(false)
    // Waiting for CDP Page.navigate blocks startup on slow response headers.
    // Chromium owns the single navigation, including its normal network error page.
    void this.contents.loadURL(url).catch(() => {
      // did-fail-load already reports failures. Aborts can also mean a newer navigation.
    })
    this.update()
  }

  async navigate(url: string) {
    await this.listening
    this.ready = false
    const result = await this.command<{ errorText?: string; loaderId?: string }>('Page.navigate', { url })
    if (result.errorText) throw new SlotError('navigation_failed', result.errorText)
    return { status: 'accepted', loader_id: result.loaderId ?? null }
  }

  get controlSurfaceRevision() { return this.surfaceRevision }

  state(): PageState {
    return {
      page_id: this.id,
      opener_id: this.openerId,
      url: this.pendingPersonalUrl ?? this.url,
      title: this.pendingPersonalUrl ? URL.parse(this.pendingPersonalUrl)?.host ?? '' : this.title,
      ...(this.pendingPersonalUrl ? { loading: true } : {}),
      ...(this.faviconDataUrl ? { favicon: this.faviconDataUrl } : {}),
      ready: this.ready,
      site_notice: this.siteNotice
    }
  }

  get presentationView() { return this.viewportClip ?? this.view }

  mount(desk: BaseWindow) {
    this.surfaceRevision++
    this.parking.contentView.removeChildView(this.presentationView)
    this.view.setBorderRadius(10)
    this.desktopHost = desk
    desk.contentView.addChildView(this.presentationView)
    this.restoreSurfaceBounds()
  }

  private restoreSurfaceBounds() {
    const expected = this.expectedBounds
    if (!expected || !this.desktopHost || this.desktopHost.isDestroyed() || this.closing || this.contents.isDestroyed()) return
    const actual = this.view.getBounds()
    if (actual.x !== expected.x || actual.y !== expected.y ||
      actual.width !== expected.width || actual.height !== expected.height) this.view.setBounds(expected)
  }

  async park(desk: BaseWindow) {
    if (this.closing || this.contents.isDestroyed()) return
    desk.contentView.removeChildView(this.presentationView)
    this.desktopHost = undefined
    this.viewportClip?.removeChildView(this.view)
    this.viewportClip = undefined
    this.view.setBorderRadius(0)
    this.parking.contentView.addChildView(this.view)
    this.surfaceRevision++
    await this.withDrawableParking(() => this.layout(null))
  }

  private setSurfaceBounds(bounds: Area, width = bounds.width, height = bounds.height) {
    const parent = (this.desktopHost ?? this.parking).contentView
    // Clip the display at the host edge while retaining the full page surface for capture.
    if (width > bounds.width || height > bounds.height) {
      if (!this.viewportClip) {
        this.viewportClip = new View()
        this.viewportClip.addChildView(this.view)
        parent.addChildView(this.viewportClip)
      }
      this.viewportClip.setBounds(bounds)
      this.expectedBounds = { x: 0, y: 0, width, height }
    } else {
      if (this.viewportClip) {
        parent.removeChildView(this.viewportClip)
        parent.addChildView(this.view)
        this.viewportClip = undefined
      }
      this.expectedBounds = bounds
    }
    this.view.setBounds(this.expectedBounds)
  }

  async prepareForMount(area: Area) {
    await this.withDrawableParking(async () => {
      this.preparingMount = true
      try {
        // A captureBeyondViewport command may restore the old surface on completion.
        // Finish it before moving the view, and invalidate reads still waiting for pixels.
        this.surfaceRevision++
        if (this.parkedCaptures.size) await Promise.allSettled(this.parkedCaptures)
        // Clear an inherited monitor DPR while the popup is still off screen.
        if (process.platform === 'win32' && this.openerId && this.viewportMode === 'fixed') await this.verifiedViewport()
        await this.layout(area)
      } catch (error) {
        // The renderer may have resized even if its acknowledgment was lost.
        if (!this.closing && !this.contents.isDestroyed()) {
          this.metricsViewport = undefined
          await this.layout(null)
        }
        throw error
      } finally {
        this.preparingMount = false
      }
    })
  }

  viewportState(): { mode: 'fixed' | 'adaptive'; scale: number; fill: boolean; width: number; height: number } {
    return {
      mode: this.viewportMode,
      scale: this.viewportMode === 'adaptive' ? this.adaptiveZoom : this.surfaceScale,
      fill: this.viewportMode === 'fixed' && this.fixedScale === 'fill',
      width: this.activeViewport.width,
      height: this.activeViewport.height
    }
  }

  private effectiveViewport(): Viewport {
    return this.lastArea ? this.activeViewport : this.viewport
  }

  async setViewport(mode: 'fixed' | 'adaptive', scale?: number | 'fit' | 'fill', size?: Viewport) {
    if (this.closing || this.contents.isDestroyed()) return
    await this.listening
    const prevMode = this.viewportMode
    this.viewportMode = mode
    if (size) {
      this.activeViewport = {
        width: Math.round(Math.max(320, Math.min(3840, size.width))),
        height: Math.round(Math.max(240, Math.min(2160, size.height)))
      }
    } else if (prevMode === 'adaptive' && mode === 'fixed' && this.lastArea) {
      this.activeViewport = {
        width: Math.round(Math.max(320, Math.min(3840, this.lastArea.width))),
        height: Math.round(Math.max(240, Math.min(2160, this.lastArea.height)))
      }
    }
    if (mode === 'adaptive') {
      if (scale === 'fit' || scale === 'fill') this.adaptiveZoom = 1
      else if (typeof scale === 'number') this.adaptiveZoom = Math.round(Math.max(0.5, Math.min(3, scale)) * 100) / 100
      if (prevMode !== 'adaptive' || scale === 'fit' || scale === 'fill') this.nativeViewport = false
    } else {
      if (scale === 'fit' || scale === 'fill') this.fixedScale = scale
      else if (typeof scale === 'number') this.fixedScale = Math.round(Math.max(0.25, Math.min(3, scale)) * 100) / 100
      else if (prevMode === 'adaptive') this.fixedScale = 1
    }
    await this.layout(this.lastArea)
  }

  private async ensureNativeViewport() {
    if (this.nativeViewport) return
    await this.command('Emulation.clearDeviceMetricsOverride')
    this.nativeViewport = true
  }

  async layout(area: Area | null) {
    const hostChanged = Boolean(this.lastArea) !== Boolean(area)
    this.lastArea = area
    if (area && this.viewportMode === 'adaptive') {
      await this.listening
      const previous = this.view.getBounds()
      this.setSurfaceBounds(area)
      if (previous.width !== area.width || previous.height !== area.height) this.surfaceRevision++
      await this.ensureNativeViewport()
      if (Math.abs(this.contents.getZoomFactor() - this.adaptiveZoom) > 0.005) {
        this.contents.setZoomFactor(this.adaptiveZoom)
      }
      return
    }
    if (!this.contents.isDestroyed() && Math.abs(this.contents.getZoomFactor() - 1) > 0.005) {
      this.contents.setZoomFactor(1)
    }
    const target = this.effectiveViewport()
    // A pending personal navigation can block CDP until the server responds.
    // Park it at the background size natively so the next tab can mount now.
    if (!area && this.personal && this.nativeViewport && this.viewportMode === 'adaptive' &&
        (this.pendingPersonalUrl || this.contents.isLoadingMainFrame())) {
      this.setSurfaceBounds({ x: 0, y: 0, ...target })
      return
    }
    const rawFit = area ? Math.min(area.width / target.width, area.height / target.height) : 1
    const fillRatio = Math.max(0.25, Math.min(3, rawFit))
    const fitRatio = Math.min(1, rawFit)
    const ratio = !area ? 1
      : this.fixedScale === 'fill' ? fillRatio
      : typeof this.fixedScale === 'number' ? this.fixedScale
      : fitRatio
    const scaledWidth = Math.round(target.width * ratio)
    const scaledHeight = Math.round(target.height * ratio)
    const width = area ? Math.min(area.width, scaledWidth) : scaledWidth
    const height = area ? Math.min(area.height, scaledHeight) : scaledHeight
    this.setSurfaceBounds(area ? {
      x: area.x + Math.floor((area.width - width) / 2),
      y: area.y + Math.floor((area.height - height) / 2), width, height
    } : { x: 0, y: 0, width, height }, scaledWidth, scaledHeight)
    const sizeChanged = this.metricsViewport?.width !== target.width || this.metricsViewport.height !== target.height
    // Even a 1:1 takeover changes who owns the visible size (Electron vs CDP).
    if (hostChanged || this.nativeViewport || this.surfaceScale !== ratio || sizeChanged) {
      this.surfaceScale = ratio
      this.metricsViewport = { ...target }
      try {
        await this.applyMetrics(target)
      } catch (error) {
        this.metricsViewport = undefined
        throw error
      }
      this.nativeViewport = false
    }
  }

  private applyMetrics(target = this.effectiveViewport()) {
    return this.command('Emulation.setDeviceMetricsOverride', {
      ...target, deviceScaleFactor: 1, mobile: false, scale: this.surfaceScale,
      dontSetVisibleSize: Boolean(this.lastArea),
      screenWidth: target.width, screenHeight: target.height
    })
  }

  async evaluate<T>(expression: string, contextId?: number, awaitPromise = false): Promise<T> {
    await this.listening
    const response = await this.command<RemoteResult<T>>('Runtime.evaluate', {
      expression, contextId, returnByValue: true, awaitPromise, userGesture: false
    })
    if (response.exceptionDetails) throw new SlotError('page_read_failed', 'The page query failed.')
    return response.result.value as T
  }

  async frameList(): Promise<Frame[]> {
    await this.listening
    const { frameTree } = await this.command<{ frameTree: FrameTree }>('Page.getFrameTree')
    this.rootFrameId = frameTree.frame.id
    const flatten = (node: FrameTree, parentId?: string): Frame[] => [
      { ...node.frame, parentId }, ...(node.childFrames ?? []).flatMap(child => flatten(child, node.frame.id))
    ]
    return flatten(frameTree).map(({ loaderId, ...frame }) => {
      if (loaderId) this.frameLoaders.set(frame.id, loaderId)
      return { ...frame, url: this.redact(safeUrl(frame.url)) }
    })
  }

  async frameOwnerHit(frameId: string, origin: string, point: { x: number; y: number }) {
    const frames = await this.frameList()
    let frame = frames.find(candidate => candidate.id === frameId)
    let ariaHiddenOwners = 0, ownersChecked = 0
    const result = (code?: 'editor_frame_owner_unverified' | 'editor_frame_css_hidden' |
      'editor_frame_geometry_mismatch' | 'editor_frame_obscured') =>
      ({ code, aria_hidden_owners: ariaHiddenOwners, owners_checked: ownersChecked, point: code ? undefined : point })
    if (!frame || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return result('editor_frame_owner_unverified')
    while (frame.parentId) {
      const parent = frames.find(candidate => candidate.id === frame!.parentId)
      const context = parent && this.contexts.get(parent.id)
      if (!parent || !context || URL.parse(parent.url)?.origin !== origin) return result('editor_frame_owner_unverified')
      let objectId: string | undefined
      try {
        const { backendNodeId } = await this.command<{ backendNodeId: number }>('DOM.getFrameOwner', { frameId: frame.id })
        const { object } = await this.command<{ object: { objectId?: string } }>('DOM.resolveNode',
          { backendNodeId, executionContextId: context.id })
        objectId = object.objectId
        if (!objectId) return result('editor_frame_owner_unverified')
        const checked = await this.command<RemoteResult<{ x: number; y: number; status: string; ariaHidden: boolean }>>(
          'Runtime.callFunctionOn', { objectId, returnByValue: true, arguments: [{ value: point }], functionDeclaration: `function(point) {
            if (this.ownerDocument !== document || !this.isConnected) {
              return {status:'owner'}
            }
            const ariaHidden = !!this.closest('[aria-hidden="true"]')
            const bounds = this.getBoundingClientRect()
            if (this.closest('[hidden]') || !this.checkVisibility({visibilityProperty:true,opacityProperty:true}) ||
                !bounds.width || !bounds.height) return {status:'hidden',ariaHidden}
            if (Math.abs(bounds.width - this.offsetWidth) > 1 || Math.abs(bounds.height - this.offsetHeight) > 1) {
              return {status:'geometry',ariaHidden}
            }
            const x = point.x + bounds.left + this.clientLeft, y = point.y + bounds.top + this.clientTop
            return {x,y,ariaHidden,status:document.elementFromPoint(x,y) === this ? 'hit' : 'obscured'}
          }` })
        const hit = checked.result?.value
        if (checked.exceptionDetails || !hit || hit.status === 'owner') return result('editor_frame_owner_unverified')
        if (hit.ariaHidden) ariaHiddenOwners++
        ownersChecked++
        if (hit.status === 'hidden') return result('editor_frame_css_hidden')
        if (hit.status === 'geometry') return result('editor_frame_geometry_mismatch')
        if (hit.status !== 'hit' || !Number.isFinite(hit.x) || !Number.isFinite(hit.y)) return result('editor_frame_obscured')
        point = { x: hit.x, y: hit.y }
      } catch {
        return result('editor_frame_owner_unverified')
      } finally {
        if (objectId) await this.command('Runtime.releaseObject', { objectId }).catch(() => undefined)
      }
      frame = parent
    }
    return result()
  }

  private async isolatedWorld(frameId?: string, worldName = 'nagi-reader') {
    if (!frameId) return undefined
    const frame = (await this.frameList()).find((candidate) => candidate.id === frameId)
    if (!frame) throw new SlotError('frame_not_found', 'The frame does not belong to this page.')
    const { executionContextId } = await this.command<{ executionContextId: number }>('Page.createIsolatedWorld', {
      frameId, worldName
    })
    return executionContextId
  }

  private frameIdentityStamp() {
    return { navigation: this.navigationRevision, privacy: this.privateRevision, url: this.contents.getURL(), ready: this.ready }
  }

  observationStamp() {
    this.rejectPrivateObservation()
    return this.frameIdentityStamp()
  }

  async observationFrame(frameId?: string) {
    if (!frameId && this.rootFrameId) return this.rootFrameId
    const frames = await this.frameList()
    if (frameId && !frames.some(frame => frame.id === frameId)) {
      throw new SlotError('frame_not_found', 'The frame does not belong to this page.')
    }
    return frameId ?? frames[0]?.id
  }

  async documentState<T>(frameId: string, operation: StateOperation, args?: unknown) {
    this.rejectPrivateObservation()
    await this.listening
    const privacy = this.privateRevision
    const frames = await this.frameList()
    const rootOrigin = URL.parse(frames[0]?.url ?? '')?.origin
    const target = frames.find(frame => frame.id === frameId)
    if (!rootOrigin || !target || URL.parse(target.url)?.origin !== rootOrigin) {
      throw new SlotError('frame_unobservable', 'Page state is limited to an active same-origin document.')
    }
    for (let frame = target; frame.parentId;) {
      const parent = frames.find(candidate => candidate.id === frame.parentId)
      if (!parent || URL.parse(parent.url)?.origin !== rootOrigin) {
        throw new SlotError('frame_unobservable', 'A frame owner is outside the current page origin.')
      }
      frame = parent
    }
    const loader = this.frameLoaders.get(frameId)
    const run = async (recover = false) => {
      const cached = this.stateContexts.get(frameId)
      const context = cached && cached.loader === loader ? cached.context : (await this.command<{ executionContextId: number }>(
        'Page.createIsolatedWorld', { frameId, worldName: stateWorld })).executionContextId
      if (loader) this.stateContexts.set(frameId, { loader, context })
      const binding = JSON.stringify(stateBinding)
      return this.evaluate<T | null>(`(() => {
      if (location.origin !== ${JSON.stringify(rootOrigin)}) return null
      ${recover ? `if (typeof globalThis[${binding}] !== 'function') ${recoverPageState(rootOrigin)};` : ''}
      const state = globalThis[${binding}]
      return typeof state === 'function' ? state(${JSON.stringify(operation)}, ${JSON.stringify(args ?? null)}) : null
      })()`, context)
    }
    let result = await run().catch(() => { this.stateContexts.delete(frameId); return null })
    if (result === null) {
      this.rejectPrivateObservation(privacy !== this.privateRevision)
      if (this.closing || !loader || this.frameLoaders.get(frameId) !== loader) {
        throw new SlotError('document_changed', 'The observed document was replaced.')
      }
      result = await run(true)
    }
    this.rejectPrivateObservation(privacy !== this.privateRevision)
    if (this.closing || !loader || this.frameLoaders.get(frameId) !== loader) {
      throw new SlotError('document_changed', 'The observed document was replaced.')
    }
    if (result === null) throw new SlotError('frame_unobservable', 'Page state is unavailable in this frame.')
    return result
  }

  sanitizeStateText(text: string) { return this.redact(text) }

  async clickStateReference(frameId: string, reference: string | StateGuard, beforeDispatch: () => void) {
    await this.ensureInputSurface()
    const stamp = this.navigationRevision
    const resolve = async () => {
      const state = await this.documentState<{ code?: string; point?: { x: number; y: number }; node?: number }>(frameId,
        typeof reference === 'string' ? 'resolve' : 'guard', typeof reference === 'string' ? reference : { guard: reference })
      if (!state.point) throw new SlotError(state.code ?? 'reference_stale', 'The referenced control cannot be used in the current document.')
      return { point: state.point, node: state.node }
    }
    const first = await resolve()
    const origin = URL.parse(this.contents.getURL())?.origin
    if (!origin) throw new SlotError('frame_unobservable', 'The referenced frame has no web origin.')
    const hit = await this.frameOwnerHit(frameId, origin, first.point)
    if (hit.code || !hit.point) throw new SlotError('target_obscured', 'The frame does not receive input at the target point.')
    const current = await resolve()
    if (stamp !== this.navigationRevision || first.node !== current.node ||
        first.point.x !== current.point.x || first.point.y !== current.point.y) {
      throw new SlotError('reference_changed', 'The referenced control changed before dispatch.')
    }
    beforeDispatch()
    await this.point(hit.point.x, hit.point.y)
  }

  async screenshotStateRegion(frameId: string, reference: string) {
    const stamp = this.observationStamp()
    const bounds = await this.documentState<Rect | { code: string }>(frameId, 'bounds', reference)
    if ('code' in bounds) throw new SlotError(bounds.code, 'The requested region is unavailable.')
    const origin = URL.parse(stamp.url)?.origin
    if (!origin) throw new SlotError('frame_unobservable', 'The requested region has no web origin.')
    const hit = await this.frameOwnerHit(frameId, origin, { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 })
    if (hit.code || !hit.point) throw new SlotError('target_obscured', 'The requested region is not visible.')
    const shot = await this.screenshot()
    if (this.observationStamp().navigation !== stamp.navigation) throw new SlotError('document_changed', 'The page changed during capture.')
    const x = Math.max(0, Math.floor(hit.point.x - bounds.width / 2))
    const y = Math.max(0, Math.floor(hit.point.y - bounds.height / 2))
    const width = Math.min(shot.geometry.width - x, Math.ceil(bounds.width))
    const height = Math.min(shot.geometry.height - y, Math.ceil(bounds.height))
    if (width <= 0 || height <= 0) throw new SlotError('target_obscured', 'The region falls outside the captured viewport.')
    const image = nativeImage.createFromBuffer(Buffer.from(shot.data, 'base64')).crop({ x, y, width, height })
    return { geometry: shot.geometry, data: image.toPNG().toString('base64'), region: { x, y, width, height } }
  }

  rememberScreenshot(navigation: number, region: Rect) {
    if (navigation !== this.navigationRevision) throw new SlotError('document_changed', 'The page changed during screenshot capture.')
    const id = randomUUID()
    this.screenshots.set(id, { rect: region, expires: Date.now() + 30_000,
      navigation: this.navigationRevision, surface: this.surfaceRevision })
    if (this.screenshots.size > 6) this.screenshots.delete(this.screenshots.keys().next().value!)
    return id
  }

  async screenshotHit(id: string, x: number, y: number) {
    const stamp = this.observationStamp()
    const captured = this.screenshots.get(id)
    const current = () => captured && captured.expires > Date.now() &&
      captured.navigation === this.navigationRevision && captured.surface === this.surfaceRevision
    if (!captured || !current() || x >= captured.rect.width || y >= captured.rect.height) {
      throw new SlotError('screenshot_reference_stale', 'The point must belong to a recent screenshot of the current document.')
    }
    const location = await this.command<{ backendNodeId: number; frameId: string }>('DOM.getNodeForLocation',
      { x: Math.floor(captured.rect.x + x), y: Math.floor(captured.rect.y + y), includeUserAgentShadowDOM: false })
    const frames = await this.frameList()
    if (!frames.some(frame => frame.id === location.frameId && URL.parse(frame.url)?.origin === URL.parse(stamp.url)?.origin)) {
      throw new SlotError('frame_unobservable', 'The hit is outside the observable same-origin frame tree.')
    }
    const context = await this.isolatedWorld(location.frameId)
    const { object } = await this.command<{ object: { objectId?: string } }>('DOM.resolveNode',
      { backendNodeId: location.backendNodeId, executionContextId: context })
    if (!object.objectId) throw new SlotError('target_unavailable', 'The hit control is unavailable.')
    try {
      type Description = Record<string, string | undefined>
      const hit = await this.command<RemoteResult<Description[]>>('Runtime.callFunctionOn', {
        objectId: object.objectId, returnByValue: true, functionDeclaration: `function() {
          const trim = value => (typeof value === 'string' ? value.trim().slice(0, 120) : undefined)
          const result = []
          for (let node = this.nodeType === 1 ? this : this.parentElement; node && result.length < 6; node = node.parentElement) {
            if (node.matches('body,html')) break
            const nativeRole = ({button:'button',a:'link',input:'input',select:'combobox',textarea:'textbox'})[node.localName]
            const restricted = node.closest('.monaco-editor,.ace_editor,[contenteditable],input[type=password]')
            result.push({ tag:node.localName, role:trim(node.getAttribute('role') || nativeRole),
              class:trim(node.getAttribute('class')), title:restricted ? undefined : trim(node.getAttribute('title')),
              name:restricted ? undefined : trim(node.getAttribute('aria-label') ||
                (node.matches('button,a[href],[role=button]') ? node.innerText : undefined)) })
          }
          return result
        }`
      })
      if (!current() || stamp.privacy !== this.privateRevision) throw new SlotError('screenshot_reference_stale', 'The page changed during hit testing.')
      const context = (hit.result?.value ?? []).map(node => Object.fromEntries(Object.entries(node)
        .map(([key, value]) => [key, value === undefined ? undefined : this.redact(value)])))
      return { frame_id: location.frameId, screenshot_id: id, context }
    } finally {
      await this.command('Runtime.releaseObject', { objectId: object.objectId }).catch(() => undefined)
    }
  }

  requestBelongsToDocument(id: string, frame: string) {
    const loader = this.frameLoaders.get(frame)
    const requestLoader = this.requestIds.get(id)?.loaderId
    return Boolean(loader && requestLoader === loader)
  }

  async inspect(selector?: string, frameId?: string, limits?: { text: number; controls: number }) {
    this.rejectPrivateObservation()
    const revision = this.privateRevision
    const overlap = Math.max(0, ...[...this.privateValues].map(value => value.length - 1))
    const textLimit = limits?.text ?? 8000
    const context = await this.isolatedWorld(frameId)
    const document = await this.evaluate<{ title: string; text: string; controls: { label: string; id: string; name: string | null; type: string | null }[]; truncated?: boolean } | null>(`(() => {
      const element = ${selector === undefined ? 'document.body' : 'document.querySelector(' + JSON.stringify(selector) + ')'}
      if (!element || (${Boolean(limits)} && !element.checkVisibility({visibilityProperty: true, opacityProperty: true}))) return null
      const matches = 'a, button, input, textarea, select, [role=button]'
      const nodes = [...(${Boolean(limits)} && element.matches(matches) ? [element] : []), ...element.querySelectorAll(matches)]
        .filter(node => node.getClientRects().length && node.checkVisibility({visibilityProperty: true, opacityProperty: true}))
      const controls = nodes.slice(0, ${limits?.controls ?? 80}).map(node => ({
          tag: node.localName, id: node.id, name: node.getAttribute('name'), type: node.getAttribute('type'),
          label: (node.getAttribute('aria-label') || node.innerText || (node.matches('input[type=submit], input[type=button]') ? node.getAttribute('value') : '') || node.getAttribute('placeholder') || '').slice(0, ${160 + overlap})
        }))
      const text = element.innerText || ''
      return { title: document.title, text: text.slice(0, ${textLimit + overlap}), controls,
        ...(${Boolean(limits)} ? { truncated: text.length > ${limits?.text ?? 8000} || nodes.length > ${limits?.controls ?? 80} } : {}) }
    })()`, context)
    this.rejectPrivateObservation(revision !== this.privateRevision)
    if (!document) return null
    return { ...document, title: this.redact(document.title), text: this.redact(document.text).slice(0, textLimit),
      controls: document.controls.map(control => ({ ...control, label: this.redact(control.label).slice(0, 160), id: this.redact(control.id),
        name: control.name === null ? null : this.redact(control.name), type: control.type === null ? null : this.redact(control.type) })) }
  }

  async click(selector: string | VisibleTarget, frameId?: string, beforeDispatch?: () => void,
    requireInput?: InputPrecondition, siteGuard?: string) {
    await this.ensureInputSurface()
    const stamp = this.navigationRevision
    const context = siteGuard ? undefined : await this.isolatedWorld(frameId ?? (requireInput ? await this.observationFrame() : undefined))
    const scope = typeof selector === 'string' ? undefined : selector.within
    const query = typeof selector === 'string' ? `document.querySelectorAll(${JSON.stringify(selector)})` : visibleTargetQuery(selector)
    const expression = `(${scope ? 'async ' : ''}() => {
      const candidates = () => ${query}
      const nodes = candidates()
      if (nodes.length !== 1 || !nodes[0].getClientRects().length) return null
      const element = nodes[0]
      ${scope ? `
      const rowSelector = ${JSON.stringify('row_selector' in scope ? scope.row_selector : scope.fence_selector)}
      const row = element.closest(rowSelector)
      element.scrollIntoView({block: 'nearest', inline: 'nearest', behavior: 'instant'})
      // Virtualized lists may recycle the row in response to scrolling.
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 150)
        requestAnimationFrame(() => { clearTimeout(timer); resolve() })
      })
      const refreshed = candidates()
      if (refreshed.length !== 1 || refreshed[0] !== element || element.closest(rowSelector) !== row) return null
      ` : "element.scrollIntoView({block: 'nearest', inline: 'nearest'})"}
      ${siteGuard ? `if (!(${siteGuard}) || element.matches(':disabled,[aria-disabled=true]')) return null` : ''}
      const bounds = element.getBoundingClientRect()
      const x = bounds.left + bounds.width / 2
      const y = bounds.top + bounds.height / 2
      if (!element.contains(document.elementFromPoint(x, y))) return null
      let view = window
      let topX = x, topY = y
      while (view !== view.top) {
        const frame = view.frameElement
        if (!frame) return null
        const outer = frame.getBoundingClientRect()
        topX += outer.left + frame.clientLeft
        topY += outer.top + frame.clientTop
        ${scope || requireInput ? `
        if (Math.abs(outer.width - frame.offsetWidth) > 1 || Math.abs(outer.height - frame.offsetHeight) > 1 ||
            frame.ownerDocument.elementFromPoint(topX, topY) !== frame) return null
        ` : ''}
        view = view.parent
      }
      ${requireInput ? `
      const required = ${JSON.stringify(requireInput)}
      let fields
      try { fields = [...document.querySelectorAll(required.selector)].filter(node =>
        node.getClientRects().length && !node.closest('[hidden],[aria-hidden="true"]') &&
        node.checkVisibility({visibilityProperty:true,opacityProperty:true}))
      } catch { return 'input_precondition_failed' }
      if (fields.length !== 1) return 'input_precondition_failed'
      const field = fields[0]
      if (!(field instanceof HTMLInputElement) || field.type !== 'text' || field.matches(':disabled') ||
          field.value !== required.value) return 'input_precondition_failed'
      ` : ''}
      return { x: topX, y: topY, width: bounds.width, height: bounds.height }
    })()`
    // 原理：固定站点适配需在滚动后、读取点击坐标前原位核验原生行身份。
    const rect = siteGuard
      ? await this.evaluateInFrame<Rect | 'input_precondition_failed' | null>(frameId!, expression)
      : await this.evaluate<Rect | 'input_precondition_failed' | null>(expression, context, Boolean(scope))
    if (rect === 'input_precondition_failed') {
      throw new SlotError(rect, 'The current frame does not contain exactly one visible text input with the required value.')
    }
    if (!rect || ((scope || requireInput) && stamp !== this.navigationRevision)) {
      throw new SlotError('target_not_interactable', 'Expected one visible, unobscured target in the current document.')
    }
    beforeDispatch?.()
    await this.point(rect.x, rect.y)
  }

  async point(x: number, y: number, moveBeforeClick = false) {
    await this.listening
    if (x < 0 || y < 0 || x >= this.viewport.width || y >= this.viewport.height) {
      throw new SlotError('point_outside_viewport', 'The coordinates fall outside the content viewport.')
    }
    await this.ensureInputSurface()
    if (moveBeforeClick) await this.command('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' })
    await this.command('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await this.command('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  }

  async type(text: string) {
    await this.ensureInputSurface()
    await this.command('Input.insertText', { text })
  }

  async key(key: 'Enter' | 'Tab' | 'Escape' | 'Backspace' | 'ArrowDown' | 'ArrowUp') {
    await this.ensureInputSurface()
    const codes = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, ArrowDown: 40, ArrowUp: 38 }
    const params = { key, code: key, windowsVirtualKeyCode: codes[key] }
    await this.command('Input.dispatchKeyEvent', { ...params, type: 'rawKeyDown' })
    await this.command('Input.dispatchKeyEvent', { ...params, type: 'keyUp' })
  }

  async scroll(x: number, y: number, deltaX: number, deltaY: number) {
    await this.ensureInputSurface()
    await this.command('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY })
  }

  async verifiedViewport() {
    await this.listening
    const measure = () => this.evaluate<{ width: number; height: number; dpr: number; scale: number }>(`({
      width: innerWidth, height: innerHeight, dpr: devicePixelRatio, scale: visualViewport.scale
    })`)
    let geometry = await measure()
    // A parked Windows popup can inherit monitor DPI on its first navigation.
    if (process.platform === 'win32' && this.openerId && !this.lastArea && !this.nativeViewport &&
      Math.abs(geometry.dpr - 1) > 1e-6) {
      this.popupMetricsRepair ??= (async () => {
        await this.command('Emulation.clearDeviceMetricsOverride')
        if (!this.nativeViewport && !(this.lastArea && this.viewportMode === 'adaptive')) await this.applyMetrics()
      })().finally(() => { this.popupMetricsRepair = undefined })
      await this.popupMetricsRepair
      geometry = await measure()
    }
    const expected = this.effectiveViewport()
    if (!this.nativeViewport && (geometry.width !== expected.width || geometry.height !== expected.height ||
      Math.abs(geometry.dpr - 1) > 1e-6 || geometry.scale !== 1)) {
      throw new SlotError('viewport_mismatch', 'The live content viewport does not match the configured geometry.')
    }
    // Chromium can report 1.0000000149 for an emulated 1x viewport at 125% DPI.
    return this.nativeViewport ? geometry : { ...geometry, dpr: 1 }
  }

  async controlHit(selector: string) {
    const context = await this.isolatedWorld()
    return this.evaluate<boolean>(`(() => {
      const nodes = document.querySelectorAll(${JSON.stringify(selector)})
      if (nodes.length !== 1) return false
      const node = nodes[0]
      if (node.matches(':disabled') || !node.checkVisibility({visibilityProperty: true, opacityProperty: true})) return false
      const rect = node.getBoundingClientRect()
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
      return rect.width > 0 && rect.height > 0 && node.contains(document.elementFromPoint(x, y))
    })()`, context)
  }

  async hasVisibleGroup(selector: string, label: string) {
    const context = await this.isolatedWorld()
    return this.evaluate<boolean>(`(() => {
      const nodes = document.querySelectorAll(${JSON.stringify(selector)})
      if (nodes.length !== 1) return false
      const node = nodes[0]
      if (!(node instanceof HTMLElement) || !node.parentElement?.closest('nav, [role=navigation]') ||
          !node.checkVisibility({visibilityProperty: true, opacityProperty: true})) return false
      const rect = node.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0 && rect.left < innerWidth && rect.right > 0 &&
        rect.top < innerHeight && rect.bottom > 0 && node.innerText.trim() === ${JSON.stringify(label)}
    })()`, context)
  }

  rejectPrivateObservation(changed = false) {
    if (changed || this.privateJournal) throw new SlotError('private_login_in_progress', 'The page is handling a private login.')
  }

  protectLoginValues(values: string[]) {
    for (const value of values) {
      if (!value) continue
      this.privateValues.add(value)
      this.privateValues.add(encodeURIComponent(value))
      this.privateValues.add(JSON.stringify(value).slice(1, -1))
    }
  }

  private redact(text: string) {
    for (const value of this.privateValues) text = text.replaceAll(value, '[已隐藏]')
    return text
  }

  async privateObservation<T>(origin: string, sdkOrigins: readonly string[],
    run: (journal: Diagnostics, network: LoginNetwork) => Promise<T>) {
    this.rejectPrivateObservation()
    const journal = new Diagnostics()
    this.privateRevision++
    const network = new LoginNetwork(origin, new Set(sdkOrigins))
    this.privateJournal = journal
    this.loginNetwork = network
    try {
      return await run(journal, network)
    } finally {
      this.loginNetwork = undefined
      this.privateJournal = undefined
    }
  }

  async setLoginFields(origin: string, fields: { selector: string; password: boolean; value: string }[]) {
    const rootFrame = (await this.frameList())[0]?.id
    if (!rootFrame) throw new SlotError('login_form_mismatch', 'The configured login form is unavailable.')
    const set = await this.evaluateInFrame<boolean>(rootFrame, `(() => {
      if (window !== window.top || location.origin !== ${JSON.stringify(origin)}) return false
      const fields = ${JSON.stringify(fields)}
      const targets = fields.map(field => {
        const nodes = document.querySelectorAll(field.selector)
        const node = nodes[0]
        if (nodes.length !== 1 || !(node instanceof HTMLInputElement) || node.disabled || node.readOnly ||
            (node.type === 'password') !== field.password ||
            !node.checkVisibility({visibilityProperty: true, opacityProperty: true})) return null
        return node
      })
      if (targets.some(node => !node) || new Set(targets).size !== targets.length) return false
      const setters = targets.map(node => Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), 'value')?.set)
      if (setters.some(setter => typeof setter !== 'function')) return false
      for (const [index, node] of targets.entries()) {
        setters[index].call(node, fields[index].value)
        node.dispatchEvent(new Event('input', {bubbles: true}))
        node.dispatchEvent(new Event('change', {bubbles: true}))
        node.dispatchEvent(new Event('blur', {bubbles: true}))
      }
      return targets.every((node, index) => node.value === fields[index].value)
    })()`)
    if (!set) throw new SlotError('login_form_mismatch', 'The configured login form is unavailable.')
  }

  async clearRememberPassword(origin: string, selector: string) {
    const rootFrame = (await this.frameList())[0]?.id
    if (!rootFrame) throw new SlotError('login_form_mismatch', 'The configured password preference is unavailable.')
    const result = await this.evaluateInFrame<boolean>(rootFrame, `(() => {
      if (window !== window.top || location.origin !== ${JSON.stringify(origin)}) return false
      const checkbox = ${this.loginCheckbox(selector)}
      if (!checkbox) return false
      if (checkbox.checked) checkbox.click()
      return !checkbox.checked
    })()`)
    if (!result) throw new SlotError('login_form_mismatch', 'The configured password preference could not be turned off.')
  }

  private loginCheckbox(selector: string) {
    return `(() => {
      const nodes = document.querySelectorAll(${JSON.stringify(selector)})
      if (nodes.length !== 1) return null
      const element = nodes[0]
      const candidates = element.matches('input[type=checkbox]') ? [element] : element.querySelectorAll('input[type=checkbox]')
      if (candidates.length !== 1 || candidates[0].matches(':disabled')) return null
      return candidates[0]
    })()`
  }

  async submitLogin(origin: string, selector: string, rememberSelector: string) {
    const rootFrame = (await this.frameList())[0]?.id
    if (!rootFrame) throw new SlotError('login_form_mismatch', 'The configured login button is unavailable.')
    const submitted = await this.evaluateInFrame<{ loading: boolean } | false>(rootFrame, `(() => {
      if (window !== window.top || location.origin !== ${JSON.stringify(origin)}) return false
      const remember = ${this.loginCheckbox(rememberSelector)}
      if (!remember || remember.checked) return false
      const matches = document.querySelectorAll(${JSON.stringify(selector)})
      const button = matches[0]
      if (matches.length !== 1 || !(button instanceof HTMLButtonElement) || button.matches(':disabled') ||
          !button.checkVisibility({visibilityProperty: true, opacityProperty: true})) return false
      const rect = button.getBoundingClientRect()
      if (!rect.width || !rect.height || !button.contains(document.elementFromPoint(rect.x + rect.width / 2,
          rect.y + rect.height / 2))) return false
      button.click()
      return { loading: button.matches('[aria-busy=true], .is-loading, .loading') ||
        !!button.querySelector('[aria-busy=true], .is-loading, .loading, .el-icon-loading, .ant-btn-loading-icon') ||
        /登录中|正在登录|signing in|logging in/i.test(button.innerText) }
    })()`)
    if (!submitted) throw new SlotError('login_form_mismatch', 'The configured login button is unavailable.')
    return submitted.loading
  }

  async ensureInputSurface() {
    if (!this.ready) throw new SlotError('input_surface_unavailable', 'The page is not ready for background input.')
    const revision = this.surfaceRevision
    if (this.inputSurfaceRevision === revision) return
    const navigation = this.rootNavigationRevision
    const privacy = this.privateRevision
    this.rejectPrivateObservation()
    await this.screenshot()
    if (!this.ready || this.surfaceRevision !== revision || this.rootNavigationRevision !== navigation) {
      throw new SlotError('input_surface_unavailable', 'The page changed before its background input surface was ready.')
    }
    this.rejectPrivateObservation(this.privateRevision !== privacy)
    this.inputSurfaceRevision = revision
  }

  async screenshot() {
    this.rejectPrivateObservation()
    return this.withDrawableParking(() => this.captureFrame())
  }

  private async withDrawableParking<T>(action: () => Promise<T>): Promise<T> {
    if (process.platform !== 'win32' || this.parking.isDestroyed() ||
        !this.parking.contentView.children.includes(this.presentationView) || (!this.parkingUsers && this.parking.isVisible())) return action()
    // Chromium can wait for a compositor frame for both capture and viewport changes.
    if (this.parkingUsers === 0) {
      this.parkedOpacity = this.parking.getOpacity()
      this.parking.setOpacity(0)
      this.parking.showInactive()
    }
    this.parkingUsers++
    try {
      return await action()
    } finally {
      if (--this.parkingUsers === 0 && !this.parking.isDestroyed()) {
        this.parking.hide()
        this.parking.setOpacity(this.parkedOpacity)
      }
    }
  }

  async thumbnail(maxWidth = 360): Promise<Buffer> {
    this.rejectPrivateObservation()
    const privateRevision = this.privateRevision
    // For a live mounted window, copy the active compositor surface directly without
    // triggering CDP captureBeyondViewport resize/reflow on the visible view.
    if (this.lastArea && !this.contents.isDestroyed()) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const image = await Promise.race([
          this.contents.capturePage(undefined, { stayHidden: true }),
          new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 1000) })
        ])
        if (image && !image.isEmpty()) {
          if (this.privateRevision !== privateRevision) this.rejectPrivateObservation(true)
          const { width } = image.getSize()
          if (width > 0) {
            const resized = width > maxWidth ? image.resize({ width: maxWidth, quality: 'good' }) : image
            return resized.toJPEG(80)
          }
        }
      } catch {
        // Fall through to screenshot() below if the mounted surface cannot be read directly.
      } finally {
        clearTimeout(timer)
      }
    }
    const { geometry, data } = await this.screenshot()
    const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'))
    const resized = geometry.width > maxWidth
      ? image.resize({ width: Math.min(maxWidth, geometry.width), quality: 'good' })
      : image
    return resized.toJPEG(80)
  }

  private async captureFrame(retryMounted = true): Promise<{ data: string; geometry: Awaited<ReturnType<Page['verifiedViewport']>> }> {
    const privateRevision = this.privateRevision
    const surfaceRevision = this.surfaceRevision
    const geometry = await this.verifiedViewport()
    const assertPublic = () => {
      if (this.privateRevision !== privateRevision) this.rejectPrivateObservation(true)
    }
    if (this.nativeViewport || this.lastArea || this.desktopHost) {
      const host = this.desktopHost
      const scale = this.surfaceScale
      const bounds = this.view.getBounds()
      const native = await this.captureSurface(this.nativeViewport ? undefined : { x:0, y:0, width:bounds.width, height:bounds.height })
      if (!native || this.surfaceRevision !== surfaceRevision || host !== this.desktopHost ||
          scale !== this.surfaceScale || (!this.nativeViewport &&
          (geometry.width !== this.activeViewport.width || geometry.height !== this.activeViewport.height))) {
        throw new SlotError('viewport_mismatch', 'The browser window changed during capture.')
      }
      const image = nativeImage.createFromBuffer(native)
      const { width, height } = geometry
      const data = image.resize({ width, height }).toPNG({ scaleFactor: 1 }).toString('base64')
      assertPublic()
      return { data, geometry }
    }
    const exact = (png: Buffer) => png.length >= 24 && png.readUInt32BE(16) === geometry.width &&
      png.readUInt32BE(20) === geometry.height

    // Copy the current compositor surface without starting a capture-beyond-viewport
    // resize cycle for a stationary detached view.
    const hiddenWindowsView = process.platform === 'win32' && !this.lastArea
    if (this.surfaceScale === 1) {
      const native = await this.captureSurface()
      if (native && exact(native)) {
        assertPublic()
        return { data: native.toString('base64'), geometry }
      }
    }
    if (retryMounted && this.desktopHost) {
      // The same page was taken over while the parked read was pending. Copy
      // its live surface instead of asking CDP to resize it for a screenshot.
      assertPublic()
      return this.captureFrame(false)
    }
    if (this.preparingMount || this.lastArea || this.desktopHost || this.surfaceRevision !== surfaceRevision) {
      throw new SlotError('viewport_mismatch', 'The browser window changed during capture.')
    }
    const capture = this.command<{ data: string }>('Page.captureScreenshot', {
      format: 'png', fromSurface: true, captureBeyondViewport: hiddenWindowsView || this.surfaceScale !== 1,
      clip: { x: 0, y: 0, width: geometry.width, height: geometry.height, scale: 1 }
    })
    this.parkedCaptures.add(capture)
    const { data } = await capture.finally(() => this.parkedCaptures.delete(capture))
    if (!exact(Buffer.from(data, 'base64'))) {
      throw new SlotError('viewport_mismatch', 'The browser returned a PNG with unexpected dimensions.')
    }
    assertPublic()
    return { data, geometry }
  }

  private async captureSurface(rect?: Rect) {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const image = await Promise.race([
        this.contents.capturePage(rect, { stayHidden: true }),
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 1700) })
      ])
      return image && !image.isEmpty() ? image.toPNG({ scaleFactor: 1 }) : null
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  close() {
    if (this.closing) return
    this.remove()
    if (!this.contents.isDestroyed()) this.contents.close({ waitForBeforeUnload: false })
  }
}
