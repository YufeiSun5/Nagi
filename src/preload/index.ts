import { contextBridge, ipcRenderer } from 'electron'
import type { Desktop, DownloadInfo, SettingsSection, UpdateState } from '../shared/desktop'
import type { DeskState } from '../shared/contracts'

const desktop: Desktop = {
  connectorState:()=>ipcRenderer.invoke('desk:connector-state'),
  connectorAdmin:action=>ipcRenderer.invoke('desk:connector-admin',action),
  productionStatus:()=>ipcRenderer.invoke('desk:production-status'),
  productionPair:(origin,code)=>ipcRenderer.invoke('desk:production-pair',origin,code),
  productionUsers:action=>ipcRenderer.invoke('desk:production-users',action),
  productionRelease:id=>ipcRenderer.invoke('desk:production-release',id),
  windows: process.platform === 'win32',
  mac: process.platform === 'darwin',
  windowAction: action => ipcRenderer.invoke('desk:window-action', action),
  context: () => ipcRenderer.invoke('desk:context'),
  state: () => ipcRenderer.invoke('desk:state'),
  projectTasks: () => ipcRenderer.invoke('desk:project-tasks'),
  subscribe: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: DeskState) => listener(state)
    ipcRenderer.on('desk:change', handler)
    return () => ipcRenderer.off('desk:change', handler)
  },
  preferences: () => ipcRenderer.invoke('desk:preferences'),
  settingsLayout: (open) => ipcRenderer.invoke('desk:settings-layout', open),
  setWindowLayout: (mode, options) => ipcRenderer.invoke('desk:window-layout', mode, options),
  subscribeWindowLayout: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value)
    ipcRenderer.on('desk:window-layout-changed', handler)
    return () => ipcRenderer.off('desk:window-layout-changed', handler)
  },
  savePreferences: (preferences) => ipcRenderer.invoke('desk:save-preferences', preferences),
  subscribePreferences: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, value: Awaited<ReturnType<Desktop['preferences']>>) => listener(value)
    ipcRenderer.on('desk:preferences-changed', handler)
    return () => ipcRenderer.off('desk:preferences-changed', handler)
  },
  resolvedTheme: () => ipcRenderer.invoke('desk:resolved-theme'),
  subscribeTheme: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, theme: 'light' | 'dark') => listener(theme)
    ipcRenderer.on('desk:theme', handler)
    return () => ipcRenderer.off('desk:theme', handler)
  },
  connection: () => ipcRenderer.invoke('desk:connection'),
  copyConnection: (format) => ipcRenderer.invoke('desk:copy-connection', format),
  aiHelp: (copy = false) => ipcRenderer.invoke('desk:ai-help', copy),
  extensions: (slotId) => ipcRenderer.invoke('desk:extensions', slotId),
  workflowPlugins: () => ipcRenderer.invoke('desk:workflow-plugins'),
  openWorkflowDirectory: () => ipcRenderer.invoke('desk:workflow-directory'),
  toolNotes: () => ipcRenderer.invoke('desk:tool-notes'),
  setToolNote: (tool,note) => ipcRenderer.invoke('desk:set-tool-note',tool,note),
  exportProduct: (productId,packIds) => ipcRenderer.invoke('desk:export-product',productId,packIds),
  previewProductImport: () => ipcRenderer.invoke('desk:preview-product-import'),
  confirmProductImport: (ticket,activatePackIds) => ipcRenderer.invoke('desk:confirm-product-import',ticket,activatePackIds),
  cancelProductImport: ticket => ipcRenderer.invoke('desk:cancel-product-import',ticket),
  shareProduct: (productId,packIds) => ipcRenderer.invoke('desk:share-product',productId,packIds),
  previewLanProduct: (offer,code) => ipcRenderer.invoke('desk:preview-lan-product',offer,code),
  p2pExportBundle: (productId, packIds) => ipcRenderer.invoke('desk:p2p-export-bundle', productId, packIds),
  p2pStageReceived: (payload) => ipcRenderer.invoke('desk:p2p-stage-received', payload),
  capabilityPacks: () => ipcRenderer.invoke('desk:capability-packs'),
  lanShare: () => ipcRenderer.invoke('desk:lan-share'),
  updateState: () => ipcRenderer.invoke('desk:update-state'),
  checkUpdate: () => ipcRenderer.invoke('desk:check-update'),
  installUpdate: version => ipcRenderer.invoke('desk:install-update', version),
  cancelUpdate: () => ipcRenderer.invoke('desk:cancel-update'),
  subscribeUpdate: listener => {
    const handler = (_event: Electron.IpcRendererEvent, state: UpdateState) => listener(state)
    ipcRenderer.on('desk:update-change', handler)
    return () => ipcRenderer.off('desk:update-change', handler)
  },
  setLanShare: (role, id) => ipcRenderer.invoke('desk:set-lan-share', role, id),
  receiveLanPack: (id, code) => ipcRenderer.invoke('desk:receive-lan-pack', id, code),
  subscribeDirectShareCommand: listener => {
    const handler = (_event: Electron.IpcRendererEvent, command: Parameters<typeof listener>[0]) => listener(command)
    ipcRenderer.on('desk:direct-share-command', handler)
    return () => ipcRenderer.off('desk:direct-share-command', handler)
  },
  reportDirectShareResult: (id, result) => ipcRenderer.invoke('desk:direct-share-result', id, result),
  reloadCapabilityPacks: () => ipcRenderer.invoke('desk:reload-capability-packs'),
  toggleCapabilityPack: (id, enabled) => ipcRenderer.invoke('desk:toggle-capability-pack', id, enabled),
  setCapabilityToolRule: (toolName, rule) => ipcRenderer.invoke('desk:set-capability-tool-rule', toolName, rule),
  uninstallCapabilityPack: (id) => ipcRenderer.invoke('desk:uninstall-capability-pack', id),
  importCapabilityPack: () => ipcRenderer.invoke('desk:import-capability-pack'),
  exportCapabilityPack: (id) => ipcRenderer.invoke('desk:export-capability-pack', id),
  openPacksDirectory: () => ipcRenderer.invoke('desk:open-packs-directory'),
  installedExtensions: () => ipcRenderer.invoke('desk:installed-extensions'),
  pickAndInstallExtension: () => ipcRenderer.invoke('desk:pick-install-extension'),
  discoverChromeExtensions: () => ipcRenderer.invoke('desk:discover-chrome-extensions'),
  importChromeExtension: (path) => ipcRenderer.invoke('desk:import-chrome-extension', path),
  toggleExtension: (id, enabled) => ipcRenderer.invoke('desk:toggle-extension', id, enabled),
  pinExtension: (id, pinned) => ipcRenderer.invoke('desk:pin-extension', id, pinned),
  removeExtension: (id) => ipcRenderer.invoke('desk:remove-extension', id),
  subscribeExtensions: (listener) => {
    const handler = () => listener()
    ipcRenderer.on('desk:extensions-changed', handler)
    return () => ipcRenderer.off('desk:extensions-changed', handler)
  },
  start: (request) => ipcRenderer.invoke('desk:start', request),
  startPersonal: (url) => ipcRenderer.invoke('desk:start-personal', url),
  prepareSearch: (origin) => ipcRenderer.invoke('desk:prepare-search', origin),
  openPersonalTab: (slotId, pageId, area, url) => ipcRenderer.invoke('desk:open-personal-tab', slotId, pageId, area, url),
  stop: (slotId) => ipcRenderer.invoke('desk:stop', slotId),
  viewFrame: (slotId, pageId, thumbnail) => ipcRenderer.invoke('desk:view-frame', slotId, pageId, thumbnail),
  openSeat: (slotId, pageId, takeover) => ipcRenderer.invoke('desk:open-seat', slotId, pageId, takeover),
  closeSeat: () => ipcRenderer.invoke('desk:close-seat'),
  openBlankTab: (slotId, pageId, area) => ipcRenderer.invoke('desk:open-blank-tab', slotId, pageId, area),
  closeTab: (slotId, pageId, area) => ipcRenderer.invoke('desk:close-tab', slotId, pageId, area),
  tabMenu: (slotId, pageId, x, y) => ipcRenderer.invoke('desk:tab-menu', slotId, pageId, x, y),
  extensionMenu: (slotId, pageId, extensionId) => ipcRenderer.invoke('desk:extension-menu', slotId, pageId, extensionId),
  openExtensionsPopover: (slotId, pageId, anchorX) =>
    ipcRenderer.invoke('desk:open-extensions-popover', slotId, pageId, anchorX),
  openExtensionPopup: (slotId, pageId, extensionId, anchorX) =>
    ipcRenderer.invoke('desk:open-extension-popup', slotId, pageId, extensionId, anchorX),
  openExtensionOptions: (slotId, pageId, extensionId) =>
    ipcRenderer.invoke('desk:open-extension-options', slotId, pageId, extensionId),
  openSettingsFromPopover: (section) => ipcRenderer.invoke('desk:open-settings-from-popover', section),
  subscribeOpenSettings: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, section: SettingsSection) => listener(section)
    ipcRenderer.on('desk:open-settings', handler)
    return () => ipcRenderer.off('desk:open-settings', handler)
  },
  resizePopover: (height) => ipcRenderer.invoke('desk:resize-popover', height),
  resolvePrompt: (confirmed, value) => ipcRenderer.invoke('desk:resolve-prompt', confirmed, value),
  downloads: () => ipcRenderer.invoke('desk:downloads'),
  subscribeDownloads: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, items: DownloadInfo[]) => listener(items)
    ipcRenderer.on('desk:downloads', handler)
    return () => ipcRenderer.off('desk:downloads', handler)
  },
  downloadMenu: () => ipcRenderer.invoke('desk:download-menu'),
  openDownloadsPopover: (anchorX) => ipcRenderer.invoke('desk:open-downloads-popover', anchorX),
  openViewportPopover: (slotId, pageId, anchorX) =>
    ipcRenderer.invoke('desk:open-viewport-popover', slotId, pageId, anchorX),
  downloadAction: (action, id) => ipcRenderer.invoke('desk:download-action', action, id),
  copyAddress: (slotId, pageId) => ipcRenderer.invoke('desk:copy-address', slotId, pageId),
  addressMenu: (slotId, pageId) => ipcRenderer.invoke('desk:address-menu', slotId, pageId),
  navigate: (slotId, pageId, url) => ipcRenderer.invoke('desk:navigate', slotId, pageId, url),
  browserAction: (slotId, pageId, action) => ipcRenderer.invoke('desk:browser-action', slotId, pageId, action),
  takeover: (slotId, pageId, area) => ipcRenderer.invoke('desk:takeover', slotId, pageId, area),
  choosePage: (slotId, pageId, area) => ipcRenderer.invoke('desk:choose', slotId, pageId, area),
  release: () => ipcRenderer.invoke('desk:release'),
  resize: (area) => ipcRenderer.invoke('desk:resize', area),
  setViewport: (mode, scale, size) => ipcRenderer.invoke('desk:set-viewport', mode, scale, size),
  startRecording: (target) => ipcRenderer.invoke('desk:recording-start', target),
  recordingFrame: (...target) => ipcRenderer.invoke('desk:recording-frame', ...target),
  writeRecordingChunk: (id, chunk) => ipcRenderer.invoke('desk:recording-chunk', id, chunk),
  finishRecording: (id, durationMs) => ipcRenderer.invoke('desk:recording-finish', id, durationMs),
  cancelRecording: (id) => ipcRenderer.invoke('desk:recording-cancel', id),
  recordingAction: (action, path) => ipcRenderer.invoke('desk:recording-action', action, path),
  captureScreenshot: (slotId, pageId) => ipcRenderer.invoke('desk:capture-screenshot', slotId, pageId),
  screenshotAction: (action, path) => ipcRenderer.invoke('desk:screenshot-action', action, path),
  listMediaFiles: (kind) => ipcRenderer.invoke('desk:media-list', kind),
  deleteMediaFile: (kind, path) => ipcRenderer.invoke('desk:media-delete', kind, path),
  subscribeRecordingCommand: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, command: Parameters<typeof listener>[0]) => listener(command)
    ipcRenderer.on('desk:recording-command', handler)
    return () => ipcRenderer.off('desk:recording-command', handler)
  },
  reportRecordingCommandResult: (requestId, result) =>
    ipcRenderer.invoke('desk:recording-command-result', requestId, result),
  notifyRecordingReady: () => ipcRenderer.send('desk:recording-ready')
}
contextBridge.exposeInMainWorld('nagi', desktop)
