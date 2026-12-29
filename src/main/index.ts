import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { appendFile, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { userInfo } from 'node:os'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, screen, shell, Tray } from 'electron'
import { z } from 'zod'
import { pageTarget, slotTarget, startSchema, webUrl, type Area } from '../shared/contracts'
import { browserChromeSize, browserPageBounds, browserToolbarHeight, type BrowserExtension, type DesktopContext, type DesktopPreferences, type DesktopPreferencesPatch, type DownloadInfo, type ExtensionSettingsPatch, type InstalledExtensionInfo, type PromptDialogContext, type RecordingCommandResult, type RecordingTarget } from '../shared/desktop'
import { Profiles } from '../slots/profiles'
import { Slots } from '../slots/service'
import { listenMcp, type SettingsOperations } from '../mcp/server'
import { isDesktopSettingChannel, type DesktopSettingChannel } from '../mcp/desktop-settings'
import { directShareAction } from '../shared/direct-share-settings'
import { ProductionLink } from './production-link'
import { safeStorage } from 'electron'
import { Connectors } from './connectors'
import { connectorVault } from './connector-vault'
import { ProductionTasks } from '../mcp/production-tasks'
import { Harness } from '../browser/harness'
import { trustedWosLoginPath, wosAssignmentSource } from '../sites/wos-login'
import { wosConfigReader } from '../sites/wos-config-access'
import { setInvariantCacheDir } from '../sites/wos-page-assembly-assets'
import { DownloadManager, type DownloadRecord } from './downloads'
import { attachExtensionPopupBridge, fitExtensionPopupBounds } from './extension-popup'
import { discoverChromeExtensions, ExtensionStore, type InstalledExtension } from './extensions'
import { listWorkflowPlugins, workflowDirectory, workflowInventory } from './workflow-plugins'
import { PackRegistry, packArchiveFilename, toolDisableRuleSchema } from '../packs/registry'
import { PACK_SHARE_TRANSPORTS } from '../packs/types'
import { ProductImports } from './product-imports'
import { noteToolName, noteText } from '../packs/tool-notes'
import { LanPackShare } from '../packs/lan-share'
import { ReleaseUpdate, UpdateCancelledError } from './release-update'
import { execFile, spawn } from 'node:child_process'
import { showPageMenu } from './page-menu'
import { overviewSettingsLayout, overviewWindowOptions } from './overview-window'
import { RecordingManager } from './recordings'
import { mediaNameParts, saveScreenshot } from './media-files'
import { listProjectTasks } from './project-tasks'
import { planSeatWindow } from './seat-window-bounds'

import { defaultMcpPorts, macStartupPolicy } from './startup-policy'

const macPolicy = process.platform === 'darwin'
  ? macStartupPolicy(userInfo().homedir, process.env, app.commandLine.hasSwitch('user-data-dir'), app.isPackaged)
  : undefined
const isolated = !macPolicy && process.env.NAGI_DATA_DIR ? resolve(process.env.NAGI_DATA_DIR) : undefined
const windowsDev = process.platform === 'win32' && !app.isPackaged
app.setName(windowsDev ? 'Nagi Dev' : 'Nagi')
function displayMode(argv: string[]) {
  if (argv.includes('--background')) return 'background'
  if (argv.includes('--show-inactive')) return 'inactive'
  return 'active'
}
let windowMode = displayMode(process.argv)
// 原理：覆盖 Chromium 的目录参数再取锁，开发入口和复制包也只能向同一个桌面转发。
if (macPolicy) app.commandLine.removeSwitch('user-data-dir')
if (process.platform === 'win32') {
  const existing = app.commandLine.getSwitchValue('enable-features')
  const features = new Set(existing ? existing.split(',').filter(Boolean) : [])
  features.add('OverlayScrollbar')
  features.add('FluentOverlayScrollbar')
  app.commandLine.appendSwitch('enable-features', [...features].join(','))
}
const directory = macPolicy?.directory ?? isolated ?? join(app.getPath('appData'), app.getName())
app.setPath('userData', directory)
app.setPath('sessionData', directory)
const lock = app.requestSingleInstanceLock({ windowMode })
let desk: BrowserWindow | undefined
let tray: Tray | undefined
let pendingInstaller: string | undefined
let pendingMacUpdate: { zipPath: string; stagingDir: string; stagedApp: string; targetApp: string } | undefined
let slots: Slots | undefined
let recordings: RecordingManager | undefined
let stopWindowRecorders: ((host?: BrowserWindow) => Promise<void>) | undefined
let listener: Awaited<ReturnType<typeof listenMcp>> | undefined
let quitting = false
let harness: Harness | undefined
let readyFile: string | undefined

function logError(error: unknown) {
  const message = error instanceof Error ? error.stack ?? error.message : String(error)
  console.error(message)
  return mkdir(directory, { recursive: true, mode: 0o700 }).then(() =>
    appendFile(join(directory, 'nagi-errors.log'), new Date().toISOString() + ' ' + message + '\n', { mode: 0o600 })
  ).catch(() => undefined)
}

process.on('uncaughtException', (error) => {
  void logError(error).finally(() => app.exit(1))
})
process.on('unhandledRejection', (error) => { void logError(error) })


const areaSchema = z.object({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  width: z.number().int().positive(),
  height: z.number().int().positive()
})
const preferencesSchema = z.object({
  temporary_start_url: z.union([z.literal(''), webUrl]),
  personal_start_extension: z.uuid().optional(),
  theme: z.enum(['system', 'light', 'dark']).default('system'),
  language: z.enum(['zh', 'en', 'ja']).optional(),
  layout_mode: z.enum(['multi', 'split']).optional()
})
const preferencesPatchSchema = z.strictObject({
  temporary_start_url: preferencesSchema.shape.temporary_start_url.optional(),
  theme: z.enum(['system', 'light', 'dark']).optional(),
  language: z.enum(['zh', 'en', 'ja']).optional(),
  layout_mode: z.enum(['multi', 'split']).optional(),
  personal_start_extension: z.uuid().nullish()
})

const tokenFile = join(directory, 'mcp.token')
async function getToken() {
  try {
    const existing = (await readFile(tokenFile, 'utf8')).trim()
    if (!/^[a-f0-9]{64}$/.test(existing)) throw new Error('Invalid Nagi MCP token.')
    return existing
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    const secret = randomBytes(32).toString('hex')
    await writeFile(tokenFile, secret, { mode: 0o600, flag: 'wx' })
    return secret
  }
}

async function run() {
  if (process.platform === 'win32') Menu.setApplicationMenu(null)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  setInvariantCacheDir(join(directory, 'invariant-cache'))
  const preferencesFile = join(directory, 'preferences.json')
  let preferences: DesktopPreferences = {
    temporary_start_url: '',
    theme: 'system'
  }
  try {
    const parsed = preferencesSchema.safeParse(JSON.parse(await readFile(preferencesFile, 'utf8')))
    if (parsed.success) preferences = parsed.data
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') logError(error)
  }
  nativeTheme.themeSource = preferences.theme
  readyFile = join(directory, 'nagi-ready.json')
  await unlink(readyFile).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  const profiles = new Profiles(join(directory, 'profiles.json'))
  await profiles.load()
  const extensionStore = new ExtensionStore(directory)
  await extensionStore.load()
  const personalStartExtension = () => extensionStore.enabled()
    .find(item => item.id === preferences.personal_start_extension && item.new_tab)?.dir
  const toInstalledInfo = (item: InstalledExtension): InstalledExtensionInfo => ({
    id: item.id, name: item.name, version: item.version, enabled: item.enabled, pinned: item.pinned,
    ...(item.icon_data_url ? { icon_data_url: item.icon_data_url } : {}),
    ...(item.popup ? { has_popup: true } : {}),
    ...(item.options ? { has_options: true } : {}),
    ...(item.new_tab ? { has_new_tab: true } : {})
  })
  const enrichExtension = (ext: BrowserExtension): BrowserExtension => {
    const stored = ext.path ? extensionStore.findByDir(ext.path) : undefined
    if (!stored) return ext
    return {
      ...ext,
      name: stored.name,
      store_id: stored.id,
      pinned: stored.pinned,
      ...(stored.icon_data_url ? { icon_data_url: stored.icon_data_url } : {})
    }
  }
  function splitWorkspaceBounds(reference?: Electron.Rectangle) {
    const workArea = reference
      ? screen.getDisplayMatching(reference).workArea
      : screen.getPrimaryDisplay().workArea
    const width = Math.max(960, Math.min(1380, workArea.width - 48))
    const height = Math.max(660, Math.min(880, workArea.height - 48))
    const x = Math.round(workArea.x + Math.max(0, (workArea.width - width) / 2))
    const y = Math.round(workArea.y + Math.max(0, (workArea.height - height) / 2))
    return { x, y, width, height }
  }
  let lastSplitWidth: number | undefined
  let lastMultiWidth: number | undefined
  let lastNormalBounds: Electron.Rectangle | undefined
  let autoSplitFromMaximize = false
  let animatingLayout = false
  let activeWindowLayout: 'multi' | 'split' = preferences.layout_mode ?? 'split'
  let layoutAnimGeneration = 0

  function animateWindowBounds(host: BrowserWindow, from: Electron.Rectangle, to: Electron.Rectangle, durationMs = 200): Promise<void> {
    const gen = ++layoutAnimGeneration
    if (from.x === to.x && from.y === to.y && from.width === to.width && from.height === to.height) {
      return Promise.resolve()
    }
    animatingLayout = true
    return new Promise((resolve) => {
      const start = Date.now()
      const timer = setInterval(() => {
        if (gen !== layoutAnimGeneration || host.isDestroyed()) {
          clearInterval(timer)
          if (gen === layoutAnimGeneration) animatingLayout = false
          resolve()
          return
        }
        const elapsed = Date.now() - start
        const t = Math.min(1, elapsed / durationMs)
        const ease = 1 - Math.pow(1 - t, 3)
        const next: Electron.Rectangle = t >= 1 ? to : {
          x: Math.round(from.x + (to.x - from.x) * ease),
          y: Math.round(from.y + (to.y - from.y) * ease),
          width: Math.round(from.width + (to.width - from.width) * ease),
          height: Math.round(from.height + (to.height - from.height) * ease)
        }
        host.setBounds(next)
        if (t >= 1) {
          clearInterval(timer)
          animatingLayout = false
          resolve()
        }
      }, 12)
    })
  }

  async function applyWindowLayout(
    nextLayout: 'multi' | 'split',
    options: { sidebarWidth?: number; animate?: boolean; maximize?: boolean } = {}
  ) {
    if (window.isDestroyed()) return
    autoSplitFromMaximize = false
    if (activeWindowLayout === nextLayout) {
      if (options.maximize && !window.isMaximized()) window.maximize()
      return
    }
    activeWindowLayout = nextLayout
    layoutAnimGeneration++
    if (nextLayout === 'split') {
      for (const seat of [...seatWindows.values()]) {
        if (!seat.host.isDestroyed()) {
          await service.release(seat.host).catch(() => undefined)
          seat.host.destroy()
        }
      }
      if (window.isMaximized()) window.unmaximize()
      const current = window.getBounds()
      const workArea = screen.getDisplayMatching(current).workArea
      lastMultiWidth = Math.max(320, Math.min(540, Math.round(options.sidebarWidth ?? current.width)))
      const desiredWidth = Math.max(current.width + 520, lastSplitWidth ?? Math.min(1340, workArea.width - 48))
      const targetWidth = Math.max(820, Math.min(desiredWidth, workArea.width))
      const targetHeight = Math.min(current.height, workArea.height)
      const targetY = Math.max(workArea.y, Math.min(current.y, workArea.y + workArea.height - targetHeight))
      const targetX = Math.max(workArea.x, Math.min(current.x, workArea.x + workArea.width - targetWidth))
      const target: Electron.Rectangle = { x: targetX, y: targetY, width: targetWidth, height: targetHeight }
      if (options.maximize) {
        window.setMinimumSize(820, 540)
        window.setBounds(target)
        window.maximize()
      } else if (options.animate) {
        await animateWindowBounds(window, current, target)
        if (!window.isDestroyed() && activeWindowLayout === 'split') window.setMinimumSize(820, 540)
      } else {
        window.setMinimumSize(820, 540)
        window.setBounds(target, process.platform === 'darwin')
      }
    } else {
      if (service.snapshot(true, window).takeover) {
        await service.release(window).catch(() => undefined)
      }
      if (window.isFullScreen()) {
        await new Promise<void>((resolveLeave) => {
          const done = () => { clearTimeout(timer); resolveLeave() }
          const timer = setTimeout(done, 1200)
          window.once('leave-full-screen', done)
          window.setFullScreen(false)
        })
      }
      if (window.isMaximized()) window.unmaximize()
      const current = window.getBounds()
      if (current.width >= 820) lastSplitWidth = current.width
      const base = overviewWindowOptions()
      window.setMinimumSize(base.minWidth ?? 320, base.minHeight ?? 520)
      const targetWidth = Math.max(
        base.minWidth ?? 320,
        Math.min(540, Math.round(options.sidebarWidth ?? lastMultiWidth ?? base.width ?? 440))
      )
      const target: Electron.Rectangle = { x: current.x, y: current.y, width: targetWidth, height: current.height }
      if (options.animate) {
        await animateWindowBounds(window, current, target)
      } else {
        window.setBounds(target, process.platform === 'darwin')
      }
    }
  }

  function createWindow(seat = false) {
    const overviewInit = (preferences.layout_mode ?? 'split') === 'split'
      ? { ...splitWorkspaceBounds(), minWidth: 820, minHeight: 540 }
      : overviewWindowOptions()
    const host = new BrowserWindow({
      ...(seat ? { width: 1280, height: 860, minWidth: 740, minHeight: 520 } : overviewInit),
      show: false, title: 'NAGI', backgroundColor: process.platform === 'darwin' ? '#00000000' : (nativeTheme.shouldUseDarkColors ? '#0c0d0f' : '#eef0f4'),
      ...(process.platform === 'win32' ? { frame: false } : {}),
      ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, vibrancy: 'under-window' as const,
        visualEffectState: 'active' as const, trafficLightPosition: { x: 16, y: seat ? 15 : 18 } } : {}),
      webPreferences: {
        sandbox: true, contextIsolation: true, nodeIntegration: false, preload: join(__dirname, '../preload/index.js')
      }
    })
    host.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    host.webContents.on('will-navigate', (event) => event.preventDefault())
    let retryAfter = 0
    host.webContents.on('render-process-gone', (_event, { reason, exitCode }) => {
      if (quitting || host.isDestroyed() || reason === 'clean-exit') return
      const now = Date.now()
      if (now < retryAfter) {
        void logError(new Error(`Desktop renderer exited again (${reason}, ${exitCode}).`))
        return
      }
      retryAfter = now + 15_000
      setImmediate(() => {
        if (!quitting && !host.isDestroyed() && host.webContents.isCrashed()) {
          void loadWindow(host).catch(logError)
        }
      })
    })
    return host
  }
  const window = desk = createWindow()
  const mainCopy = {
    zh: {
      trayOpen: (name: string) => `打开 ${name}`,
      trayQuit: '退出',
      closeAiTabTitle: '关闭 AI 标签页',
      closeAiTabMessage: '关闭这个 AI 标签页？',
      closeAiTabDetail: (title: string) => `「${title}」中的未保存内容可能丢失，自动化任务也可能中断。`,
      currentTab: '当前标签页',
      cancel: '取消',
      closeTabBtn: '关闭标签页',
      webAlert: '网页提示',
      webConfirm: '网页确认',
      webPrompt: '网页输入',
      ok: '确定',
      blankPage: '空白页',
      previewTab: '预览',
      mainPageTab: '主页面',
      aiAutoTag: '  [AI 自动化中]',
      extOpenPopup: '打开扩展面板',
      extOptions: '扩展设置与授权',
      extUnpin: '从工具栏取消固定',
      extPin: '固定到工具栏',
      extPinnedSuffix: ' · 已固定',
      extEnabledSuffix: ' · 已启用',
      extInstallFailed: '扩展安装失败',
      gotIt: '知道了',
      copyUrl: '复制网址',
      aiHelp: (url: string) => `请用本机「${tokenFile}」中的令牌做 Bearer 认证（不要输出令牌），通过 MCP Streamable HTTP 连接 ${url}，用 tools/list 读取全部工具和参数，再调用 list_capability_packs 和 list_workflow_tools，按类别列出当前 Nagi 可用的全部功能。`,
      editUrl: '修改网址…'
    },
    en: {
      trayOpen: (name: string) => `Open ${name}`,
      trayQuit: 'Quit',
      closeAiTabTitle: 'Close AI Tab',
      closeAiTabMessage: 'Close this AI tab?',
      closeAiTabDetail: (title: string) => `Unsaved changes in "${title}" may be lost and automation tasks may be interrupted.`,
      currentTab: 'Current tab',
      cancel: 'Cancel',
      closeTabBtn: 'Close Tab',
      webAlert: 'Page Notice',
      webConfirm: 'Page Confirmation',
      webPrompt: 'Page Prompt',
      ok: 'OK',
      blankPage: 'Blank Page',
      previewTab: 'Preview',
      mainPageTab: 'Main Page',
      aiAutoTag: '  [AI Active]',
      extOpenPopup: 'Open Extension Popup',
      extOptions: 'Extension Options',
      extUnpin: 'Unpin from Toolbar',
      extPin: 'Pin to Toolbar',
      extPinnedSuffix: ' · Pinned',
      extEnabledSuffix: ' · Enabled',
      extInstallFailed: 'Extension Install Failed',
      gotIt: 'Got It',
      copyUrl: 'Copy URL',
      aiHelp: (url: string) => `Connect to ${url} via MCP Streamable HTTP using the local Bearer token from “${tokenFile}” without revealing it, retrieve all tools and parameters via tools/list, then call list_capability_packs and list_workflow_tools and group all available Nagi features by category.`,
      editUrl: 'Edit URL…'
    },
    ja: {
      trayOpen: (name: string) => `${name} を開く`,
      trayQuit: '終了',
      closeAiTabTitle: 'AI タブを閉じる',
      closeAiTabMessage: 'この AI タブを閉じますか？',
      closeAiTabDetail: (title: string) => `「${title}」の未保存の内容が失われ、自動タスクが中断される場合があります。`,
      currentTab: '現在のタブ',
      cancel: 'キャンセル',
      closeTabBtn: 'タブを閉じる',
      webAlert: 'ページ通知',
      webConfirm: 'ページ確認',
      webPrompt: 'ページ入力',
      ok: 'OK',
      blankPage: '空白ページ',
      previewTab: 'プレビュー',
      mainPageTab: 'メインページ',
      aiAutoTag: '  [AI 動作中]',
      extOpenPopup: '拡張機能パネルを開く',
      extOptions: '拡張機能の設定',
      extUnpin: 'ツールバーから固定解除',
      extPin: 'ツールバーに固定',
      extPinnedSuffix: ' · 固定済み',
      extEnabledSuffix: ' · 有効',
      extInstallFailed: '拡張機能のインストール失敗',
      gotIt: '了解',
      copyUrl: 'URL をコピー',
      aiHelp: (url: string) => `この端末の「${tokenFile}」のトークンを表示せずに Bearer 認証に使い、MCP Streamable HTTP で ${url} に接続し、tools/list で全ツールと引数を取得してから list_capability_packs と list_workflow_tools を呼び出し、現在の Nagi で使える全機能をカテゴリ別にまとめてください。`,
      editUrl: 'URL を編集…'
    }
  } as const
  const mt = () => mainCopy[preferences.language ?? 'zh']
  let refreshTrayMenu = () => {}
  if (process.platform === 'win32') {
    const icon = nativeImage.createFromPath(app.isPackaged
      ? join(process.resourcesPath, 'nagi-icon.png') : join(app.getAppPath(), 'build/icon.png'))
    tray = new Tray(icon.resize({ width: 32, height: 32 }))
    const showOverview = () => {
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
    }
    tray.setToolTip(app.getName())
    tray.on('click', showOverview)
    refreshTrayMenu = () => {
      const copy = mt()
      tray?.setContextMenu(Menu.buildFromTemplate([
        { label: copy.trayOpen(app.getName()), click: showOverview },
        { type: 'separator' },
        { label: copy.trayQuit, click: () => app.quit() }
      ]))
    }
    refreshTrayMenu()
    window.on('minimize', () => window.hide())
  }
  const setOverviewSettingsOpen = overviewSettingsLayout(window)
  type SeatContext = { slotId: string; pageId: string } | null
  type PopoverContext =
    | { popover: 'extensions'; slotId: string; pageId: string }
    | { popover: 'downloads' }
    | { popover: 'viewport'; slotId: string; pageId: string }
    | PromptDialogContext
  type PopoverEntry = { window: BrowserWindow; parent: BrowserWindow; context: PopoverContext }
  const desktopWindows = new Map<BrowserWindow, SeatContext>([[window, null]])
  const seatWindows = new Map<string, { host: BrowserWindow; loaded: Promise<void>; attachToOverview: boolean }>()
  const extensionPopups = new Map<BrowserWindow, { window: BrowserWindow; extensionId: string }>()
  const toolbarPopovers = new Map<BrowserWindow, PopoverEntry>()
  const popoverByWindow = new Map<BrowserWindow, PopoverEntry>()
  const promptDialogs = new Map<BrowserWindow, { parent: BrowserWindow; finish: (result: { confirmed: boolean; value?: string }) => void }>()
  const activePromptByParent = new Map<BrowserWindow, BrowserWindow>()
  const promptQueues = new WeakMap<BrowserWindow, Promise<unknown>>()
  const PROMPT_WIDTH = 408
  const centerPromptBounds = (host: BrowserWindow, width: number, height: number) => {
    const hostBounds = host.getBounds()
    const workArea = screen.getDisplayMatching(hostBounds).workArea
    const x = Math.max(workArea.x + 12, Math.min(Math.round(hostBounds.x + (hostBounds.width - width) / 2), workArea.x + workArea.width - width - 12))
    const y = Math.max(workArea.y + 12, Math.min(Math.round(hostBounds.y + (hostBounds.height - height) / 2), workArea.y + workArea.height - height - 12))
    return { x, y, width, height }
  }
  const closeToolbarPopover = (host: BrowserWindow) => {
    const active = toolbarPopovers.get(host)
    if (!active) return
    toolbarPopovers.delete(host)
    popoverByWindow.delete(active.window)
    if (!active.window.isDestroyed()) active.window.destroy()
  }
  const closeExtensionPopup = (host: BrowserWindow) => {
    closeToolbarPopover(host)
    const active = extensionPopups.get(host)
    if (!active) return
    extensionPopups.delete(host)
    if (!active.window.isDestroyed()) active.window.destroy()
  }
  const broadcastExtensions = () => {
    for (const host of [...desktopWindows.keys(), ...popoverByWindow.keys()]) {
      if (!host.isDestroyed() && !host.webContents.isDestroyed()) host.webContents.send('desk:extensions-changed')
    }
  }
  const resolvedTheme = (): 'light' | 'dark' => nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  const broadcastTheme = () => {
    const theme = resolvedTheme()
    for (const host of [...desktopWindows.keys(), ...popoverByWindow.keys()]) {
      if (!host.isDestroyed() && !host.webContents.isDestroyed()) host.webContents.send('desk:theme', theme)
    }
  }
  nativeTheme.on('updated', broadcastTheme)
  const refresh = () => {
    const liveIds = new Set(service.snapshot(true).slots.map((item) => item.slot_id))
    for (const [slotId, seat] of [...seatWindows.entries()]) {
      if (!liveIds.has(slotId)) {
        seatWindows.delete(slotId)
        if (!seat.host.isDestroyed()) seat.host.close()
      }
    }
    for (const host of desktopWindows.keys()) {
      if (!host.isDestroyed() && !host.webContents.isDestroyed()) host.webContents.send('desk:change', service.snapshot(true, host))
    }
    for (const entry of popoverByWindow.values()) {
      if (entry.context.popover === 'viewport' && !entry.window.isDestroyed() && !entry.window.webContents.isDestroyed()) {
        entry.window.webContents.send('desk:change', service.snapshot(true, entry.parent))
      }
    }
  }
  const bridge = harness = new Harness()
  await bridge.listen()
  const service = slots = new Slots(
    profiles, window, refresh, bridge,
    isolated ? process.env.NAGI_FIXTURE_ORIGIN : undefined,
    join(__dirname, '../preload/web-dialog.js')
  )
  const recordingDirectory = (() => {
    try {
      return join(isolated && process.env.NAGI_DOWNLOADS_DIR ? resolve(process.env.NAGI_DOWNLOADS_DIR) : app.getPath('downloads'), 'Nagi Recordings')
    } catch {
      return join(directory, 'recordings')
    }
  })()
  const screenshotDirectory = (() => {
    try {
      return join(isolated && process.env.NAGI_DOWNLOADS_DIR ? resolve(process.env.NAGI_DOWNLOADS_DIR) : app.getPath('downloads'), 'Nagi Screenshots')
    } catch {
      return join(directory, 'screenshots')
    }
  })()
  const recordingManager = recordings = new RecordingManager(recordingDirectory, shell)
  let preferenceWrite = Promise.resolve()
  function savePreferences(patch: DesktopPreferencesPatch) {
    const save = preferenceWrite.then(async () => {
      const prevLayout = preferences.layout_mode ?? 'split'
      const next = preferencesSchema.parse({
        temporary_start_url: patch.temporary_start_url ?? preferences.temporary_start_url,
        theme: patch.theme ?? preferences.theme,
        language: patch.language ?? preferences.language,
        layout_mode: patch.layout_mode ?? preferences.layout_mode,
        personal_start_extension: patch.personal_start_extension === null
          ? undefined : patch.personal_start_extension ?? preferences.personal_start_extension
      })
      if (patch.personal_start_extension && !extensionStore.enabled().some(
        item => item.id === patch.personal_start_extension && item.new_tab)) {
        throw new Error('请选择已启用且提供新标签页的浏览器扩展。')
      }
      const temp = preferencesFile + '.' + randomBytes(6).toString('hex')
      try {
        await writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600 })
        await rename(temp, preferencesFile)
      } finally {
        await unlink(temp).catch(() => undefined)
      }
      preferences = next
      const nextLayout = next.layout_mode ?? 'split'
      if (patch.layout_mode !== undefined && (prevLayout !== nextLayout || activeWindowLayout !== nextLayout)) {
        await applyWindowLayout(nextLayout)
      }
      nativeTheme.themeSource = next.theme
      broadcastTheme()
      refreshTrayMenu()
      for (const target of [...desktopWindows.keys(), ...popoverByWindow.keys()]) {
        if (!target.isDestroyed() && !target.webContents.isDestroyed()) target.webContents.send('desk:preferences-changed', next)
      }
      return { ...next }
    })
    preferenceWrite = save.then(() => undefined, () => undefined)
    return save
  }

  let extensionChanges = Promise.resolve()
  function changeExtensions<T>(change: () => Promise<T>, reload: boolean) {
    const result = extensionChanges.then(async () => {
      const value = await change()
      const failed = reload
        ? await service.syncPersonalExtensions(extensionStore.enabled().map(item => item.dir))
        : new Set<string>()
      broadcastExtensions()
      return { value, failed }
    })
    extensionChanges = result.then(() => undefined, () => undefined)
    return result
  }
  async function installExtension(path: string) {
    const { value, failed } = await changeExtensions(() => extensionStore.installFromPath(path), true)
    if (failed.has(value.dir)) throw new Error('扩展已存入设置，但有个人浏览窗口无法载入。')
    return value
  }
  async function pickExtension(owner: BrowserWindow) {
    const picked = await dialog.showOpenDialog(owner, {
      title: '安装 Chrome 扩展',
      message: '选择已下载的 .crx / .zip 扩展包，或已解压的扩展文件夹',
      properties: ['openFile', 'openDirectory'],
      filters: [{ name: 'Chrome 扩展', extensions: ['crx', 'zip'] }]
    })
    return picked.canceled || !picked.filePaths[0] ? null : toInstalledInfo(await installExtension(picked.filePaths[0]))
  }
  async function importExtension(matches: (candidate: Awaited<ReturnType<typeof discoverChromeExtensions>>[number]) => boolean) {
    const match = (await discoverChromeExtensions()).find(matches)
    if (!match) throw new Error('未找到该 Chrome 扩展目录。')
    return toInstalledInfo(await installExtension(match.path))
  }
  async function updateExtension(id: string, patch: ExtensionSettingsPatch) {
    if (patch.enabled === undefined && patch.pinned === undefined) throw new Error('请指定扩展的启用或固定状态。')
    const { value, failed } = await changeExtensions(() => extensionStore.update(id, patch), patch.enabled !== undefined)
    const installed = value.find(item => item.id === id)
    if (installed && failed.has(installed.dir)) throw new Error('扩展已启用，但有个人浏览窗口无法载入。')
    return value.map(toInstalledInfo)
  }
  async function removeExtension(id: string) {
    const { value } = await changeExtensions(() => extensionStore.remove(id), true)
    return value.map(toInstalledInfo)
  }
  const toolExtension = ({ icon_data_url: _icon, ...item }: InstalledExtensionInfo) => item
  const settingsSnapshot = () => ({
    app_version: app.getVersion(),
    theme: preferences.theme,
    language: preferences.language ?? 'zh',
    layout_mode: preferences.layout_mode ?? 'split',
    resolved_theme: resolvedTheme(),
    startup_url: preferences.temporary_start_url || null,
    startup_extension_id: preferences.personal_start_extension ?? null,
    startup_extension_active: Boolean(personalStartExtension()),
    browser_extensions: extensionStore.list().map(toInstalledInfo).map(toolExtension),
    mcp: { url: listener?.url }
  })
  const token = await getToken()
  const port = process.env.NAGI_MCP_PORT === undefined
    ? defaultMcpPorts(app.isPackaged)
    : z.coerce.number().int().min(0).max(65535).parse(process.env.NAGI_MCP_PORT)
  wosConfigReader.watch(state => service.setWosConfigAccess(state))
  const wosLogin = await trustedWosLoginPath(directory, macPolicy ? undefined : process.env.NAGI_WOS_LOGIN_CONFIG)
  const pendingRecordingCommands = new Map<string, {
    resolve: (value: unknown) => void
    reject: (reason?: unknown) => void
    timer: NodeJS.Timeout
  }>()
  const recordingReadyWindows = new WeakSet<BrowserWindow>()
  const recordingReadyWaiters = new Map<BrowserWindow, Set<() => void>>()
  ipcMain.on('desk:recording-ready', (event) => {
    const host = BrowserWindow.fromWebContents(event.sender)
    if (!host || !desktopWindows.has(host) || event.sender !== host.webContents || event.senderFrame !== host.webContents.mainFrame) return
    recordingReadyWindows.add(host)
    const waiters = recordingReadyWaiters.get(host)
    if (waiters) {
      recordingReadyWaiters.delete(host)
      for (const notify of waiters) notify()
    }
  })
  const waitForRecordingReady = (host: BrowserWindow, timeoutMs = 5_000) => {
    if (host.isDestroyed() || host.webContents.isDestroyed()) {
      return Promise.reject(new Error('录制目标窗口不可用。'))
    }
    if (recordingReadyWindows.has(host)) return Promise.resolve()
    return new Promise<void>((resolveReady, rejectReady) => {
      const waiters = recordingReadyWaiters.get(host) ?? new Set<() => void>()
      recordingReadyWaiters.set(host, waiters)
      const onReady = () => {
        clearTimeout(timer)
        waiters.delete(onReady)
        if (waiters.size === 0) recordingReadyWaiters.delete(host)
        resolveReady()
      }
      const timer = setTimeout(() => {
        waiters.delete(onReady)
        if (waiters.size === 0) recordingReadyWaiters.delete(host)
        rejectReady(new Error('等待窗口录制模块就绪超时。'))
      }, timeoutMs)
      waiters.add(onReady)
    })
  }
  let openSeatWindow!: (
    slotId: string,
    pageId: string,
    takeOver: boolean,
    caller: BrowserWindow,
    showMode?: 'auto' | 'inactive'
  ) => Promise<void>
  const dispatchRecordingCommand = (
    host: BrowserWindow,
    command: { action: 'start'; target: RecordingTarget } | { action: 'stop'; recording_id?: string }
  ) => {
    if (host.isDestroyed() || host.webContents.isDestroyed()) {
      return Promise.reject(new Error('录制目标窗口不可用。'))
    }
    const request_id = randomUUID()
    return new Promise<unknown>((resolveCmd, rejectCmd) => {
      const timer = setTimeout(() => {
        pendingRecordingCommands.delete(request_id)
        rejectCmd(new Error('等待窗口录制响应超时。'))
      }, 15_000)
      pendingRecordingCommands.set(request_id, { resolve: resolveCmd, reject: rejectCmd, timer })
      host.webContents.send('desk:recording-command', { ...command, request_id })
    })
  }

  stopWindowRecorders = async host => {
    await Promise.allSettled(recordingManager.sessionsForWindow(host).map(({owner, id}) =>
      dispatchRecordingCommand(owner, {action:'stop', recording_id:id})))
  }

  const packs = new PackRegistry(directory)
  await packs.initialize()
  const productImports = new ProductImports(packs,app.getPath('temp'))
  app.once('before-quit',() => { void productImports.close() })
  const lan = new LanPackShare(directory, packs)
  await lan.initialize()
  app.once('before-quit', () => lan.stop())

  const productionTasks = new ProductionTasks(join(directory,'production-tasks.sqlite'))
  const connectors = new Connectors(join(directory,'connectors'),connectorVault(directory,safeStorage),
    (url,options)=>net.fetch(url as string,options))
  connectors.guard = (id,work)=>productionTasks.guard('connection:'+id,work)
  await connectors.start()
  app.once('will-quit',()=>connectors.close())
  service.checkProductionWrite = () => productionTasks.local('browser')
  const productionLink = new ProductionLink(directory,(actor,rpc) => {
    if (!listener) throw Error('Nagi is starting')
    return listener.dispatchProduction(actor,rpc)
  })
  const desktopSettings = new Map<DesktopSettingChannel, (...args: unknown[]) => unknown>()
  let pendingWindowOperation = Promise.resolve()
  function withWindowOperation<T>(operation: () => Promise<T>) {
    const next = pendingWindowOperation.then(operation)
    pendingWindowOperation = next.then(() => undefined, () => undefined)
    return next
  }
  function contentSize(host: BrowserWindow) {
    const { width, height } = host.getContentBounds()
    return { width, height }
  }
  function windowState() {
    return { layout_mode: activeWindowLayout, windows: [
      { target: 'nagi_window', ...contentSize(window) },
      ...[...seatWindows].filter(([, seat]) => !seat.host.isDestroyed()).map(([slot_id, seat]) =>
        ({ target: 'seat_window', slot_id, ...contentSize(seat.host) }))
    ] }
  }
  async function setLiveLayout(mode: 'split' | 'multi') {
    if (mode === activeWindowLayout) return
    if (recordingManager.listActive().active.length || service.snapshot(true).slots.some(slot => slot.controller !== 'codex')) {
      throw new Error('有录制或人工接管正在进行，请结束后再切换窗口布局。')
    }
    await applyWindowLayout(mode)
    window.webContents.send('desk:window-layout-changed', { mode })
  }
  async function resizeContent(host: BrowserWindow, size: Electron.Size) {
    if (host.isMinimized()) host.restore()
    if (host.isFullScreen()) host.setFullScreen(false)
    if (host.isMaximized()) host.unmaximize()
    for (let i = 0; i < 60 && (host.isFullScreen() || host.isMaximized()); i++) {
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    if (host.isFullScreen() || host.isMaximized()) throw new Error('无法将目标窗口还原为可调整尺寸的窗口。')
    const outer = host.getBounds()
    const content = host.getContentBounds()
    const work = screen.getDisplayMatching(outer).workArea
    const [minWidth, minHeight] = host.getMinimumSize()
    const insetWidth = outer.width - content.width
    const insetHeight = outer.height - content.height
    const width = Math.max(1, minWidth - insetWidth, Math.min(work.width - insetWidth, size.width))
    const height = Math.max(1, minHeight - insetHeight, Math.min(work.height - insetHeight, size.height))
    if (host !== window) host.setAspectRatio(0)
    host.setContentSize(width, height)
    const bounds = host.getBounds()
    const x = Math.max(work.x, Math.min(bounds.x, work.x + work.width - bounds.width))
    const y = Math.max(work.y, Math.min(bounds.y, work.y + work.height - bounds.height))
    if (x !== bounds.x || y !== bounds.y) host.setPosition(x, y)
    return contentSize(host)
  }
  const windowTools: NonNullable<SettingsOperations['windows']> = {
    list: windowState,
    layout: mode => withWindowOperation(async () => { await setLiveLayout(mode); return windowState() }),
    resize: args => withWindowOperation(async () => {
      if (args.target === 'nagi_window' && args.slot_id) throw new Error('主窗口不接受 slot_id。')
      const host = args.target === 'nagi_window' ? window : seatWindows.get(args.slot_id ?? '')?.host
      if (!host || host.isDestroyed()) throw new Error('请提供已打开席位窗口的 slot_id。')
      return { target: args.target, slot_id: args.slot_id, ...await resizeContent(host, args) }
    })
  }
  listener = await listenMcp(service, bridge, port, token, {
    windows: windowTools,
    saveScreenshot: (data, name) => saveScreenshot(screenshotDirectory, data, name),
    snapshot: settingsSnapshot,
    desktopAction: async (channel,...args) => {
      const action = desktopSettings.get(channel)
      if (!action || window.isDestroyed()) throw Error('Desktop settings are unavailable')
      return (await action(...args)) ?? null
    },
    connectorList: cloud => connectors.listConnections(cloud),
    connectorRun: (id,input,cloud) => connectors.run(id,input,cloud),
    connectorPlugins: async includeCatalog => {
      const { platform, arch, plugins } = connectors.state()
      return { platform, arch, installed: plugins, ...(includeCatalog ? { catalog: await connectors.admin({ op: 'catalog' }) } : {}) }
    },
    connectorInstall: async (plugin,version) => {
      await connectors.admin({ op: 'install', plugin, version })
      return { plugin, version, installed: true }
    },
    connectorConfigure: (details,dsn) => connectors.configure(details,dsn),
    save: async patch => { await savePreferences(patch); return settingsSnapshot() },
    workflows: () => workflowInventory(directory),
    chromeExtensions: async () => ({
      extensions: (await discoverChromeExtensions()).map(({ chrome_id, name, version }) => ({ chrome_id, name, version }))
    }),
    installExtension: async id => {
      const item = id ? await importExtension(candidate => candidate.chrome_id === id) : await pickExtension(window)
      return { extension: item ? toolExtension(item) : null }
    },
    updateExtension: async (id, patch) => ({ extensions: (await updateExtension(id, patch)).map(toolExtension) }),
    removeExtension: async id => ({ extensions: (await removeExtension(id)).map(toolExtension) })
  }, wosLogin, {
    start: ({ target, slot_id, page_id, name, layout_mode, window_size }) => withWindowOperation(async () => {
      if (name !== undefined) mediaNameParts(name, 'mp4')
      const mode = layout_mode ?? (target === 'page' ? activeWindowLayout : target === 'nagi_window' ? 'split' : 'multi')
      if (target === 'page' && window_size) throw new Error('后台网页没有独立窗口，请对窗口录制目标使用 window_size。')
      if (target === 'overview' || target === 'nagi_window') {
        await setLiveLayout(mode)
        if (!window.isVisible()) window.showInactive()
        if (window_size) await resizeContent(window, window_size)
        await waitForRecordingReady(window)
        const started = await dispatchRecordingCommand(window, {
          action: 'start',
          target: { kind: 'window', surface: target === 'overview' ? 'overview' : 'whole', name, label: target === 'overview' ? '总览' : 'Nagi' }
        })
        return { target, layout_mode: activeWindowLayout, window_size: contentSize(window), ...(started as Record<string, unknown>) }
      }
      if (!slot_id) throw new Error('录制席位或页面时必须提供 slot_id。')
      const snapshot = service.snapshot(true)
      const slotInfo = snapshot.slots.find((item) => item.slot_id === slot_id)
      if (!slotInfo) throw new Error('指定的席位未在运行中。')
      const root = slotInfo.pages.find((item) => !item.opener_id) ?? slotInfo.pages[0]
      const resolvedPageId = page_id ?? root?.page_id
      if (!resolvedPageId) throw new Error('该席位没有可录制的页面。')
      service.page(slot_id, resolvedPageId)
      await setLiveLayout(mode)
      if (target === 'seat_window') {
        let seat = seatWindows.get(slot_id)
        let freshlyOpened = false
        if (!seat || seat.host.isDestroyed()) {
          await openSeatWindow(slot_id, resolvedPageId, false, window, 'inactive')
          seat = seatWindows.get(slot_id)
          freshlyOpened = true
        }
        if (!seat || seat.host.isDestroyed()) {
          throw new Error('无法打开席位窗口用于录制。')
        }
        await waitForRecordingReady(seat.host)
        if (window_size) await resizeContent(seat.host, window_size)
        if (freshlyOpened) {
          await new Promise((resolveDelay) => setTimeout(resolveDelay, 420))
        }
        const started = await dispatchRecordingCommand(seat.host, {
          action: 'start',
          target: { kind: 'window', name, label: `${slotInfo.profile_id}-窗口` }
        })
        return { target, slot_id, page_id: resolvedPageId, layout_mode: activeWindowLayout, window_size: contentSize(seat.host), ...(started as Record<string, unknown>) }
      }
      await waitForRecordingReady(window)
      const started = await dispatchRecordingCommand(window, {
        action: 'start',
        target: { kind: 'page', slotId: slot_id, pageId: resolvedPageId, name, label: slotInfo.profile_id }
      })
      return { target, slot_id, page_id: resolvedPageId, layout_mode: activeWindowLayout, ...(started as Record<string, unknown>) }
    }),
    stop: async (recordingId) => {
      const found = recordingManager.findActive(recordingId)
      if (!found) throw new Error(recordingId ? '未找到指定的活跃录制会话。' : '当前没有进行中的录制。')
      return dispatchRecordingCommand(found.owner, { action: 'stop', recording_id: found.id })
    },
    list: () => recordingManager.listActive()
  }, undefined, packs, {tasks:productionTasks,users:action => productionLink.users(action),
    status:()=>productionLink.state(),pair:(origin,code)=>productionLink.pair(origin,code),
    browserBusy:() => service.snapshot(true).slots.some(slot => slot.controller !== 'codex' || slot.automation_active)})
  await productionLink.start()
  app.once('before-quit',() => productionLink.stop())
  if (wosLogin) service.watchWosAssignments(wosAssignmentSource(wosLogin))
  const actualPort = Number(new URL(listener.url).port)
  const fallback = Array.isArray(port) && port[0] !== actualPort ? { preferred: port[0], actual: actualPort } : undefined
  const connection = { url: listener.url, token }

  function handle(channel: string, action: (host: BrowserWindow, ...args: unknown[]) => unknown) {
    if (isDesktopSettingChannel(channel)) desktopSettings.set(channel, (...args) => {
      return channel === 'install-update' ? action(window, ...args, true) : action(window, ...args)
    })
    ipcMain.handle('desk:' + channel, (event, ...args: unknown[]) => {
      const host = BrowserWindow.fromWebContents(event.sender)
      if (!host || (!desktopWindows.has(host) && !popoverByWindow.has(host)) ||
          event.sender !== host.webContents || event.senderFrame !== host.webContents.mainFrame) {
        throw new Error('Untrusted desktop caller.')
      }
      return action(host, ...args)
    })
  }

  function area(host: BrowserWindow, value: unknown): Area {
    const region = areaSchema.parse(value)
    const bounds = host.getContentBounds()
    if (region.x + region.width > bounds.width + 2 || region.y + region.height > bounds.height + 2) {
      throw new Error('The takeover region is outside the management window.')
    }
    return region
  }

  const targetFor = (host: BrowserWindow, slot: unknown, page: unknown) => {
    const target = pageTarget.parse({ slot_id: slot, page_id: page })
    const popover = popoverByWindow.get(host)
    if (popover) {
      if (popover.context.popover !== 'extensions' || popover.context.slotId !== target.slot_id) {
        throw new Error('Page is outside this popover window.')
      }
      return target
    }
    const context = desktopWindows.get(host)
    if (context && context.slotId !== target.slot_id) throw new Error('Page is outside this seat window.')
    return target
  }
  function loadWindow(host: BrowserWindow) {
    return process.env.ELECTRON_RENDERER_URL && !app.isPackaged
      ? host.loadURL(process.env.ELECTRON_RENDERER_URL) : host.loadFile(join(__dirname, '../renderer/index.html'))
  }
  const windowArea = (host: Electron.BaseWindow) => {
    const { width, height } = host.getContentBounds()
    return browserPageBounds(width, height)
  }
  if (process.platform === 'win32') {
    screen.on('display-metrics-changed', () => {
      for (const { host } of seatWindows.values()) {
        if (!host.isDestroyed() && !host.isMinimized()) void service.resize(windowArea(host), host).catch(logError)
      }
    })
  }

  function fitSeatWindow(host: BrowserWindow, frame: Electron.Size, overview?: BrowserWindow) {
    if (host.isFullScreen() || host.isMaximized()) return
    const outer = host.getBounds()
    const content = host.getContentBounds()
    const overviewBounds = overview?.getBounds()
    const workArea = screen.getDisplayMatching(overviewBounds ?? outer).workArea
    const { bounds, aspectRatio } = planSeatWindow(frame, workArea, {
      width: Math.max(0, outer.width - content.width),
      height: Math.max(0, outer.height - content.height)
    }, { overview: overviewBounds, current: overviewBounds ? undefined : outer })
    host.setMinimumSize(0, 0)
    host.setAspectRatio(aspectRatio, browserChromeSize)
    host.setBounds(bounds)
  }

  const toDownloadInfo = ({ id, filename, received_bytes, total_bytes, state, extension, installation }: DownloadRecord): DownloadInfo => ({
    id, filename, received_bytes, total_bytes, state, extension, installation
  })
  const downloads = new DownloadManager(
    process.env.NAGI_DOWNLOADS_DIR ? resolve(process.env.NAGI_DOWNLOADS_DIR) : app.getPath('downloads'),
    () => {
      const snapshot = downloads.list().map(toDownloadInfo)
      for (const host of [...desktopWindows.keys(), ...popoverByWindow.keys()]) {
        if (!host.isDestroyed() && !host.webContents.isDestroyed()) host.webContents.send('desk:downloads', snapshot)
      }
    }
  )

  app.on('web-contents-created', (_event, contents) => {
    downloads.attachSession(contents.session, wc => service.isHumanControlledWebContents(wc), wc => service.finishPopupDownload(wc))
    contents.on('context-menu', (_event, params) => {
      const target = service.humanPageFor(contents)
      if (!target) return
      const { host, slotId, pageId } = target
      showPageMenu(service, contents, params,
        (url) => service.openHumanTab(host, slotId, pageId, url, windowArea(host)), logError)
    })
  })

  handle('context', (host): DesktopContext => popoverByWindow.get(host)?.context ?? desktopWindows.get(host) ?? null)
  handle('state', (host) => service.snapshot(true, popoverByWindow.get(host)?.parent ?? host))
  handle('workflow-plugins', (host) => {
    if (host !== window) throw new Error('请从静航设置打开工作流工具。')
    return listWorkflowPlugins(directory)
  })
  handle('workflow-directory', async (host) => {
    if (host !== window) throw new Error('请从静航设置打开工作流工具。')
    if (await shell.openPath(await workflowDirectory())) throw new Error('无法打开工作流目录。')
  })
  handle('capability-packs', (host) => {
    if (host !== window) throw new Error('请从静航设置打开 MCP Tools。')
    return { directory: packs.rootDirectory, platforms: packs.availablePlatforms(), packs: packs.list(), transports: PACK_SHARE_TRANSPORTS }
  })
  function overviewOnly(host: BrowserWindow) {
    if (host !== window) throw new Error('请从静航总览的设置中操作。')
  }
  const updaterPlatform = process.platform === 'darwin' ? 'darwin' : 'win32'
  const updaterInstallable = app.isPackaged && (
    (process.platform === 'win32' && process.arch === 'x64') ||
    (process.platform === 'darwin' && process.arch === 'arm64')
  )
  const updater = new ReleaseUpdate(
    join(directory, 'updates'),
    app.getVersion(),
    updaterInstallable,
    (url, options) => net.fetch(url, options),
    {},
    updaterPlatform
  )
  handle('update-state', host => { overviewOnly(host); return updater.state() })
  let checking: ReturnType<ReleaseUpdate['check']> | undefined
  const checkUpdates = () => {
    checking ??= updater.check().then(state => {
      if (!window.isDestroyed()) window.webContents.send('desk:update-change', state)
      return state
    }).finally(() => { checking = undefined })
    return checking
  }
  if (process.platform === 'win32' || process.platform === 'darwin') void checkUpdates()
  handle('check-update', host => { overviewOnly(host); return checkUpdates() })
  handle('install-update', async (host, version, respondBeforeQuit) => {
    overviewOnly(host)
    const quitForUpdate = () => {
      if (respondBeforeQuit === true) setImmediate(() => app.quit())
      else app.quit()
    }
    try {
      const prepared = await updater.prepare(z.string().regex(/^\d+\.\d+\.\d+$/).parse(version))
      if (process.platform === 'darwin') {
        const targetApp = dirname(dirname(dirname(process.execPath)))
        if (!targetApp.endsWith('.app')) {
          shell.showItemInFolder(prepared)
          return true
        }
        const stagingDir = await mkdtemp(join(directory, 'updates', 'mac-stage-'))
        try {
          await new Promise<void>((resolveExec, rejectExec) => {
            execFile('/usr/bin/ditto', ['-x', '-k', prepared, stagingDir], (err) => {
              if (err) rejectExec(err)
              else resolveExec()
            })
          })
          const stagedApp = join(stagingDir, 'Nagi.app')
          await stat(join(stagedApp, 'Contents', 'MacOS', 'Nagi'))
          pendingMacUpdate = { zipPath: prepared, stagingDir, stagedApp, targetApp }
          quitForUpdate()
          return true
        } catch (extractError) {
          await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
          throw extractError
        }
      }
      pendingInstaller = prepared
      quitForUpdate()
      return true
    } catch (error) {
      if (error instanceof UpdateCancelledError) return false
      throw error
    }
  })
  handle('cancel-update', host => { overviewOnly(host); return updater.cancel() })
  const productKey = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/).max(64)
  const selectedPacks = z.array(productKey).nonempty()
  handle('project-tasks', host => { overviewOnly(host); return listProjectTasks(directory) })
  handle('connector-state',host=>{overviewOnly(host);return connectors.state()})
  handle('connector-admin',async(host,action)=>{
    overviewOnly(host)
    if(z.object({op:z.literal('import')}).safeParse(action).success) {
      const choice=await dialog.showOpenDialog(host,{properties:['openFile'],filters:[{name:'Nagi Connector',extensions:['nagi-connector']}]})
      if(!choice.canceled)await connectors.importFile(choice.filePaths[0])
      return
    }
    return connectors.admin(action)
  })
  handle('copy-connector-identity', async (host, rawAction) => {
    overviewOnly(host)
    const action = z.discriminatedUnion('op', [
      z.strictObject({ op: z.literal('issue'), id: z.uuid(), name: z.string().trim().min(1).max(100) }),
      z.strictObject({ op: z.literal('copy_identity'), id: z.uuid(), identity: z.uuid() })
    ]).parse(rawAction)
    const result = await connectors.admin(action.op === 'issue' ? action : { ...action, op: 'reveal' })
    const identity = z.object({ token: z.string(), id: z.uuid().optional() }).parse(result)
    clipboard.writeText(identity.token)
    return { copied: true, identity_id: identity.id ?? (action.op === 'copy_identity' ? action.identity : undefined) }
  })
  handle('production-status',host => {overviewOnly(host);return {...productionLink.state(),tasks:productionTasks.list(),unknown:productionTasks.unknown()}})
  handle('production-pair',(host,origin,code) => {overviewOnly(host);return productionLink.pair(z.string().parse(origin),z.string().parse(code))})
  handle('production-users',(host,action) => {overviewOnly(host);return productionLink.users(action)})
  handle('production-release',(host,id) => {overviewOnly(host);return productionTasks.release(z.uuid().parse(id))})
  handle('tool-notes',host => { overviewOnly(host); return packs.notes.list() })
  handle('set-tool-note',(host,name,note) => { overviewOnly(host);const tool=noteToolName.parse(name)
    return productionTasks.guard('note:'+tool,()=>packs.setToolNote(tool,noteText.parse(note))) })
  handle('export-product',async (host,rawId,rawSelection) => {
    overviewOnly(host)
    const id = productKey.parse(rawId), ids = selectedPacks.parse(rawSelection)
    const picked = await dialog.showSaveDialog(host,{defaultPath:id+'.nagi-product',filters:[{name:'Nagi Product',extensions:['nagi-product']}]})
    if (picked.canceled || !picked.filePath) return null
    return packs.exportProductArchive(id,ids,picked.filePath)
  })
  handle('preview-product-import',async host => {
    overviewOnly(host)
    const choice = await dialog.showOpenDialog(host,{properties:['openFile'],filters:[{name:'Nagi',extensions:['nagi-product','nagi-pack','tgz','gz']}]})
    return choice.canceled || !choice.filePaths[0] ? null : productImports.stage(choice.filePaths[0])
  })
  handle('confirm-product-import',(host,ticket,activatePackIds) => {
    overviewOnly(host)
    return productImports.confirm(z.uuid().parse(ticket),z.array(productKey).optional().parse(activatePackIds))
  })
  handle('cancel-product-import',(host,ticket) => { overviewOnly(host); return productImports.cancel(z.uuid().parse(ticket)) })
  handle('share-product',(host,id,ids) => { overviewOnly(host); return lan.configure('sender',productKey.parse(id),selectedPacks.parse(ids)) })
  handle('preview-lan-product',(host,id,code) => {
    overviewOnly(host)
    return lan.previewProduct(z.uuid().parse(id),z.string().regex(/^\d{4}$/).parse(code),
      (path,productId,acknowledge) => productImports.stage(path,{productId,acknowledge}))
  })
  handle('lan-share', host => { overviewOnly(host); return lan.state() })
  handle('set-lan-share', (host, role, id) => {
    overviewOnly(host)
    return lan.configure(z.enum(['off', 'sender', 'receiver']).parse(role), z.string().max(64).optional().parse(id))
  })
  handle('receive-lan-pack', async (host, rawId, rawCode) => {
    overviewOnly(host)
    const id = z.uuid().parse(rawId)
    const code = z.string().regex(/^\d{4}$/).parse(rawCode)
    return lan.receive(id, code)
  })
  let pendingDirectShare: { id: string; complete: (error?: Error, value?: unknown) => void } | undefined
  handle('direct-share', (host, input) => {
    overviewOnly(host)
    const action = directShareAction.parse(input)
    if (pendingDirectShare) throw Error('Another direct sharing command is running')
    return new Promise((resolveCommand, rejectCommand) => {
      const id = randomUUID()
      const complete = (error?: Error, value?: unknown) => {
        clearTimeout(timer)
        pendingDirectShare = undefined
        if (error) rejectCommand(error)
        else resolveCommand(value)
      }
      const timer = setTimeout(() => complete(Error('Direct sharing did not respond. Read its state before retrying.')), 20000)
      pendingDirectShare = { id, complete }
      try { host.webContents.send('desk:direct-share-command', { id, action }) }
      catch (error) { complete(error instanceof Error ? error : Error('Direct sharing is unavailable')) }
    })
  })
  handle('direct-share-result', (host, id, input) => {
    overviewOnly(host)
    if (!pendingDirectShare || pendingDirectShare.id !== id) return
    const result = z.union([z.strictObject({ value: z.unknown() }), z.strictObject({ error: z.string().max(1024) })]).parse(input)
    if ('error' in result) pendingDirectShare.complete(Error(result.error))
    else pendingDirectShare.complete(undefined, result.value)
  })
  handle('p2p-export-bundle', async (host, rawProductId, rawPackIds) => {
    overviewOnly(host)
    const productId = productKey.parse(rawProductId)
    const packIds = selectedPacks.parse(rawPackIds)
    const tmp = await mkdtemp(join(app.getPath('temp'), 'nagi-p2p-export-'))
    try {
      const single = packIds.length === 1
      const filePath = join(tmp, single ? `${packIds[0]}.nagi-pack` : `${productId}.nagi-product`)
      if (single) {
        const exported = await packs.exportPackArchive(packIds[0], filePath)
        const bytes = await readFile(exported.path)
        const packInfo = packs.list().find((item) => item.id === exported.packId)
        return {
          kind: 'pack' as const,
          productId,
          packId: exported.packId,
          name: packInfo?.name ?? exported.packId,
          version: exported.version,
          sha256: exported.sha256,
          bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        }
      }
      const exported = await packs.exportProductArchive(productId, packIds, filePath)
      const bytes = await readFile(exported.path)
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      return {
        kind: 'product' as const,
        productId,
        packId: productId,
        name: productId,
        version: `${packIds.length} packs`,
        sha256,
        bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      }
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => undefined)
    }
  })
  handle('p2p-stage-received', async (host, rawPayload) => {
    overviewOnly(host)
    const schema = z.strictObject({
      kind: z.enum(['pack', 'product']),
      expectedSha256: z.string().regex(/^[a-f0-9]{64}$/),
      bytes: z.instanceof(Uint8Array)
    })
    const parsed = schema.parse(rawPayload)
    if (parsed.bytes.byteLength === 0 || parsed.bytes.byteLength > 128 * 1024 * 1024) {
      throw new Error('接收到的 Toolset 体积不合法。')
    }
    const actualSha256 = createHash('sha256').update(parsed.bytes).digest('hex')
    if (actualSha256 !== parsed.expectedSha256) {
      throw new Error('SHA-256 完整性校验失败，传输数据已损坏或被篡改。')
    }
    const tmp = await mkdtemp(join(app.getPath('temp'), 'nagi-p2p-recv-'))
    try {
      const filePath = join(tmp, parsed.kind === 'product' ? 'received.nagi-product' : 'received.nagi-pack')
      await writeFile(filePath, parsed.bytes)
      if (parsed.kind === 'product') {
        const review = await productImports.stage(filePath, undefined, true)
        return { kind: 'product' as const, review }
      }
      const pack = await packs.importPackArchive(filePath)
      return { kind: 'pack' as const, pack }
    } finally {
      await rm(tmp, { recursive: true, force: true }).catch(() => undefined)
    }
  })
  handle('reload-capability-packs', (host) => {
    if (host !== window) throw new Error('请从静航设置打开 MCP Tools。')
    return packs.reload()
  })
  handle('toggle-capability-pack', (host, rawId, rawEnabled) => {
    if (host !== window) throw new Error('请从静航设置打开 MCP Tools。')
    return packs.setEnabled(z.string().min(1).max(64).parse(rawId), z.boolean().parse(rawEnabled))
  })
  handle('set-capability-tool-rule', (host, rawTool, rawRule) => {
    if (host !== window) throw new Error('请从静航设置打开 MCP Tools。')
    const tool = z.string().min(1).max(80).parse(rawTool)
    const rule = rawRule === null ? null : toolDisableRuleSchema.parse(rawRule)
    return packs.setToolRule(tool, rule)
  })
  handle('uninstall-capability-pack', (host, rawId) => {
    if (host !== window) throw new Error('请从静航设置打开 MCP Tools。')
    return packs.uninstallPack(z.string().min(1).max(64).parse(rawId))
  })
  handle('import-capability-pack', async (host) => {
    if (host !== window) throw new Error('请从静航设置打开 MCP Tools。')
    const picked = await dialog.showOpenDialog(window, {
      title: '导入 Toolset (.nagi-pack)',
      properties: ['openFile'],
      filters: [{ name: 'Nagi Toolset', extensions: ['nagi-pack', 'tgz', 'gz'] }]
    })
    if (picked.canceled || !picked.filePaths[0]) return null
    return packs.importPackArchive(picked.filePaths[0])
  })
  handle('export-capability-pack', async (host, rawId) => {
    if (host !== window) throw new Error('请从静航设置打开 MCP Tools。')
    const id = z.string().min(1).max(64).parse(rawId)
    const entry = packs.list().find((item) => item.id === id)
    if (!entry || entry.kind === 'core') throw new Error('该 Toolset 不支持导出。')
    const picked = await dialog.showSaveDialog(window, {
      title: '导出 Toolset (.nagi-pack)',
      defaultPath: packArchiveFilename(entry.id, entry.version),
      filters: [{ name: 'Nagi Toolset', extensions: ['nagi-pack'] }]
    })
    if (picked.canceled || !picked.filePath) return null
    return packs.exportPackArchive(id, picked.filePath)
  })
  handle('open-packs-directory', async (host) => {
    if (host !== window) throw new Error('请从静航设置打开 MCP Tools。')
    if (await shell.openPath(packs.rootDirectory)) throw new Error('无法打开 Toolset 目录。')
  })
  handle('resolved-theme', () => resolvedTheme())
  handle('preferences', () => ({ ...preferences }))
  handle('settings-layout', (host, rawOpen) => {
    if (host !== window) throw new Error('Open settings in the seat overview.')
    const open = z.boolean().parse(rawOpen)
    if (activeWindowLayout === 'split') {
      return { overviewWidth: host.getContentBounds().width, beside: false }
    }
    return setOverviewSettingsOpen(open)
  })
  handle('window-layout', (host, rawMode, rawOptions) => {
    if (host !== window) throw new Error('Change layout in the seat overview.')
    const mode = z.enum(['multi', 'split']).parse(rawMode)
    const options = z.object({
      sidebarWidth: z.number().finite().min(260).max(4000).optional(),
      animate: z.boolean().optional(),
      maximize: z.boolean().optional()
    }).optional().parse(rawOptions)
    return applyWindowLayout(mode, options)
  })
  const rememberNormalBounds = () => {
    if (window.isDestroyed() || window.isMaximized() || window.isFullScreen() || animatingLayout) return
    const bounds = window.getBounds()
    if (activeWindowLayout === 'multi') {
      if (bounds.width <= 560) {
        lastNormalBounds = bounds
        lastMultiWidth = Math.max(290, Math.min(540, Math.round(bounds.width)))
      }
    } else if (bounds.width >= 820) {
      lastNormalBounds = bounds
      lastSplitWidth = bounds.width
    }
  }
  rememberNormalBounds()
  window.on('resize', rememberNormalBounds)
  window.on('move', rememberNormalBounds)
  if (process.platform === 'darwin') {
    const enterNativeMaximizeToSplit = async () => {
      if (window.isDestroyed() || activeWindowLayout !== 'multi') return
      autoSplitFromMaximize = true
      activeWindowLayout = 'split'
      layoutAnimGeneration++
      const lockedWidth = Math.max(290, Math.min(540, Math.round(lastNormalBounds?.width ?? lastMultiWidth ?? 380)))
      lastMultiWidth = lockedWidth
      for (const seat of [...seatWindows.values()]) {
        if (!seat.host.isDestroyed()) {
          await service.release(seat.host).catch(() => undefined)
          seat.host.destroy()
        }
      }
      if (!window.isDestroyed() && activeWindowLayout === 'split') {
        window.webContents.send('desk:window-layout-changed', { mode: 'split', sidebarWidth: lockedWidth })
      }
    }
    const exitNativeMaximizeToMulti = async () => {
      if (window.isDestroyed() || !autoSplitFromMaximize || window.isMaximized() || window.isFullScreen()) return
      autoSplitFromMaximize = false
      if (activeWindowLayout !== 'split') return
      activeWindowLayout = 'multi'
      layoutAnimGeneration++
      if (service.snapshot(true, window).takeover) {
        await service.release(window).catch(() => undefined)
      }
      if (window.isDestroyed()) return
      const base = overviewWindowOptions()
      window.setMinimumSize(base.minWidth ?? 320, base.minHeight ?? 520)
      if (lastNormalBounds && lastNormalBounds.width <= 560) {
        window.setBounds(lastNormalBounds)
      } else {
        const cur = window.getBounds()
        const targetWidth = Math.max(base.minWidth ?? 320, Math.min(540, Math.round(lastMultiWidth ?? base.width ?? 440)))
        window.setBounds({ ...cur, width: targetWidth })
      }
      window.webContents.send('desk:window-layout-changed', { mode: 'multi' })
    }
    window.on('enter-full-screen', () => { void enterNativeMaximizeToSplit().catch(logError) })
    window.on('maximize', () => { void enterNativeMaximizeToSplit().catch(logError) })
    window.on('leave-full-screen', () => { void exitNativeMaximizeToMulti().catch(logError) })
    window.on('unmaximize', () => { void exitNativeMaximizeToMulti().catch(logError) })
  }
  handle('save-preferences', (host, raw) => {
    if (host !== window) throw new Error('Open settings in the seat overview.')
    return savePreferences(preferencesPatchSchema.parse(raw))
  })
  handle('connection', (host) => {
    if (host !== window) throw new Error('Open settings in the seat overview.')
    return { url: connection.url, fallback }
  })
  handle('ai-help', (host, copy) => {
    if (host !== window) throw new Error('Open settings in the seat overview.')
    const prompt = mt().aiHelp(connection.url)
    if (copy === true) clipboard.writeText(prompt)
    return prompt
  })
  handle('copy-connection', (host, rawFormat) => {
    if (host !== window) throw new Error('Open settings in the seat overview.')
    const format = rawFormat === undefined ? 'json' : z.enum(['json', 'toml']).parse(rawFormat)
    if (format === 'toml') {
      clipboard.writeText('[mcp_servers.nagi]\nurl = "' + connection.url +
        '"\nhttp_headers = { Authorization = "Bearer ' + connection.token + '" }')
      return
    }
    clipboard.writeText(JSON.stringify({
      mcpServers: {
        nagi: {
          url: connection.url,
          headers: { Authorization: 'Bearer ' + connection.token }
        }
      }
    }, null, 2))
  })
  handle('extensions', (host, id) => {
    const slotId = slotTarget.parse({ slot_id: id }).slot_id
    const popover = popoverByWindow.get(host)
    if (popover) {
      if (popover.context.popover !== 'extensions' || popover.context.slotId !== slotId) {
        throw new Error('Open settings in the seat overview.')
      }
    } else {
      const context = desktopWindows.get(host)
      if (host !== window && context?.slotId !== slotId) throw new Error('Open settings in the seat overview.')
    }
    return service.extensions(slotId).map(enrichExtension).sort((left, right) => left.name.localeCompare(right.name))
  })
  handle('installed-extensions', (host) => {
    if (host !== window) throw new Error('Open settings in the seat overview.')
    return extensionStore.list().map(toInstalledInfo)
  })
  handle('pick-install-extension', async (host) => {
    const popover = popoverByWindow.get(host)
    if (host !== window && popover?.context.popover !== 'extensions') {
      throw new Error('Open settings in the seat overview.')
    }
    const owner = popover?.parent ?? host
    if (popover) closeToolbarPopover(popover.parent)
    return pickExtension(owner)
  })
  handle('discover-chrome-extensions', (host) => {
    if (host !== window) throw new Error('Open settings in the seat overview.')
    return discoverChromeExtensions()
  })
  handle('import-chrome-extension', async (host, candidatePath) => {
    if (host !== window) throw new Error('Open settings in the seat overview.')
    const requested = z.string().min(1).parse(candidatePath)
    return importExtension(candidate => candidate.path === requested)
  })
  handle('toggle-extension', async (host, id, enabled) => {
    if (host !== window) throw new Error('Open settings in the seat overview.')
    return updateExtension(z.string().min(1).parse(id), { enabled: z.boolean().parse(enabled) })
  })
  handle('pin-extension', async (host, id, pinned) => {
    const popover = popoverByWindow.get(host)
    if (host !== window && popover?.context.popover !== 'extensions') {
      throw new Error('Open settings in the seat overview.')
    }
    return updateExtension(z.string().min(1).parse(id), { pinned: z.boolean().parse(pinned) })
  })
  handle('remove-extension', async (host, id) => {
    if (host !== window) throw new Error('Open settings in the seat overview.')
    return removeExtension(z.string().min(1).parse(id))
  })
  handle('start', (host, request) => {
    if (host !== window) throw new Error('Open the seat overview to start a seat.')
    return service.start(startSchema.parse(request))
  })
  handle('prepare-search', (host, origin) => {
    if (host !== window) return
    if (origin === 'https://www.bing.com' || origin === 'https://cn.bing.com' || origin === 'https://www.google.com') {
      service.prepareSearch(host, origin)
    }
  })
  handle('open-personal-tab', (host, slot, page, region, rawUrl) => {
    const target = targetFor(host, slot, page)
    if (host !== window || !service.isPersonal(target.slot_id)) throw new Error('Search requires a personal browser.')
    return service.openHumanTab(host, target.slot_id, target.page_id, webUrl.parse(rawUrl), area(host, region))
  })
  handle('start-personal', (host, rawUrl) => {
    if (host !== window) throw new Error('Open the seat overview to open a browser.')
    const parsedUrl = rawUrl === undefined || rawUrl === '' ? undefined : webUrl.parse(rawUrl)
    return service.startPersonal(parsedUrl ?? (preferences.temporary_start_url || undefined),
      extensionStore.enabled().map((ext) => ext.dir), parsedUrl ? undefined : personalStartExtension())
  })
  handle('stop', (host, id) => {
    if (host !== window) throw new Error('Open the seat overview to stop a seat.')
    return service.stop(slotTarget.parse({ slot_id: id }).slot_id)
  })
  let readingThumbnail = false
  const frameReads = new Set<string>()
  handle('view-frame', async (host, slot, page, thumbnail) => {
    const target = targetFor(host, slot, page)
    const isThumbnail = thumbnail === true
    if (isThumbnail ? host !== window : (!desktopWindows.get(host) && !(host === window && activeWindowLayout === 'split'))) return null
    if (!host.isVisible() || host.isMinimized()) return null
    if (isThumbnail) {
      if (readingThumbnail) return null
      readingThumbnail = true
      try {
        const jpeg = await service.page(target.slot_id, target.page_id).thumbnail(360)
        return `data:image/jpeg;base64,${jpeg.toString('base64')}`
      } finally {
        readingThumbnail = false
      }
    }
    if (frameReads.has(target.page_id)) return null
    frameReads.add(target.page_id)
    try {
      const { data } = await service.page(target.slot_id, target.page_id).screenshot()
      return `data:image/png;base64,${data}`
    } finally {
      frameReads.delete(target.page_id)
    }
  })
  openSeatWindow = async (slot_id, page_id, takeOver, caller, showMode = 'auto') => {
    const target = service.page(slot_id, page_id)
    const personalTakeover = takeOver && service.isPersonal(slot_id)
    if (!(personalTakeover ? target.canTakeOver : target.ready)) throw new Error('页面暂不可用')
    let seat = seatWindows.get(slot_id)
    if (!seat) {
      const host = createWindow(true)
      desktopWindows.set(host, { slotId: slot_id, pageId: page_id })
      let closing = false
      host.on('close', (event) => {
        closeExtensionPopup(host)
        if (quitting) return
        event.preventDefault()
        if (closing) return
        closing = true
        void stopWindowRecorders?.(host).then(() => service.release(host)).catch(logError)
          .finally(() => { if (!host.isDestroyed()) host.destroy() })
      })
      host.on('closed', () => {
        closeExtensionPopup(host)
        void recordingManager.flushForWindow(host).catch(logError)
        desktopWindows.delete(host)
        if (seatWindows.get(slot_id)?.host === host) seatWindows.delete(slot_id)
      })
      const syncSeatBounds = () => {
        if (host.isDestroyed()) return
        closeExtensionPopup(host)
        void service.resize(windowArea(host), host).catch(logError)
      }
      host.on('resize', syncSeatBounds)
      host.on('maximize', syncSeatBounds)
      host.on('unmaximize', syncSeatBounds)
      host.on('enter-full-screen', syncSeatBounds)
      host.on('leave-full-screen', syncSeatBounds)
      if (process.platform === 'win32') host.on('restore', syncSeatBounds)
      seat = { host, loaded: loadWindow(host), attachToOverview: !personalTakeover }
      seatWindows.set(slot_id, seat)
    }
    const { host } = seat
    try { await seat.loaded } catch (error) {
      if (!host.isDestroyed()) host.destroy()
      throw error
    }
    if (host.isDestroyed()) return
    if (!service.snapshot(true, host).takeover) {
      if (!personalTakeover) {
        const frame = takeOver ? target.viewportState() : await target.verifiedViewport().catch(() => target.viewport)
        if (host.isDestroyed()) return
        seat.attachToOverview = true
        fitSeatWindow(host, frame, caller)
      }
      if (takeOver) {
        await service.takeover(slot_id, page_id, windowArea(host), host)
        if (!host.isDestroyed()) host.setAspectRatio(0)
      }
    }
    if (host.isDestroyed()) return
    if (showMode === 'inactive') {
      host.showInactive()
      void service.resize(windowArea(host), host).catch(logError)
    } else if (caller.isFocused()) {
      host.show()
      void service.resize(windowArea(host), host).catch(logError)
      const active = service.snapshot(true, host).takeover
      if (takeOver && active) {
        const activePage = service.page(active.slot_id, active.page_id)
        if (activePage.contents.getURL() !== 'about:blank') activePage.contents.focus()
      }
    } else if (caller.isVisible()) {
      host.showInactive()
      void service.resize(windowArea(host), host).catch(logError)
    }
  }
  handle('open-seat', async (caller, slot, page, takeOver) => {
    if (caller !== window) throw new Error('Open the seat overview to open another seat.')
    const { slot_id, page_id } = targetFor(caller, slot, page)
    if (typeof takeOver !== 'boolean') throw new Error('页面暂不可用')
    await openSeatWindow(slot_id, page_id, takeOver, caller)
  })
  handle('close-seat', (host) => { if (host !== window) host.close() })
  handle('window-action', (host, rawAction) => {
    if (process.platform !== 'win32' || !desktopWindows.has(host)) throw new Error('Invalid window.')
    switch (z.enum(['state', 'minimize', 'maximize', 'close']).parse(rawAction)) {
      case 'close': host.close(); return false
      case 'minimize': if (host === window && tray) host.hide(); else host.minimize(); break
      case 'maximize': if (host.isMaximized()) host.unmaximize(); else host.maximize(); break
    }
    return host.isMaximized()
  })
  const tabClosures = new WeakSet<BrowserWindow>()
  handle('close-tab', async (host, slot, page, region) => {
    const isSeatWindow = Boolean(desktopWindows.get(host))
    const isSplitOverview = host === window && activeWindowLayout === 'split'
    if ((!isSeatWindow && !isSplitOverview) || tabClosures.has(host)) return null
    const target = targetFor(host, slot, page)
    const tab = service.page(target.slot_id, target.page_id)
    tabClosures.add(host)
    try {
      if (!service.isPersonal(target.slot_id)) {
        const copy = mt()
        const { confirmed } = await showNagiPrompt(host, {
          tone: 'warning',
          title: copy.closeAiTabTitle,
          message: copy.closeAiTabMessage,
          detail: copy.closeAiTabDetail((tab.state().title || copy.currentTab).slice(0, 100)),
          cancelLabel: copy.cancel,
          confirmLabel: copy.closeTabBtn,
          confirmDanger: true
        })
        if (!confirmed || host.isDestroyed()) return null
      }
      const nextArea = isSeatWindow ? windowArea(host) : (region ? area(host, region) : windowArea(host))
      const next = await service.closeDesktopTab(host, target.slot_id, tab, nextArea)
      if (isSeatWindow && !host.isDestroyed() && !service.snapshot(true, host).slots.some((item) => item.slot_id === target.slot_id)) {
        host.close()
      }
      return next
    } finally {
      tabClosures.delete(host)
    }
  })
  handle('open-blank-tab', (host, slot, page, region) => {
    const target = targetFor(host, slot, page)
    return service.openHumanBlankTab(host, target.slot_id, target.page_id, area(host, region), personalStartExtension())
  })
  const lastClosedPopup = new WeakMap<BrowserWindow, { extensionId: string; at: number }>()
  async function openExtensionPopup(host: BrowserWindow, slotId: string, pageId: string, extensionId: string, anchorX?: number) {
    const existing = extensionPopups.get(host)
    if (existing) {
      closeExtensionPopup(host)
      if (existing.extensionId === extensionId) return
    }
    const recent = lastClosedPopup.get(host)
    if (recent && recent.extensionId === extensionId && Date.now() - recent.at < 260) {
      lastClosedPopup.delete(host)
      return
    }
    const target = service.extensionPopupTarget(host, slotId, pageId, extensionId)
    if (!target.popupUrl) {
      if (target.optionsUrl) {
        await service.openHumanExtensionPage(host, slotId, pageId, extensionId, 'options', windowArea(host))
      }
      return
    }
    const hostBounds = host.getContentBounds()
    const width = 340
    const height = 460
    const desiredRight = anchorX !== undefined ? hostBounds.x + Math.round(anchorX) : hostBounds.x + hostBounds.width - 14
    const x = Math.max(hostBounds.x + 8, Math.min(desiredRight - width, hostBounds.x + hostBounds.width - width - 8))
    const y = hostBounds.y + browserToolbarHeight + 4
    const popup = new BrowserWindow({
      parent: host,
      width,
      height,
      x,
      y,
      minWidth: 280,
      minHeight: 180,
      maxWidth: 640,
      maxHeight: 760,
      frame: false,
      resizable: true,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: true,
      roundedCorners: true,
      show: false,
      backgroundColor: '#161a24',
      webPreferences: {
        session: target.session,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true
      }
    })
    extensionPopups.set(host, { window: popup, extensionId })
    const fitTimers: ReturnType<typeof setTimeout>[] = []
    popup.webContents.setWindowOpenHandler(({ url }) => {
      closeExtensionPopup(host)
      if (webUrl.safeParse(url).success) {
        void service.openHumanTab(host, slotId, pageId, url, windowArea(host)).catch(logError)
      } else if (url.startsWith('chrome-extension://')) {
        void service.openHumanExtensionUrl(host, slotId, pageId, url, windowArea(host)).catch(logError)
      }
      return { action: 'deny' }
    })
    popup.webContents.on('before-input-event', (_event, input) => {
      if (input.key === 'Escape') closeExtensionPopup(host)
    })
    popup.on('blur', () => {
      lastClosedPopup.set(host, { extensionId, at: Date.now() })
      closeExtensionPopup(host)
    })
    popup.on('closed', () => {
      for (const timer of fitTimers) clearTimeout(timer)
      if (extensionPopups.get(host)?.window === popup) extensionPopups.delete(host)
    })
    try {
      await attachExtensionPopupBridge(popup.webContents, {
        popupWebContentsId: popup.webContents.id,
        targetWebContentsId: target.targetWebContentsId,
        slotWebContentsIds: target.slotWebContentsIds
      })
      await popup.loadURL(target.popupUrl)
    } catch (error) {
      closeExtensionPopup(host)
      throw error
    }
    if (!popup.isDestroyed() && !host.isDestroyed()) {
      await fitExtensionPopupBounds(popup, host, desiredRight, y)
      popup.show()
      popup.focus()
      fitTimers.push(
        setTimeout(() => void fitExtensionPopupBounds(popup, host, desiredRight, y), 180),
        setTimeout(() => void fitExtensionPopupBounds(popup, host, desiredRight, y), 500)
      )
    }
  }

  const lastClosedPopover = new WeakMap<BrowserWindow, { kind: PopoverContext['popover']; at: number }>()
  async function openToolbarPopover(host: BrowserWindow, context: PopoverContext, anchorX?: number) {
    const kind = context.popover
    const existing = toolbarPopovers.get(host)
    if (existing) {
      closeToolbarPopover(host)
      if (existing.context.popover === kind) return
    }
    const recent = lastClosedPopover.get(host)
    if (recent && recent.kind === kind && Date.now() - recent.at < 260) {
      lastClosedPopover.delete(host)
      return
    }
    closeExtensionPopup(host)
    const hostBounds = host.getContentBounds()
    const width = kind === 'viewport' ? 236 : 356
    const height = kind === 'viewport' ? 124 : 220
    const desiredRight = anchorX !== undefined ? hostBounds.x + Math.round(anchorX) : hostBounds.x + hostBounds.width - 14
    const x = Math.max(hostBounds.x + 8, Math.min(desiredRight - width, hostBounds.x + hostBounds.width - width - 8))
    const y = hostBounds.y + browserToolbarHeight + 6
    const popover = new BrowserWindow({
      parent: host,
      width,
      height,
      x,
      y,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: true,
      roundedCorners: true,
      show: false,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#14161b' : '#ffffff',
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        preload: join(__dirname, '../preload/index.js')
      }
    })
    popover.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    popover.webContents.on('will-navigate', (event) => event.preventDefault())
    const entry: PopoverEntry = { window: popover, parent: host, context }
    toolbarPopovers.set(host, entry)
    popoverByWindow.set(popover, entry)
    popover.webContents.on('before-input-event', (_event, input) => {
      if (input.key === 'Escape') closeToolbarPopover(host)
    })
    popover.on('blur', () => {
      lastClosedPopover.set(host, { kind, at: Date.now() })
      closeToolbarPopover(host)
    })
    popover.on('closed', () => {
      if (toolbarPopovers.get(host)?.window === popover) toolbarPopovers.delete(host)
      popoverByWindow.delete(popover)
    })
    try {
      await loadWindow(popover)
    } catch (error) {
      closeToolbarPopover(host)
      throw error
    }
    if (!popover.isDestroyed() && !host.isDestroyed()) {
      popover.show()
      popover.focus()
    }
  }

  handle('open-extensions-popover', async (host, slot, page, anchorX) => {
    if (popoverByWindow.has(host)) return
    const target = targetFor(host, slot, page)
    await openToolbarPopover(
      host,
      { popover: 'extensions', slotId: target.slot_id, pageId: target.page_id },
      z.number().finite().optional().parse(anchorX)
    )
  })
  handle('open-downloads-popover', async (host, anchorX) => {
    if (popoverByWindow.has(host)) return
    await openToolbarPopover(
      host,
      { popover: 'downloads' },
      z.number().finite().optional().parse(anchorX)
    )
  })
  handle('open-viewport-popover', async (host, slot, page, anchorX) => {
    if (popoverByWindow.has(host)) return
    const target = targetFor(host, slot, page)
    await openToolbarPopover(
      host,
      { popover: 'viewport', slotId: target.slot_id, pageId: target.page_id },
      z.number().finite().optional().parse(anchorX)
    )
  })
  async function showNagiPrompt(
    host: BrowserWindow,
    options: Omit<PromptDialogContext, 'popover'>,
    behavior: { modal?: boolean; signal?: AbortSignal } = {}
  ): Promise<{ confirmed: boolean; value?: string }> {
    const runPrompt = async (): Promise<{ confirmed: boolean; value?: string }> => {
      if (host.isDestroyed() || behavior.signal?.aborted) return { confirmed: false }
      closeExtensionPopup(host)
      const context: PromptDialogContext = { popover: 'prompt', ...options }
      const initialHeight = options.input ? 216 : 176
      const bounds = centerPromptBounds(host, PROMPT_WIDTH, initialHeight)
      const modal = behavior.modal ?? true
      const prompt = new BrowserWindow({
        parent: host,
        modal,
        width: bounds.width,
        height: bounds.height,
        x: bounds.x,
        y: bounds.y,
        title: options.title,
        frame: false,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        hasShadow: true,
        roundedCorners: true,
        show: false,
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#16181e' : '#ffffff',
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          preload: join(__dirname, '../preload/index.js')
        }
      })
      prompt.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      prompt.webContents.on('will-navigate', (event) => event.preventDefault())
      const entry: PopoverEntry = { window: prompt, parent: host, context }
      popoverByWindow.set(prompt, entry)
      activePromptByParent.set(host, prompt)
      return new Promise<{ confirmed: boolean; value?: string }>((resolvePrompt) => {
        let decided: { confirmed: boolean; value?: string } | undefined
        let settled = false
        const settle = (result: { confirmed: boolean; value?: string }) => {
          if (settled) return
          settled = true
          host.off('closed', onParentClosed)
          behavior.signal?.removeEventListener('abort', onAbort)
          promptDialogs.delete(prompt)
          popoverByWindow.delete(prompt)
          if (activePromptByParent.get(host) === prompt) activePromptByParent.delete(host)
          if (!result.confirmed && !behavior.signal?.aborted && !host.isDestroyed()) host.focus()
          resolvePrompt(result)
        }
        const finish = (result: { confirmed: boolean; value?: string }) => {
          if (decided !== undefined) return
          decided = result
          if (prompt.isDestroyed()) {
            settle(result)
            return
          }
          setImmediate(() => {
            if (!prompt.isDestroyed()) prompt.close()
          })
        }
        const onParentClosed = () => finish({ confirmed: false })
        const onAbort = () => finish({ confirmed: false })
        promptDialogs.set(prompt, { parent: host, finish })
        host.once('closed', onParentClosed)
        behavior.signal?.addEventListener('abort', onAbort, { once: true })
        prompt.webContents.on('before-input-event', (_event, input) => {
          if (input.type === 'keyDown' && input.key === 'Escape') finish({ confirmed: false })
        })
        prompt.on('closed', () => settle(decided ?? { confirmed: false }))
        void loadWindow(prompt).then(() => {
          if (decided !== undefined || prompt.isDestroyed() || host.isDestroyed() || behavior.signal?.aborted) {
            finish({ confirmed: false })
            return
          }
          prompt.show()
          prompt.focus()
        }).catch(() => finish({ confirmed: false }))
      })
    }
    const previous = promptQueues.get(host) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(runPrompt)
    promptQueues.set(host, next)
    return next
  }

  const webDialogSchema = z.object({
    kind: z.enum(['alert', 'confirm', 'prompt']),
    message: z.string().max(4000).optional().default(''),
    defaultValue: z.string().max(2000).optional()
  })
  const activeWebDialogs = new WeakSet<Electron.WebContents>()
  ipcMain.on('nagi:web-dialog', (event, rawPayload) => {
    const sender = event.sender
    const match = service.pageForWebContents(sender)
    if (!match || activeWebDialogs.has(sender)) {
      event.returnValue = null
      return
    }
    const parsed = webDialogSchema.safeParse(rawPayload)
    if (!parsed.success) {
      event.returnValue = null
      return
    }
    const { kind, message: rawMessage, defaultValue } = parsed.data
    const text = rawMessage.trim()
    const pageUrl = sender.getURL()
    const siteHost = (() => {
      try { return new URL(pageUrl).host || '' } catch { return '' }
    })()
    activeWebDialogs.add(sender)
    const abort = new AbortController()
    let finished = false
    const respond = (accept: boolean, promptText?: string) => {
      if (finished) return
      finished = true
      abort.abort()
      activeWebDialogs.delete(sender)
      sender.off('destroyed', onGone)
      sender.off('render-process-gone', onGone)
      match.page.endManagedDialog(respond)
      try {
        if (kind === 'alert') event.returnValue = undefined
        else if (kind === 'confirm') event.returnValue = Boolean(accept)
        else event.returnValue = accept ? (promptText ?? defaultValue ?? '') : null
      } catch {
        // Sender already gone.
      }
    }
    const onGone = () => respond(false)
    sender.once('destroyed', onGone)
    sender.once('render-process-gone', onGone)
    match.page.beginManagedDialog({ kind, message: text, url: pageUrl }, respond)

    const seatHost = seatWindows.get(match.slot.slot_id)?.host
    const seatVisible = Boolean(seatHost && !seatHost.isDestroyed() && seatHost.isVisible())
    const targetHost = seatVisible
      ? seatHost!
      : (!window.isDestroyed() && window.isVisible() ? window : null)
    if (!targetHost) return

    const seatLabel = match.slot.automatic_title || match.slot.profile_id
    const subtitle = seatVisible
      ? (siteHost || undefined)
      : ([seatLabel, siteHost].filter(Boolean).join(' · ') || undefined)
    const copy = mt()
    const title = kind === 'confirm' ? copy.webConfirm : kind === 'prompt' ? copy.webPrompt : copy.webAlert
    const compact = Boolean(text) && !text.includes('\n') && text.length <= 72
    void showNagiPrompt(targetHost, {
      tone: kind === 'confirm' ? 'warning' : 'info',
      title,
      subtitle,
      message: compact ? text : title,
      detail: compact ? undefined : (text || undefined),
      cancelLabel: kind === 'alert' ? undefined : copy.cancel,
      confirmLabel: copy.ok,
      confirmDanger: false,
      input: kind === 'prompt' ? { defaultValue: defaultValue ?? '' } : undefined
    }, { modal: seatVisible, signal: abort.signal }).then(({ confirmed, value }) => {
      if (!abort.signal.aborted) respond(confirmed, value)
    }).catch(() => {
      if (!abort.signal.aborted) respond(false)
    })
  })

  handle('resolve-prompt', (host, rawConfirmed, rawValue) => {
    const prompt = promptDialogs.get(host)
    if (!prompt) return
    prompt.finish({
      confirmed: z.boolean().parse(rawConfirmed),
      value: z.string().max(4000).optional().parse(rawValue)
    })
  })
  handle('resize-popover', (host, rawHeight) => {
    const entry = popoverByWindow.get(host)
    if (!entry || host.isDestroyed()) return
    const width = entry.context.popover === 'viewport' ? 236 : entry.context.popover === 'prompt' ? PROMPT_WIDTH : 356
    const height = Math.max(96, Math.min(440, Math.round(z.number().finite().parse(rawHeight))))
    if (entry.context.popover === 'prompt' && !entry.parent.isDestroyed()) {
      host.setBounds(centerPromptBounds(entry.parent, width, height))
      return
    }
    host.setContentSize(width, height)
  })
  handle('open-extension-popup', async (host, slot, page, extensionId, anchorX) => {
    const popover = popoverByWindow.get(host)
    const target = targetFor(host, slot, page)
    const owner = popover?.parent ?? host
    if (popover) closeToolbarPopover(owner)
    await openExtensionPopup(
      owner,
      target.slot_id,
      target.page_id,
      z.string().min(1).parse(extensionId),
      z.number().finite().optional().parse(anchorX)
    )
  })
  handle('open-extension-options', async (host, slot, page, extensionId) => {
    const popover = popoverByWindow.get(host)
    const target = targetFor(host, slot, page)
    const owner = popover?.parent ?? host
    if (popover) closeToolbarPopover(owner)
    await service.openHumanExtensionPage(
      owner,
      target.slot_id,
      target.page_id,
      z.string().min(1).parse(extensionId),
      'options',
      windowArea(owner)
    )
  })
  handle('open-settings-from-popover', (host, rawSection) => {
    const popover = popoverByWindow.get(host)
    if (popover) closeToolbarPopover(popover.parent)
    const section = z.enum(['extensions', 'plugins', 'mcp', 'production', 'workspace', 'ui', 'media', 'help', 'about']).optional().parse(rawSection) ?? 'extensions'
    if (!window.isDestroyed()) {
      window.show()
      window.focus()
      window.webContents.send('desk:open-settings', section)
    }
  })
  handle('tab-menu', (host, slot, page, rawX, rawY) => {
    const target = targetFor(host, slot, page)
    const snap = service.snapshot(true, host)
    const slotState = snap.slots.find((item) => item.slot_id === target.slot_id)
    if (!slotState || slotState.pages.length === 0) return null
    const x = z.number().finite().optional().parse(rawX)
    const y = z.number().finite().optional().parse(rawY)
    return new Promise<string | null>((resolveChoice) => {
      let settled = false
      const done = (value: string | null) => {
        if (!settled) { settled = true; resolveChoice(value) }
      }
      const copy = mt()
      const items: Electron.MenuItemConstructorOptions[] = slotState.pages.map((item, idx) => {
        const rawTitle = item.url === 'about:blank' ? copy.blankPage : item.title || (!item.url ? copy.blankPage : idx ? copy.previewTab : copy.mainPageTab)
        const clipped = rawTitle.length > 36 ? rawTitle.slice(0, 35) + '…' : rawTitle
        const isAi = Boolean(slotState.automation_active && slotState.automation_page_id === item.page_id)
        const label = `${String(idx + 1).padStart(2, '0')} · ${clipped}${isAi ? copy.aiAutoTag : ''}`
        return {
          label,
          type: 'checkbox',
          checked: item.page_id === target.page_id,
          enabled: item.ready,
          click: () => done(item.page_id)
        }
      })
      const menu = Menu.buildFromTemplate(items)
      menu.popup({
        window: host,
        ...(x !== undefined && y !== undefined ? { x: Math.round(x), y: Math.round(y) } : {}),
        callback: () => done(null)
      })
    })
  })
  handle('extension-menu', (host, slot, page, rawExtensionId) => {
    const target = targetFor(host, slot, page)
    const extensionId = z.string().min(1).optional().parse(rawExtensionId)
    const list = service.extensions(target.slot_id).map(enrichExtension).sort((left, right) => left.name.localeCompare(right.name))
    if (!list.length) return
    const openPopup = (ext: BrowserExtension) => {
      void openExtensionPopup(host, target.slot_id, target.page_id, ext.id).catch(logError)
    }
    const openOptions = (ext: BrowserExtension) => {
      void service.openHumanExtensionPage(host, target.slot_id, target.page_id, ext.id, 'options', windowArea(host)).catch(logError)
    }
    const togglePin = (ext: BrowserExtension) => {
      if (!ext.store_id) return
      void updateExtension(ext.store_id, { pinned: !ext.pinned }).catch(logError)
    }
    const copy = mt()
    let template: Electron.MenuItemConstructorOptions[]
    if (extensionId) {
      const ext = list.find((item) => item.id === extensionId)
      if (!ext) return
      template = [
        { label: `${ext.name}  v${ext.version}`, enabled: false },
        { type: 'separator' },
        ...(ext.has_popup ? [{ label: copy.extOpenPopup, click: () => openPopup(ext) }] : []),
        ...(ext.has_options ? [{ label: copy.extOptions, click: () => openOptions(ext) }] : []),
        ...(ext.store_id ? [
          { type: 'separator' as const },
          { label: ext.pinned ? copy.extUnpin : copy.extPin, click: () => togglePin(ext) }
        ] : [])
      ]
    } else {
      template = list.map((ext) => {
        const submenu: Electron.MenuItemConstructorOptions[] = [
          ...(ext.has_popup ? [{ label: copy.extOpenPopup, click: () => openPopup(ext) }] : []),
          ...(ext.has_options ? [{ label: copy.extOptions, click: () => openOptions(ext) }] : []),
          ...(ext.store_id ? [
            ...((ext.has_popup || ext.has_options) ? [{ type: 'separator' as const }] : []),
            { label: copy.extPin, type: 'checkbox' as const, checked: Boolean(ext.pinned), click: () => togglePin(ext) }
          ] : [])
        ]
        if (submenu.length > 0) {
          return {
            label: `${ext.name}  v${ext.version}${ext.pinned ? copy.extPinnedSuffix : ''}`,
            submenu
          }
        }
        return { label: `${ext.name}  v${ext.version}${copy.extEnabledSuffix}`, enabled: false }
      })
    }
    return new Promise<void>((resolve) => {
      Menu.buildFromTemplate(template).popup({ window: host, callback: () => resolve() })
    })
  })
  handle('downloads', () => downloads.list().map(toDownloadInfo))
  async function installDownload(id: string) {
    const record = downloads.get(id)
    if (!record || record.state !== 'completed' || record.extension !== 'recognized') {
      throw new Error('这条下载记录中没有可安装的扩展。')
    }
    if (record.installation?.state === 'installing' || record.installation?.state === 'installed') return
    downloads.setInstallation(id, { state: 'installing' })
    try {
      await installExtension(record.save_path)
      downloads.setInstallation(id, { state: 'installed' })
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      const message = code === 'ENOENT' ? '找不到下载文件，请放回下载目录或重新下载。'
        : code ? '无法读取或保存扩展文件。'
        : error instanceof Error ? error.message : '安装扩展失败。'
      downloads.setInstallation(id, { state: 'failed', message: message.slice(0, 180) })
    }
  }
  handle('download-action', async (host, rawAction, rawId) => {
    const action = z.enum(['open', 'reveal', 'install', 'folder', 'cancel']).parse(rawAction)
    const popover = popoverByWindow.get(host)
    if (action === 'folder') {
      if (popover) closeToolbarPopover(popover.parent)
      await shell.openPath(downloads.directory)
      return
    }
    const id = z.string().min(1).parse(rawId)
    if (action === 'cancel') {
      downloads.cancel(id)
      return
    }
    if (action === 'install') return installDownload(id)
    const record = downloads.get(id)
    if (!record) return
    if (action === 'open') {
      if (popover) closeToolbarPopover(popover.parent)
      await shell.openPath(record.save_path)
    } else if (action === 'reveal') {
      if (popover) closeToolbarPopover(popover.parent)
      shell.showItemInFolder(record.save_path)
    }
  })
  handle('download-menu', (host) => {
    const template = downloads.menuTemplate({
      openFile: (filePath) => { void shell.openPath(filePath).catch(logError) },
      revealFile: (filePath) => { shell.showItemInFolder(filePath) },
      openFolder: () => { void shell.openPath(downloads.directory).catch(logError) },
      installExtension: (id) => {
        void installDownload(id).then(async () => {
          const result = downloads.get(id)?.installation
          if (result?.state === 'failed' && !host.isDestroyed()) {
            const copy = mt()
            await showNagiPrompt(host, {
              tone: 'error',
              title: copy.extInstallFailed,
              message: copy.extInstallFailed,
              detail: result.message,
              confirmLabel: copy.gotIt
            })
          }
        }).catch(logError)
      }
    })
    return new Promise<void>((resolve) => {
      Menu.buildFromTemplate(template).popup({ window: host, callback: () => resolve() })
    })
  })
  const currentAddress = (host: BrowserWindow, slot: unknown, page: unknown) => {
    const target = targetFor(host, slot, page)
    const address = service.page(target.slot_id, target.page_id).contents.getURL()
    return webUrl.safeParse(address).success ? address : ''
  }
  handle('copy-address', (host, slot, page) => {
    const address = currentAddress(host, slot, page)
    if (address) clipboard.writeText(address)
  })
  handle('address-menu', (host, slot, page) => {
    const initial = currentAddress(host, slot, page)
    const blank = !initial && service.page(targetFor(host, slot, page).slot_id, targetFor(host, slot, page).page_id).contents.getURL() === 'about:blank'
    if (!initial && !blank) return null
    const copy = mt()
    return new Promise<string | null>((resolve) => {
      let selected: string | null = null
      Menu.buildFromTemplate([
        { label: copy.copyUrl, enabled: Boolean(initial), click: () => {
          try { const address = currentAddress(host, slot, page); if (address) clipboard.writeText(address) } catch { /* Page closed. */ }
        } },
        { label: copy.editUrl, click: () => {
          try { selected = currentAddress(host, slot, page) } catch { /* Page closed. */ }
        } }
      ]).popup({ window: host, callback: () => resolve(selected) })
    })
  })
  handle('navigate', (host, slot, page, url) => {
    const target = targetFor(host, slot, page)
    return service.navigateHumanPage(host, target.slot_id, target.page_id, webUrl.parse(url))
  })
  handle('browser-action', (host, slot, page, action) => {
    const target = targetFor(host, slot, page)
    return service.actOnHumanPage(host, target.slot_id, target.page_id, z.enum(['back', 'forward', 'reload']).parse(action))
  })
  handle('takeover', (host, slot, page, region) => {
    const target = targetFor(host, slot, page)
    const requested = area(host, region)
    if (seatWindows.get(target.slot_id)?.attachToOverview && desktopWindows.get(host) && !window.isDestroyed() &&
        !service.snapshot(true, host).takeover) {
      fitSeatWindow(host, service.page(target.slot_id, target.page_id).viewportState(), window)
    }
    return service.takeover(target.slot_id, target.page_id, desktopWindows.get(host) ? windowArea(host) : requested, host)
      .then(() => { if (desktopWindows.get(host) && !host.isDestroyed()) host.setAspectRatio(0) })
  })
  handle('choose', (host, slot, page, region) => {
    const target = targetFor(host, slot, page)
    return service.selectHumanPage(target.slot_id, target.page_id, area(host, region), host)
  })
  handle('release', async (host) => {
    const active = desktopWindows.get(host) && service.snapshot(true, host).takeover
    const frame = active && service.page(active.slot_id, active.page_id).viewport
    await service.release(host)
    if (frame && !host.isDestroyed() && !service.snapshot(true, host).takeover) {
      const besideOverview = seatWindows.get(active.slot_id)?.attachToOverview && !window.isDestroyed()
      fitSeatWindow(host, frame, besideOverview ? window : undefined)
    }
  })
  handle('resize', (host, region) => service.resize(area(host, region), host))
  handle('set-viewport', (host, mode, scale, size) => {
    const owner = popoverByWindow.get(host)?.parent ?? host
    return service.setViewport(
      owner,
      z.enum(['fixed', 'adaptive']).parse(mode),
      scale === undefined ? undefined : z.union([z.literal('fit'), z.literal('fill'), z.number().min(0.25).max(3)]).parse(scale),
      size === undefined ? undefined : z.object({
        width: z.number().int().min(320).max(3840),
        height: z.number().int().min(240).max(2160)
      }).parse(size)
    )
  })
  const recordingTargetSchema = z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('window'),
      surface: z.enum(['whole', 'overview']).optional(),
      name: z.string().min(1).max(220).optional(),
      label: z.string().max(64).optional(),
      extension: z.enum(['mp4', 'webm']).optional()
    }),
    z.object({
      kind: z.enum(['page', 'seat_window']),
      name: z.string().min(1).max(220).optional(),
      slotId: z.string().min(1),
      pageId: z.string().min(1),
      label: z.string().max(64).optional(),
      extension: z.enum(['mp4', 'webm']).optional()
    })
  ])
  handle('recording-start', async (host, rawTarget) => {
    if (popoverByWindow.has(host)) throw new Error('请在主窗口或席位窗口中录制。')
    const parsed = recordingTargetSchema.parse(rawTarget)
    if (parsed.kind !== 'page') {
      let source = host
      if (parsed.kind === 'seat_window') {
        overviewOnly(host)
        const target = targetFor(host, parsed.slotId, parsed.pageId)
        let seat = seatWindows.get(target.slot_id)
        if (!seat || seat.host.isDestroyed()) {
          await openSeatWindow(target.slot_id, target.page_id, false, host, 'inactive')
          seat = seatWindows.get(target.slot_id)
        }
        if (!seat || seat.host.isDestroyed()) throw new Error('席位窗口不可用。')
        source = seat.host
        if (source.isMinimized()) source.restore()
        if (!source.isVisible()) source.showInactive()
      }
      const bounds = source.getContentBounds()
      const display = screen.getDisplayMatching(source.getBounds())
      const dpr = Math.min(2, Math.max(1, display.scaleFactor || 1))
      const overviewCanvas = parsed.kind === 'window' && source === window &&
        (parsed.surface ? parsed.surface === 'overview' : activeWindowLayout !== 'split')
      const canvasScale = Math.min(dpr, 2560 / bounds.width, 1600 / bounds.height)
      return recordingManager.begin(host, source.webContents, {
        windowSource: overviewCanvas ? undefined : source,
        captureMode: overviewCanvas ? 'canvas' : undefined,
        name: parsed.name,
        label: parsed.label ?? (host === window ? (activeWindowLayout === 'split' ? 'Nagi' : '总览') : '席位窗口'),
        width: overviewCanvas ? 2 * Math.round(bounds.width * canvasScale / 2) : Math.max(1920, Math.round(bounds.width * dpr)),
        height: overviewCanvas ? 2 * Math.round(bounds.height * canvasScale / 2) : Math.max(1080, Math.round(bounds.height * dpr)),
        extension: parsed.extension
      })
    }
    const target = targetFor(host, parsed.slotId, parsed.pageId)
    const page = service.page(target.slot_id, target.page_id)
    if (!page.ready) throw new Error('页面尚未就绪，暂无法录制。')
    return recordingManager.begin(host, page.contents, {
      name: parsed.name,
      label: parsed.label ?? '页面',
      width: page.viewport.width,
      height: page.viewport.height,
      extension: parsed.extension,
      captureMode: 'canvas'
    })
  })
  const recordingFrameReads = new Set<string>()
  handle('recording-frame', async (host, slot, page) => {
    if (slot === undefined && page === undefined) {
      overviewOnly(host)
      const frame = await host.webContents.capturePage(undefined, { stayHidden: true })
      return frame.isEmpty() ? null : frame.toJPEG(90)
    }
    const target = targetFor(host, slot, page)
    if (recordingFrameReads.has(target.page_id)) return null
    const targetPage = service.page(target.slot_id, target.page_id)
    if (!targetPage.ready || targetPage.contents.isDestroyed()) return null
    recordingFrameReads.add(target.page_id)
    try {
      return await targetPage.thumbnail(2560)
    } catch {
      return null
    } finally {
      recordingFrameReads.delete(target.page_id)
    }
  })
  handle('recording-chunk', (host, rawId, rawChunk) => {
    const id = z.string().uuid().parse(rawId)
    const bytes = rawChunk instanceof Uint8Array
      ? rawChunk
      : ArrayBuffer.isView(rawChunk)
        ? new Uint8Array(rawChunk.buffer, rawChunk.byteOffset, rawChunk.byteLength)
        : rawChunk instanceof ArrayBuffer
          ? new Uint8Array(rawChunk)
          : null
    if (!bytes) throw new Error('无效的视频数据分片。')
    return recordingManager.append(host, id, bytes)
  })
  handle('recording-finish', (host, rawId, duration) => recordingManager.finish(host, z.string().uuid().parse(rawId), z.number().finite().nonnegative().parse(duration)))
  handle('recording-cancel', (host, rawId) => recordingManager.cancel(host, z.string().uuid().parse(rawId)))
  handle('recording-action', (_host, rawAction, rawPath) =>
    recordingManager.action(
      z.enum(['reveal', 'open', 'folder']).parse(rawAction),
      rawPath === undefined ? undefined : z.string().min(1).parse(rawPath)
    )
  )
  handle('capture-screenshot', async (host, slot, page) => {
    const target = targetFor(host, slot, page)
    const targetPage = service.page(target.slot_id, target.page_id)
    if (!targetPage.ready || targetPage.contents.isDestroyed()) throw new Error('页面暂不可用')
    const { geometry, data } = await targetPage.screenshot()
    const slotInfo = service.snapshot(true, host).slots.find((item) => item.slot_id === target.slot_id)
    const rawSlug = (slotInfo?.profile_id || 'page').replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'page'
    const saved = await saveScreenshot(screenshotDirectory, data, undefined, `nagi-${rawSlug}-${geometry.width}x${geometry.height}`)
    return { ...saved, width: geometry.width, height: geometry.height }
  })
  handle('screenshot-action', async (_host, rawAction, rawPath) => {
    const action = z.enum(['reveal', 'open', 'folder']).parse(rawAction)
    await mkdir(screenshotDirectory, { recursive: true })
    if (action === 'folder') {
      const err = await shell.openPath(screenshotDirectory)
      if (err) throw new Error(err)
      return
    }
    const targetPath = resolve(z.string().min(1).parse(rawPath))
    const root = resolve(screenshotDirectory)
    const norm = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value
    if (norm(targetPath) !== norm(root) && !norm(targetPath).startsWith(norm(root + sep))) throw new Error('无效的截图路径')
    if (action === 'reveal') {
      shell.showItemInFolder(targetPath)
      return
    }
    const err = await shell.openPath(targetPath)
    if (err) throw new Error(err)
  })
  const listMedia = async (kind: 'screenshot' | 'recording') => {
    const dir = kind === 'screenshot' ? screenshotDirectory : recordingDirectory
    const exts = kind === 'screenshot' ? ['.png', '.jpg', '.jpeg', '.webp'] : ['.mp4', '.webm']
    let names: string[]
    try { names = await readdir(dir) } catch { return [] }
    const items = await Promise.all(names
      .filter((name) => exts.some((ext) => name.toLowerCase().endsWith(ext)))
      .map(async (filename) => {
        const filePath = join(dir, filename)
        try {
          const info = await lstat(filePath)
          if (!info.isFile()) return null
          return { kind, filename, path: filePath, bytes: info.size, mtime_ms: info.mtimeMs }
        } catch {
          return null
        }
      }))
    return items.filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => b.mtime_ms - a.mtime_ms)
  }
  handle('media-list', (_host, rawKind) => listMedia(z.enum(['screenshot', 'recording']).parse(rawKind)))
  handle('media-delete', async (_host, rawKind, rawPath) => {
    const kind = z.enum(['screenshot', 'recording']).parse(rawKind)
    const dir = kind === 'screenshot' ? screenshotDirectory : recordingDirectory
    const targetPath = resolve(z.string().min(1).parse(rawPath))
    const root = resolve(dir)
    const norm = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value
    if (norm(targetPath) === norm(root) || !norm(targetPath).startsWith(norm(root + sep))) throw new Error('无效的文件路径')
    await unlink(targetPath).catch(() => undefined)
    return listMedia(kind)
  })
  handle('recording-command-result', (_host, rawRequestId, rawResult) => {
    const requestId = z.string().uuid().parse(rawRequestId)
    const pending = pendingRecordingCommands.get(requestId)
    if (!pending) return
    pendingRecordingCommands.delete(requestId)
    clearTimeout(pending.timer)
    const result = rawResult as RecordingCommandResult | undefined
    if (result?.ok) pending.resolve(result.data)
    else pending.reject(new Error(result?.error || '窗口录制命令执行失败。'))
  })

  window.on('close', (event) => {
    if (!quitting) {
      event.preventDefault()
      window.hide()
      void service.release().catch(console.error)
    }
  })
  await loadWindow(window)
  if (windowMode === 'inactive') window.showInactive()
  else if (windowMode === 'active') window.show()
  // 启动显示策略只用于冷启动；用户随后点击 Dock 时应能打开原窗口。
  app.on('activate', (_event, hasVisibleWindows) => {
    if (!hasVisibleWindows || !window.isVisible() || window.isMinimized()) {
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
    }
  })
  const temporary = readyFile + '.' + process.pid
  try {
    await writeFile(temporary, JSON.stringify({ url: connection.url, pid: process.pid, version: app.getVersion() }), { mode: 0o600 })
    await rename(temporary, readyFile)
  } finally {
    await unlink(temporary).catch(() => undefined)
  }
}

if (!lock) {
  app.quit()
} else if (macPolicy && !macPolicy.allowPrimary) {
  // 原理：有运行中的桌面时，带覆盖参数的请求仍可转发。它不能冷启动一个自定义资料实例。
  console.error('静航首启仅允许 macOS 当前用户的默认资料和监听配置。')
  app.exit(1)
} else {
  app.on('second-instance', (_event, argv, _workingDirectory, details) => {
    const repeated = details as { windowMode?: string }
    const requested = repeated.windowMode === 'background' || repeated.windowMode === 'inactive' ||
      repeated.windowMode === 'active' ? repeated.windowMode : displayMode(argv)
    if (requested === 'background') return
    windowMode = requested
    if (requested === 'inactive') desk?.showInactive()
    else {
      if (desk?.isMinimized()) desk.restore()
      desk?.show()
      desk?.focus()
    }
  })
  process.on('SIGTERM', () => app.quit())
  app.on('before-quit', (event) => {
    if (quitting || !slots) return
    event.preventDefault()
    quitting = true
    listener?.close()
    void (async () => {
      await stopWindowRecorders?.()
      await recordings?.dispose()
      await slots?.shutdown()
      await harness?.close()
      if (readyFile) await unlink(readyFile).catch(() => undefined)
      if (pendingMacUpdate) {
        try {
          const { zipPath, stagingDir, stagedApp, targetApp } = pendingMacUpdate
          const script = [
            'pid="$1"; staged="$2"; target="$3"; stage_dir="$4"; zip_file="$5"',
            'i=0',
            'while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 75 ]; do sleep 0.2; i=$((i + 1)); done',
            'backup="${target}.old.$$"',
            'if mv "$target" "$backup" 2>/dev/null; then',
            '  if mv "$staged" "$target" 2>/dev/null || ditto "$staged" "$target" 2>/dev/null; then',
            '    rm -rf "$backup" "$stage_dir" "$zip_file"',
            '    xattr -dr com.apple.quarantine "$target" 2>/dev/null || true',
            '    open -n "$target" || open -a "$target"',
            '  else',
            '    rm -rf "$target" 2>/dev/null',
            '    mv "$backup" "$target" 2>/dev/null',
            '    open -n "$target" || open -a "$target"',
            '  fi',
            'else',
            '  rm -rf "$stage_dir" 2>/dev/null',
            '  open -R "$zip_file"',
            'fi'
          ].join('\n')
          const child = spawn('/bin/sh', ['-c', script, 'nagi-mac-updater', String(process.pid), stagedApp, targetApp, stagingDir, zipPath], {
            detached: true,
            stdio: 'ignore'
          })
          await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
          child.unref()
        } catch (error) {
          dialog.showErrorBox('无法完成 Nagi 自动更新', String(error))
          app.relaunch()
        }
      }
      if (pendingInstaller) {
        try {
          const child = spawn(pendingInstaller, ['/S', '--updated', '--force-run'], { detached: true, windowsHide: true, stdio: 'ignore' })
          await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
          child.unref()
        } catch (error) {
          dialog.showErrorBox('无法启动 Nagi 更新', String(error))
          app.relaunch()
        }
      }
      app.exit(0)
    })()
  })
  void app.whenReady().then(run).catch(async (error: Error) => {
    await logError(error)
    listener?.close()
    await harness?.close().catch(logError)
    app.exit(1)
  })
}
