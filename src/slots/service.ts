import { randomUUID } from 'node:crypto'
import { session, type BaseWindow, type WebContents } from 'electron'
import { Page } from '../browser/page'
import { Diagnostics } from '../browser/diagnostics'
import type { Harness } from '../browser/harness'
import { wosViewport, type Area, type DeskState, type SlotState, type StartRequest, type WosAuthenticationIssue, type WosConfigAccess } from '../shared/contracts'
import { browserPageBounds, browserToolbarHeight, type BrowserAction } from '../shared/desktop'
import { extensionNewTabPath } from '../shared/extension-pages'
import { Profiles, partitionFor, usesAutomaticTitle, type Profile } from './profiles'
import { SlotError, WriteGate } from './write-gate'

type AccountProof = { page: Page; revision: number; username: string; account: string; verify(): Promise<boolean>; timer?: NodeJS.Timeout }

export type WosSeatAccount = { account: string; username: string; origin: string }
type LeasedWosAccounts = { origin: string; candidates: { account: string; username: string }[] }
type WosSeatOccupancy = WosSeatAccount & { contents: Set<WebContents>; cleaning?: Promise<void>; closing?: boolean }
export type WosAssignment = { slotId: string; pageId: string; origin: string; username: string; account: string; lease: string; knownUsernames: string[] }
type ManualIdentity = { assignment: WosAssignment; revision: number; status: 'verified' | 'mismatch' | 'pending'; actual?: string }
type AssignmentSource = {
  read(occupied: ReadonlyMap<string, WosSeatAccount>): Promise<WosAssignment[]>
  verify(page: Page, assignment: WosAssignment): Promise<{ status: ManualIdentity['status']; actual?: string }>
}

type Slot = {
  id: string
  cell: number
  profile: Profile
  browserSession: Electron.Session
  diagnostics: Diagnostics
  gate: WriteGate
  pages: Map<string, Page>
  actualAccount: string | null
  wosAccount?: WosSeatOccupancy
  automationActive?: boolean
  automationPageId?: string
  accountProof?: AccountProof
  assignment?: WosAssignment
  manualIdentity?: ManualIdentity
  authIssue?: { page: Page; revision: number; lease: string; code: WosAuthenticationIssue }
  ephemeral?: boolean
  personal?: boolean
  personalPartition?: string
  root?: Page
}

function pendingWosConfig(error: unknown): boolean {
  return error instanceof SlotError &&
    (error.code === 'wos_config_access_pending' || error.code === 'wos_config_access_denied')
}

function extensionRelativePath(raw?: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim().replace(/^\/+/, '')
  if (!trimmed || trimmed.includes('..') || /^[a-z]+:/i.test(trimmed)) return undefined
  return trimmed
}

function extensionCapabilities(manifest: Record<string, unknown> | undefined) {
  const action = manifest?.action as { default_popup?: unknown } | undefined
  const browserAction = manifest?.browser_action as { default_popup?: unknown } | undefined
  const optionsUi = manifest?.options_ui as { page?: unknown } | undefined
  return {
    popup: extensionRelativePath(action?.default_popup ?? browserAction?.default_popup),
    options: extensionRelativePath(optionsUi?.page ?? manifest?.options_page)
  }
}

export class Slots {
  checkProductionWrite?: () => void
  private readonly active = new Map<string, Slot>()
  private readonly instanceId = randomUUID()
  private readonly storageIds = new WeakMap<Electron.Session, string>()
  private readonly dialogPreloadSessions = new WeakSet<Electron.Session>()
  private readonly presented = new Map<BaseWindow, { slot: Slot; page: Page }>()
  private readonly pendingPersonalPopups = new WeakMap<WebContents, Page>()
  private readonly deskTransitions = new Map<BaseWindow, Promise<unknown>>()
  private assignmentSource?: AssignmentSource
  private assignmentTimer?: NodeJS.Timeout
  private assignmentRefresh?: Promise<WosAssignment[]>
  private wosConfigAccess?: WosConfigAccess
  private readonly pendingResize = new Map<BaseWindow, Area>()

  constructor(
    private readonly profiles: Profiles,
    private readonly desk: BaseWindow,
    private readonly change: () => void,
    private readonly harness: Harness,
    private readonly accountMarkerOrigin?: string,
    private readonly webDialogPreloadPath?: string
  ) {}

  private registerWebDialogPreload(browserSession: Electron.Session) {
    if (!this.webDialogPreloadPath || this.dialogPreloadSessions.has(browserSession)) return
    this.dialogPreloadSessions.add(browserSession)
    browserSession.registerPreloadScript({
      id: 'nagi-web-dialog',
      type: 'frame',
      filePath: this.webDialogPreloadPath,
      matches: ['http://*/*', 'https://*/*'],
      matchOriginAsFallback: true
    })
  }

  pageForWebContents(contents: WebContents): { slot: SlotState; page: Page } | null {
    for (const slot of this.active.values()) {
      for (const page of slot.pages.values()) {
        if (page.contents === contents) return { slot: this.state(slot), page }
      }
    }
    return null
  }

  setWosConfigAccess(state?: WosConfigAccess) {
    if (this.wosConfigAccess === state) return
    this.wosConfigAccess = state
    this.change()
  }

  watchWosAssignments(source: AssignmentSource) {
    this.assignmentSource = source
    const poll = async () => {
      await this.refreshAssignments().catch(() => undefined)
      if (this.assignmentSource) this.assignmentTimer = setTimeout(() => void poll(), 2000).unref()
    }
    void poll()
  }

  private currentAssignment(slot: Slot) {
    const assigned = slot.assignment
    const root = slot.root
    if (assigned && root?.ready && assigned.pageId === root.id &&
        root.contents.session === slot.browserSession && URL.parse(root.contents.getURL())?.origin === assigned.origin) return assigned
  }

  private refreshAssignments() {
    if (this.assignmentRefresh) return this.assignmentRefresh
    const source = this.assignmentSource
    if (!source || ![...this.active.values()].some(slot => slot.profile.platform === 'wos')) return Promise.resolve([])
    const occupied = new Map([...this.active.values()].flatMap(slot => slot.wosAccount ? [[slot.id, slot.wosAccount]] : []))
    const refresh = source.read(occupied).catch(error => {
      if (pendingWosConfig(error)) throw error
      return [] as WosAssignment[]
    }).then(assignments => {
      let changed = false
      for (const slot of this.active.values()) {
        const candidate = assignments.find(assignment => assignment.slotId === slot.id && assignment.pageId === slot.root?.id)
        const before = slot.assignment
        if (before?.lease === candidate?.lease && before?.pageId === candidate?.pageId &&
            before?.username === candidate?.username && before?.origin === candidate?.origin && before?.account === candidate?.account) continue
        slot.assignment = candidate
        slot.manualIdentity = undefined
        if (before) this.clearAccountProof(slot)
        changed = true
      }
      if (changed) this.change()
      return assignments
    }).finally(() => { this.assignmentRefresh = undefined })
    this.assignmentRefresh = refresh
    return refresh
  }

  async verifyAssignedWosIdentity(slotId: string, page: Page, lease?: string): Promise<ManualIdentity['status']> {
    const slot = this.slot(slotId)
    const source = this.assignmentSource
    await this.refreshAssignments()
    const assignment = this.currentAssignment(slot)
    if (!source || !assignment || slot.root !== page || slot.gate.controller === 'handover' ||
        (lease !== undefined && assignment.lease !== lease)) {
      if (lease !== undefined) throw new SlotError('wos_identity_rejected', 'The current WOS seat or lease could not be verified.')
      return 'pending'
    }
    const revision = page.rootNavigationRevision
    const sameBinding = () => {
      const current = this.currentAssignment(slot)
      return slot.root === page && slot.gate.controller !== 'handover' && page.rootNavigationRevision === revision &&
        current?.lease === assignment.lease && current.username === assignment.username
    }
    const observed = await source.verify(page, assignment).catch(error => {
      if (pendingWosConfig(error)) throw error
      return { status: 'pending' as const }
    })
    await this.refreshAssignments()
    if (!sameBinding()) return 'pending'
    this.clearAccountProof(slot, page)
    slot.manualIdentity = { assignment, revision, ...observed }
    if (observed.status === 'verified') {
      this.recordWosIdentity(slotId, { page, revision, username: assignment.username, account: assignment.account,
        verify: async () => {
          await this.refreshAssignments()
          if (!sameBinding()) return false
          const current = await source.verify(page, assignment)
          if (!sameBinding()) return false
          if (current.status !== 'verified') {
            slot.manualIdentity = { assignment, revision, ...current }
            this.change()
          }
          return current.status === 'verified'
        }
      })
    }
    this.change()
    return observed.status
  }

  snapshot(includeManagedAccount = true, host?: BaseWindow): DeskState {
    const active = host ? this.presented.get(host) : [...this.presented.values()].at(-1)
    return {
      wos_config_access: this.wosConfigAccess,
      slots: Array.from(this.active.values(), (slot) => this.state(slot, includeManagedAccount)),
      profiles: this.profiles.list().map(({ profile_id, platform, viewport }) => ({ profile_id, platform, viewport })),
      takeover: active ? { slot_id: active.slot.id, page_id: active.page.id, ...(host ? {
        can_go_back: active.page.contents.navigationHistory.canGoBack(),
        can_go_forward: active.page.contents.navigationHistory.canGoForward(),
        viewport_mode: active.page.viewportState().mode,
        zoom_scale: active.page.viewportState().scale,
        viewport_fill: active.page.viewportState().fill,
        viewport_width: active.page.viewportState().width,
        viewport_height: active.page.viewportState().height
      } : {}) } : null
    }
  }

  private state(slot: Slot, includeManagedAccount = false): SlotState {
    const current = slot.accountProof
    const proof = slot.gate.controller !== 'handover' && slot.root?.ready && current?.revision === slot.root.rootNavigationRevision
      ? current : undefined
    const assigned = this.currentAssignment(slot)
    const accessPending = slot.profile.platform === 'wos' && Boolean(this.wosConfigAccess)
    const manual = assigned && slot.gate.controller !== 'handover' && slot.manualIdentity?.assignment.lease === assigned.lease &&
      slot.manualIdentity.revision === slot.root?.rootNavigationRevision ? slot.manualIdentity : undefined
    return {
      slot_id: slot.id, cell: slot.cell, profile_id: slot.profile.profile_id, platform: slot.profile.platform,
      automatic_title: slot.profile.automatic_title ?? usesAutomaticTitle(slot.profile),
      ephemeral: includeManagedAccount && slot.ephemeral ? true : undefined,
      personal: includeManagedAccount && slot.personal ? true : undefined,
      assigned_account: includeManagedAccount ? assigned?.username : undefined,
      ...(slot.wosAccount ? { wos_account: slot.wosAccount.account } : {}),
      wos_identity_status: assigned ? accessPending ? 'pending' : proof ? 'verified' : manual?.status === 'mismatch' ? 'mismatch' : 'pending' : undefined,
      actual_account: assigned || slot.wosAccount ? (includeManagedAccount ? proof?.username ?? manual?.actual ?? null : null) :
        proof ? (includeManagedAccount ? proof.username : null) : slot.root?.ready ? slot.actualAccount : null,
      wos_authentication_issue: includeManagedAccount && slot.root?.ready && slot.authIssue?.page === slot.root &&
        slot.authIssue.revision === slot.root.rootNavigationRevision ? slot.authIssue.code : undefined,
      account_verified: !accessPending && Boolean(proof || (!assigned && !slot.wosAccount && slot.root?.ready && slot.actualAccount)), viewport: slot.profile.viewport,
      controller: slot.gate.controller, automation_active: includeManagedAccount ? Boolean(slot.automationActive) : undefined,
      automation_page_id: includeManagedAccount && slot.automationActive ? slot.automationPageId : undefined,
      pages: [...slot.pages.values()].map((page) => page.state())
    }
  }

  private slot(id: string): Slot {
    const slot = this.active.get(id)
    if (!slot) throw new SlotError('slot_not_found', 'The slot is not active.')
    return slot
  }

  extensions(slotId: string) {
    return this.slot(slotId).browserSession.extensions.getAllExtensions()
      .map((ext) => {
        const caps = extensionCapabilities(ext.manifest as Record<string, unknown> | undefined)
        return {
          id: ext.id,
          name: ext.name,
          version: ext.version,
          path: ext.path,
          ...(caps.popup ? { has_popup: true } : {}),
          ...(caps.options ? { has_options: true } : {})
        }
      })
      .sort((left, right) => left.name.localeCompare(right.name))
  }

  extensionPopupTarget(host: BaseWindow, slotId: string, pageId: string, extensionId: string) {
    const current = this.humanPresentation(host, slotId, pageId)
    if (!current.slot.personal) throw new SlotError('unsupported_slot', 'Extension popups are only enabled in personal browser windows.')
    const loaded = current.slot.browserSession.extensions.getAllExtensions().find((ext) => ext.id === extensionId)
    if (!loaded) throw new SlotError('extension_not_found', '未在该浏览器窗口中找到此扩展。')
    const caps = extensionCapabilities(loaded.manifest as Record<string, unknown> | undefined)
    return {
      session: current.slot.browserSession,
      targetWebContentsId: current.page.contents.id,
      slotWebContentsIds: [...current.slot.pages.values()].map((item) => item.contents.id),
      popupUrl: caps.popup ? `chrome-extension://${loaded.id}/${caps.popup}` : undefined,
      optionsUrl: caps.options ? `chrome-extension://${loaded.id}/${caps.options}` : undefined
    }
  }

  async syncPersonalExtensions(enabledDirs: string[]) {
    const wanted = new Set(enabledDirs)
    const failed = new Set<string>()
    let changed = false
    for (const slot of this.active.values()) {
      if (!slot.personal) continue
      const loaded = slot.browserSession.extensions.getAllExtensions()
      const loadedByPath = new Map(loaded.map((ext) => [ext.path, ext]))
      for (const ext of loaded) {
        if (!wanted.has(ext.path)) {
          slot.browserSession.extensions.removeExtension(ext.id)
          changed = true
        }
      }
      for (const dir of wanted) {
        if (!loadedByPath.has(dir)) {
          try {
            await slot.browserSession.extensions.loadExtension(dir, { allowFileAccess: false })
            changed = true
          } catch {
            failed.add(dir)
          }
        }
      }
    }
    if (changed) this.change()
    return failed
  }

  private async openPersonalStart(page: Page, browser: Electron.Session, extensionDir?: string, fallbackUrl?: string) {
    const extension = extensionDir && browser.extensions.getAllExtensions().find(item => item.path === extensionDir)
    if (extension) {
      const path = extensionNewTabPath(extension.manifest)
      if (path) {
        try {
          await page.navigateExtension(`chrome-extension://${extension.id}/${path}`)
          return
        } catch {
          // The extension may have been disabled while its page was loading.
        }
      }
    }
    if (fallbackUrl) await page.navigatePersonal(fallbackUrl)
    else if (page.contents.getURL() && page.contents.getURL() !== 'about:blank') await page.navigate('about:blank')
    else await page.prepareBlank()
  }

  private nextPersonalPartition() {
    const usedPartitions = new Set([...this.active.values()].map((slot) => slot.personalPartition).filter(Boolean))
    let index = 1
    let partition = 'persist:nagi-personal'
    while (usedPartitions.has(partition)) {
      index++
      partition = `persist:nagi-personal-${index}`
    }
    return { index, partition }
  }

  prepareSearch(host: BaseWindow, origin: string) {
    const current = this.presented.get(host)?.slot
    const browser = current?.personal ? current.browserSession : session.fromPartition(this.nextPersonalPartition().partition)
    browser.preconnect({ url: origin, numSockets: 1 })
  }

  async startPersonal(url?: string, extensionDirs: string[] = [], startExtension?: string) {
    const { index, partition } = this.nextPersonalPartition()
    const profile: Profile = {
      profile_id: index === 1 ? '个人浏览' : `个人浏览 ${index}`,
      platform: 'web',
      url: url ?? 'about:blank',
      automatic_title: false,
      viewport: { width: 1440, height: 900 }
    }
    const browserSession = session.fromPartition(partition)
    this.registerWebDialogPreload(browserSession)
    const cleanUa = browserSession.getUserAgent().replace(/\s+Nagi\/\S+/g, '').replace(/\s+Electron\/\S+/g, '')
    browserSession.setUserAgent(cleanUa)
    if (!this.storageIds.has(browserSession)) this.storageIds.set(browserSession, randomUUID())
    browserSession.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write')
    browserSession.setPermissionRequestHandler((_wc, permission, respond) =>
      respond(permission === 'clipboard-sanitized-write'))
    const wanted = new Set(extensionDirs)
    const loaded = browserSession.extensions.getAllExtensions()
    const loadedByPath = new Map(loaded.map((ext) => [ext.path, ext]))
    for (const ext of loaded) {
      if (!wanted.has(ext.path)) browserSession.extensions.removeExtension(ext.id)
    }
    for (const dir of wanted) {
      if (!loadedByPath.has(dir)) {
        await browserSession.extensions.loadExtension(dir, { allowFileAccess: false }).catch(() => undefined)
      }
    }
    const used = new Set([...this.active.values()].map((slot) => slot.cell))
    let cell = 0
    while (used.has(cell)) cell++
    const slot: Slot = {
      id: randomUUID(), cell, profile, browserSession, diagnostics: new Diagnostics(),
      gate: new WriteGate(), pages: new Map(), actualAccount: null,
      ephemeral: false, personal: true, personalPartition: partition
    }
    this.active.set(slot.id, slot)
    try {
      await slot.gate.write(async () => {
        slot.root = this.makePage(slot, null)
        await this.openPersonalStart(slot.root, browserSession, startExtension, url)
        this.harness.prepare(slot.root)
      })
      this.change()
      return this.state(slot, true)
    } catch (error) {
      this.active.delete(slot.id)
      for (const page of slot.pages.values()) page.close()
      this.change()
      throw error
    }
  }

  page(slotId: string, pageId: string): Page {
    const page = this.slot(slotId).pages.get(pageId)
    if (!page) throw new SlotError('page_not_found', 'The page does not belong to this slot.')
    return page
  }

  isPersonal(slotId: string) { return Boolean(this.slot(slotId).personal) }

  requireGenericPageAction(slotId: string) {
    if (this.slot(slotId).profile.platform === 'wos') {
      throw new SlotError('wos_write_authorization_required', 'Use a WOS task-authorized operation for this managed slot.')
    }
  }

  slotPlatform(slotId: string): string | null {
    return this.active.get(slotId)?.profile.platform ?? null
  }

  requireGenericToolAllowed(slotId: string, toolName: string, isDisabled?: (platform: string | null, toolName: string) => boolean) {
    const platform = this.slot(slotId).profile.platform
    const blocked = isDisabled ? isDisabled(platform, toolName) : platform === 'wos'
    if (blocked) {
      throw new SlotError(
        'generic_tool_disabled_for_platform',
        `Generic tool ${toolName} is disabled on ${platform} managed seats by the active capability pack policy.`
      )
    }
  }

  async start(request: StartRequest, leasedWos?: LeasedWosAccounts) {
    const previous = this.profiles.get(request.profile_id)
    if ([...this.active.values()].some((slot) => slot.profile.profile_id === request.profile_id)) {
      throw new SlotError('profile_in_use', 'This profile already has an active slot.')
    }
    if (previous && request.ephemeral) {
      throw new SlotError('saved_profile_exists', 'A temporary slot requires an unused profile name.')
    }
    if (previous && request.platform && previous.platform !== request.platform) {
      throw new SlotError('profile_platform_mismatch', 'The existing profile belongs to another platform.')
    }
    const platform = request.platform ?? previous?.platform ?? 'web'
    const url = request.url ?? previous?.url
    if (!url && !(request.ephemeral && platform === 'web')) {
      throw new SlotError('url_required', 'A new profile needs a start URL.')
    }
    if (platform === 'wos' && request.viewport &&
      (request.viewport.width !== wosViewport.width || request.viewport.height !== wosViewport.height)) {
      throw new SlotError('wos_viewport_required', 'WOS requires a 1920 × 1080 CSS viewport.')
    }
    let wosAccount: WosSeatOccupancy | undefined
    if (leasedWos) {
      if (platform !== 'wos' || !request.ephemeral || URL.parse(url ?? '')?.origin !== leasedWos.origin) {
        throw new SlotError('wos_seat_mismatch', 'A leased WOS account requires a fresh partition at its configured origin.')
      }
      // 原理：同一静航主进程在首次异步操作前选择并登记账号。不同别名对应同一用户名时共用实际占用。
      const occupied = new Set([...this.active.values()].filter(s => s.wosAccount?.origin === leasedWos.origin)
        .map(s => s.wosAccount!.username))
      const chosen = leasedWos.candidates.find(candidate => !occupied.has(candidate.username))
      if (!chosen) throw new SlotError('wos_no_available_account', 'All configured WOS accounts are occupied by live seats.')
      wosAccount = { ...chosen, origin: leasedWos.origin, contents: new Set() }
    }
    const profile: Profile = {
      profile_id: request.profile_id, platform, url: url ?? 'about:blank',
      automatic_title: request.automatic_title ?? previous?.automatic_title,
      viewport: platform === 'wos' ? wosViewport : request.viewport ?? previous?.viewport ?? { width: 1440, height: 900 }
    }
    const browserSession = session.fromPartition(request.ephemeral
      ? `temporary-${randomUUID()}` : partitionFor(profile.profile_id))
    this.registerWebDialogPreload(browserSession)
    if (!this.storageIds.has(browserSession)) this.storageIds.set(browserSession, randomUUID())
    browserSession.setPermissionCheckHandler(() => false)
    browserSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
    const used = new Set([...this.active.values()].map((slot) => slot.cell))
    let cell = 0
    while (used.has(cell)) cell++
    const slot: Slot = { id: randomUUID(), cell, profile, browserSession, diagnostics: new Diagnostics(),
      gate: new WriteGate(), pages: new Map(), actualAccount: null, wosAccount, ephemeral: request.ephemeral }
    this.active.set(slot.id, slot)
    try {
      await slot.gate.write(async () => {
        if (platform === 'wos') await browserSession.setProxy({ mode: 'direct' })
        slot.root = this.makePage(slot, null)
        if (url) await slot.root.navigate(url)
        else await slot.root.prepareBlank()
        if (!slot.ephemeral) await this.profiles.save(profile)
        this.harness.prepare(slot.root)
      })
      this.change()
      return this.state(slot)
    } catch (error) {
      if (slot.wosAccount) await this.closeLeasedWosSlot(slot)
      else {
        this.active.delete(slot.id)
        for (const page of slot.pages.values()) page.close()
        if (slot.ephemeral) await slot.browserSession.clearData()
      }
      this.change()
      throw error
    }
  }

  private makePage(slot: Slot, opener: Page | null, guest?: WebContents) {
    const page = new Page(slot.browserSession, opener?.id ?? null, slot.profile.viewport, slot.diagnostics,
      (parent, contents, url) => {
        const child = this.makePage(slot, parent, contents)
        const human = this.humanPageFor(parent.contents)
        if (human && slot.personal && !slot.automationActive) {
          const selectChild = () => {
            if (this.humanPageFor(parent.contents)?.host !== human.host || slot.automationActive) return
            const { width, height } = human.host.getContentBounds()
            if (width > 0 && height > browserToolbarHeight) {
              void this.selectHumanPage(slot.id, child.id, browserPageBounds(width, height), human.host).catch(() => undefined)
            }
          }
          if (url === 'about:blank') selectChild()
          else {
            // The response may become a download instead of committing a document.
            // Keep the opener under human control until Chromium makes that decision.
            this.pendingPersonalPopups.set(child.contents, child)
            const showDocument = () => {
              child.contents.off('did-navigate', committed)
              child.contents.off('did-fail-load', failed)
              this.pendingPersonalPopups.delete(child.contents)
              selectChild()
            }
            const committed = (_event: Electron.Event, destination: string) => {
              if (destination !== 'about:blank') showDocument()
            }
            const failed = (_event: Electron.Event, code: number, _description: string, _url: string, mainFrame: boolean) => {
              if (mainFrame && code !== -3) showDocument()
            }
            child.contents.on('did-navigate', committed)
            child.contents.on('did-fail-load', failed)
          }
        }
        return child
      }, this.change, (closed) => this.pageClosed(slot, closed),
      guest, slot.profile.platform === 'wos', Boolean(slot.personal))
    slot.pages.set(page.id, page)
    const occupancy = slot.wosAccount
    if (occupancy) {
      occupancy.contents.add(page.contents)
      page.contents.once('destroyed', () => {
        occupancy.contents.delete(page.contents)
        if (!occupancy.closing) void this.releaseClosedWosSlot(slot)?.catch(() => undefined)
      })
    }
    if (!opener) {
      page.contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
        if (isMainFrame && slot.root === page) {
          this.clearAccountProof(slot, page)
          slot.manualIdentity = undefined
          if (!isSameDocument) slot.actualAccount = null
          this.change()
        }
      })
      page.contents.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
        if (isMainFrame) this.clearAccountProof(slot, page)
      })
      page.contents.on('render-process-gone', () => this.clearAccountProof(slot, page))
      page.contents.debugger.on('detach', () => this.clearAccountProof(slot, page))
      page.contents.on('did-finish-load', () => { void this.refreshIdentity(slot, page) })
    }
    if (opener) setImmediate(this.change)
    else this.change()
    return page
  }

  /** The offline fixture publishes a server-sourced marker at its explicitly configured origin. */
  private async refreshIdentity(slot: Slot, page: Page) {
    if (!this.accountMarkerOrigin) return
    try {
      const startUrl = page.contents.getURL()
      if (new URL(startUrl).origin !== this.accountMarkerOrigin) return
      const account = await page.evaluate<string | null>(
        'document.querySelector("meta[name=nagi-verified-account]")?.getAttribute("content") || null'
      )
      if (!page.contents.isDestroyed() && page.contents.getURL() === startUrl && slot.root === page) {
        slot.actualAccount = account?.slice(0, 120) ?? null
        this.change()
      }
    } catch {
      // A navigation or disconnected renderer leaves identity unknown.
    }
  }

  private pageClosed(slot: Slot, page: Page) {
    slot.pages.delete(page.id)
    const presentation = [...this.presented].find(([, active]) => active.page === page)
    if (presentation) {
      const [host] = presentation
      if (!host.isDestroyed() && host.contentView.children.includes(page.presentationView)) host.contentView.removeChildView(page.presentationView)
      this.presented.delete(host)
      if (slot.gate.controller !== 'handover') slot.gate.controller = 'codex'
    }
    if (page === slot.root) {
      this.clearAccountProof(slot, page)
      slot.actualAccount = null
      slot.assignment = undefined
      slot.manualIdentity = undefined
      slot.root = undefined
    }
    if (!slot.wosAccount && !slot.pages.size && this.active.get(slot.id) === slot) this.active.delete(slot.id)
    this.change()
  }

  private releaseClosedWosSlot(slot: Slot) {
    const occupancy = slot.wosAccount
    if (!occupancy || occupancy.contents.size || slot.pages.size || this.active.get(slot.id) !== slot) return
    // 原理：标签先从界面撤下，Chromium 的会话仍可能存活。全部销毁并清理隔离分区后才释放账号。
    occupancy.cleaning ??= slot.browserSession.clearData().then(() => {
      this.active.delete(slot.id)
      this.change()
    }).catch(() => {
      occupancy.cleaning = undefined
      throw new SlotError('wos_seat_cleanup_failed', 'WOS seat storage could not be cleared. Retry closing that seat.')
    })
    return occupancy.cleaning
  }

  private async closeLeasedWosSlot(slot: Slot) {
    const occupancy = slot.wosAccount!
    occupancy.closing = true
    try {
      while (occupancy.contents.size) {
        const closed = [...occupancy.contents].map(contents => new Promise<void>(resolve => contents.once('destroyed', resolve)))
        for (const page of slot.pages.values()) page.close()
        await Promise.all(closed)
      }
      await this.releaseClosedWosSlot(slot)
    } finally {
      occupancy.closing = false
    }
  }

  mutate<T>(slotId: string, pageId: string, run: (page: Page, diagnostics: Diagnostics) => Promise<T>,
    intent: 'mutate' | 'read-existing-receipt' = 'mutate') {
    if (intent === 'mutate') this.checkProductionWrite?.()
    const slot = this.slot(slotId)
    const page = this.page(slotId, pageId)
    return slot.gate.write(async () => {
      const notice = page.state().site_notice
      if (intent === 'mutate' && notice?.blocking && slot.profile.platform === 'wos' && notice.code === 'session_expired') {
        throw new SlotError('session_expired', 'The WOS session expired. Reconcile pending writes and recover the bound session.')
      }
      if (intent === 'read-existing-receipt') return run(page, slot.diagnostics)
      slot.automationActive = true
      slot.automationPageId = page.id
      this.change()
      try {
        return await run(page, slot.diagnostics)
      } finally {
        slot.automationActive = false
        slot.automationPageId = undefined
        this.change()
      }
    })
  }

  setWosAuthenticationIssue(slotId: string, page: Page, lease: string, code?: WosAuthenticationIssue) {
    const slot = this.slot(slotId)
    if (slot.root !== page) return
    slot.authIssue = code ? { page, revision: page.rootNavigationRevision, lease, code } : undefined
    this.change()
  }

  wosAuthenticationIssue(slotId: string, page: Page, lease: string) {
    const issue = this.slot(slotId).authIssue
    return issue?.page === page && issue.lease === lease && issue.revision === page.rootNavigationRevision ? issue.code : null
  }

  private clearAccountProof(slot: Slot, page?: Page) {
    const proof = slot.accountProof
    if (!proof || (page && proof.page !== page)) return
    clearTimeout(proof.timer)
    slot.accountProof = undefined
    this.change()
  }

  revokeWosIdentity(slotId: string, page: Page) {
    this.clearAccountProof(this.slot(slotId), page)
  }

  recordWosIdentity(slotId: string, proof: AccountProof) {
    const slot = this.slot(slotId)
    if (slot.profile.platform !== 'wos' || slot.root !== proof.page || !proof.page.ready ||
        proof.revision !== proof.page.rootNavigationRevision || slot.gate.controller === 'handover' ||
        (slot.wosAccount && (proof.account !== slot.wosAccount.account || proof.username !== slot.wosAccount.username))) {
      throw new SlotError('account_not_verified', 'The verified WOS root is no longer available.')
    }
    clearTimeout(slot.accountProof?.timer)
    slot.accountProof = proof
    const schedule = () => {
      proof.timer = setTimeout(async () => {
        if (!await this.recheckAccountProof(slot, proof).catch(error => pendingWosConfig(error) && slot.accountProof === proof)) return
        schedule()
      }, 5_000).unref()
    }
    schedule()
    this.change()
  }

  private async recheckAccountProof(slot: Slot, proof: AccountProof) {
    if (slot.accountProof !== proof) return false
    const valid = slot.gate.controller !== 'handover' && slot.root === proof.page && proof.page.ready &&
      proof.revision === proof.page.rootNavigationRevision && await proof.verify().catch(error => {
        if (pendingWosConfig(error)) throw error
        return false
      })
    if (slot.accountProof !== proof) return false
    if (!valid) this.clearAccountProof(slot)
    return valid
  }

  async requireWosAccount(slotId: string, pageId: string, expected: string, write = false) {
    const slot = this.slot(slotId)
    const proof = slot.accountProof
    if (proof && proof.page.id === pageId && slot.profile.platform === 'wos' && await this.recheckAccountProof(slot, proof) && proof.account === expected) {
      if (write) throw new SlotError('wos_write_authorization_required', 'WOS group writes require separate task authorization.')
      return
    }
    if (slot.profile.platform !== 'wos' || !slot.root?.ready || proof || slot.wosAccount || this.currentAssignment(slot) || slot.actualAccount !== expected) {
      throw new SlotError('account_not_verified', 'This WOS slot has no matching verified account.')
    }
  }

  inspectWosSeat(slotId: string, pageId: string, expectedOrigin: string, selector?: string, groupSelector?: string) {
    return this.mutate(slotId, pageId, () => this.wosSeatWhileControlled(slotId, pageId, expectedOrigin, selector, groupSelector))
  }

  leasedWosAccount(slotId: string, pageId: string): WosSeatAccount | undefined {
    const slot = this.slot(slotId)
    if (slot.root?.id !== pageId) throw new SlotError('wos_seat_mismatch', 'The leased WOS root page did not match.')
    return slot.wosAccount
  }

  async wosSeatWhileControlled(slotId: string, pageId: string, expectedOrigin: string, selector?: string, groupSelector?: string) {
    if (expectedOrigin !== new URL(expectedOrigin).origin) {
      throw new SlotError('invalid_origin', 'Use an origin without a path, query, or fragment.')
    }
    const slot = this.slot(slotId)
    const page = this.page(slotId, pageId)
    const url = page.contents.getURL()
    const handingOver = () => slot.gate.controller === 'handover'
    if (handingOver() || slot.profile.platform !== 'wos' || page !== slot.root || !page.ready ||
        (slot.wosAccount && slot.wosAccount.origin !== expectedOrigin) ||
        page.contents.session !== slot.browserSession || new URL(url).origin !== expectedOrigin) {
      throw new SlotError('wos_seat_mismatch', 'The active root page, origin, or browser storage did not match.')
    }
    const viewport = await page.verifiedViewport()
    const hit = selector === undefined ? null : await page.controlHit(selector)
    const groupObserved = groupSelector === undefined ? null : await page.hasVisibleGroup(groupSelector, '孙宇飞')
    if (handingOver() || !page.ready || page.contents.getURL() !== url) {
      throw new SlotError('wos_seat_changed', 'The page or its controller changed during verification.')
    }
    return { instance_id: this.instanceId, pid: process.pid, storage_id: this.storageIds.get(slot.browserSession),
      slot_id: slotId, page_id: pageId, controller: slot.gate.controller, viewport, hit, group_observed: groupObserved,
      ...(slot.wosAccount ? { wos_account: slot.wosAccount.account } : {}) }
  }

  diagnostics(slotId: string) { return this.slot(slotId).diagnostics }

  async stop(slotId: string) {
    this.checkProductionWrite?.()
    const slot = this.slot(slotId)
    return slot.gate.write(async () => {
      for (const [host, current] of [...this.presented.entries()]) {
        if (current.slot === slot) {
          this.presented.delete(host)
          if (!host.isDestroyed()) await current.page.park(host).catch(() => undefined)
        }
      }
      if (!slot.ephemeral) {
        await slot.browserSession.cookies.flushStore()
        slot.browserSession.flushStorageData()
      }
      this.clearAccountProof(slot)
      if (slot.wosAccount) await this.closeLeasedWosSlot(slot)
      else {
        this.active.delete(slotId)
        for (const page of slot.pages.values()) page.close()
        if (slot.ephemeral) await slot.browserSession.clearData()
      }
      this.change()
      return { slot_id: slotId, status: 'stopped' }
    })
  }

  recoverRoot(slotId: string, pageId: string) {
    const slot = this.slot(slotId)
    return this.mutate(slotId, pageId, async (previous) => {
      if (slot.root !== previous || previous.ready) {
        throw new SlotError('recovery_not_needed', 'Recovery requires a disconnected main page.')
      }
      if (slot.profile.platform === 'wos') await slot.browserSession.setProxy({ mode: 'direct' })
      const replacement = this.makePage(slot, null)
      this.clearAccountProof(slot)
      slot.root = replacement
      slot.actualAccount = null
      try {
        await replacement.navigate(slot.profile.url)
        previous.close()
        this.harness.prepare(replacement)
        return { slot_id: slotId, previous_page_id: pageId, page_id: replacement.id, status: 'reconnect_dispatched' }
      } catch (error) {
        slot.root = previous
        replacement.close()
        throw error
      }
    })
  }

  private duringDeskTransition<T>(host: BaseWindow, action: () => Promise<T>) {
    const transition = Promise.resolve().then(action).finally(() => {
      this.deskTransitions.delete(host)
      const deferred = this.pendingResize.get(host)
      if (deferred) {
        this.pendingResize.delete(host)
        void this.resize(deferred, host).catch(() => undefined)
      }
      this.change()
    })
    this.deskTransitions.set(host, transition)
    return transition
  }

  async takeover(slotId: string, pageId: string, area: Area, host = this.desk) {
    this.checkProductionWrite?.()
    if (this.deskTransitions.has(host) || this.presented.has(host)) {
      throw new SlotError('desk_busy', 'Release the current page before taking over another slot.')
    }
    const slot = this.slot(slotId)
    const page = this.page(slotId, pageId)
    if (slot.gate.controller !== 'codex' || !page.canTakeOver) {
      throw new SlotError('control_unavailable', 'The seat or page is unavailable for takeover.')
    }
    slot.gate.controller = 'handover'
    return this.duringDeskTransition(host, async () => {
      try {
        await slot.gate.drain()
        if (slot.profile.platform === 'wos') await this.refreshAssignments()
        if (this.page(slotId, pageId) !== page || !page.canTakeOver || host.isDestroyed()) {
          throw new SlotError('page_unavailable', 'The target page or window ended.')
        }
        await page.prepareForMount(area)
        if (this.page(slotId, pageId) !== page || host.isDestroyed()) {
          throw new SlotError('page_unavailable', 'The target page or window ended.')
        }
        page.mount(host)
        this.presented.set(host, { slot, page })
        slot.gate.controller = 'human'
        if (host.isFocused()) page.contents.focus()
      } catch (error) {
        slot.gate.controller = 'codex'
        throw error
      }
    })
  }

  private humanPresentation(host: BaseWindow, slotId: string, pageId?: string) {
    const current = this.presented.get(host)
    if (!current || current.slot.id !== slotId || current.slot.gate.controller !== 'human' ||
        (pageId !== undefined && current.page.id !== pageId) || this.deskTransitions.has(host)) {
      throw new SlotError('control_unavailable', 'This page is not under human control in this window.')
    }
    return current
  }

  humanPageFor(contents: WebContents) {
    for (const [host, { slot, page }] of this.presented) {
      if (page.contents === contents && !host.isDestroyed() && !this.deskTransitions.has(host) &&
          slot.gate.controller === 'human') return { host, slotId: slot.id, pageId: page.id }
    }
    return null
  }

  isHumanControlledWebContents(contents: WebContents) {
    for (const slot of this.active.values()) {
      if (slot.gate.controller === 'human' && [...slot.pages.values()].some((page) => page.contents === contents)) return true
    }
    return false
  }

  finishPopupDownload(contents: WebContents) {
    const page = this.pendingPersonalPopups.get(contents)
    if (!page || contents.isDestroyed()) return
    const url = contents.getURL()
    if (url && url !== 'about:blank') return
    if ([...this.presented.values()].some(p => p.page === page)) return
    this.pendingPersonalPopups.delete(contents)
    page.close()
  }

  async openHumanTab(host: BaseWindow, slotId: string, pageId: string, url: string, area: Area) {
    const current = this.humanPresentation(host, slotId, pageId)
    const child = this.makePage(current.slot, current.page)
    try {
      if (current.slot.personal) await child.navigatePersonal(url)
      else await child.navigate(url)
    } catch (error) {
      child.close()
      throw error
    }
    if (this.humanPageFor(current.page.contents)?.host === host) await this.selectHumanPage(slotId, child.id, area, host)
  }

  async openHumanBlankTab(host: BaseWindow, slotId: string, pageId: string, area: Area, startExtension?: string) {
    const current = this.humanPresentation(host, slotId, pageId)
    if (!current.slot.personal) throw new SlotError('unsupported_slot', 'New blank tabs are only enabled in personal browser windows.')
    const child = this.makePage(current.slot, current.page)
    try {
      await this.openPersonalStart(child, current.slot.browserSession, startExtension)
    } catch (error) {
      child.close()
      throw error
    }
    if (this.humanPageFor(current.page.contents)?.host === host) await this.selectHumanPage(slotId, child.id, area, host)
  }

  async openHumanExtensionPage(host: BaseWindow, slotId: string, pageId: string, extensionId: string, kind: 'popup' | 'options', area: Area) {
    const current = this.humanPresentation(host, slotId, pageId)
    if (!current.slot.personal) throw new SlotError('unsupported_slot', 'Extension pages are only enabled in personal browser windows.')
    const loaded = current.slot.browserSession.extensions.getAllExtensions().find((ext) => ext.id === extensionId)
    if (!loaded) throw new SlotError('extension_not_found', '未在该浏览器窗口中找到此扩展。')
    const caps = extensionCapabilities(loaded.manifest as Record<string, unknown> | undefined)
    const rel = kind === 'popup' ? caps.popup ?? caps.options : caps.options ?? caps.popup
    if (!rel) throw new SlotError('extension_page_unavailable', '该扩展未提供可打开的界面。')
    const url = `chrome-extension://${loaded.id}/${rel}`
    await this.openHumanExtensionUrl(host, slotId, pageId, url, area)
  }

  async openHumanExtensionUrl(host: BaseWindow, slotId: string, pageId: string, url: string, area: Area) {
    const current = this.humanPresentation(host, slotId, pageId)
    if (!current.slot.personal) throw new SlotError('unsupported_slot', 'Extension pages are only enabled in personal browser windows.')
    const loadedIds = new Set(current.slot.browserSession.extensions.getAllExtensions().map((ext) => ext.id))
    let parsed: URL
    try { parsed = new URL(url) } catch { throw new SlotError('invalid_url', '无效的扩展页面地址。') }
    if (parsed.protocol !== 'chrome-extension:' || !loadedIds.has(parsed.host)) {
      throw new SlotError('extension_not_found', '未在该浏览器窗口中找到此扩展。')
    }
    const child = this.makePage(current.slot, current.page)
    try {
      await child.navigateExtension(parsed.toString())
    } catch (error) {
      child.close()
      throw error
    }
    if (this.humanPageFor(current.page.contents)?.host === host) await this.selectHumanPage(slotId, child.id, area, host)
  }

  async selectHumanPage(slotId: string, pageId: string, area: Area, host = this.desk) {
    const current = this.humanPresentation(host, slotId)
    const page = this.page(slotId, pageId)
    if (page === current.page) return
    return this.duringHumanPageTransition(host, current, () => this.mountHumanPage(host, current, page, area))
  }

  private duringHumanPageTransition<T>(host: BaseWindow, current: { slot: Slot; page: Page }, action: () => Promise<T>) {
    const { slot } = current
    slot.gate.controller = 'handover'
    return this.duringDeskTransition(host, async () => {
      try {
        await slot.gate.drain()
        if (host.isDestroyed() || this.presented.get(host) !== current) {
          throw new SlotError('page_unavailable', 'The current page or window ended.')
        }
        return await action()
      } finally {
        slot.gate.controller = this.presented.get(host)?.slot === slot ? 'human' : 'codex'
      }
    })
  }

  private async mountHumanPage(host: BaseWindow, current: { slot: Slot; page: Page }, page: Page, area: Area) {
    await page.prepareForMount(area)
    if (this.presented.get(host) !== current || page.contents.isDestroyed() || host.isDestroyed()) {
      throw new SlotError('page_unavailable', 'The target or current page ended.')
    }
    await current.page.park(host)
    if (page.contents.isDestroyed() || this.presented.get(host) !== current || host.isDestroyed()) {
      if (this.presented.get(host) === current && !current.page.contents.isDestroyed() && !host.isDestroyed()) {
        current.page.mount(host)
        await current.page.layout(area)
      }
      throw new SlotError('page_unavailable', 'The target or current page ended.')
    }
    page.mount(host)
    this.presented.set(host, { slot: current.slot, page })
    if (host.isFocused() && page.contents.getURL() !== 'about:blank') page.contents.focus()
  }

  async closeDesktopTab(host: BaseWindow, slotId: string, page: Page, area: Area) {
    const slot = this.slot(slotId)
    const current = this.presented.get(host)
    const close = async () => {
      if (host.isDestroyed() || slot.pages.get(page.id) !== page) {
        throw new SlotError('page_unavailable', '该标签页或窗口已关闭。')
      }
      const tabs = [...slot.pages.values()]
      const index = tabs.indexOf(page)
      const neighbor = tabs[index + 1] ?? tabs[index - 1]
      if (current?.page === page && neighbor) await this.mountHumanPage(host, current, neighbor, area)
      if (!neighbor && !slot.ephemeral) {
        await slot.browserSession.cookies.flushStore()
        slot.browserSession.flushStorageData()
      }
      page.close()
      if (slot.pages.size === 0 && slot.ephemeral && !slot.wosAccount) await slot.browserSession.clearData()
      return neighbor?.id ?? null
    }
    if (current) {
      this.humanPresentation(host, slotId)
      return this.duringHumanPageTransition(host, current, close)
    }
    if (this.deskTransitions.has(host)) throw new SlotError('desk_busy', '浏览窗口正在切换页面，请稍后再试。')
    return slot.gate.write(close)
  }

  async navigateHumanPage(host: BaseWindow, slotId: string, pageId: string, url: string) {
    const { slot, page } = this.humanPresentation(host, slotId, pageId)
    if (slot.personal) await page.navigatePersonal(url)
    else await page.navigate(url)
  }

  actOnHumanPage(host: BaseWindow, slotId: string, pageId: string, action: BrowserAction) {
    const { contents } = this.humanPresentation(host, slotId, pageId).page
    if (action === 'reload') contents.reload()
    if (action === 'back' && contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack()
    if (action === 'forward' && contents.navigationHistory.canGoForward()) contents.navigationHistory.goForward()
  }

  async resize(area: Area, host = this.desk) {
    if (this.deskTransitions.has(host)) {
      this.pendingResize.set(host, area)
      return
    }
    const page = this.presented.get(host)?.page
    if (!page) return
    const prev = page.viewportState().scale
    await page.layout(area)
    if (Math.abs(page.viewportState().scale - prev) > 0.005) this.change()
  }

  async setViewport(host: BaseWindow, mode: 'fixed' | 'adaptive', scale?: number | 'fit' | 'fill', size?: { width: number; height: number }) {
    const page = this.presented.get(host)?.page
    if (!page || this.deskTransitions.has(host)) return
    await page.setViewport(mode, scale, size)
    this.change()
  }

  async release(host = this.desk) {
    const pending = this.deskTransitions.get(host)
    if (pending) await pending.catch(() => undefined)
    const current = this.presented.get(host)
    if (!current || this.deskTransitions.has(host)) return
    const { page, slot } = current
    slot.gate.controller = 'handover'
    this.presented.delete(host)
    await this.duringDeskTransition(host, async () => {
      try {
        await slot.gate.drain()
        await page.park(host)
      } finally {
        slot.gate.controller = 'codex'
      }
    })
    const root = slot.root
    if (root?.ready && this.currentAssignment(slot)) {
      await slot.gate.write(() => this.verifyAssignedWosIdentity(slot.id, root)).catch(() => {})
    }
  }

  async shutdown() {
    this.assignmentSource = undefined
    clearTimeout(this.assignmentTimer)
    await Promise.allSettled([...this.active.values()].map(async (slot) => {
      slot.gate.controller = 'handover'
      this.clearAccountProof(slot)
      await slot.gate.drain()
      if (!slot.ephemeral) {
        await slot.browserSession.cookies.flushStore()
        slot.browserSession.flushStorageData()
      }
      if (slot.wosAccount) await this.closeLeasedWosSlot(slot)
      else for (const page of slot.pages.values()) page.close()
    }))
  }
}
