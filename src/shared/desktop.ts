import type { ProjectTask } from './project-tasks'
import type { Area, Connection, DeskState, SlotState, StartRequest } from './contracts'
import type { PackShareTransportStatus, PackSummary, ToolDisableRule } from '../packs/types'
import type { LanRole, LanShareState } from '../packs/types'
import type { PackArchiveImport, PackArchivePreview } from '../packs/product'
import type { DirectShareCommand, DirectShareResult } from './direct-share-settings'

export type { PackShareTransportStatus, PackSummary, ToolDisableRule }

export const browserToolbarHeight = 90
export type UpdateState = {
  versions?: { version: string; notes: string }[]
  current: string; latest?: string; installable: boolean; received: number; total?: number; speed?: number; retrying?: number; error?: string;
  phase: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'installing' | 'error'
}
export const browserFrameInset = 5
export const browserChromeSize = {
  width: 2 * browserFrameInset,
  height: browserToolbarHeight + browserFrameInset
}

export function browserPageBounds(width: number, height: number): Area {
  return { x: browserFrameInset, y: browserToolbarHeight,
    width: Math.max(1, width - browserChromeSize.width),
    height: Math.max(1, height - browserChromeSize.height) }
}
export type BrowserExtension = {
  id: string
  name: string
  version: string
  path?: string
  store_id?: string
  pinned?: boolean
  icon_data_url?: string
  has_popup?: boolean
  has_options?: boolean
}
export type InstalledExtensionInfo = {
  id: string
  name: string
  version: string
  enabled: boolean
  pinned: boolean
  icon_data_url?: string
  has_popup?: boolean
  has_options?: boolean
  has_new_tab?: boolean
}
export type ChromeExtensionCandidate = { chrome_id: string; name: string; version: string; path: string; icon_data_url?: string }
export type DownloadInfo = {
  id: string
  filename: string
  received_bytes: number
  total_bytes: number
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted'
  extension?: 'checking' | 'recognized' | 'other' | 'unreadable'
  installation?: { state: 'installing' | 'installed' | 'failed'; message?: string }
}
export type BrowserAction = 'back' | 'forward' | 'reload'
export type WorkflowPlugin = {
  id: string; name: string; number: string; version?: string
  tools: string[]; status: 'ready' | 'previous_version_active' | 'unavailable'
}
export type SettingsSection = 'plugins' | 'extensions' | 'mcp' | 'production' | 'connectors' | 'workspace' | 'ui' | 'media' | 'help' | 'about'
export type ProductionUser = {id:string;username:string;enabled:boolean}
export type ProductionUserAction = {op:'list'} | {op:'create';username:string;password:string} | {op:'enable'|'disable'|'revoke'|'sessions';id:string} | {op:'revoke-session';id:string;session:string}
export type ProductionStatus = {origin:string;mcpUrl:string;online:boolean;lastConnected?:string;issue:string;
  tasks:{id:string;resource:string;name:string}[];unknown:{id:string;task:string}[]}
export type PromptDialogContext = {
  popover: 'prompt'
  tone: 'info' | 'warning' | 'danger' | 'error'
  title: string
  subtitle?: string
  message: string
  detail?: string
  cancelLabel?: string
  confirmLabel: string
  confirmDanger?: boolean
  input?: { defaultValue?: string; placeholder?: string }
}
export type DesktopContext =
  | { slotId: string; pageId: string }
  | { popover: 'extensions'; slotId: string; pageId: string }
  | { popover: 'downloads' }
  | { popover: 'viewport'; slotId: string; pageId: string }
  | PromptDialogContext
  | null
export type ThemeMode = 'system' | 'light' | 'dark'
export type UiLanguage = 'zh' | 'en' | 'ja'
export type LayoutMode = 'multi' | 'split'
export type WindowLayoutOptions = { sidebarWidth?: number; animate?: boolean; maximize?: boolean }
export type WindowLayoutEvent = { mode: LayoutMode; sidebarWidth?: number }
export type DesktopPreferences = { temporary_start_url: string; personal_start_extension?: string; theme: ThemeMode; language?: UiLanguage; layout_mode?: LayoutMode }
export type DesktopPreferencesPatch = Omit<Partial<DesktopPreferences>, 'personal_start_extension'> & {
  personal_start_extension?: string | null
}
export type ExtensionSettingsPatch = { enabled?: boolean; pinned?: boolean }
export type RecordingTarget =
  | { kind: 'window'; surface?: 'whole' | 'overview'; name?: string; label?: string; extension?: 'mp4' | 'webm' }
  | { kind: 'seat_window'; slotId: string; pageId: string; name?: string; label?: string; extension?: 'mp4' | 'webm' }
  | { kind: 'page'; slotId: string; pageId: string; name?: string; label?: string; extension?: 'mp4' | 'webm' }
export type RecordingSessionInfo = {
  id: string
  capture_mode: 'tab' | 'canvas' | 'window'
  source_id: string
  width: number
  height: number
  filename: string
  path: string
}
export type RecordingSavedInfo = {
  id: string
  filename: string
  path: string
  bytes: number
  duration_ms: number
}
export type ScreenshotSavedInfo = {
  filename: string
  path: string
  width: number
  height: number
  bytes: number
}
export type MediaKind = 'screenshot' | 'recording'
export type MediaFileInfo = {
  kind: MediaKind
  filename: string
  path: string
  bytes: number
  mtime_ms: number
}
export type RecordingRemoteCommand =
  | { request_id: string; action: 'start'; target: RecordingTarget }
  | { request_id: string; action: 'stop'; recording_id?: string }
export type RecordingCommandResult =
  | { ok: true; data?: unknown }
  | { ok: false; error: string }

export interface Desktop {
  connectorState(): Promise<import('./connectors').ConnectorState>
  connectorAdmin(action:import('./connectors').ConnectorAdmin): Promise<unknown>
  productionStatus():Promise<ProductionStatus>
  productionPair(origin:string,code:string):Promise<unknown>
  productionUsers(action:ProductionUserAction):Promise<unknown>
  productionRelease(id:string):Promise<unknown>
  windows: boolean
  mac: boolean
  windowAction(action: 'state' | 'minimize' | 'maximize' | 'close'): Promise<boolean>
  context(): Promise<DesktopContext>
  state(): Promise<DeskState>
  projectTasks(): Promise<ProjectTask[]>
  subscribe(listener: (state: DeskState) => void): () => void
  preferences(): Promise<DesktopPreferences>
  settingsLayout(open: boolean): Promise<{ overviewWidth: number } | null>
  setWindowLayout(mode: LayoutMode, options?: WindowLayoutOptions): Promise<void>
  subscribeWindowLayout(listener: (event: WindowLayoutEvent) => void): () => void
  savePreferences(preferences: DesktopPreferencesPatch): Promise<DesktopPreferences>
  subscribePreferences(listener: (preferences: DesktopPreferences) => void): () => void
  resolvedTheme(): Promise<'light' | 'dark'>
  subscribeTheme(listener: (theme: 'light' | 'dark') => void): () => void
  connection(): Promise<Pick<Connection, 'url'> & { fallback?: { preferred: number; actual: number } }>
  copyConnection(format?: 'json' | 'toml'): Promise<void>
  aiHelp(copy?: boolean): Promise<string>
  extensions(slotId: string): Promise<BrowserExtension[]>
  workflowPlugins(): Promise<WorkflowPlugin[]>
  openWorkflowDirectory(): Promise<void>
  capabilityPacks(): Promise<{ directory: string; platforms: string[]; packs: PackSummary[]; transports: PackShareTransportStatus[] }>
  lanShare(): Promise<LanShareState>
  updateState(): Promise<UpdateState>
  checkUpdate(): Promise<UpdateState>
  installUpdate(version: string): Promise<boolean>
  cancelUpdate(): Promise<UpdateState>
  subscribeUpdate(listener: (state: UpdateState) => void): () => void
  setLanShare(role: LanRole, packId?: string): Promise<LanShareState>
  receiveLanPack(offerId: string, code: string): Promise<{ pack: PackSummary; counted: boolean }>
  subscribeDirectShareCommand(listener: (command: DirectShareCommand) => void): () => void
  reportDirectShareResult(id: string, result: DirectShareResult): Promise<void>
  reloadCapabilityPacks(): Promise<PackSummary[]>
  toggleCapabilityPack(id: string, enabled: boolean): Promise<PackSummary[]>
  setCapabilityToolRule(toolName: string, rule: ToolDisableRule | null): Promise<PackSummary[]>
  uninstallCapabilityPack(id: string): Promise<PackSummary[]>
  importCapabilityPack(): Promise<PackSummary | null>
  exportCapabilityPack(id: string): Promise<{ path: string; sha256: string; packId: string; version: string } | null>
  exportProduct(productId: string, packIds: string[]): Promise<{ path: string } | null>
  previewProductImport(): Promise<{ ticket: string; preview: PackArchivePreview } | null>
  confirmProductImport(ticket: string, activatePackIds?: string[]): Promise<PackArchiveImport & { counted?: boolean }>
  cancelProductImport(ticket: string): Promise<void>
  shareProduct(productId: string, packIds: string[]): Promise<LanShareState>
  previewLanProduct(offerId: string, code: string): Promise<{ ticket: string; preview: PackArchivePreview }>
  p2pExportBundle(productId: string, packIds: string[]): Promise<{
    kind: 'pack' | 'product'
    productId: string
    packId: string
    name: string
    version: string
    sha256: string
    bytes: Uint8Array
  }>
  p2pStageReceived(payload: {
    kind: 'pack' | 'product'
    expectedSha256: string
    bytes: Uint8Array
  }): Promise<
    | { kind: 'pack'; pack: PackSummary }
    | { kind: 'product'; review: { ticket: string; preview: PackArchivePreview } }
  >
  toolNotes(): Promise<Record<string, string>>
  setToolNote(toolName: string, note: string): Promise<Record<string, string>>
  openPacksDirectory(): Promise<void>
  installedExtensions(): Promise<InstalledExtensionInfo[]>
  pickAndInstallExtension(): Promise<InstalledExtensionInfo | null>
  discoverChromeExtensions(): Promise<ChromeExtensionCandidate[]>
  importChromeExtension(path: string): Promise<InstalledExtensionInfo>
  toggleExtension(id: string, enabled: boolean): Promise<InstalledExtensionInfo[]>
  pinExtension(id: string, pinned: boolean): Promise<InstalledExtensionInfo[]>
  removeExtension(id: string): Promise<InstalledExtensionInfo[]>
  subscribeExtensions(listener: () => void): () => void
  start(request: StartRequest): Promise<SlotState>
  startPersonal(url?: string): Promise<SlotState>
  prepareSearch(origin: string): Promise<void>
  openPersonalTab(slotId: string, pageId: string, area: Area, url: string): Promise<void>
  stop(slotId: string): Promise<void>
  viewFrame(slotId: string, pageId: string, thumbnail?: boolean): Promise<string | null>
  openSeat(slotId: string, pageId: string, takeover: boolean): Promise<void>
  closeSeat(): Promise<void>
  closeTab(slotId: string, pageId: string, area?: Area): Promise<string | null>
  tabMenu(slotId: string, pageId: string, x?: number, y?: number): Promise<string | null>
  openBlankTab(slotId: string, pageId: string, area: Area): Promise<void>
  extensionMenu(slotId: string, pageId: string, extensionId?: string): Promise<void>
  openExtensionsPopover(slotId: string, pageId: string, anchorX?: number): Promise<void>
  openExtensionPopup(slotId: string, pageId: string, extensionId: string, anchorX?: number): Promise<void>
  openExtensionOptions(slotId: string, pageId: string, extensionId: string): Promise<void>
  openSettingsFromPopover(section?: SettingsSection): Promise<void>
  subscribeOpenSettings(listener: (section: SettingsSection) => void): () => void
  resizePopover(height: number): Promise<void>
  resolvePrompt(confirmed: boolean, value?: string): Promise<void>
  downloads(): Promise<DownloadInfo[]>
  subscribeDownloads(listener: (items: DownloadInfo[]) => void): () => void
  downloadMenu(): Promise<void>
  openDownloadsPopover(anchorX?: number): Promise<void>
  openViewportPopover(slotId: string, pageId: string, anchorX?: number): Promise<void>
  downloadAction(action: 'open' | 'reveal' | 'install' | 'folder' | 'cancel', id?: string): Promise<void>
  copyAddress(slotId: string, pageId: string): Promise<void>
  addressMenu(slotId: string, pageId: string): Promise<string | null>
  navigate(slotId: string, pageId: string, url: string): Promise<void>
  browserAction(slotId: string, pageId: string, action: BrowserAction): Promise<void>
  takeover(slotId: string, pageId: string, area: Area): Promise<void>
  choosePage(slotId: string, pageId: string, area: Area): Promise<void>
  release(): Promise<void>
  resize(area: Area): Promise<void>
  setViewport(mode: 'fixed' | 'adaptive', scale?: number | 'fit' | 'fill', size?: { width: number; height: number }): Promise<void>
  startRecording(target: RecordingTarget): Promise<RecordingSessionInfo>
  recordingFrame(...target: [] | [slotId: string, pageId: string]): Promise<Uint8Array | null>
  writeRecordingChunk(id: string, chunk: Uint8Array): Promise<void>
  finishRecording(id: string, durationMs: number): Promise<RecordingSavedInfo>
  cancelRecording(id: string): Promise<void>
  recordingAction(action: 'reveal' | 'open' | 'folder', path?: string): Promise<void>
  captureScreenshot(slotId: string, pageId: string): Promise<ScreenshotSavedInfo>
  screenshotAction(action: 'reveal' | 'open' | 'folder', path?: string): Promise<void>
  listMediaFiles(kind: MediaKind): Promise<MediaFileInfo[]>
  deleteMediaFile(kind: MediaKind, path: string): Promise<MediaFileInfo[]>
  subscribeRecordingCommand(listener: (command: RecordingRemoteCommand) => void): () => void
  reportRecordingCommandResult(requestId: string, result: RecordingCommandResult): Promise<void>
  notifyRecordingReady(): void
}

declare global {
  interface Window { nagi: Desktop }
}
