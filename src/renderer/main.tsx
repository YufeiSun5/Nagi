import { noticeLabels } from '../browser/site-notice'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode, type RefObject } from 'react'
import { createRoot } from 'react-dom/client'
import type { DeskState, PageState, Platform, SlotState } from '../shared/contracts'
import { browserFrameInset, browserToolbarHeight, type BrowserAction, type BrowserExtension, type ChromeExtensionCandidate, type DesktopContext, type DesktopPreferences, type DesktopPreferencesPatch, type DownloadInfo, type InstalledExtensionInfo, type LayoutMode, type MediaFileInfo, type MediaKind, type PackShareTransportStatus, type PackSummary, type PromptDialogContext, type RecordingSavedInfo, type RecordingTarget, type ScreenshotSavedInfo, type SettingsSection, type ThemeMode, type ToolDisableRule, type UiLanguage, type WorkflowPlugin } from '../shared/desktop'
import { clampSplitSidebarWidth, overviewSettingsMinBesideWidth, overviewSettingsWidth } from '../shared/overview-layout'
import './style.css'
import { ProductionSettings } from './ProductionSettings'
import { ConnectorSettings } from './ConnectorSettings'
import { dictionaries, htmlLang, LanguageContext, useI18n } from './i18n'
import { productForPack } from '../packs/product'
import { LanReceivePanel, PackShareExportCard, useLanShare } from './LanPackSharing'
import { DirectShareProvider, P2PReceivePanel, useDirectShareSettings } from './DirectP2PSharing'
import { PackImportReview, type PendingPackImport } from './PackProductTransfer'
import { ToolNoteEditor } from './ToolNoteEditor'
import { InstalledPackGroups } from './InstalledPackGroups'
import { SoftwareUpdate, UpdateCheck, useSoftwareUpdate } from './SoftwareUpdate'
import { activityForSlot, ProjectTaskDrawer, ProjectTaskList, useProjectTasks, type SlotTaskActivity } from './ProjectTasks'
import { overviewProjectTasks } from '../shared/project-tasks'
import { WallpaperPicker, useWallpaper } from './WallpaperPicker'

const blank: DeskState = { slots: [], profiles: [], takeover: null }
const windowsDesktop = window.nagi.windows
document.documentElement.classList.toggle('windows', windowsDesktop)

// Sample the visible crop under each caption glyph, including after resizing the split view.
function matchCaptionContrast(image: HTMLImageElement | null) {
  if (!image) return
  const buttons = image.parentElement?.querySelectorAll<HTMLButtonElement>('.workspace-stage-win-controls button')
  if (!buttons?.length) return
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return
  const update = () => {
    const rect = image.getBoundingClientRect()
    if (!image.naturalWidth || !rect.width || !rect.height) return
    const scale = Math.max(rect.width / image.naturalWidth, rect.height / image.naturalHeight)
    buttons.forEach(button => {
      const box = button.getBoundingClientRect()
      const x = image.naturalWidth / 2 + (box.left + box.width / 2 - rect.left - rect.width / 2) / scale
      const y = image.naturalHeight / 2 + (box.top + box.height / 2 - rect.top - rect.height / 2) / scale
      ctx.fillStyle = getComputedStyle(image.parentElement!).backgroundColor
      ctx.fillRect(0, 0, 1, 1)
      ctx.drawImage(image, x - 8 / scale, y - 8 / scale, 16 / scale, 16 / scale, 0, 0, 1, 1)
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
      button.style.setProperty('--caption-ink', 0.299 * r + 0.587 * g + 0.114 * b > 130 ? '#111215' : '#fff')
    })
  }
  const observer = new ResizeObserver(update)
  observer.observe(image)
  image.addEventListener('load', update)
  return () => {
    observer.disconnect()
    image.removeEventListener('load', update)
    buttons.forEach(button => button.style.removeProperty('--caption-ink'))
  }
}

function WindowControls({ overview = false, onMaximize }: { overview?: boolean; onMaximize?: () => void }) {
  const { t } = useI18n()
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    const update = () => { void window.nagi.windowAction('state').then(setMaximized) }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  const maximizeLabel = maximized ? t.winRestore : t.winMaximize
  return <div className="window-controls" role="group" aria-label={t.winControls}>
    <button aria-label={t.winMinimize} title={overview ? t.winMinimizeTray : t.winMinimizeTip} onClick={() => void window.nagi.windowAction('minimize')}>
      <svg viewBox="0 0 16 16"><path d="M3 8.5h10" /></svg>
    </button>
    <button aria-label={maximizeLabel} title={maximizeLabel} onClick={() => {
      if (onMaximize) onMaximize()
      else void window.nagi.windowAction('maximize').then(setMaximized)
    }}>
      <svg viewBox="0 0 16 16">{maximized ? <path d="M5.5 4.5v-2h8v8h-2m-9-6h9v9h-9z" /> : <rect x="3.5" y="3.5" width="9" height="9" />}</svg>
    </button>
    <button aria-label={t.winClose} title={t.winCloseTip} onClick={() => void window.nagi.windowAction('close')}>
      <svg viewBox="0 0 16 16"><path d="m3.5 3.5 9 9m0-9-9 9" /></svg>
    </button>
  </div>
}
function slotTitle(slot: SlotState, lang: UiLanguage = 'zh') {
  if (!slot.automatic_title) return slot.profile_id
  const d = dictionaries[lang]
  const plat = slot.platform === 'wos' ? d.platformWos : d.platformWeb
  return lang === 'zh' ? `${plat}${d.seatLabel} ${slot.cell + 1}` : `${plat} ${d.seatLabel} ${slot.cell + 1}`
}

function hostLabel(url?: string) {
  if (!url || url === 'about:blank') return ''
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

function actualAccountLabel(slot: SlotState, lang: UiLanguage = 'zh') {
  const d = dictionaries[lang]
  if (slot.wos_identity_status === 'mismatch') {
    return slot.actual_account ? `${slot.actual_account} (${d.accountMismatch})` : d.accountMismatch
  }
  return slot.actual_account ?? d.unverified
}

const authenticationIssueLabels = {
  password_expired: '密码已过期，请由账号持有人更新本机凭据',
  account_locked: '平台账号已锁定',
  account_disabled: '平台账号已停用',
  invalid_credentials: '账号或密码校验失败',
  duplicate_login: '平台报告重复登录'
}

function activityLabel(slot: SlotState, ready?: boolean, lang: UiLanguage = 'zh') {
  const d = dictionaries[lang]
  if (slot.automation_active) return d.aiAutomating
  if (slot.controller === 'human') return slot.personal ? d.personalBrowser : d.sharedControl
  if (slot.controller === 'handover') return d.handingOver
  if (!ready) return d.notReady
  return d.standby
}

function BrandMark({ size = 18 }: { size?: number }) {
  return <svg className="brand-mark" width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <rect x="2.2" y="3.2" width="19.6" height="17.6" rx="4.2" stroke="currentColor" strokeWidth="1.75" opacity="0.92" />
    <line x1="2.7" y1="9.3" x2="21.3" y2="9.3" stroke="currentColor" strokeWidth="1.5" opacity="0.86" />
    <path d="M5.3 7.8V4.85h1.08l1.52 1.92V4.85h1.04V7.8H7.9L6.34 5.83V7.8H5.3Z" fill="var(--accent)" />
    <rect x="10.7" y="5.15" width="8.3" height="2.3" rx="1.15" fill="currentColor" opacity="0.82" />
    <path d="M12 10.9c.48 2.18 1.78 3.48 3.96 3.96-2.18.48-3.48 1.78-3.96 3.96-.48-2.18-1.78-3.48-3.96-3.96 2.18-.48 3.48-1.78 3.96-3.96Z" fill="var(--accent)" />
  </svg>
}

function normalizeAddress(raw: string) {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  return `https://${trimmed}`
}

function waitForReadyPage(slotId: string, pageId: string, timeoutMs = 15000): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      unsubscribe()
      resolve(value)
    }
    const inspect = (state: DeskState) => {
      const target = state.slots.find((item) => item.slot_id === slotId)
      if (!target) { finish(false); return }
      const page = target.pages.find((item) => item.page_id === pageId)
      if (page?.ready) finish(true)
    }
    const unsubscribe = window.nagi.subscribe(inspect)
    const timer = setTimeout(() => finish(false), timeoutMs)
    void window.nagi.state().then(inspect).catch(() => finish(false))
  })
}

function CreateSlot({ profiles, close, onOpenStarted }: {
  profiles: DeskState['profiles']; close(): void; onOpenStarted(slotId: string, pageId: string): Promise<void>
}) {
  const { t } = useI18n()
  const [mode, setMode] = useState<'new' | 'saved'>('new')
  const [saved, setSaved] = useState(profiles[0]?.profile_id ?? '')
  const [query, setQuery] = useState('')
  const [launchingId, setLaunchingId] = useState('')
  const [platform, setPlatform] = useState<Platform>('web')
  const [openNow, setOpenNow] = useState(true)
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState('')

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault()
        close()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, close])

  const filteredProfiles = query.trim() ? profiles.filter((item) => {
    const q = query.trim().toLowerCase()
    const platText = item.platform === 'wos' ? t.platformWos : t.platformWeb
    return item.profile_id.toLowerCase().includes(q)
      || item.platform.toLowerCase().includes(q)
      || platText.toLowerCase().includes(q)
  }) : profiles

  function selectPlatform(next: Platform) {
    setPlatform(next)
    setOpenNow(next !== 'wos')
  }

  async function launchSaved(profileId: string) {
    if (busy || !profileId) return
    setBusy(true)
    setLaunchingId(profileId)
    setFormError('')
    try {
      const started = await window.nagi.start({ profile_id: profileId })
      const page = rootPage(started)
      if (openNow && page) {
        const ready = page.ready || await waitForReadyPage(started.slot_id, page.page_id)
        if (ready) await onOpenStarted(started.slot_id, page.page_id)
      }
      close()
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
      setLaunchingId('')
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (mode === 'saved') {
      const targetId = filteredProfiles.some((item) => item.profile_id === saved)
        ? saved : filteredProfiles[0]?.profile_id ?? ''
      if (targetId) await launchSaved(targetId)
      return
    }
    const fields = new FormData(event.currentTarget)
    setBusy(true)
    setFormError('')
    try {
      const targetUrl = normalizeAddress(String(fields.get('url') ?? ''))
      if (!targetUrl) throw new Error(t.enterStartUrlErr)
      const width = Number(fields.get('width') || (platform === 'wos' ? 1920 : 1440))
      const height = Number(fields.get('height') || (platform === 'wos' ? 1080 : 900))
      const started = await window.nagi.start({
        profile_id: String(fields.get('profile')).trim(),
        automatic_title: false,
        platform,
        url: targetUrl,
        viewport: { width, height }
      })
      const page = rootPage(started)
      if (openNow && page) {
        const ready = page.ready || await waitForReadyPage(started.slot_id, page.page_id)
        if (ready) await onOpenStarted(started.slot_id, page.page_id)
      }
      close()
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  return <div className="shade" onClick={(event) => { if (event.target === event.currentTarget && !busy) close() }}>
    <form className="dialog create-dialog" onSubmit={submit}>
      <div className="dialog-header">
        <div>
          <h2>{t.startAiSlot}</h2>
          <p className="dialog-subtitle">{t.startAiSlotDesc}</p>
        </div>
        <button type="button" className="icon-button soft-close" aria-label={t.closeDialog} disabled={busy} onClick={close}><Icon name="close" /></button>
      </div>
      {profiles.length > 0 && <div className="segmented-control" role="tablist" aria-label={t.createModeAria}>
        <button type="button" role="tab" aria-selected={mode === 'new'} onClick={() => setMode('new')}>{t.createModeNew}</button>
        <button type="button" role="tab" aria-selected={mode === 'saved'} onClick={() => {
          setMode('saved')
          if (!saved && profiles[0]) setSaved(profiles[0].profile_id)
        }}>{t.createModeSaved(profiles.length)}</button>
      </div>}
      {mode === 'saved' && profiles.length > 0 ? <div className="saved-profile-panel">
        {profiles.length > 4 && <div className="profile-search">
          <Icon name="search" />
          <input type="text" value={query} autoFocus placeholder={t.searchProfilesPlaceholder}
            aria-label={t.searchProfilesAria}
            onChange={(event) => setQuery(event.target.value)} />
          {query && <button type="button" className="icon-button profile-search-clear" aria-label={t.clearSearch}
            onClick={() => setQuery('')}><Icon name="close" /></button>}
        </div>}
        {filteredProfiles.length > 0 ? <div className="saved-profile-list" role="radiogroup" aria-label={t.selectSavedProfileAria}>
          {filteredProfiles.map((item) => {
            const selected = saved === item.profile_id
            const launching = launchingId === item.profile_id
            return <div key={item.profile_id} className="saved-profile-option"
              role="radio" aria-checked={selected} tabIndex={0}
              onClick={() => setSaved(item.profile_id)}
              onDoubleClick={() => void launchSaved(item.profile_id)}
              onKeyDown={(event) => {
                if (event.key === ' ' || event.key === 'Enter') {
                  event.preventDefault()
                  if (selected && event.key === 'Enter') void launchSaved(item.profile_id)
                  else setSaved(item.profile_id)
                }
              }}>
              <span className="saved-profile-icon" data-platform={item.platform}>
                <Icon name={item.platform === 'wos' ? 'spark' : 'globe'} />
              </span>
              <div className="saved-profile-meta">
                <strong title={item.profile_id}>{item.profile_id}</strong>
                <span className="saved-profile-sub">
                  <span className="saved-profile-badge">{item.platform === 'wos' ? t.platformWos : t.platformWeb}</span>
                  <span className="saved-profile-host">{item.viewport.width}×{item.viewport.height}</span>
                </span>
              </div>
              <button type="button" className="saved-profile-go" disabled={busy}
                onClick={(event) => { event.stopPropagation(); void launchSaved(item.profile_id) }}>
                {launching ? t.launchingBtn : t.launchBtn}
              </button>
            </div>
          })}
        </div> : <div className="saved-profile-empty">
          <span>{t.noMatchingProfiles(query)}</span>
          <button type="button" className="btn-ghost" onClick={() => setQuery('')}>{t.clearFilter}</button>
        </div>}
      </div> : <div className="create-form-fields">
        <label>{t.slotNameLabel}<input name="profile" placeholder={t.slotNamePlaceholder} required maxLength={64} autoFocus /></label>
        <label>{t.startUrlLabel}<input name="url" type="text" placeholder={t.createStartUrlPlaceholder} required /></label>
        <details className="advanced-options">
          <summary>{t.moreSettingsSummary}</summary>
          <div className="advanced-body">
            <div className="field-block">
              <span className="field-label">{t.platformLabel}</span>
              <div className="segmented-control segmented-compact" role="radiogroup" aria-label={t.platformLabel}>
                <button type="button" role="radio" aria-checked={platform === 'web'} onClick={() => selectPlatform('web')}>{t.platformRegularWeb}</button>
                <button type="button" role="radio" aria-checked={platform === 'wos'} onClick={() => selectPlatform('wos')}>{t.platformWos}</button>
              </div>
            </div>
            <div className="dimensions" key={platform}>
              <label>{t.viewportWidthLabel}<input name="width" type="number" min={320} max={2560} readOnly={platform === 'wos'} defaultValue={platform === 'wos' ? 1920 : 1440} required /></label>
              <label>{t.viewportHeightLabel}<input name="height" type="number" min={240} max={1600} readOnly={platform === 'wos'} defaultValue={platform === 'wos' ? 1080 : 900} required /></label>
            </div>
          </div>
        </details>
      </div>}
      {formError && <p className="drawer-issue" role="alert">{formError}</p>}
      <div className="create-footer">
        <label className="inline-toggle">
          <input type="checkbox" checked={openNow} onChange={(event) => setOpenNow(event.target.checked)} />
          <span className="inline-toggle-track" aria-hidden="true" />
          <span>{t.openWindowAfterStart}</span>
        </label>
        <div className="actions">
          <button type="button" className="btn-ghost" disabled={busy} onClick={close}>{t.cancel}</button>
          <button className="btn-hero" disabled={busy || (mode === 'saved' && filteredProfiles.length === 0)}>
            {busy ? t.launchingEllipsis : openNow ? t.launchAndOpen : t.launchInBackground}
          </button>
        </div>
      </div>
    </form>
  </div>
}

const icons = {
  warning: <><path d="m10.3 4.3-8.1 14A1.8 1.8 0 0 0 3.8 21h16.4a1.8 1.8 0 0 0 1.6-2.7l-8.1-14a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4m0 3v.2"/></>,
  eye: <><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/></>,
  expand: <><path d="M13 4h7v7M20 4l-8 8M9 5H5v14h14v-4"/></>,
  settings: <><circle cx="12" cy="12" r="3"/><path d="m10 3-.7 2.2-2 .9-2.1-.8-2 3.4 1.6 1.5v2.4l-1.6 1.5 2 3.4 2.1-.8 2 .9L10 21h4l.7-2.2 2-.9 2.1.8 2-3.4-1.6-1.5v-2.4l1.6-1.5-2-3.4-2.1.8-2-.9L14 3Z"/></>,
  plus: <path d="M12 5v14M5 12h14"/>,
  minus: <path d="M5 12h14"/>,
  back: <path d="m12 5-7 7 7 7M5 12h14"/>,
  forward: <path d="m12 5 7 7-7 7m7-7H5"/>,
  reload: <path d="M20 5v5h-5m5 0a8 8 0 1 0 .1 4"/>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2"/></>,
  check: <path d="m5 12 4 4L19 6"/>,
  close: <path d="m6 6 12 12M6 18 18 6"/>,
  stop: <rect x="6" y="6" width="12" height="12" rx="1.5"/>,
  more: <><circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/></>,
  globe: <><circle cx="12" cy="12" r="8"/><ellipse cx="12" cy="12" rx="3.5" ry="8"/><path d="M4 12h16"/></>,
  windows: <><rect x="7" y="7" width="14" height="13" rx="2.5"/><path d="M17 4H5a2 2 0 0 0-2 2v10m4-5h14"/></>,
  return: <path d="m10 6-6 6 6 6m-6-6h12a3 3 0 0 1 3 3v3"/>,
  puzzle: <path d="M19.4 13.5a2 2 0 0 0 0-3h-1.4V7a2 2 0 0 0-2-2h-3.5V3.6a2 2 0 0 0-3 0V5H6a2 2 0 0 0-2 2v3.2h1.4a2 2 0 0 1 0 3.6H4V17a2 2 0 0 0 2 2h3.2v-1.4a2 2 0 0 1 3.6 0V19H16a2 2 0 0 0 2-2v-3.5Z"/>,
  terminal: <><path d="m5 8 4 4-4 4"/><path d="M12 16h7"/></>,
  layers: <><path d="m12 3 9 4.5-9 4.5-9-4.5L12 3Z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/></>,
  user: <><circle cx="12" cy="8" r="3.6"/><path d="M5.5 19.5c.8-3.3 3.4-5 6.5-5s5.7 1.7 6.5 5"/></>,
  spark: <path d="M12 3.5 14.2 9.8 20.5 12l-6.3 2.2L12 20.5l-2.2-6.3L3.5 12l6.3-2.2L12 3.5Z"/>,
  folder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>,
  download: <><path d="M12 4v11m0 0-4-4m4 4 4-4M4 19h16"/></>,
  pin: <><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1Z"/></>,
  sliders: <><path d="M4 7h10m4 0h2M4 17h4m4 0h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></>,
  sun: <><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></>,
  moon: <path d="M20.5 14.2A8.5 8.5 0 1 1 9.8 3.5a6.8 6.8 0 0 0 10.7 10.7Z"/>,
  monitor: <><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8m-4-4v4"/></>,
  chevronDown: <path d="m6 9 6 6 6-6"/>,
  upload: <><path d="M12 15V4m0 0-4 4m4-4 4 4M4 19h16"/></>,
  shield: <path d="M12 3 5 6v5.5c0 4.4 2.9 8.4 7 9.5 4.1-1.1 7-5.1 7-9.5V6l-7-3Z"/>,
  arrowUpRight: <path d="M7 17 17 7M9 7h8v8"/>,
  search: <><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/></>,
  pencil: <><path d="m14 6 4 4m-12 8 1.2-4.7L17 3.5a1.8 1.8 0 0 1 2.6 0l.9.9a1.8 1.8 0 0 1 0 2.6l-9.8 9.8L6 18Z"/></>,
  adaptive: <path d="M15 4h5v5M20 4l-6 6M9 20H4v-5M4 20l6-6"/>,
  fixedFrame: <><rect x="3.5" y="5.5" width="17" height="13" rx="2.2"/><rect x="7.5" y="9" width="9" height="6" rx="1"/></>,
  record: <><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none"/></>,
  camera: <><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6H8l1.4-2h5.2L16 6h1.5A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5Z"/><circle cx="12" cy="12.5" r="3"/></>,
  database: <><ellipse cx="12" cy="5.5" rx="7.5" ry="3"/><path d="M4.5 5.5v13c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3v-13M4.5 12c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3"/></>,
  help: <><circle cx="12" cy="12" r="9"/><path d="M9.3 9a2.8 2.8 0 1 1 4.1 2.5Q12 12.2 12 14m0 3h.01"/></>,
  info: <><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/></>
}

function Icon({ name }: { name: keyof typeof icons }) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icons[name]}</svg>
}

function ExtensionThumb({ icon, off }: { icon?: string; off?: boolean }) {
  return <span className="extension-icon" data-off={off || undefined} data-has-img={icon ? 'true' : undefined} aria-hidden="true">
    {icon ? <img src={icon} alt="" draggable={false} /> : <Icon name="puzzle" />}
  </span>
}

type AnchorRect = { left: number; top: number; width: number; height: number }

function rectOf(element: HTMLElement | null | undefined): AnchorRect | undefined {
  if (!element) return undefined
  const rect = element.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return undefined
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}

function Modal({ title, close, children }: { title: string; close(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return <dialog ref={ref} className="dialog" aria-label={title} onCancel={(event) => { event.preventDefault(); close() }}>
    <h2>{title}</h2>
    {children}
  </dialog>
}

function ConfirmDialog({ title, message, detail, tone = 'danger', cancelLabel, confirmLabel, busy, onCancel, onConfirm }: {
  title: string; message: string; detail?: string; tone?: 'warning' | 'danger' | 'error';
  cancelLabel: string; confirmLabel: string; busy?: boolean;
  onCancel(): void; onConfirm(): void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (!dialog.open) dialog.showModal()
    cancelRef.current?.focus()
  }, [])
  return <dialog ref={ref} className="confirm-dialog" aria-label={title} onCancel={(event) => {
    event.preventDefault()
    if (!busy) onCancel()
  }}>
    <div className="prompt-body">
      <span className="prompt-badge" data-tone={tone} aria-hidden="true">
        <Icon name="warning" />
      </span>
      <div className="prompt-copy">
        <h2 className="prompt-heading">{message}</h2>
        {detail && <p className="prompt-detail">{detail}</p>}
      </div>
    </div>
    <footer className="prompt-actions">
      <button ref={cancelRef} type="button" className="btn-ghost" disabled={busy} onClick={onCancel}>{cancelLabel}</button>
      <button type="button" className="danger-button" disabled={busy} onClick={onConfirm}>{confirmLabel}</button>
    </footer>
  </dialog>
}

function SeatRecordControl({ slot, page, splitMode, recorder }: {
  slot: SlotState
  page: PageState
  splitMode?: boolean
  recorder: {
    recording: boolean
    busy: boolean
    elapsed: string
    start(target: RecordingTarget): Promise<unknown>
    stop(id?: string): Promise<unknown>
  }
}) {
  const { t } = useI18n()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [mode, setMode] = useState<'window' | 'page'>('window')
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (recorder.recording) setConfirmOpen(false)
  }, [recorder.recording])

  useEffect(() => {
    setConfirmOpen(false)
  }, [slot.slot_id])

  if (recorder.recording) {
    return <button type="button" className="record-pill record-pill-toolbar" disabled={recorder.busy}
      aria-label={t.stopRecording} title={t.stopRecording} onClick={() => void recorder.stop()}>
      <i className="record-dot" aria-hidden="true" /><span>{recorder.elapsed}</span>
    </button>
  }

  if (!confirmOpen) {
    return <button type="button" className="icon-button" disabled={recorder.busy}
      title={t.recordMenuTitle}
      aria-label={t.recordMenuTitle}
      aria-expanded={false}
      onClick={() => setConfirmOpen(true)}>
      <Icon name="record" />
    </button>
  }

  return <div ref={wrapRef} className="seat-record-confirm" role="group" aria-label={t.recordConfirmTitle}
    onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setConfirmOpen(false)
    }}
    onKeyDown={(event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setConfirmOpen(false)
      }
    }}>
    <div className="seat-record-modes" role="radiogroup" aria-label={t.recordConfirmTitle}>
      <button type="button" role="radio" aria-checked={mode === 'window'}
        className={mode === 'window' ? 'seat-record-mode active' : 'seat-record-mode'}
        title={splitMode ? t.recordWholeNagiTip : t.recordSeatHint} onClick={() => setMode('window')}>
        {splitMode ? t.recordWholeNagiShort : t.recordModeWindowShort}
      </button>
      <button type="button" role="radio" aria-checked={mode === 'page'}
        className={mode === 'page' ? 'seat-record-mode active' : 'seat-record-mode'}
        disabled={!page.ready}
        title={`${slot.viewport.width} × ${slot.viewport.height}`} onClick={() => setMode('page')}>
        {t.recordModePageShort}
      </button>
    </div>
    <button type="button" className="seat-record-go" autoFocus disabled={recorder.busy}
      onClick={() => {
        setConfirmOpen(false)
        if (mode === 'window') void recorder.start({ kind: 'window', label: slotTitle(slot) })
        else void recorder.start({ kind: 'page', slotId: slot.slot_id, pageId: page.page_id, label: slotTitle(slot) })
      }}>
      <i className="record-dot" aria-hidden="true" />
      <span>{t.recordStartBtn}</span>
    </button>
    <button type="button" className="icon-button seat-record-cancel" aria-label={t.cancel} title={t.cancel}
      onClick={() => setConfirmOpen(false)}>
      <Icon name="close" />
    </button>
  </div>
}

function TakeoverConfirm({ anchor, title, error, confirming, canConfirm, onCancel, onConfirm }: {
  anchor?: AnchorRect; title?: string; error: string; confirming: boolean; canConfirm: boolean;
  onCancel(): void; onConfirm(): void
}) {
  const { t } = useI18n()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const confirmBtnRef = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (!dialog.open) dialog.showModal()
    const align = () => {
      if (!anchor || !confirmBtnRef.current) {
        dialog.style.left = ''
        dialog.style.top = ''
        dialog.dataset.anchored = 'false'
        return
      }
      dialog.dataset.anchored = 'true'
      dialog.dataset.confirmFirst = String(anchor.left < window.innerWidth / 2)
      dialog.dataset.confirmBelowNote = String(anchor.top > window.innerHeight - dialog.offsetHeight)
      const button = confirmBtnRef.current
      button.style.width = anchor.width + 'px'
      button.style.height = anchor.height + 'px'
      button.style.translate = ''
      const dRect = dialog.getBoundingClientRect()
      const bRect = confirmBtnRef.current.getBoundingClientRect()
      const btnOffsetX = (bRect.left - dRect.left) + bRect.width / 2
      const btnOffsetY = (bRect.top - dRect.top) + bRect.height / 2
      const targetLeft = (anchor.left + anchor.width / 2) - btnOffsetX
      const targetTop = (anchor.top + anchor.height / 2) - btnOffsetY
      const margin = 4
      const clampedLeft = Math.max(margin, Math.min(window.innerWidth - dRect.width - margin, targetLeft))
      const clampedTop = Math.max(margin, Math.min(window.innerHeight - dRect.height - margin, targetTop))
      dialog.style.left = `${Math.round(clampedLeft)}px`
      dialog.style.top = `${Math.round(clampedTop)}px`
      const placed = button.getBoundingClientRect()
      button.style.translate = `${anchor.left - placed.left}px ${anchor.top - placed.top}px`
    }
    align()
    window.addEventListener('resize', align)
    return () => window.removeEventListener('resize', align)
  }, [anchor, error])

  return <dialog ref={dialogRef} className="confirm-popover" aria-label={t.confirmTakeoverTitle}
    onCancel={(event) => { event.preventDefault(); if (!confirming) onCancel() }}
    onClick={(event) => { if (event.target === event.currentTarget && !confirming) onCancel() }}>
    <div className="confirm-popover-body">
      <div className="confirm-popover-row">
        <button type="button" className="confirm-popover-cancel" disabled={confirming} autoFocus onClick={onCancel}>
          {t.cancel}
        </button>
        <button ref={confirmBtnRef} type="button" className="confirm-popover-go"
          disabled={confirming || !canConfirm} onClick={onConfirm}>
          {confirming ? t.confirmingTakeover : t.confirmTakeoverTitle}
        </button>
      </div>
      <p className="confirm-popover-note">
        {title ? t.takeoverSharedHint : t.seatEnded}
      </p>
      {error && <p className="drawer-issue" role="alert">{error}</p>}
    </div>
  </dialog>
}

function WorkflowSettings() {
  const { t } = useI18n()
  const [packState, setPackState] = useState<{ directory: string; platforms: string[]; packs: PackSummary[]; transports: PackShareTransportStatus[] }>()
  const [expandedPack, setExpandedPack] = useState<string | null>(null)
  const [toolFilter, setToolFilter] = useState('')
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [notesIssue, setNotesIssue] = useState('')
  const [review, setReview] = useState<PendingPackImport | null>(null)
  const [reviewIssue, setReviewIssue] = useState('')
  const [reviewBusy, setReviewBusy] = useState(false)
  const currentTicket = useRef<string | null>(null)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (currentTicket.current) void window.nagi.cancelProductImport(currentTicket.current).catch(() => {})
    }
  }, [])
  const [confirmUninstallPack, setConfirmUninstallPack] = useState<PackSummary | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(true)
  const [issue, setIssue] = useState('')
  const [notice, setNotice] = useState('')
  const [reloadPhase, setReloadPhase] = useState<'idle' | 'loading' | 'done'>('idle')
  useEffect(() => {
    if (reloadPhase !== 'done') return
    const timer = setTimeout(() => setReloadPhase('idle'), 1800)
    return () => clearTimeout(timer)
  }, [reloadPhase])
  useEffect(() => {
    let current = true
    setBusy(true)
    setIssue('')
    void window.nagi.capabilityPacks().then(packData => {
      if (current) setPackState(packData)
    }).catch((error: Error) => {
      if (current) setIssue(error.message.replace(/^.*?Error: /, ''))
    }).finally(() => { if (current) setBusy(false) })
    setNotesIssue('')
    void window.nagi.toolNotes().then(next => {
      if (current) setNotes(next)
    }).catch(() => { if (current) setNotesIssue(t.packToolNoteLoadFailed) })
    return () => { current = false }
  }, [refresh, t.packToolNoteLoadFailed])

  function reviewImport(preview: PendingPackImport) {
    if (!mounted.current || currentTicket.current) {
      void window.nagi.cancelProductImport(preview.ticket).catch(() => {})
      return
    }
    currentTicket.current = preview.ticket
    setReviewIssue('')
    setReview(preview)
  }

  async function closeReview(confirm: boolean, activatePackIds?: string[]) {
    const ticket = currentTicket.current
    if (!ticket || reviewBusy) return
    setReviewBusy(true); setReviewIssue('')
    try {
      if (confirm) {
        const result = await window.nagi.confirmProductImport(ticket, activatePackIds)
        const notice = result.toolNotesStatus === 'retry_required' ? t.packImportNotesRetry : t.packImportComplete
        setNotice(result.counted === false ? notice + ' ' + t.packImportNotCounted : notice)
        setRefresh(value => value + 1)
      } else {
        await window.nagi.cancelProductImport(ticket)
      }
      currentTicket.current = null
      setReview(null)
    } catch (error) {
      setReviewIssue((error as Error).message.replace(/^.*?Error: /, ''))
    } finally { setReviewBusy(false) }
  }

  async function updateToolNote(toolName: string, value: string) {
    setNotes(await window.nagi.setToolNote(toolName, value))
  }

  async function onImportPack() {
    setBusy(true); setIssue(''); setNotice('')
    try {
      const preview = await window.nagi.previewProductImport()
      if (preview) reviewImport(preview)
    } catch (error) {
      setIssue((error as Error).message.replace(/^.*?Error: /, ''))
    } finally { setBusy(false) }
  }

  async function onExportPack(pack: PackSummary) {
    setBusy(true); setIssue(''); setNotice('')
    try {
      const product = productForPack(pack)
      const exported = product
        ? await window.nagi.exportProduct(product.id, [pack.id])
        : await window.nagi.exportCapabilityPack(pack.id)
      if (exported) setNotice(t.packExported(exported.path))
    } catch (error) {
      setIssue((error as Error).message.replace(/^.*?Error: /, ''))
    } finally { setBusy(false) }
  }

  async function onTogglePack(pack: PackSummary, enabled: boolean) {
    setBusy(true); setIssue(''); setNotice('')
    try {
      const next = await window.nagi.toggleCapabilityPack(pack.id, enabled)
      setPackState(prev => prev ? { ...prev, packs: next } : prev)
      setNotice(t.packToggled(enabled, pack.name))
    } catch (error) {
      setIssue((error as Error).message.replace(/^.*?Error: /, ''))
    } finally { setBusy(false) }
  }

  async function onUninstallPack(pack: PackSummary) {
    setBusy(true); setIssue(''); setNotice('')
    try {
      const next = await window.nagi.uninstallCapabilityPack(pack.id)
      setPackState(prev => prev ? { ...prev, packs: next } : prev)
      if (expandedPack === pack.id) setExpandedPack(null)
      setNotice(t.packUninstalled(pack.name))
      setConfirmUninstallPack(null)
    } catch (error) {
      setIssue((error as Error).message.replace(/^.*?Error: /, ''))
      setConfirmUninstallPack(null)
    } finally { setBusy(false) }
  }

  async function onUpdateToolRule(toolName: string, rule: ToolDisableRule | null) {
    setBusy(true); setIssue(''); setNotice('')
    try {
      const next = await window.nagi.setCapabilityToolRule(toolName, rule)
      setPackState(prev => prev ? { ...prev, packs: next } : prev)
      setNotice(rule === null ? t.packRuleReset(toolName) : t.packRuleUpdated(toolName))
    } catch (error) {
      setIssue((error as Error).message.replace(/^.*?Error: /, ''))
    } finally { setBusy(false) }
  }

  async function onReloadPacks() {
    setReloadPhase('loading')
    setBusy(true); setIssue(''); setNotice('')
    try {
      const next = await window.nagi.reloadCapabilityPacks()
      setPackState(prev => prev ? { ...prev, packs: next } : prev)
      setReloadPhase('done')
    } catch (error) {
      setReloadPhase('idle')
      setIssue((error as Error).message.replace(/^.*?Error: /, ''))
    } finally { setBusy(false) }
  }

  const statusLabels: Record<PackSummary['status'], string> = {
    ready: t.packStatusReady,
    disabled: t.packStatusDisabled,
    previous_version_active: t.packStatusFallback,
    unavailable: t.packStatusUnavailable
  }

  const platforms = packState?.platforms ?? ['web', 'wos']
  const lan = useLanShare()
  const p2p = useDirectShareSettings()

  return <section className="settings-section" aria-labelledby="plugin-settings">
    <div className="pref-heading pack-heading">
      <span>{t.installedPacks}{packState ? ` (${packState.packs.length})` : ''}</span>
      <div className="pack-head-actions">
        <button type="button" className="text-btn" onClick={() => void window.nagi.openPacksDirectory()
          .catch(() => setIssue(t.openPacksDirFailed))}>{t.openDir}</button>
        <button type="button" className="icon-button pack-reload-button" disabled={busy} data-phase={reloadPhase}
          aria-label={reloadPhase === 'loading' ? t.refreshing : reloadPhase === 'done' ? t.packReloaded : t.hotReload}
          title={reloadPhase === 'done' ? t.packReloaded : t.hotReload} onClick={() => void onReloadPacks()}>
          <Icon name={reloadPhase === 'done' ? 'check' : 'reload'} />
        </button>
        <button
          type="button"
          className="pack-receive-trigger"
          aria-pressed={p2p.isReceiving}
          disabled={p2p.busy}
          onClick={() => p2p.toggleReceive()}
        >
          {p2p.isReceiving && <span className="p2p-dot" aria-hidden="true" />}
          <span>{t.p2pReceiveBtn}</span>
        </button>
        <button
          type="button"
          className="pack-receive-trigger"
          aria-pressed={lan.isReceiving}
          disabled={lan.busy}
          onClick={() => void lan.toggleReceive()}
        >
          {lan.isReceiving && <span className="lan-radar-dot" aria-hidden="true" />}
          <span>{t.lanReceiveBtn}</span>
        </button>
        <button type="button" className="text-btn" disabled={busy} onClick={() => void onImportPack()}>
          {t.importPack}
        </button>
      </div>
    </div>
    {notice && <p className="pack-action-notice"><span className="status-dot" data-state="ready" role="status">{notice}</span></p>}
    <LanReceivePanel lan={lan} onInstalled={() => setRefresh(v => v + 1)} onReview={reviewImport} />
    <P2PReceivePanel p2p={p2p} onInstalled={() => setRefresh(v => v + 1)} onReview={reviewImport} />
    <div className="pref-group">
      {notesIssue && <p className="drawer-issue pack-note-load-issue" role="alert">{notesIssue}</p>}
      {packState && <InstalledPackGroups packs={packState.packs} renderPack={pack => {
        const isOpen = expandedPack === pack.id
        const search = toolFilter.trim().toLocaleLowerCase()
        const filteredTools = isOpen ? pack.toolPolicies.filter(item => !search ||
          item.name.toLocaleLowerCase().includes(search) || notes[item.name]?.toLocaleLowerCase().includes(search)) : []
        return <li key={pack.id} className="pack-card" data-expanded={isOpen || undefined}>
          <div className="pack-card-head">
            <div className="pack-title-block">
              <div className="pack-title-line">
                <span className="extension-name">{pack.name}</span>
                {pack.kind === 'core' && <span className="pack-meta-inline">{t.packBuiltin}</span>}
              </div>
              <span className="pack-subline">
                {pack.id} · v{pack.version} · {t.packToolsCount(pack.tools.length)}
              </span>
            </div>
            <span className={`status-dot pack-status-${pack.status}`} data-state={pack.status}>{statusLabels[pack.status]}</span>
          </div>
          {pack.description && <p className="pack-desc">{pack.description}</p>}
          {pack.disabledGenericTools.length > 0 && <p className="pack-shield-line">
            {t.packShielding}{pack.disabledGenericTools.join(', ')}
          </p>}
          <div className="pack-card-footer">
            <button type="button" className="text-btn pack-browse-btn" aria-expanded={isOpen} onClick={() => {
              setExpandedPack(isOpen ? null : pack.id)
              setToolFilter('')
            }}>
              <span>{isOpen ? t.packCollapse : t.packBrowse(pack.tools.length)}</span>
              <span className="pack-chevron" data-open={isOpen || undefined}><Icon name="chevronDown" /></span>
            </button>
            {pack.kind !== 'core' && <div className="pack-card-actions">
              <button type="button" className="text-btn" disabled={busy} onClick={() => void onTogglePack(pack, !pack.enabled)}>
                {pack.enabled ? t.disable : t.enable}
              </button>
              <button type="button" className="text-btn" disabled={busy || pack.status === 'unavailable'} onClick={() => void onExportPack(pack)}>
                {t.packExport}
              </button>
              <button type="button" className="text-btn text-btn-danger" disabled={busy} onClick={() => setConfirmUninstallPack(pack)}>
                {t.packUninstall}
              </button>
            </div>}
          </div>
          {isOpen && <div className="pack-tools-drawer">
            <div className="pack-search-box">
              <Icon name="search" />
              <input
                type="search"
                className="pack-tool-search"
                placeholder={t.packFilterPlaceholder}
                value={toolFilter}
                onChange={e => setToolFilter(e.target.value)}
              />
            </div>
            <ul className="pack-tool-list">
              {filteredTools.map(item => {
                const selectedPlatforms = item.rule.mode === 'disable_on_platforms' ? item.rule.platforms : []
                const note = notes[item.name]
                return <li key={item.name} className="pack-tool-item">
                  <div className="pack-tool-top">
                    <div className="pack-tool-title">
                      <span className="pack-tool-name" data-has-note={!!note || undefined}
                        title={note ? note + '\n' + item.name : item.name}>{note || item.name}</span>
                      <ToolNoteEditor name={item.name} note={note} icon={<Icon name="pencil" />} disabled={busy}
                        onSave={value => updateToolNote(item.name, value)} />
                      {item.customized && <span className="pack-custom-dot" title={t.packCustomized} />}
                    </div>
                    <div className="pack-tool-controls">
                      {item.customized && <button type="button" className="text-btn pack-reset-btn" disabled={busy}
                        onClick={() => void onUpdateToolRule(item.name, null)}>{t.resetDefault}</button>}
                      <select
                        className="pack-rule-select"
                        disabled={busy}
                        value={item.rule.mode}
                        onChange={e => {
                          const mode = e.target.value as ToolDisableRule['mode']
                          if (mode === 'allow') void onUpdateToolRule(item.name, { mode: 'allow' })
                          else if (mode === 'disable_all') void onUpdateToolRule(item.name, { mode: 'disable_all' })
                          else void onUpdateToolRule(item.name, {
                            mode: 'disable_on_platforms',
                            platforms: selectedPlatforms.length ? selectedPlatforms : [pack.platform ?? 'wos']
                          })
                        }}
                      >
                        <option value="allow">{t.ruleAllow}</option>
                        <option value="disable_on_platforms">{t.ruleDisablePlatforms}</option>
                        <option value="disable_all">{t.ruleDisableAll}</option>
                      </select>
                    </div>
                  </div>
                  {item.rule.mode === 'disable_on_platforms' && <div className="pack-platform-row">
                    <span className="pack-filter-label">{t.disablePlatforms}</span>
                    {platforms.map(plat => {
                      const active = selectedPlatforms.includes(plat)
                      return <button
                        key={plat}
                        type="button"
                        disabled={busy}
                        className={`pack-plat-chip ${active ? 'is-active' : ''}`}
                        onClick={() => {
                          const nextPlats = active
                            ? selectedPlatforms.filter(p => p !== plat)
                            : [...selectedPlatforms, plat]
                          void onUpdateToolRule(
                            item.name,
                            nextPlats.length ? { mode: 'disable_on_platforms', platforms: nextPlats } : { mode: 'allow' }
                          )
                        }}
                      >{plat}</button>
                    })}
                  </div>}
                </li>
              })}
              {filteredTools.length === 0 && <li className="pack-tool-empty">{t.noMatchingTools}</li>}
            </ul>
          </div>}
          {pack.error && <p className="drawer-issue" role="alert">{pack.error}</p>}
        </li>
      }} />}
    </div>

    {packState && <PackShareExportCard packs={packState.packs} lan={lan} p2p={p2p} />}
    {review && <PackImportReview preview={review.preview} busy={reviewBusy} issue={reviewIssue}
      onCancel={() => void closeReview(false)} onConfirm={ids => void closeReview(true, ids)} />}
    {confirmUninstallPack && <ConfirmDialog
      title={t.packUninstallTitle}
      message={t.packUninstallTitle}
      detail={t.packUninstallConfirm(confirmUninstallPack.name)}
      tone="danger"
      cancelLabel={t.cancel}
      confirmLabel={t.packUninstall}
      busy={busy}
      onCancel={() => setConfirmUninstallPack(null)}
      onConfirm={() => void onUninstallPack(confirmUninstallPack)}
    />}
    {issue && <p className="drawer-issue" role="alert">{issue}</p>}
  </section>
}

function formatMediaTime(mtimeMs: number) {
  try {
    const d = new Date(mtimeMs)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  } catch {
    return ''
  }
}

function MediaFilesSection({ onError }: { onError(msg: string): void }) {
  const { t } = useI18n()
  const [kind, setKind] = useState<MediaKind>('screenshot')
  const [shots, setShots] = useState<MediaFileInfo[]>([])
  const [recs, setRecs] = useState<MediaFileInfo[]>([])
  const [busy, setBusy] = useState(false)

  const refresh = async () => {
    setBusy(true)
    try {
      const [s, r] = await Promise.all([
        window.nagi.listMediaFiles('screenshot'),
        window.nagi.listMediaFiles('recording')
      ])
      setShots(s)
      setRecs(r)
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => { void refresh() }, [])

  const items = kind === 'screenshot' ? shots : recs
  const openFolder = () => {
    const action = kind === 'screenshot'
      ? window.nagi.screenshotAction('folder')
      : window.nagi.recordingAction('folder')
    void action.catch((error) => onError(error instanceof Error ? error.message : String(error)))
  }
  const openItem = (item: MediaFileInfo) => {
    const action = item.kind === 'screenshot'
      ? window.nagi.screenshotAction('open', item.path)
      : window.nagi.recordingAction('open', item.path)
    void action.catch((error) => onError(error instanceof Error ? error.message : String(error)))
  }
  const revealItem = (item: MediaFileInfo) => {
    const action = item.kind === 'screenshot'
      ? window.nagi.screenshotAction('reveal', item.path)
      : window.nagi.recordingAction('reveal', item.path)
    void action.catch((error) => onError(error instanceof Error ? error.message : String(error)))
  }
  const deleteItem = async (item: MediaFileInfo) => {
    setBusy(true)
    try {
      const next = await window.nagi.deleteMediaFile(item.kind, item.path)
      if (item.kind === 'screenshot') setShots(next)
      else setRecs(next)
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  return <>
    <div className="pref-heading">
      <span>{t.mediaSection}</span>
      <div className="pack-head-actions">
        <button type="button" className="text-btn" disabled={busy} onClick={() => void refresh()}>{t.mediaRefresh}</button>
        <button type="button" className="text-btn" onClick={openFolder}>{t.openFolder}</button>
      </div>
    </div>
    <div className="pref-group">
      <div className="media-head-row">
        <div className="segmented-control segmented-media" role="tablist" aria-label={t.mediaSection}>
          <button type="button" role="tab" aria-selected={kind === 'screenshot'} onClick={() => setKind('screenshot')}>
            {t.mediaScreenshots} ({shots.length})
          </button>
          <button type="button" role="tab" aria-selected={kind === 'recording'} onClick={() => setKind('recording')}>
            {t.mediaRecordings} ({recs.length})
          </button>
        </div>
      </div>
      {items.length === 0 ? <div className="drawer-empty">
        <p>{kind === 'screenshot' ? t.mediaEmptyShots : t.mediaEmptyRecs}</p>
      </div> : <ul className="extension-list ext-border-top media-file-list">{items.map((item) =>
        <li key={item.path}>
          <div className="extension-meta">
            <span className="extension-name" title={item.filename}>{item.filename}</span>
            <span className="extension-id">{formatBytes(item.bytes)} · {formatMediaTime(item.mtime_ms)}</span>
          </div>
          <div className="media-item-tools">
            <button type="button" className="text-btn" disabled={busy} onClick={() => openItem(item)}>{t.openFile}</button>
            <button type="button" className="text-btn" disabled={busy} onClick={() => revealItem(item)}>
              {windowsDesktop ? t.fileManagerWin : t.fileManagerMac}
            </button>
            <button type="button" className="text-btn text-btn-danger" disabled={busy} onClick={() => void deleteItem(item)}>{t.deleteFile}</button>
          </div>
        </li>
      )}</ul>}
    </div>
  </>
}

function SettingsDrawer({ wallpaper, slots, profiles, preferences, appVersion, initialSection = 'extensions', initialSlotId = '', beside, drawerWidth, onSavePreferences, openUpdates, close }: {
  wallpaper: ReturnType<typeof useWallpaper>
  slots: SlotState[]; profiles: DeskState['profiles']; preferences: DesktopPreferences; appVersion?: string;
  initialSection?: SettingsSection; initialSlotId?: string; beside: boolean; drawerWidth: number;
  onSavePreferences(next: DesktopPreferencesPatch): Promise<void>; openUpdates(): void; close(): void
}) {
  const { lang, t } = useI18n()
  const [resolvedVersion, setResolvedVersion] = useState(appVersion ?? '')
  useEffect(() => {
    if (appVersion) { setResolvedVersion(appVersion); return }
    let live = true
    void window.nagi.updateState().then(state => { if (live && state.current) setResolvedVersion(state.current) }).catch(() => undefined)
    return () => { live = false }
  }, [appVersion])
  const drawer = useRef<HTMLDialogElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [section, setSection] = useState<SettingsSection>(initialSection)
  useEffect(() => { setSection(initialSection) }, [initialSection])
  useEffect(() => { scrollRef.current?.scrollTo({ top: 0 }) }, [section])
  const [slotId, setSlotId] = useState(initialSlotId)
  useEffect(() => { if (initialSlotId) setSlotId(initialSlotId) }, [initialSlotId])
  const [extensions, setExtensions] = useState<BrowserExtension[]>()
  const [installed, setInstalled] = useState<InstalledExtensionInfo[]>([])
  const [chromeCandidates, setChromeCandidates] = useState<ChromeExtensionCandidate[] | null>(null)
  const [extBusy, setExtBusy] = useState(false)
  const [extNotice, setExtNotice] = useState('')
  const [connection, setConnection] = useState<Awaited<ReturnType<typeof window.nagi.connection>>>()
  const [mcpFormat, setMcpFormat] = useState<'json' | 'toml'>('json')
  const [helpPrompt, setHelpPrompt] = useState('')
  const [copied, setCopied] = useState(false)
  const [tempStartInput, setTempStartInput] = useState(preferences.temporary_start_url)
  const [savingPref, setSavingPref] = useState(false)
  const [savedPref, setSavedPref] = useState(false)
  const [issue, setIssue] = useState('')
  const selected = slots.find((slot) => slot.slot_id === slotId)?.slot_id ?? slots[0]?.slot_id
  useLayoutEffect(() => {
    const panel = drawer.current
    if (!panel) return
    if (beside) panel.show()
    else panel.showModal()
    return () => panel.close()
  }, [beside])
  useEffect(() => { setTempStartInput(preferences.temporary_start_url) }, [preferences.temporary_start_url])
  useEffect(() => {
    setCopied(false)
    if (section !== 'help') return
    let active = true
    setHelpPrompt('')
    void window.nagi.aiHelp().then(prompt => {
      if (active) setHelpPrompt(prompt)
    }).catch(() => { if (active) setIssue(t.mcpUnavailable) })
    return () => { active = false }
  }, [section, lang])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(timer)
  }, [copied])
  useEffect(() => {
    if (!savedPref) return
    const timer = setTimeout(() => setSavedPref(false), 1800)
    return () => clearTimeout(timer)
  }, [savedPref])
  useEffect(() => {
    if (!extNotice) return
    const timer = setTimeout(() => setExtNotice(''), 2400)
    return () => clearTimeout(timer)
  }, [extNotice])
  const refreshSeatExtensions = () => {
    if (!selected) return
    void window.nagi.extensions(selected).then(setExtensions).catch(() => undefined)
  }
  useEffect(() => {
    let current = true
    setIssue('')
    if (section === 'extensions' || section === 'workspace') {
      setExtensions(undefined)
      const load = () => {
        void window.nagi.installedExtensions().then((list) => {
          if (current) setInstalled(list)
        }).catch(() => undefined)
        if (section === 'extensions' && selected) void window.nagi.extensions(selected).then((items) => {
          if (current) setExtensions(items)
        }).catch(() => { if (current) setIssue(t.extListUnavailable) })
      }
      load()
      const unsubscribe = window.nagi.subscribeExtensions(load)
      return () => { current = false; unsubscribe() }
    } else if (section === 'mcp') {
      void window.nagi.connection().then((value) => {
        if (current) setConnection(value)
      }).catch(() => { if (current) setIssue(t.mcpUnavailable) })
    }
    return () => { current = false }
  }, [section, selected])

  async function installLocal() {
    setExtBusy(true)
    setIssue('')
    try {
      const added = await window.nagi.pickAndInstallExtension()
      if (added) {
        setInstalled(await window.nagi.installedExtensions())
        refreshSeatExtensions()
        setExtNotice(t.extInstalled(added.name))
      }
    } catch (error) {
      setIssue(error instanceof Error ? error.message : String(error))
    } finally {
      setExtBusy(false)
    }
  }

  async function scanChrome() {
    if (chromeCandidates !== null) {
      setChromeCandidates(null)
      return
    }
    setExtBusy(true)
    setIssue('')
    try {
      setChromeCandidates(await window.nagi.discoverChromeExtensions())
    } catch (error) {
      setIssue(error instanceof Error ? error.message : String(error))
    } finally {
      setExtBusy(false)
    }
  }

  async function importFromChrome(candidate: ChromeExtensionCandidate) {
    setExtBusy(true)
    setIssue('')
    try {
      const added = await window.nagi.importChromeExtension(candidate.path)
      setInstalled(await window.nagi.installedExtensions())
      refreshSeatExtensions()
      setExtNotice(t.extImported(added.name))
    } catch (error) {
      setIssue(error instanceof Error ? error.message : String(error))
    } finally {
      setExtBusy(false)
    }
  }

  async function toggleInstalled(item: InstalledExtensionInfo) {
    setExtBusy(true)
    setIssue('')
    try {
      setInstalled(await window.nagi.toggleExtension(item.id, !item.enabled))
      refreshSeatExtensions()
    } catch (error) {
      setIssue(error instanceof Error ? error.message : String(error))
    } finally {
      setExtBusy(false)
    }
  }

  async function togglePin(item: InstalledExtensionInfo) {
    setExtBusy(true)
    setIssue('')
    try {
      setInstalled(await window.nagi.pinExtension(item.id, !item.pinned))
      refreshSeatExtensions()
      setExtNotice(item.pinned ? t.extUnpinned(item.name) : t.extPinned(item.name))
    } catch (error) {
      setIssue(error instanceof Error ? error.message : String(error))
    } finally {
      setExtBusy(false)
    }
  }

  async function removeInstalled(item: InstalledExtensionInfo) {
    setExtBusy(true)
    setIssue('')
    try {
      setInstalled(await window.nagi.removeExtension(item.id))
      refreshSeatExtensions()
      setExtNotice(t.extRemoved(item.name))
    } catch (error) {
      setIssue(error instanceof Error ? error.message : String(error))
    } finally {
      setExtBusy(false)
    }
  }

  async function saveTempStart(raw: string) {
    setSavingPref(true)
    setIssue('')
    try {
      const normalized = normalizeAddress(raw)
      await onSavePreferences({ temporary_start_url: normalized })
      setTempStartInput(normalized)
      setSavedPref(true)
    } catch {
      setIssue(t.invalidUrlError)
    } finally {
      setSavingPref(false)
    }
  }

  async function saveTheme(nextTheme: ThemeMode) {
    setSavingPref(true)
    setIssue('')
    try {
      await onSavePreferences({ theme: nextTheme })
      setSavedPref(true)
    } catch {
      setIssue(t.themeSaveFailed)
    } finally {
      setSavingPref(false)
    }
  }

  async function saveLanguage(nextLang: UiLanguage) {
    setSavingPref(true)
    setIssue('')
    try {
      await onSavePreferences({ language: nextLang })
      setSavedPref(true)
    } catch {
      setIssue(t.languageSaveFailed)
    } finally {
      setSavingPref(false)
    }
  }

  async function saveStartExtension(id: string) {
    setSavingPref(true)
    setIssue('')
    try {
      await onSavePreferences({ personal_start_extension: id || null })
      setSavedPref(true)
    } catch {
      setIssue(t.startPageSaveFailed)
    } finally {
      setSavingPref(false)
    }
  }

  async function saveLayoutMode(mode: LayoutMode) {
    setSavingPref(true)
    setIssue('')
    try {
      await onSavePreferences({ layout_mode: mode })
      setSavedPref(true)
    } catch {
      setIssue(t.layoutSaveFailed)
    } finally {
      setSavingPref(false)
    }
  }

  const startExtensions = installed.filter(item => item.enabled && item.has_new_tab)
  const startExtension = startExtensions.find(item => item.id === preferences.personal_start_extension)
  const defaultLayoutMode: LayoutMode = preferences.layout_mode ?? 'split'
  const sectionMeta = {
    plugins: { id: 'plugin-settings', title: t.navPlugins, desc: t.descPlugins },
    extensions: { id: 'extension-settings', title: t.navExtensions, desc: t.descExtensions },
    mcp: { id: 'mcp-settings', title: t.navMcp, desc: t.descMcp },
    production: { id: 'production-settings', title: t.navProduction, desc: t.descProduction },
    connectors: { id: 'connector-settings', title: t.navConnectors, desc: t.descConnectors },
    workspace: { id: 'workspace-settings', title: t.navWorkspace, desc: t.descWorkspace },
    ui: { id: 'ui-settings', title: t.navUi, desc: t.descUi },
    media: { id: 'media-settings', title: t.navMedia, desc: t.descMedia },
    help: { id: 'help-settings', title: t.navHelp, desc: '' },
    about: { id: 'about-settings', title: t.navAbout, desc: '' }
  }[section]

  const busyCount = slots.filter((slot) => slot.automation_active).length
  const humanCount = slots.filter((slot) => slot.controller === 'human').length
  const platLabels: Record<Platform, string> = { web: t.platformWeb, wos: t.platformWos }

  return <dialog ref={drawer} className="dialog settings-drawer" aria-label={t.settings} data-beside={beside}
    style={{ '--settings-width': `${drawerWidth}px` } as CSSProperties}
    onCancel={(event) => { event.preventDefault(); close() }}
    onClick={(event) => { if (!beside && event.target === event.currentTarget) close() }}>
    <div className="settings-shell">
      <aside className="settings-sidebar">
        <div className="settings-sidebar-head">
          <h2>{t.settingsTitle}</h2>
        </div>
        <nav className="settings-nav" aria-label={t.settingsNavLabel}>
          <span className="settings-group-caption">{t.groupBrowsing}</span>
          <button aria-pressed={section === 'extensions'} onClick={() => setSection('extensions')}>
            <Icon name="puzzle" /><span>{t.navExtensions}</span>
          </button>
          <button aria-pressed={section === 'workspace'} onClick={() => setSection('workspace')}>
            <Icon name="sliders" /><span>{t.navWorkspace}</span>
          </button>
          <button aria-pressed={section === 'ui'} onClick={() => setSection('ui')}>
            <Icon name="windows" /><span>{t.navUi}</span>
          </button>
          <button aria-pressed={section === 'media'} onClick={() => setSection('media')}>
            <Icon name="record" /><span>{t.navMedia}</span>
          </button>
          <span className="settings-group-caption settings-group-gap">{t.groupAi}</span>
          <button aria-pressed={section === 'plugins'} onClick={() => setSection('plugins')}>
            <Icon name="layers" /><span>{t.navPlugins}</span>
          </button>
          <button aria-pressed={section === 'mcp'} onClick={() => setSection('mcp')}>
            <Icon name="terminal" /><span>{t.navMcp}</span>
          </button>
          <button aria-pressed={section === 'production'} onClick={() => setSection('production')}>
            <Icon name="user" /><span>{t.navProduction}</span>
          </button>
          <span className="settings-group-caption settings-group-gap">{t.groupConnections}</span>
          <button aria-pressed={section === 'connectors'} onClick={() => setSection('connectors')}>
            <Icon name="database" /><span>{t.navConnectors}</span>
          </button>
          <button className="settings-group-gap" aria-pressed={section === 'help'} onClick={() => setSection('help')}>
            <Icon name="help" /><span>{t.navHelp}</span>
          </button>
          <button aria-pressed={section === 'about'} onClick={() => setSection('about')}>
            <Icon name="info" /><span>{t.navAbout}</span>
          </button>
        </nav>
        <div className="settings-sidebar-foot" aria-hidden="true">
          <BrandMark size={14} />
          <strong>NAGI</strong>
        </div>
        <div className="settings-update"><UpdateCheck onAvailable={openUpdates} /></div>
      </aside>
      <div className="settings-main">
        <header className="settings-topbar">
          <div className="settings-topbar-copy">
            <h3 id={sectionMeta.id}>{sectionMeta.title}</h3>
            {sectionMeta.desc && <p className="settings-desc">{sectionMeta.desc}</p>}
          </div>
          <button className="icon-button settings-close" aria-label={t.closeSettings} onClick={close}><Icon name="close" /></button>
        </header>
        <div className="settings-scroll" ref={scrollRef}>
          {section === 'extensions' && <section className="settings-section" aria-labelledby="extension-settings">
            <div className="pref-heading">
              <span>{t.personalExtensions}{installed.length > 0 ? ` (${installed.length})` : ''}</span>
              {extNotice && <span className="status-dot" data-state="ready">{extNotice}</span>}
            </div>
            <div className="pref-group">
              <div className="ext-import-bar">
                <div className="pref-info">
                  <strong>{t.importChromeExt}</strong>
                  <span>{t.importChromeExtDesc}</span>
                </div>
                <div className="ext-action-row">
                  <button className="primary compact-primary" type="button" disabled={extBusy} onClick={() => void installLocal()}>
                    {t.installLocalExt}
                  </button>
                  <button type="button" className="text-btn" disabled={extBusy} onClick={() => void scanChrome()}>
                    {chromeCandidates !== null ? t.hideChromeList : t.importFromChrome}
                  </button>
                </div>
              </div>
              {chromeCandidates !== null && <div className="chrome-import-box">
                {chromeCandidates.length === 0 ? <p className="pref-hint">{t.noChromeExtFound}</p> :
                  <ul className="extension-list">{chromeCandidates.map((cand) => {
                    const already = installed.some((item) => item.name === cand.name)
                    return <li key={cand.chrome_id}>
                      <div className="extension-main">
                        <ExtensionThumb icon={cand.icon_data_url} />
                        <div className="extension-meta">
                          <span className="extension-name">{cand.name}</span>
                          <span className="extension-id">v{cand.version}</span>
                        </div>
                      </div>
                      <button type="button" className="text-btn" disabled={extBusy} onClick={() => void importFromChrome(cand)}>
                        {already ? t.reimportBtn : t.importBtn}
                      </button>
                    </li>
                  })}</ul>}
              </div>}
              {installed.length > 0 && <ul className="extension-list ext-border-top">{installed.map((item) =>
                <li key={item.id} data-disabled={!item.enabled || undefined}>
                  <div className="extension-main">
                    <ExtensionThumb icon={item.icon_data_url} off={!item.enabled} />
                    <div className="extension-meta">
                      <span className="extension-name">{item.name}</span>
                      <span className="extension-id">
                        v{item.version} · {!item.enabled ? t.statusDisabled : item.pinned ? t.statusPinned : t.statusEnabled}
                      </span>
                    </div>
                  </div>
                  <div className="ext-item-tools">
                    <button type="button" className="text-btn mini-pin"
                      aria-pressed={item.pinned}
                      data-pinned={item.pinned || undefined}
                      title={item.pinned ? t.unpinTitle : t.pinTitle}
                      disabled={extBusy || !item.enabled}
                      onClick={() => void togglePin(item)}>
                      {item.pinned ? t.pinned : t.pin}
                    </button>
                    <button type="button" className="text-btn" disabled={extBusy} onClick={() => void toggleInstalled(item)}>
                      {item.enabled ? t.disable : t.enable}
                    </button>
                    <button type="button" className="text-btn text-btn-danger" disabled={extBusy} onClick={() => void removeInstalled(item)}>
                      {t.remove}
                    </button>
                  </div>
                </li>
              )}</ul>}
            </div>
            <div className="pref-heading">
              <span>{t.seatExtCheck}</span>
              {extensions && <span className="pref-meta-text">{t.countItems(extensions.length)}</span>}
            </div>
            <div className="pref-group">
              <div className="pref-row">
                <div className="pref-info">
                  <strong>{t.inspectSeat}</strong>
                  <span>{t.inspectSeatDesc}</span>
                </div>
                <div className="pref-control">
                  {slots.length > 0 ? <select aria-label={t.seatLabel} value={selected} onChange={(event) => setSlotId(event.target.value)}>
                    {slots.map((slot) => <option value={slot.slot_id} key={slot.slot_id}>{slotTitle(slot, lang)}</option>)}
                  </select> : <span className="pref-muted">{t.noRunningSeats}</span>}
                </div>
              </div>
              {!selected ? <div className="drawer-empty"><p>{t.startSeatToInspect}</p></div> :
                !extensions ? !issue && <div className="drawer-empty"><p role="status">{t.loadingExtensions}</p></div> :
                  extensions.length === 0 ? <div className="drawer-empty"><p>{t.noLoadedExtensions}</p></div> :
                    <ul className="extension-list ext-border-top">{extensions.map((extension) =>
                      <li key={extension.id}>
                        <div className="extension-main">
                          <ExtensionThumb icon={extension.icon_data_url} />
                          <div className="extension-meta">
                            <span className="extension-name">{extension.name}</span>
                            <span className="extension-id">{extension.id}</span>
                          </div>
                        </div>
                        <span className="pref-meta-text">v{extension.version}</span>
                      </li>
                    )}</ul>}
            </div>
          </section>}
          {section === 'plugins' && <WorkflowSettings />}
          {section === 'production' && <ProductionSettings />}
          {section === 'connectors' && <ConnectorSettings />}
          {section === 'mcp' && <section className="settings-section" aria-labelledby="mcp-settings">
            <div className="pref-heading">
              <span>{t.quickConnect}</span>
              <span className="status-dot" data-state={connection ? 'ready' : 'idle'}>{connection ? t.mcpRunning : t.mcpLoading}</span>
            </div>
            <div className="pref-group pref-card">
              <div className="pref-card-actions">
                <p className="mcp-lead">{connection?.fallback
                  ? t.portFallback(connection.fallback.preferred, connection.fallback.actual) : t.mcpLead}</p>
                <div className="segmented-control" role="radiogroup" aria-label="MCP format">
                  <button type="button" role="radio" aria-checked={mcpFormat === 'json'}
                    onClick={() => { setMcpFormat('json'); setCopied(false) }}>JSON</button>
                  <button type="button" role="radio" aria-checked={mcpFormat === 'toml'}
                    onClick={() => { setMcpFormat('toml'); setCopied(false) }}>TOML</button>
                </div>
              </div>
              <pre className="config-preview" aria-hidden="true"><code>{mcpFormat === 'toml'
                ? `[mcp_servers.nagi]\nurl = "${connection?.url ?? t.readingEndpoint}"\nhttp_headers = { Authorization = "Bearer ••••••••••••" }`
                : JSON.stringify({
                    mcpServers: {
                      nagi: {
                        url: connection?.url ?? t.readingEndpoint,
                        headers: { Authorization: 'Bearer ••••••••••••' }
                      }
                    }
                  }, null, 2)}</code></pre>
              <div className="pref-card-actions">
                <span className="pref-hint">{t.mcpTokenHint}</span>
                <button className="primary compact-primary" disabled={!connection} onClick={() => {
                  void window.nagi.copyConnection(mcpFormat).then(() => setCopied(true)).catch(() => setIssue(t.copyFailed))
                }}><Icon name={copied ? 'check' : 'copy'} />{copied ? t.copied : t.copyConfig}</button>
              </div>
            </div>
            <div className="pref-heading"><span>{t.connectionDetails}</span></div>
            <div className="pref-group">
              <div className="pref-row">
                <div className="pref-info"><strong>{t.localEndpoint}</strong></div>
                <output className="endpoint-inline">{connection?.url ?? t.readingEndpoint}</output>
              </div>
              <div className="pref-row">
                <div className="pref-info"><strong>{t.transport}</strong><span>{t.transportDesc}</span></div>
                <span className="pref-value">Streamable HTTP</span>
              </div>
              <div className="pref-row">
                <div className="pref-info"><strong>{t.authMethod}</strong><span>{t.authDesc}</span></div>
                <span className="pref-value">127.0.0.1 · Bearer Token</span>
              </div>
            </div>
          </section>}
          {section === 'ui' && <section className="settings-section" aria-labelledby="ui-settings">
            <div className="pref-heading">
              <span>{t.windowModeHeading}</span>
              {savedPref && <span className="status-dot" data-state="ready">{t.saved}</span>}
            </div>
            <div className="pref-group">
              <div className="pref-row">
                <div className="pref-info">
                  <strong>{t.defaultLayoutTitle}</strong>
                  <span>{t.defaultLayoutDesc}</span>
                </div>
                <div className="segmented-control" role="radiogroup" aria-label={t.defaultLayoutTitle}>
                  <button type="button" role="radio" aria-checked={defaultLayoutMode === 'split'} disabled={savingPref}
                    onClick={() => void saveLayoutMode('split')}>{t.layoutSplit}</button>
                  <button type="button" role="radio" aria-checked={defaultLayoutMode === 'multi'} disabled={savingPref}
                    onClick={() => void saveLayoutMode('multi')}>{t.layoutMulti}</button>
                </div>
              </div>
            </div>
            <div className="pref-heading">
              <span>{t.appearance}</span>
            </div>
            <div className="pref-group">
              <div className="pref-row">
                <div className="pref-info">
                  <strong>{t.themeMode}</strong>
                  <span>{windowsDesktop ? t.themeDescWin : t.themeDescMac}</span>
                </div>
                <div className="segmented-control segmented-theme" role="radiogroup" aria-label={t.themeMode}>
                  <button type="button" role="radio" aria-checked={preferences.theme === 'system'} disabled={savingPref}
                    onClick={() => void saveTheme('system')}>{t.themeAuto}</button>
                  <button type="button" role="radio" aria-checked={preferences.theme === 'light'} disabled={savingPref}
                    onClick={() => void saveTheme('light')}>{t.themeLight}</button>
                  <button type="button" role="radio" aria-checked={preferences.theme === 'dark'} disabled={savingPref}
                    onClick={() => void saveTheme('dark')}>{t.themeDark}</button>
                </div>
              </div>
              <div className="pref-row">
                <div className="pref-info">
                  <strong>{t.languageLabel}</strong>
                  <span>{t.languageDesc}</span>
                </div>
                <div className="segmented-control segmented-lang" role="radiogroup" aria-label={t.languageLabel}>
                  <button type="button" role="radio" aria-checked={lang === 'zh'} disabled={savingPref}
                    onClick={() => void saveLanguage('zh')}>中文</button>
                  <button type="button" role="radio" aria-checked={lang === 'en'} disabled={savingPref}
                    onClick={() => void saveLanguage('en')}>English</button>
                  <button type="button" role="radio" aria-checked={lang === 'ja'} disabled={savingPref}
                    onClick={() => void saveLanguage('ja')}>日本語</button>
                </div>
              </div>
            </div>
            <WallpaperPicker wallpaper={wallpaper} />
          </section>}
          {section === 'media' && <section className="settings-section" aria-labelledby="media-settings">
            <MediaFilesSection onError={setIssue} />
          </section>}
          {section === 'help' && <section className="settings-section" aria-labelledby="help-settings">
            <div className="pref-group pref-card ai-help">
              <p>{helpPrompt || (!issue && t.readingEndpoint)}</p>
              <button className="primary compact-primary" disabled={!helpPrompt} onClick={() => {
                setIssue('')
                void window.nagi.aiHelp(true).then(prompt => {
                  setHelpPrompt(prompt)
                  setCopied(true)
                }).catch(() => setIssue(t.helpCopyFailed))
              }}><Icon name={copied ? 'check' : 'copy'} />{copied ? t.copied : t.copyForAI}</button>
            </div>
          </section>}
          {section === 'about' && <section className="settings-section" aria-labelledby="about-settings">
            <div className="pref-group">
              <div className="pref-row">
                <div className="pref-info"><strong>{t.aboutVersion}</strong></div>
                <span className="pref-value">{resolvedVersion ? `v${resolvedVersion}` : '—'}</span>
              </div>
            </div>
          </section>}
          {section === 'workspace' && <section className="settings-section" aria-labelledby="workspace-settings">
            <div className="pref-heading">
              <span>{t.personalBrowser}</span>
              {savedPref && <span className="status-dot" data-state="ready">{t.saved}</span>}
            </div>
            <div className="pref-group">
              {startExtensions.length > 0 && <div className="pref-row">
                <label className="pref-info" htmlFor="personal-start-extension">
                  <strong>{t.extensionStartPage}</strong>
                  <span>{t.extensionStartPageDesc}</span>
                </label>
                <div className="pref-control">
                  <select id="personal-start-extension" value={startExtension?.id ?? ''} disabled={savingPref}
                    onChange={(event) => void saveStartExtension(event.currentTarget.value)}>
                    <option value="">{t.useUrlBelow}</option>
                    {startExtensions.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>
                </div>
              </div>}
              <form className="pref-card pref-start-form" onSubmit={(event) => { event.preventDefault(); void saveTempStart(tempStartInput) }}>
                <div className="pref-start-head">
                  <div className="pref-info">
                    <strong>{startExtension ? t.fallbackStartUrl : t.startUrl}</strong>
                    <span>{t.blankIfEmpty}</span>
                  </div>
                  {preferences.temporary_start_url && <button type="button" className="text-btn" disabled={savingPref}
                    onClick={() => void saveTempStart('')}>{t.resetBlankPage}</button>}
                </div>
                <div className="pref-inline-form">
                  <input aria-label={t.startUrlAria} type="text" value={tempStartInput}
                    onChange={(event) => setTempStartInput(event.target.value)}
                    placeholder={t.startUrlPlaceholder} />
                  <button className="primary compact-primary" type="submit" disabled={savingPref || tempStartInput.trim() === preferences.temporary_start_url}>
                    {savingPref ? t.saving : t.save}
                  </button>
                </div>
              </form>
            </div>
            <div className="pref-heading"><span>{t.runtimeOverview}</span></div>
            <div className="pref-group stat-strip">
              <div className="stat-cell">
                <span className="stat-label">{t.statActiveSlots}</span>
                <span className="stat-num">{slots.length}</span>
              </div>
              <div className="stat-cell">
                <span className="stat-label">{t.statAiBusy}</span>
                <span className="stat-num" data-accent={busyCount > 0 ? 'ai' : undefined}>{busyCount}</span>
              </div>
              <div className="stat-cell">
                <span className="stat-label">{t.statTakeover}</span>
                <span className="stat-num" data-accent={humanCount > 0 ? 'human' : undefined}>{humanCount}</span>
              </div>
            </div>
            <div className="pref-heading">
              <span>{t.savedProfiles}</span>
              <span className="pref-meta-text">{t.profilesCount(profiles.length)}</span>
            </div>
            <div className="pref-group">
              {profiles.length === 0 ? <div className="drawer-empty"><p>{t.noSavedProfiles}</p></div> :
                <ul className="extension-list">{profiles.map((profile) => {
                  const running = slots.some((slot) => slot.profile_id === profile.profile_id)
                  return <li key={profile.profile_id}>
                    <div className="extension-meta">
                      <span className="extension-name">{profile.profile_id}</span>
                      <span className="extension-id">{platLabels[profile.platform]} · {profile.viewport.width}×{profile.viewport.height}</span>
                    </div>
                    <span className={running ? 'status-dot' : 'pref-meta-text'} data-state={running ? 'ready' : undefined}>{running ? t.running : t.saved}</span>
                  </li>
                })}</ul>}
            </div>
          </section>}
          {issue && <p className="drawer-issue" role="alert">{issue}</p>}
        </div>
      </div>
    </div>
  </dialog>
}

function rootPage(slot: SlotState) {
  return slot.pages.find((page) => !page.opener_id && page.ready)
    ?? slot.pages.find((page) => page.ready)
    ?? slot.pages.find((page) => !page.opener_id)
    ?? slot.pages[0]
}
const previewKey = (page: PageState) => page.page_id

function SlotCard({ slot, preview, recordingSlotId, recordingElapsed, taskActivity, taskLinked, taskFocused, onOpenTask, onView, onTakeover, onToggleRecord, onInspectExtensions, onStop }: {
  slot: SlotState; preview?: string; recordingSlotId?: string; recordingElapsed?: string; taskActivity?: SlotTaskActivity; taskLinked?: boolean; taskFocused?: boolean; onOpenTask?(taskId: string): void;
  onView(page: PageState): void; onTakeover(page: PageState, anchor?: AnchorRect): void; onToggleRecord(page: PageState): void; onInspectExtensions(): void; onStop(): void
}) {
  const { lang, t } = useI18n()
  const menu = useRef<HTMLDetailsElement>(null)
  const root = rootPage(slot)
  const pageNotice = slot.pages.find((page) => page.site_notice?.blocking)?.site_notice ??
    slot.pages.find((page) => page.site_notice)?.site_notice
  const notice = slot.wos_authentication_issue ? authenticationIssueLabels[slot.wos_authentication_issue] :
    pageNotice ? noticeLabels[pageNotice.code] : ''
  const actual = actualAccountLabel(slot, lang)
  const rootLabel = root?.url === 'about:blank' ? t.newTab : root?.title || hostLabel(root?.url) || root?.url || t.webPage
  const account = slot.platform === 'wos' ? slot.assigned_account ?? actual : rootLabel
  const host = hostLabel(root?.url)
  const platText = slot.platform === 'wos' ? t.platformWos : t.platformWeb
  const seatLabel = slot.personal ? t.personal : `${platText} · ${String(slot.cell + 1).padStart(2, '0')}`
  const accountDetail = slot.assigned_account ? `${slot.assigned_account} · ${actual}` : account
  const accountIssue = slot.assigned_account && actual !== account ? `${actual}` : ''
  const alertText = [accountIssue, notice].filter(Boolean).join(' · ')
  const viewportDetail = `${slot.viewport.width}×${slot.viewport.height} · ${t.pagesCount(slot.pages.length)}`
  const alertState = slot.wos_identity_status === 'mismatch' || Boolean(slot.wos_authentication_issue) || Boolean(pageNotice?.blocking)
  const activityText = slot.automation_active ? t.aiAutomating
    : slot.controller === 'human' ? (slot.personal ? t.personalBrowser : t.sharedControl)
      : slot.controller === 'handover' ? t.handingOver
        : !root?.ready ? t.notReady : t.standby
  return <article className="slot" data-slot={slot.profile_id} data-slot-id={slot.slot_id} data-cell={slot.cell}
    data-owner={slot.personal ? 'personal' : 'ai'}
    data-controller={slot.controller} data-busy={slot.automation_active || undefined}
    data-alert={alertState || undefined}
    data-has-task={Boolean(taskActivity) || undefined}
    data-task-linked={taskLinked || undefined}
    data-task-focus={taskFocused || undefined}>
    <ControlLighting busy={Boolean(slot.automation_active)} surface="card" />
    <div className="slot-preview">
      <div className="slot-chrome">
        <span className="owner-chip" data-owner={slot.personal ? 'personal' : 'ai'}
          title={`${slot.personal ? t.personalBrowser : t.aiCollabTag} · ${viewportDetail}`}>
          <Icon name={slot.personal ? 'user' : 'spark'} />{seatLabel}
        </span>
        <span className="chrome-bar" title={host || rootLabel}>{host || (slot.personal ? t.newTab : platText)}</span>
        <span className="chrome-meta">{slot.pages.length > 1 ? t.pagesUnit(slot.pages.length) : `${slot.viewport.width}×${slot.viewport.height}`}</span>
        <span className="control" data-controller={slot.controller} data-busy={slot.automation_active || undefined}
          title={viewportDetail}>{activityText}</span>
      </div>
      <div className="preview-content" aria-hidden="true" onDoubleClick={() => { if (root?.ready) onView(root) }}>
        {preview ? <img src={preview} alt="" draggable={false} /> :
          <div className="preview-placeholder" />}
      </div>
      <div className="card-actions">
        <button className="action-pill" disabled={!root?.ready} onClick={() => root && onView(root)}><Icon name="eye" />{t.view}</button>
        <button className="action-pill action-takeover" disabled={!root?.ready || slot.controller !== 'codex'}
          onClick={(event) => root && onTakeover(root, rectOf(event.currentTarget))}><Icon name="expand" />{t.takeover}</button>
      </div>
    </div>
    {taskActivity && <div className="slot-task-strip" data-state={taskActivity.state}>
      <span className="slot-task-left">
        <span className="project-task-dot" data-state={taskActivity.state} aria-hidden="true" />
        <span className="slot-task-text" title={`${taskActivity.taskTitle} · ${taskActivity.text}`}>{taskActivity.text}</span>
      </span>
      {onOpenTask && <button type="button" className="slot-task-open" onClick={() => onOpenTask(taskActivity.taskId)}>
        {taskActivity.detailsLabel} ›
      </button>}
    </div>}
    <footer className="slot-footer">
      <div className="slot-label">
        <h2 title={slotTitle(slot, lang)}>{slotTitle(slot, lang)}</h2>
        <span className="slot-account" title={accountDetail} data-identity={slot.platform === 'wos' ? slot.wos_identity_status : undefined}>
          <Icon name={slot.platform === 'wos' ? 'user' : 'globe'} /><span>{slot.platform === 'wos' && slot.actual_account ? actual : account}</span>
        </span>
      </div>
      <div className="slot-tools">
        {recordingSlotId === slot.slot_id && recordingElapsed && root && <button type="button" className="record-pill record-pill-toolbar"
          title={t.stopRecordSlot} aria-label={t.stopRecordSlot} onClick={() => onToggleRecord(root)}>
          <i className="record-dot" aria-hidden="true" /><span>{recordingElapsed}</span>
        </button>}
        {alertText && <span className="slot-alert" role="status" tabIndex={0} aria-label={alertText}>
          <Icon name="warning" /><span className="slot-alert-text">{alertText}</span>
        </span>}
        <details ref={menu} className="slot-menu" onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
        }} onKeyDown={(event) => {
          if (event.key === 'Escape' && event.currentTarget.open) {
            event.preventDefault()
            event.currentTarget.open = false
            event.currentTarget.querySelector('summary')?.focus()
          }
        }}>
          <summary aria-label={t.slotMore} title={t.moreActions}><Icon name="more" /></summary>
          <div className="slot-menu-content">
            <button type="button" className="menu-item" disabled={!root?.ready}
              onClick={() => { if (menu.current) menu.current.open = false; if (root) onView(root) }}>
              <Icon name="eye" />{t.viewLive}
            </button>
            <button type="button" className={recordingSlotId === slot.slot_id ? 'menu-item danger-text' : 'menu-item'}
              disabled={!root?.ready || (Boolean(recordingSlotId) && recordingSlotId !== slot.slot_id)}
              onClick={() => { if (menu.current) menu.current.open = false; if (root) onToggleRecord(root) }}>
              <Icon name={recordingSlotId === slot.slot_id ? 'stop' : 'record'} />
              {recordingSlotId === slot.slot_id ? `${t.stopRecordSlot}${recordingElapsed ? ` (${recordingElapsed})` : ''}` : t.recordSlot}
            </button>
            <button type="button" className="menu-item"
              onClick={() => { if (menu.current) menu.current.open = false; onInspectExtensions() }}>
              <Icon name="puzzle" />{t.inspectLoadedExt}
            </button>
            <div className="menu-divider" role="separator" />
            <button type="button" className="menu-item danger-text" disabled={slot.controller !== 'codex' || slot.automation_active}
              onClick={() => { if (menu.current) menu.current.open = false; onStop() }}>
              <Icon name="stop" />{t.stopSlotMenu}
            </button>
          </div>
        </details>
      </div>
    </footer>
  </article>
}

function Gallery({ slots, projectTasks, taskActivityForSlot, linkedSlotIds, focusedSlotId, onOpenTask, launchingTemp, recordingSlotId, recordingElapsed, recordingActive, onLaunchTemp, onOpenProfile, onOpen, onTakeover, onToggleRecordSlot, onInspectExtensions, onStop }: {
  slots: SlotState[]; projectTasks: ReactNode; taskActivityForSlot(slotId: string): SlotTaskActivity | undefined; linkedSlotIds: Set<string>; focusedSlotId?: string; onOpenTask(taskId: string): void;
  launchingTemp: boolean; recordingSlotId?: string; recordingElapsed?: string; recordingActive?: boolean;
  onLaunchTemp(): void; onOpenProfile(): void;
  onOpen(slot: SlotState, page: PageState): void; onTakeover(slot: SlotState, page: PageState, anchor?: AnchorRect): void;
  onToggleRecordSlot(slot: SlotState, page: PageState): void;
  onInspectExtensions(slot: SlotState): void; onStop(slot: SlotState): void
}) {
  const { t } = useI18n()
  const [previews, setPreviews] = useState<Record<string, string>>({})
  const targets = useRef<{ slotId: string; page: PageState }[]>([])
  useEffect(() => {
    targets.current = slots.flatMap((slot) => {
      const page = rootPage(slot)
      return page?.ready && slot.controller !== 'handover' ? [{ slotId: slot.slot_id, page }] : []
    })
    const liveKeys = new Set(slots.flatMap((slot) => {
      const page = rootPage(slot)
      return page && page.url !== 'about:blank' ? [previewKey(page)] : []
    }))
    setPreviews((previous) => Object.keys(previous).every((key) => liveKeys.has(key)) ? previous :
      Object.fromEntries(Object.entries(previous).filter(([key]) => liveKeys.has(key))))
  }, [slots])
  const hasSeats = slots.length > 0
  useEffect(() => {
    if (!hasSeats) return
    let current = 0
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    async function poll() {
      const list = targets.current
      const target = list.length ? list[current % list.length] : undefined
      if (target && !document.hidden) {
        current++
        const key = previewKey(target.page)
        const image = await window.nagi.viewFrame(target.slotId, target.page.page_id, true).catch(() => null)
        if (image && !stopped && targets.current.some(({ page }) => previewKey(page) === key)) {
          setPreviews((previous) => previous[key] === image ? previous : { ...previous, [key]: image })
        }
      }
      if (!stopped) timer = setTimeout(poll, recordingActive ? 220 : 650)
    }
    void poll()
    return () => { stopped = true; clearTimeout(timer) }
  }, [hasSeats, recordingActive])

  return <main className="desk">
    {projectTasks}
    {slots.length ? <div className="grid">
      {slots.toSorted((left, right) => left.cell - right.cell).map((slot) => {
        const page = rootPage(slot)
        return <SlotCard key={slot.slot_id} slot={slot} preview={page && previews[previewKey(page)]}
          recordingSlotId={recordingSlotId}
          recordingElapsed={recordingElapsed}
          taskActivity={taskActivityForSlot(slot.slot_id)}
          taskLinked={linkedSlotIds.has(slot.slot_id)}
          taskFocused={focusedSlotId === slot.slot_id}
          onOpenTask={onOpenTask}
          onView={(page) => onOpen(slot, page)} onTakeover={(page, anchor) => onTakeover(slot, page, anchor)}
          onToggleRecord={(page) => onToggleRecordSlot(slot, page)}
          onInspectExtensions={() => onInspectExtensions(slot)}
          onStop={() => onStop(slot)} />
      })}
    </div> : !projectTasks && <div className="empty">
      <div className="empty-aura" aria-hidden="true" />
      <div className="empty-stage">
        <div className="empty-emblem" aria-hidden="true">
          <div className="empty-ring" />
          <div className="empty-orb">
            <BrandMark size={36} />
          </div>
        </div>
        <div className="empty-copy">
          <span className="empty-eyebrow">NAGI WORKSPACE</span>
          <h2>{t.emptyNoSlots}</h2>
          <p>{t.emptySubtitle}</p>
        </div>
        <div className="empty-deck">
          <button type="button" className="launch-card launch-card-personal" disabled={launchingTemp} onClick={onLaunchTemp}>
            <div className="launch-card-head">
              <span className="launch-card-icon" data-owner="personal"><Icon name="user" /></span>
              <span className="launch-card-right">
                <span className="launch-card-tag" data-owner="personal">{t.personal}</span>
                <span className="launch-card-arrow" aria-hidden="true"><Icon name="arrowUpRight" /></span>
              </span>
            </div>
            <div className="launch-card-body">
              <strong>{launchingTemp ? t.openingBrowser : t.openBrowser}</strong>
              <span>{t.emptyPersonalDesc}</span>
            </div>
          </button>
          <button type="button" className="launch-card launch-card-ai" onClick={onOpenProfile}>
            <div className="launch-card-head">
              <span className="launch-card-icon" data-owner="ai"><Icon name="spark" /></span>
              <span className="launch-card-right">
                <span className="launch-card-tag" data-owner="ai">{t.aiCollabTag}</span>
                <span className="launch-card-arrow" aria-hidden="true"><Icon name="arrowUpRight" /></span>
              </span>
            </div>
            <div className="launch-card-body">
              <strong>{t.newAiSlot}</strong>
              <span>{t.emptyAiDesc}</span>
            </div>
          </button>
        </div>
      </div>
    </div>}
  </main>
}

function ReadOnlyFrame({ slotId, page, actualSize, recording }: { slotId: string; page: PageState; actualSize: boolean; recording?: boolean }) {
  const { t } = useI18n()
  const [frame, setFrame] = useState('')
  const [unavailable, setUnavailable] = useState(false)
  const viewport = useRef<HTMLDivElement>(null)
  const matchFrame = () => {
    const node = viewport.current
    const image = node?.querySelector('img')
    if (!node || !image?.naturalWidth) return
    const scale = Math.min(node.clientWidth / image.naturalWidth, node.clientHeight / image.naturalHeight)
    // A fitted native window rounds to whole pixels. Fill that last fractional pixel
    // while still letterboxing a window whose aspect ratio was changed externally.
    node.toggleAttribute('data-fit-exact',
      scale <= 1 && node.clientWidth - image.naturalWidth * scale < 1 &&
      node.clientHeight - image.naturalHeight * scale < 1)
  }
  const frameReady = page.ready && Boolean(frame)
  useEffect(() => {
    const node = viewport.current
    if (!node) return
    const observer = new ResizeObserver(matchFrame)
    observer.observe(node)
    return () => observer.disconnect()
  }, [frameReady])
  useEffect(() => {
    if (!page.ready) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    async function poll() {
      try {
        const image = await window.nagi.viewFrame(slotId, page.page_id)
        if (!stopped && image) {
          setFrame(image)
          setUnavailable(false)
        }
      } catch {
        if (!stopped) setUnavailable(true)
      } finally {
        if (!stopped) timer = setTimeout(poll, recording ? 85 : 325)
      }
    }
    void poll()
    return () => { stopped = true; clearTimeout(timer) }
  }, [slotId, page.page_id, page.ready, recording])

  return <div className="view-frame browser-body" data-testid="read-only-frame">
    {frameReady ? <div ref={viewport} className="frame-viewport" data-actual-size={actualSize || undefined}
      role="region" aria-label={t.readOnlyRegionAria} tabIndex={actualSize ? 0 : undefined}>
      <img src={frame} alt={t.liveFrameAlt} draggable={false} onLoad={matchFrame} />
    </div> :
      <div className="frame-loading"><span className="frame-spinner" aria-hidden="true" /><p>{page.ready ? t.loadingFrame : t.pageUnavailable}</p></div>}
    {unavailable && <p className="frame-status" role="status">{t.frameNotUpdated}</p>}
  </div>
}

type Target = { slotId: string; pageId: string; address?: string; anchor?: AnchorRect }
type Run = (action: () => Promise<unknown>) => void

const TOP_LIGHT_MOTES = [
  { left: '2%', size: 3, dx: 9, duration: 1.15, delay: 0.1, peak: 0.92 },
  { left: '5%', size: 5.5, dx: -12, duration: 2.55, delay: 0.9, peak: 0.98 },
  { left: '8%', size: 2, dx: 7, duration: 0.95, delay: 0.45, peak: 0.84 },
  { left: '10%', size: 3.5, dx: 13, duration: 1.65, delay: 1.2, peak: 0.92 },
  { left: '13%', size: 4, dx: -14, duration: 1.85, delay: 1.35, peak: 0.95 },
  { left: '16%', size: 6.5, dx: 11, duration: 2.85, delay: 0.25, peak: 1.0 },
  { left: '19%', size: 2.5, dx: 15, duration: 1.2, delay: 0.7, peak: 0.88 },
  { left: '23%', size: 4.5, dx: -9, duration: 2.05, delay: 1.6, peak: 0.96 },
  { left: '26%', size: 3, dx: 10, duration: 1.05, delay: 0.35, peak: 0.90 },
  { left: '30%', size: 6, dx: -16, duration: 2.65, delay: 1.05, peak: 0.98 },
  { left: '34%', size: 2.5, dx: 8, duration: 1.35, delay: 0.55, peak: 0.86 },
  { left: '37%', size: 4, dx: -11, duration: 1.75, delay: 1.45, peak: 0.95 },
  { left: '41%', size: 5, dx: 13, duration: 2.3, delay: 0.15, peak: 0.97 },
  { left: '44%', size: 2, dx: -7, duration: 1.0, delay: 0.8, peak: 0.82 },
  { left: '48%', size: 6.5, dx: 9, duration: 2.95, delay: 1.9, peak: 1.0 },
  { left: '51%', size: 3.5, dx: -13, duration: 1.5, delay: 0.4, peak: 0.92 },
  { left: '55%', size: 2.5, dx: 16, duration: 1.18, delay: 1.0, peak: 0.86 },
  { left: '58%', size: 5.5, dx: -10, duration: 2.45, delay: 0.6, peak: 0.98 },
  { left: '62%', size: 3, dx: 12, duration: 1.3, delay: 0.2, peak: 0.90 },
  { left: '65%', size: 4.5, dx: -15, duration: 2.0, delay: 1.25, peak: 0.95 },
  { left: '69%', size: 2, dx: 8, duration: 0.9, delay: 0.65, peak: 0.80 },
  { left: '72%', size: 6, dx: -11, duration: 2.75, delay: 1.75, peak: 1.0 },
  { left: '76%', size: 3.5, dx: 14, duration: 1.6, delay: 0.3, peak: 0.93 },
  { left: '79%', size: 5, dx: -8, duration: 2.2, delay: 1.1, peak: 0.97 },
  { left: '83%', size: 2.5, dx: 10, duration: 1.1, delay: 0.75, peak: 0.88 },
  { left: '86%', size: 4, dx: -13, duration: 1.9, delay: 1.5, peak: 0.94 },
  { left: '89%', size: 6, dx: 11, duration: 2.6, delay: 0.45, peak: 0.99 },
  { left: '92%', size: 2.5, dx: -9, duration: 1.25, delay: 0.95, peak: 0.85 },
  { left: '95%', size: 4.5, dx: 12, duration: 2.1, delay: 1.35, peak: 0.95 },
  { left: '97%', size: 3, dx: -10, duration: 1.4, delay: 0.15, peak: 0.90 }
] as const

function ControlLighting({ busy, surface = 'window' }: { busy: boolean; surface?: 'window' | 'card' }) {
  const [lit, setLit] = useState(busy)
  const [animating, setAnimating] = useState(busy)
  useEffect(() => {
    if (busy) {
      setLit(true)
      setAnimating(true)
      return
    }
    // Bridge short gaps between consecutive actions before fading the frame,
    // and keep motion running through the full 3s opacity fade-out.
    let stopTimer: ReturnType<typeof setTimeout> | undefined
    const fadeTimer = setTimeout(() => {
      setLit(false)
      stopTimer = setTimeout(() => setAnimating(false), 3100)
    }, 260)
    return () => {
      clearTimeout(fadeTimer)
      if (stopTimer !== undefined) clearTimeout(stopTimer)
    }
  }, [busy])
  return <div className="control-lighting" data-lit={busy || lit} data-animating={busy || lit || animating} data-surface={surface} aria-hidden="true">
    <i className="light-top">
      {TOP_LIGHT_MOTES.map((mote, index) => (
        <span key={index} className="light-mote" style={{
          left: mote.left,
          width: `${mote.size}px`,
          height: `${mote.size}px`,
          animationDuration: `${mote.duration}s`,
          animationDelay: `-${mote.delay}s`,
          ['--mote-dx' as string]: `${mote.dx}px`,
          ['--mote-peak' as string]: String(mote.peak)
        }} />
      ))}
    </i>
    {surface === 'window' && <i className="light-frame" />}
  </div>
}

const slotTabOrders = new Map<string, string[]>()

function mergeTabOrder(slotId: string, pages: PageState[]): PageState[] {
  const existing = slotTabOrders.get(slotId) ?? []
  const byId = new Map(pages.map((p) => [p.page_id, p]))
  const orderedIds = existing.filter((id) => byId.has(id))
  for (const p of pages) {
    if (!orderedIds.includes(p.page_id)) orderedIds.push(p.page_id)
  }
  slotTabOrders.set(slotId, orderedIds)
  return orderedIds.map((id) => byId.get(id)!).filter(Boolean)
}

function BrowserToolbar({ slot, page, active, actualSize, onToggleSize, editing, setEditing, run, onTakeover, onChoose, onNewTab, onCloseTab, onScreenshot, recordingControl, onClose, splitMode = false }: {
  slot: SlotState; page: PageState; active: DeskState['takeover']; editing?: string; setEditing(value?: string): void;
  actualSize: boolean; onToggleSize(): void;
  run: Run; onTakeover(address?: string, anchor?: AnchorRect): void; onChoose(pageId: string): void;
  onNewTab(): void; onCloseTab(pageId: string): void; onScreenshot(): Promise<void>; onClose(): void
  recordingControl: ReactNode
  splitMode?: boolean
}) {
  const { lang, t } = useI18n()
  const [copied, setCopied] = useState(false)
  const [capturing, setCapturing] = useState(false)
  const [capturedOk, setCapturedOk] = useState(false)
  const [dismissedBlank, setDismissedBlank] = useState(false)
  const [loadedExtensions, setLoadedExtensions] = useState<BrowserExtension[]>([])
  const [downloads, setDownloads] = useState<DownloadInfo[]>([])
  const takeoverBtnRef = useRef<HTMLButtonElement>(null)
  const tabStripRef = useRef<HTMLDivElement>(null)
  const pageGeneration = useRef(0)
  useEffect(() => {
    setCopied(false)
    setCapturing(false)
    setCapturedOk(false)
    setDismissedBlank(false)
    return () => { pageGeneration.current++ }
  }, [page.page_id])
  const automationPage = slot.automation_active ? slot.automation_page_id : undefined
  const [lastAutomationPage, setLastAutomationPage] = useState(automationPage)
  useEffect(() => {
    if (automationPage) setLastAutomationPage(automationPage)
  }, [automationPage])
  const isBlank = !page.url || page.url === 'about:blank'
  const activeEditing = editing !== undefined ? editing : (active && isBlank && !dismissedBlank ? '' : undefined)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1400)
    return () => clearTimeout(timer)
  }, [copied])
  useEffect(() => {
    if (!capturedOk) return
    const timer = setTimeout(() => setCapturedOk(false), 1400)
    return () => clearTimeout(timer)
  }, [capturedOk])
  useEffect(() => {
    if (!active) return
    let live = true
    const unsubscribe = window.nagi.subscribeDownloads((items) => { if (live) setDownloads(items) })
    void window.nagi.downloads().then((items) => { if (live) setDownloads(items) }).catch(() => undefined)
    return () => { live = false; unsubscribe() }
  }, [active])
  useEffect(() => {
    if (!slot.personal || !active) return
    let live = true
    const load = () => {
      void window.nagi.extensions(slot.slot_id).then((items) => { if (live) setLoadedExtensions(items) }).catch(() => undefined)
    }
    load()
    const unsubscribe = window.nagi.subscribeExtensions(load)
    return () => { live = false; unsubscribe() }
  }, [slot.slot_id, slot.personal, active, slot.pages.length])
  const pinnedExtensions = loadedExtensions.filter((ext) => ext.pinned)
  const activeDownloads = downloads.filter((item) => item.state === 'progressing')
  const completedDownloads = downloads.filter((item) => item.state === 'completed')
  const activeTotal = activeDownloads.reduce((sum, item) => sum + item.total_bytes, 0)
  const activeReceived = activeDownloads.reduce((sum, item) => sum + item.received_bytes, 0)
  const downloadPercent = activeDownloads.length > 0 && activeTotal > 0
    ? Math.min(99, Math.round((activeReceived / activeTotal) * 100)) : null
  const browserAction = (action: BrowserAction) => run(() => window.nagi.browserAction(slot.slot_id, page.page_id, action))
  const contextMenu = () => run(async () => {
    const generation = pageGeneration.current
    const address = await window.nagi.addressMenu(slot.slot_id, page.page_id)
    if (address === null || pageGeneration.current !== generation) return
    if (active) setEditing(address)
    else onTakeover(address, rectOf(takeoverBtnRef.current))
  })
  const cancelEditing = () => {
    if (isBlank) setDismissedBlank(true)
    setEditing()
  }

  const viewportMode = active?.viewport_mode ?? (slot.personal ? 'adaptive' : 'fixed')
  const zoomScale = active?.zoom_scale ?? 1
  const zoomPercent = Math.round(zoomScale * 100)
  const vpW = active?.viewport_width ?? slot.viewport.width
  const vpH = active?.viewport_height ?? slot.viewport.height
  const viewportPill = <button type="button" className="viewport-circle"
    data-mode={viewportMode}
    data-scaled={zoomPercent !== 100 || undefined}
    aria-label={t.viewportZoomAria}
    title={viewportMode === 'adaptive'
      ? t.viewportAdaptiveTip(zoomPercent)
      : t.viewportFixedTip(vpW, vpH, zoomPercent)}
    onClick={(event) => {
      const rect = event.currentTarget.getBoundingClientRect()
      run(() => window.nagi.openViewportPopover(slot.slot_id, page.page_id, Math.round(rect.right)))
    }}>
    <Icon name={viewportMode === 'adaptive' ? 'adaptive' : 'fixedFrame'} />
  </button>

  const openTabMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    run(async () => {
      const chosen = await window.nagi.tabMenu(slot.slot_id, page.page_id, Math.round(rect.left), Math.round(rect.bottom + 4))
      if (chosen && chosen !== page.page_id) onChoose(chosen)
    })
  }

  const [tabOrderTick, setTabOrderTick] = useState(0)
  const suppressTabClickRef = useRef(false)
  const orderedPages = mergeTabOrder(slot.slot_id, slot.pages)
  void tabOrderTick

  const commitTabMove = (fromIndex: number, toIndex: number) => {
    if (fromIndex === toIndex) return
    const current = [...(slotTabOrders.get(slot.slot_id) ?? slot.pages.map((p) => p.page_id))]
    if (fromIndex < 0 || toIndex < 0 || fromIndex >= current.length || toIndex >= current.length) return
    const [moved] = current.splice(fromIndex, 1)
    current.splice(toIndex, 0, moved)
    slotTabOrders.set(slot.slot_id, current)
    setTabOrderTick((v) => v + 1)
  }

  const startTabPointer = (event: React.PointerEvent<HTMLDivElement>, index: number) => {
    if (event.button !== 0 || orderedPages.length <= 1) return
    if ((event.target as HTMLElement).closest('.tab-close')) return
    const strip = tabStripRef.current
    if (!strip) return
    const tabEls = [...strip.querySelectorAll<HTMLElement>('.browser-tab[data-tab-id]')]
    if (tabEls.length !== orderedPages.length) return
    const rects = tabEls.map((el) => {
      const r = el.getBoundingClientRect()
      return { el, left: r.left, width: r.width, center: r.left + r.width / 2 }
    })
    const selfEl = event.currentTarget
    const selfRect = rects[index]
    const firstRect = rects[0]
    const lastRect = rects[rects.length - 1]
    const gap = rects.length > 1 ? Math.max(4, rects[1].left - (rects[0].left + rects[0].width)) : 6
    const stride = selfRect.width + gap
    const minDx = firstRect.left - selfRect.left
    const maxDx = (lastRect.left + lastRect.width) - (selfRect.left + selfRect.width)
    const startX = event.clientX
    const pointerId = event.pointerId
    let active = false
    let toIndex = index

    const applyNeighborShifts = (targetIdx: number) => {
      for (let i = 0; i < rects.length; i++) {
        if (i === index) continue
        let shift = 0
        if (index < targetIdx && i > index && i <= targetIdx) shift = -stride
        else if (index > targetIdx && i >= targetIdx && i < index) shift = stride
        rects[i].el.style.transform = shift ? `translate3d(${shift}px, 0, 0)` : ''
      }
    }

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return
      const rawDx = moveEvent.clientX - startX
      if (!active) {
        if (Math.abs(rawDx) < 4) return
        active = true
        suppressTabClickRef.current = true
        try { selfEl.setPointerCapture(pointerId) } catch { /* ignore */ }
        strip.dataset.reordering = 'true'
        strip.style.setProperty('-webkit-app-region', 'no-drag')
        selfEl.dataset.dragging = 'true'
      }
      const dx = Math.max(minDx, Math.min(maxDx, rawDx))
      selfEl.style.transform = `translate3d(${dx}px, 0, 0)`
      const draggedLeft = selfRect.left + dx
      const draggedRight = selfRect.left + selfRect.width + dx
      let nextIndex = index
      for (let i = 0; i < rects.length; i++) {
        if (i === index) continue
        if (i < index && draggedLeft < rects[i].center) {
          nextIndex = Math.min(nextIndex, i)
        } else if (i > index && draggedRight > rects[i].center) {
          nextIndex = Math.max(nextIndex, i)
        }
      }
      if (nextIndex !== toIndex) {
        toIndex = nextIndex
        applyNeighborShifts(toIndex)
      }
    }

    const onEnd = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointerId) return
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
      try {
        if (selfEl.hasPointerCapture(pointerId)) selfEl.releasePointerCapture(pointerId)
      } catch { /* ignore */ }
      if (!active) return
      delete strip.dataset.reordering
      strip.style.removeProperty('-webkit-app-region')
      delete selfEl.dataset.dragging
      for (const item of rects) item.el.style.transform = ''
      commitTabMove(index, toIndex)
      setTimeout(() => { suppressTabClickRef.current = false }, 50)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
  }

  return <header className="browser-shell" data-mode={active ? 'human' : 'view'} data-owner={slot.personal ? 'personal' : 'ai'}>
    <div className="page-tabs drag-region" aria-label={active ? t.tabsTakeoverAria : t.tabsViewAria}>
      <button type="button" className="tab-count-btn" aria-label={t.tabsOpenCount(slot.pages.length)}
        title={t.tabsOpenCountTip(slot.pages.length)} onClick={openTabMenu}>
        <span>{slot.pages.length}</span>
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
          <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <div className="tab-strip" ref={tabStripRef}
        onWheel={(event) => {
          const el = tabStripRef.current
          if (!el || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
          if (el.scrollWidth > el.clientWidth) {
            el.scrollLeft += event.deltaY
            event.preventDefault()
          }
        }}>
        {orderedPages.map((item, index) => {
          const selected = item.page_id === page.page_id
          const aiActive = Boolean(slot.automation_active && slot.automation_page_id === item.page_id)
          const title = item.url === 'about:blank' ? t.blankPage : item.title || (!item.url ? t.blankPage : index ? t.previewTab : t.mainPageTab)
          return <div key={item.page_id} className="browser-tab"
            data-tab-id={item.page_id}
            data-selected={selected || undefined}
            data-ai={aiActive || undefined}
            onPointerDown={(event) => startTabPointer(event, index)}
            onAuxClick={(event) => {
              if (event.button === 1) {
                event.preventDefault()
                onCloseTab(item.page_id)
              }
            }}>
            {(automationPage ?? lastAutomationPage) === item.page_id &&
              <span className="tab-ai-flame" aria-hidden="true">
                <span className="flame-orb o5" /><span className="flame-orb o4" /><span className="flame-orb o3" />
                <span className="flame-orb o2" /><span className="flame-orb o1" /><span className="flame-orb o0" />
              </span>}
            <button type="button" className="tab-label" aria-pressed={selected} disabled={!item.ready}
              title={aiActive ? t.aiAutomatingParen(title) : title} onClick={() => {
                if (suppressTabClickRef.current) return
                onChoose(item.page_id)
              }}>
              {item.favicon ? <img className="tab-favicon" src={item.favicon} alt="" draggable={false} /> : <Icon name="globe" />}
              <span>{title}</span>
            </button>
            <button type="button" className="tab-close" title={t.closeTabTitle} aria-label={t.closeTabAria(title)}
              onClick={() => onCloseTab(item.page_id)}><Icon name="close" /></button>
          </div>
        })}
        {active && slot.personal && <button className="icon-button new-tab-btn" aria-label={t.newTabTitle} title={t.newTabTitle} onClick={onNewTab}>
          <Icon name="plus" />
        </button>}
      </div>
      <div className="seat-identity">
        {slot.assigned_account && <span className="assigned" title={slot.assigned_account}>{t.assignedAccount(slot.assigned_account)}</span>}
        {slot.personal ? <span className="owner-chip owner-chip-solo" data-owner="personal" title={slotTitle(slot, lang)}>
          <Icon name="user" />{slotTitle(slot, lang)}
        </span> : <>
          <span className="owner-chip" data-owner="ai"><Icon name="spark" />AI</span>
          <strong className="browser-seat" title={slotTitle(slot, lang)}>{slotTitle(slot, lang)}</strong>
        </>}
      </div>
      {windowsDesktop && <WindowControls overview={splitMode} />}
    </div>
    <div className="browser-toolbar">
      <div className="browser-navigation">
        <button className="icon-button" aria-label={t.navBack} title={t.navBack} disabled={!active?.can_go_back} onClick={() => browserAction('back')}><Icon name="back"/></button>
        <button className="icon-button" aria-label={t.navForward} title={t.navForward} disabled={!active?.can_go_forward} onClick={() => browserAction('forward')}><Icon name="forward"/></button>
        <button className="icon-button" aria-label={t.navReload} title={t.navReload} disabled={!active} onClick={() => browserAction('reload')}><Icon name="reload"/></button>
      </div>
      {active && activeEditing !== undefined ? <form className="address-edit" onSubmit={(event) => {
        event.preventDefault()
        const next = normalizeAddress(String(new FormData(event.currentTarget).get('address') ?? ''))
        if (!next) return
        run(async () => {
          await window.nagi.navigate(slot.slot_id, page.page_id, next)
          setEditing()
        })
      }}>
        <input key={page.page_id} aria-label={t.editUrlAria} type="text" name="address" defaultValue={activeEditing}
          placeholder={t.editUrlPlaceholder} autoFocus required
          onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); cancelEditing() } }} />
        <button className="bare address-go" type="submit">{t.goBtn}</button>
        <button className="icon-button" type="button" aria-label={t.cancelEditUrl} onClick={cancelEditing}><Icon name="close" /></button>
      </form> : <div className="address" onContextMenu={(event) => { event.preventDefault(); contextMenu() }}>
        <Icon name="globe" />
        <span className="address-text"
          style={active && slot.personal ? { cursor: 'text' } : undefined}
          title={active && slot.personal ? t.urlClickEditTip : t.urlRightClickTip}
          tabIndex={0} aria-label={t.currentUrlAria}
          onClick={() => { if (active && slot.personal) setEditing(isBlank ? '' : page.url) }}
          onKeyDown={(event) => {
            if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
              event.preventDefault()
              contextMenu()
            }
          }}>{isBlank ? t.blankPage : page.url}</span>
        {recordingControl}
        {!isBlank && <button className="icon-button" aria-label={t.screenshotPage}
          title={capturing ? t.screenshotCapturing : t.screenshotPageTitle(vpW, vpH)}
          disabled={!page.ready || capturing}
          onClick={() => {
            setCapturing(true)
            const generation = pageGeneration.current
            void onScreenshot().then(() => {
              if (pageGeneration.current === generation) setCapturedOk(true)
            }, () => {}).finally(() => {
              if (pageGeneration.current === generation) setCapturing(false)
            })
          }}><Icon name={capturedOk ? 'check' : 'camera'} /></button>}
        <button className="icon-button" aria-label={copied ? t.copiedUrl : t.copyUrl} title={copied ? t.copiedShort : t.copyUrl}
          disabled={!page.url || page.url === 'about:blank'} onClick={() => run(async () => {
            const generation = pageGeneration.current
            await window.nagi.copyAddress(slot.slot_id, page.page_id)
            if (pageGeneration.current === generation) setCopied(true)
          })}><Icon name={copied ? 'check' : 'copy'} /></button>
      </div>}
      {active && slot.personal && <div className="toolbar-ext-group" role="group" aria-label={t.extToolbarAria}>
        {pinnedExtensions.length > 0 && <div className="toolbar-pinned-exts">
          {pinnedExtensions.map((ext) => <button key={ext.id} type="button" className="toolbar-pin-btn"
            data-extension-id={ext.id}
            aria-label={ext.name}
            title={t.extToolbarTip(ext.name)}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              run(() => window.nagi.openExtensionPopup(slot.slot_id, page.page_id, ext.id, Math.round(rect.right)))
            }}
            onContextMenu={(event) => {
              event.preventDefault()
              run(() => window.nagi.extensionMenu(slot.slot_id, page.page_id, ext.id))
            }}>
            {ext.icon_data_url ? <img src={ext.icon_data_url} alt="" draggable={false} /> : <Icon name="puzzle" />}
          </button>)}
        </div>}
        <button className="toolbar-ext-btn" type="button"
          aria-label={t.extensionsTitle} title={t.extensionsManageTip}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect()
            run(() => window.nagi.openExtensionsPopover(slot.slot_id, page.page_id, Math.round(rect.right)))
          }}>
          <Icon name="puzzle" />
          {pinnedExtensions.length === 0 && loadedExtensions.length > 0 && <span>{loadedExtensions.length}</span>}
        </button>
      </div>}
      {active && (slot.personal || downloads.length > 0) && <button className="toolbar-dl-btn" type="button"
        data-state={activeDownloads.length > 0 ? 'progressing' : completedDownloads.length > 0 ? 'done' : undefined}
        aria-label={t.downloadsTitle} title={activeDownloads.length > 0 ? t.downloadsActiveTip : t.downloadsHistoryTip}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          run(() => window.nagi.openDownloadsPopover(Math.round(rect.right)))
        }}>
        <Icon name="download" />
        {activeDownloads.length > 0 ? <span>{downloadPercent !== null ? `${downloadPercent}%` : t.downloadingShort}</span> :
          completedDownloads.length > 0 ? <span>{completedDownloads.length}</span> : null}
      </button>}
      <div className="browser-controls">{active ? slot.personal ? <>
        {viewportPill}
        <button className="toolbar-cta toolbar-personal-return" title={t.releaseTip} onClick={() => run(window.nagi.release)}>
          <Icon name="return" />{t.releaseBtn}
        </button>
        <button className="icon-button toolbar-close" aria-label={t.collapseSeatTip} title={t.collapseSeatTip} onClick={onClose}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6.5 12h11" />
          </svg>
        </button>
      </> : <>
        <span className="seat-mode-label seat-mode-icon-only" data-busy={slot.automation_active || undefined} role="status"
          aria-label={slot.automation_active ? t.aiOperating : t.sharedControl}
          title={slot.automation_active ? t.aiOperatingShared : t.sharedControl}>
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4.5 19.5c0-3.3 3.36-5.5 7.5-5.5s7.5 2.2 7.5 5.5a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1Z" /></svg>
        </span>
        {viewportPill}
        <button className="toolbar-cta toolbar-return" title={t.releaseTip} onClick={() => run(window.nagi.release)}><Icon name="return" />{t.releaseBtn}</button>
        <button className="icon-button toolbar-close" aria-label={t.collapseSeatTip} title={t.collapseSeatTip} onClick={onClose}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6.5 12h11" />
          </svg>
        </button>
      </> : <>
        <span className="seat-mode-label seat-mode-icon-only" data-busy={slot.automation_active || undefined} role="status"
          aria-label={slot.automation_active || !page.ready || slot.controller !== 'codex' ? activityLabel(slot, page.ready, lang) : t.readOnlyView}
          title={slot.automation_active || !page.ready || slot.controller !== 'codex' ? activityLabel(slot, page.ready, lang) : t.readOnlyView}>
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path fillRule="evenodd" clipRule="evenodd" d="M12 5C6.8 5 2.7 8.4 1.4 12c1.3 3.6 5.4 7 10.6 7s9.3-3.4 10.6-7C21.3 8.4 17.2 5 12 5Zm0 10.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4Z" /></svg>
        </span>
        <button type="button" className="viewport-circle" aria-pressed={actualSize} disabled={!page.ready}
          aria-label={actualSize ? t.fitWindowTip : t.actualSizeTip}
          title={actualSize ? t.fitWindowTip : t.actualSizeTip} onClick={onToggleSize}>
          <Icon name={actualSize ? 'fixedFrame' : 'adaptive'} />
        </button>
        <button ref={takeoverBtnRef} className="toolbar-cta toolbar-return toolbar-takeover" disabled={!page.ready || slot.controller !== 'codex'}
          onClick={(event) => onTakeover(undefined, rectOf(event.currentTarget))}><Icon name="expand" />{t.takeover}</button>
        <button className="icon-button toolbar-close" aria-label={t.collapseSeatTip} title={t.collapseSeatTip} onClick={onClose}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6.5 12h11" />
          </svg>
        </button>
      </>}</div>
    </div>
  </header>
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function usePopoverAutoSize(ref: RefObject<HTMLDivElement | null>, dep: unknown) {
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const sync = () => {
      const height = Math.ceil(el.getBoundingClientRect().height)
      if (height > 0) void window.nagi.resizePopover(height).catch(() => undefined)
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref, dep])
}

function PromptDialogView({ context }: { context: PromptDialogContext }) {
  const rootRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState(context.input?.defaultValue ?? '')
  const [submitting, setSubmitting] = useState(false)

  usePopoverAutoSize(rootRef, `${context.title}:${context.subtitle ?? ''}:${context.message}:${context.detail ?? ''}:${Boolean(context.input)}`)

  useEffect(() => {
    if (context.input) {
      inputRef.current?.focus()
      inputRef.current?.select()
    } else if (context.cancelLabel) {
      cancelRef.current?.focus()
    } else {
      confirmRef.current?.focus()
    }
  }, [context.cancelLabel, context.input])

  const decide = (confirmed: boolean) => {
    if (submitting) return
    setSubmitting(true)
    const payload = context.input && confirmed ? value : undefined
    void window.nagi.resolvePrompt(confirmed, payload).catch(() => setSubmitting(false))
  }

  return <div
    ref={rootRef}
    className="popover-card prompt-card"
    role="dialog"
    aria-modal="true"
    aria-label={context.title}
    data-tone={context.tone}
    onKeyDown={(event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        decide(false)
      }
    }}
  >
    <div className="prompt-body">
      <span className="prompt-badge" data-tone={context.tone} aria-hidden="true">
        <Icon name={context.tone === 'info' ? 'info' : 'warning'} />
      </span>
      <div className="prompt-copy">
        {context.subtitle && <span className="prompt-subtitle" title={context.subtitle}>{context.subtitle}</span>}
        <h2 className="prompt-heading">{context.message}</h2>
        {context.detail && <p className="prompt-detail">{context.detail}</p>}
        {context.input && <input
          ref={inputRef}
          type="text"
          className="prompt-input"
          value={value}
          placeholder={context.input.placeholder}
          disabled={submitting}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              decide(true)
            }
          }}
        />}
      </div>
    </div>
    <footer className="prompt-actions">
      {context.cancelLabel && <button
        ref={cancelRef}
        type="button"
        className="btn-ghost"
        disabled={submitting}
        onClick={() => decide(false)}
      >{context.cancelLabel}</button>}
      <button
        ref={confirmRef}
        type="button"
        className={context.confirmDanger ? 'danger-button' : 'primary'}
        disabled={submitting}
        onClick={() => decide(true)}
      >{context.confirmLabel}</button>
    </footer>
  </div>
}

function ExtensionsPopover({ slotId, pageId }: { slotId: string; pageId: string }) {
  const { t } = useI18n()
  const rootRef = useRef<HTMLDivElement>(null)
  const [items, setItems] = useState<BrowserExtension[]>([])
  const [busyId, setBusyId] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    const load = () => {
      void window.nagi.extensions(slotId).then((next) => { if (live) setItems(next) }).catch(() => undefined)
    }
    load()
    const unsubscribe = window.nagi.subscribeExtensions(load)
    return () => { live = false; unsubscribe() }
  }, [slotId])
  usePopoverAutoSize(rootRef, items.length)

  async function togglePin(ext: BrowserExtension) {
    if (!ext.store_id) return
    const nextPinned = !ext.pinned
    setBusyId(ext.id)
    setItems((prev) => prev.map((item) => item.id === ext.id ? { ...item, pinned: nextPinned } : item))
    try {
      await window.nagi.pinExtension(ext.store_id, nextPinned)
    } catch {
      setItems((prev) => prev.map((item) => item.id === ext.id ? { ...item, pinned: ext.pinned } : item))
    } finally {
      setBusyId(null)
    }
  }

  return <div ref={rootRef} className="popover-card" role="dialog" aria-label={t.extensionsTitle}>
    <header className="popover-header">
      <div className="popover-title-wrap">
        <h2>{t.extensionsTitle}</h2>
        {items.length > 0 && <span className="popover-count">{items.length}</span>}
      </div>
      <span className="popover-caption">{t.extPopoverCaption}</span>
    </header>
    <div className="popover-body">
      {items.length === 0 ? <div className="popover-empty">
        <span className="popover-empty-icon"><Icon name="puzzle" /></span>
        <p>{t.extEmptyTitle}</p>
        <span>{t.extEmptyDesc}</span>
      </div> : <ul className="popover-list">
        {items.map((ext) => <li key={ext.id} className="popover-ext-row">
          <button type="button" className="popover-ext-trigger"
            title={ext.has_popup ? t.extOpenPopupTip(ext.name) : ext.has_options ? t.extOpenOptionsTip(ext.name) : ext.name}
            disabled={!ext.has_popup && !ext.has_options}
            onClick={() => {
              if (ext.has_popup) void window.nagi.openExtensionPopup(slotId, pageId, ext.id)
              else if (ext.has_options) void window.nagi.openExtensionOptions(slotId, pageId, ext.id)
            }}>
            <ExtensionThumb icon={ext.icon_data_url} />
            <span className="popover-ext-info">
              <span className="popover-ext-name" title={ext.name}>{ext.name}</span>
              <span className="popover-ext-sub">v{ext.version}{ext.pinned ? t.extPinnedSuffix : ''}</span>
            </span>
          </button>
          <div className="popover-row-actions">
            {ext.store_id && <button type="button" className="popover-icon-btn popover-pin-toggle"
              aria-label={ext.pinned ? t.extUnpinTip : t.extPinTip}
              aria-pressed={Boolean(ext.pinned)}
              data-pinned={ext.pinned || undefined}
              title={ext.pinned ? t.extUnpinTip : t.extPinTip}
              disabled={busyId === ext.id}
              onClick={() => void togglePin(ext)}>
              <Icon name="pin" />
            </button>}
            {ext.has_options && <button type="button" className="popover-icon-btn"
              aria-label={t.extOptionsTip} title={t.extOptionsTip}
              onClick={() => void window.nagi.openExtensionOptions(slotId, pageId, ext.id)}>
              <Icon name="settings" />
            </button>}
          </div>
        </li>)}
      </ul>}
    </div>
    <footer className="popover-footer">
      <button type="button" className="popover-foot-btn" onClick={() => void window.nagi.pickAndInstallExtension()}>
        <Icon name="plus" />{t.extInstallLocalBtn}
      </button>
      <button type="button" className="popover-foot-btn popover-foot-primary" onClick={() => void window.nagi.openSettingsFromPopover('extensions')}>
        <Icon name="settings" />{t.extManageBtn}
      </button>
    </footer>
  </div>
}

function DownloadsPopover() {
  const { t } = useI18n()
  const rootRef = useRef<HTMLDivElement>(null)
  const [items, setItems] = useState<DownloadInfo[]>([])
  const [installError, setInstallError] = useState<{ id: string; message: string }>()
  useEffect(() => {
    let live = true
    const unsubscribe = window.nagi.subscribeDownloads((next) => { if (live) setItems(next) })
    void window.nagi.downloads().then((next) => { if (live) setItems(next) }).catch(() => undefined)
    return () => { live = false; unsubscribe() }
  }, [])
  usePopoverAutoSize(rootRef, items.length)

  return <div ref={rootRef} className="popover-card" role="dialog" aria-label={t.dlPopoverTitle}>
    <header className="popover-header">
      <div className="popover-title-wrap">
        <h2>{t.dlPopoverTitle}</h2>
        {items.length > 0 && <span className="popover-count">{items.length}</span>}
      </div>
      <button type="button" className="popover-header-btn" onClick={() => void window.nagi.downloadAction('folder')}>
        <Icon name="folder" />{t.openFolder}
      </button>
    </header>
    <div className="popover-body">
      {items.length === 0 ? <div className="popover-empty">
        <span className="popover-empty-icon"><Icon name="download" /></span>
        <p>{t.dlEmptyTitle}</p>
        <span>{t.dlEmptyDesc}</span>
      </div> : <ul className="popover-list">
        {items.slice(0, 12).map((item) => {
          const pct = item.state === 'progressing' && item.total_bytes > 0
            ? Math.min(99, Math.round((item.received_bytes / item.total_bytes) * 100)) : null
          return <li key={item.id} className="popover-dl-row">
            <div className="popover-dl-main">
              <span className="popover-ext-name" title={item.filename}>{item.filename}</span>
              <span className="popover-ext-sub">
                {item.state === 'progressing'
                  ? (pct !== null ? t.dlProgressPct(pct, formatBytes(item.received_bytes), formatBytes(item.total_bytes)) : t.dlProgressBytes(formatBytes(item.received_bytes)))
                  : item.state === 'completed'
                    ? t.dlCompleted(formatBytes(item.total_bytes || item.received_bytes))
                    : item.state === 'cancelled' ? t.dlCancelled : t.dlInterrupted}
                {item.extension === 'checking' && t.dlExtChecking}
                {item.extension === 'recognized' && t.dlExtRecognized}
                {item.extension === 'other' && t.dlExtOther}
                {item.extension === 'unreadable' && t.dlExtUnreadable}
              </span>
              {item.installation?.state === 'installed' && <span className="popover-ext-sub" role="status">{t.dlExtInstalled}</span>}
              {(item.installation?.state === 'failed' || installError?.id === item.id) &&
                <span className="popover-install-error" role="alert">
                  {item.installation?.message ?? installError?.message}
                </span>}
              {item.state === 'progressing' && <div className="popover-dl-bar">
                <i style={{ width: `${pct ?? 25}%` }} />
              </div>}
            </div>
            <div className="popover-row-actions">
              {item.state === 'progressing' && <button type="button" className="popover-icon-btn"
                aria-label={t.dlCancelTip} title={t.dlCancelTip}
                onClick={() => void window.nagi.downloadAction('cancel', item.id)}>
                <Icon name="close" />
              </button>}
              {item.extension === 'recognized' && item.installation?.state !== 'installed' &&
                <button type="button" className="popover-install-pill"
                disabled={item.installation?.state === 'installing'}
                onClick={() => {
                  setInstallError(undefined)
                  void window.nagi.downloadAction('install', item.id).catch(() => {
                    setInstallError({ id: item.id, message: t.dlInstallStartErr })
                  })
                }}>
                {item.installation?.state === 'installing' ? t.dlInstalling : t.dlInstallExt}
              </button>}
              {item.state === 'completed' && <button type="button" className="popover-icon-btn"
                aria-label={windowsDesktop ? t.revealInWin : t.revealInMac}
                title={windowsDesktop ? t.revealInWin : t.revealInMac}
                onClick={() => void window.nagi.downloadAction('reveal', item.id)}>
                <Icon name="folder" />
              </button>}
              {item.state === 'completed' && <button type="button" className="popover-icon-btn"
                aria-label={t.dlOpenFileTip} title={t.dlOpenFileTip}
                onClick={() => void window.nagi.downloadAction('open', item.id)}>
                <Icon name="expand" />
              </button>}
            </div>
          </li>
        })}
      </ul>}
    </div>
  </div>
}

function ViewportPopover({ slotId }: { slotId: string }) {
  const { t } = useI18n()
  const rootRef = useRef<HTMLDivElement>(null)
  const [desk, setDesk] = useState<DeskState>(blank)
  const [customW, setCustomW] = useState('')
  const [customH, setCustomH] = useState('')
  useEffect(() => {
    let live = true
    const unsubscribe = window.nagi.subscribe((next) => { if (live) setDesk(next) })
    void window.nagi.state().then((next) => { if (live) setDesk(next) }).catch(() => undefined)
    return () => { live = false; unsubscribe() }
  }, [])
  const slot = desk.slots.find((item) => item.slot_id === slotId)
  const mode = desk.takeover?.viewport_mode ?? (slot?.personal ? 'adaptive' : 'fixed')
  const scale = desk.takeover?.zoom_scale ?? 1
  const isFill = Boolean(desk.takeover?.viewport_fill)
  const vpWidth = desk.takeover?.viewport_width ?? slot?.viewport.width ?? 1440
  const vpHeight = desk.takeover?.viewport_height ?? slot?.viewport.height ?? 900
  const pct = Math.round(scale * 100)
  useEffect(() => {
    setCustomW(String(vpWidth))
    setCustomH(String(vpHeight))
  }, [vpWidth, vpHeight])
  usePopoverAutoSize(rootRef, `${mode}:${pct}:${isFill}:${vpWidth}x${vpHeight}`)

  const apply = (nextMode: 'fixed' | 'adaptive', nextScale?: number | 'fit' | 'fill', size?: { width: number; height: number }) => {
    void window.nagi.setViewport(nextMode, nextScale, size).catch(() => undefined)
  }
  const step = (delta: number) => {
    const min = mode === 'fixed' ? 0.25 : 0.5
    const next = Math.round(Math.max(min, Math.min(3, scale + delta)) * 10) / 10
    apply(mode, next)
  }
  const applyCustom = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const w = Math.round(Number(customW))
    const h = Math.round(Number(customH))
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 320 || h < 240) return
    apply('fixed', undefined, { width: Math.min(3840, w), height: Math.min(2160, h) })
  }

  return <div ref={rootRef} className="popover-card vp-menu">
    <div className="vp-zoom-row">
      <span className="vp-label">{t.vpZoomLabel}</span>
      <div className="vp-zoom-ctrl">
        {mode === 'fixed' && <button type="button" className="vp-fit-link" data-active={isFill || undefined}
          title={t.vpFitFillTip}
          onClick={() => apply('fixed', 'fill')}>{t.vpFitBtn}</button>}
        <button type="button" className="vp-icon-btn" aria-label={t.vpZoomOut} disabled={scale <= (mode === 'fixed' ? 0.26 : 0.51)}
          onClick={() => step(-0.1)}><Icon name="minus" /></button>
        <button type="button" className="vp-pct-btn" title={t.vpReset100}
          onClick={() => apply(mode, 1)}>{pct}%</button>
        <button type="button" className="vp-icon-btn" aria-label={t.vpZoomIn} disabled={scale >= 2.99}
          onClick={() => step(0.1)}><Icon name="plus" /></button>
      </div>
    </div>
    <div className="vp-sep" />
    <div className="vp-modes" role="radiogroup" aria-label={t.vpModesAria}>
      <button type="button" className="vp-mode-item" role="radio" aria-checked={mode === 'adaptive'}
        onClick={() => apply('adaptive')}>
        <span className="vp-mode-lead"><Icon name="adaptive" />{t.vpModeAdaptive}</span>
        <span className="vp-mode-right">{mode === 'adaptive' && <Icon name="check" />}</span>
      </button>
      <button type="button" className="vp-mode-item" role="radio" aria-checked={mode === 'fixed'}
        onClick={() => apply('fixed')}>
        <span className="vp-mode-lead"><Icon name="fixedFrame" />{t.vpModeFixed}</span>
        <span className="vp-mode-right">{mode === 'fixed' && <Icon name="check" />}</span>
      </button>
    </div>
    {mode === 'fixed' && <div className="vp-res-section">
      <form className="vp-custom-row" onSubmit={applyCustom}>
        <input type="number" min={320} max={3840} aria-label={t.vpWidthAria} value={customW}
          onChange={(event) => setCustomW(event.target.value)} />
        <span className="vp-times">×</span>
        <input type="number" min={240} max={2160} aria-label={t.vpHeightAria} value={customH}
          onChange={(event) => setCustomH(event.target.value)} />
        <button type="submit" className="vp-apply-btn">{t.vpApplyBtn}</button>
      </form>
    </div>}
  </div>
}

function formatDuration(seconds: number) {
  const safe = Math.max(0, Math.floor(seconds))
  const mins = Math.floor(safe / 60)
  const secs = safe % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

type ActiveRecRef = {
  id: string
  slotId?: string
  label: string
  startedAt: number
  finishVideo: () => Promise<void>
  stream: MediaStream
  stopPump?: () => void
  captureStarted: number
  error?: unknown
}

function useWindowRecorder(onError: (problem: unknown) => void) {
  const [activeList, setActiveList] = useState<{ id: string; slotId?: string; label: string; startedAt: number }[]>([])
  const [elapsedSec, setElapsedSec] = useState(0)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState<RecordingSavedInfo | null>(null)
  const entriesRef = useRef<Map<string, ActiveRecRef>>(new Map())

  const earliestStart = activeList.length > 0 ? Math.min(...activeList.map((item) => item.startedAt)) : 0
  useEffect(() => {
    if (!earliestStart) {
      setElapsedSec(0)
      return
    }
    const tick = () => setElapsedSec(Math.floor((Date.now() - earliestStart) / 1000))
    tick()
    const timer = setInterval(tick, 500)
    return () => clearInterval(timer)
  }, [earliestStart])

  const syncList = () => {
    setActiveList([...entriesRef.current.values()].map(({ id, slotId, label, startedAt }) => ({ id, slotId, label, startedAt })))
  }

  async function stop(targetId?: string, silentError = false): Promise<RecordingSavedInfo | null> {
    const entries = entriesRef.current
    const current = targetId ? entries.get(targetId) : [...entries.values()].at(-1)
    if (!current) {
      if (silentError) throw new Error('当前没有进行中的录制。')
      return null
    }
    setBusy(true)
    entries.delete(current.id)
    syncList()
    try {
      const duration = Math.max(0, performance.now() - current.captureStarted)
      current.stopPump?.()
      await current.finishVideo()
      if (current.error) throw current.error
      const info = await window.nagi.finishRecording(current.id, duration)
      setSaved(info)
      return info
    } catch (problem) {
      await window.nagi.cancelRecording(current.id).catch(() => undefined)
      if (silentError) throw problem
      onError(problem)
      return null
    } finally {
      current.stream.getTracks().forEach((track) => track.stop())
      setBusy(false)
    }
  }

  async function start(target: RecordingTarget, silentError = false) {
    setBusy(true)
    setSaved(null)
    let sessionId = ''
    let stream: MediaStream | null = null
    let stopPump: (() => void) | undefined
    let startPump: (() => Promise<void>) | undefined
    try {
      const { recordVideoTrack } = await import('./recordVideoTrack')
      const session = await window.nagi.startRecording({ ...target, extension: 'mp4' })
      sessionId = session.id
      if (session.capture_mode === 'canvas') {
        const canvas = document.createElement('canvas')
        canvas.width = session.width
        canvas.height = session.height
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('无法初始化页面录制画布。')
        const track = new MediaStreamTrackGenerator({ kind: 'video' })
        const writer = track.writable.getWriter()
        stream = new MediaStream([track])
        let pumpStopped = false
        let pumpTimer: ReturnType<typeof setTimeout> | undefined
        stopPump = () => {
          if (pumpStopped) return
          pumpStopped = true
          if (pumpTimer) clearTimeout(pumpTimer)
          void writer.close().catch(() => undefined)
        }
        const drawOnce = async () => {
          const frame = target.kind === 'window' ? window.nagi.recordingFrame() : window.nagi.recordingFrame(target.slotId, target.pageId)
          const bytes = await frame.catch(() => null)
          if (!bytes || !bytes.byteLength || pumpStopped) return false
          const copy = new Uint8Array(bytes.byteLength)
          copy.set(bytes)
          const bitmap = await createImageBitmap(new Blob([copy], { type: 'image/jpeg' }))
          try {
            ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
          } finally {
            bitmap.close()
          }
          return true
        }
        let ready = await drawOnce()
        for (let retry = 0; !ready && retry < 4; retry++) {
          await new Promise(resolve => setTimeout(resolve, 100))
          ready = await drawOnce()
        }
        if (!ready) throw new Error('无法读取网页画面，请在页面加载完成后重试。')
        let firstFrameAt = 0
        const submitFrame = async () => {
          const frame = new VideoFrame(canvas, { timestamp: Math.round((performance.now() - firstFrameAt) * 1000) })
          try { await writer.write(frame) } finally { frame.close() }
        }
        const loop = async () => {
          if (pumpStopped) return
          try { if (await drawOnce() && !pumpStopped) await submitFrame() } catch { /* navigation or capture ended */ }
          if (!pumpStopped) pumpTimer = setTimeout(() => { void loop() }, 85)
        }
        startPump = async () => {
          firstFrameAt = performance.now()
          await submitFrame()
          pumpTimer = setTimeout(() => { void loop() }, 85)
        }
      } else {
        const constraints: MediaStreamConstraints = {
          audio: false,
          video: {
            mandatory: {
              chromeMediaSource: session.capture_mode === 'window' ? 'desktop' : 'tab',
              chromeMediaSourceId: session.source_id,
              maxFrameRate: 30,
              maxWidth: session.width,
              maxHeight: session.height
            }
          } as unknown as MediaTrackConstraints
        }
        stream = await navigator.mediaDevices.getUserMedia(constraints)
      }
      const track = stream.getVideoTracks()[0] as MediaStreamVideoTrack
      const captureStarted = performance.now()
      const video = await recordVideoTrack(track, session.id, session.capture_mode === 'canvas' ? 10_000_000 : 8_000_000, startPump)
      const entry: ActiveRecRef = {
        id: session.id,
        slotId: target.kind !== 'window' ? target.slotId : undefined,
        label: target.label ?? '画面',
        startedAt: Date.now(),
        finishVideo: video.finish,
        stream,
        stopPump,
        captureStarted
      }
      entriesRef.current.set(session.id, entry)
      void video.capture.then(() => {
        if (entriesRef.current.has(session.id)) void stop(session.id)
      }, (problem: unknown) => {
        entry.error = problem
        if (entriesRef.current.has(session.id)) void stop(session.id)
      })
      syncList()
      return {
        recording_id: session.id,
        capture_mode: session.capture_mode,
        filename: session.filename,
        path: session.path,
        width: video.width,
        height: video.height
      }
    } catch (problem) {
      stopPump?.()
      stream?.getTracks().forEach((track) => track.stop())
      if (sessionId) await window.nagi.cancelRecording(sessionId).catch(() => undefined)
      if (silentError) throw problem
      onError(problem)
      return null
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (!window.nagi?.subscribeRecordingCommand) return
    const unsubscribe = window.nagi.subscribeRecordingCommand((command) => {
      void (async () => {
        try {
          const data = command.action === 'start'
            ? await start(command.target, true)
            : await stop(command.recording_id, true)
          await window.nagi.reportRecordingCommandResult(command.request_id, { ok: true, data })
        } catch (problem) {
          await window.nagi.reportRecordingCommandResult(command.request_id, {
            ok: false,
            error: problem instanceof Error ? problem.message : String(problem)
          }).catch(() => undefined)
        }
      })()
    })
    window.nagi.notifyRecordingReady?.()
    return unsubscribe
  }, [])

  useEffect(() => () => {
    for (const current of entriesRef.current.values()) {
      current.stopPump?.()
      void current.finishVideo().catch(() => undefined)
      current.stream.getTracks().forEach((track) => track.stop())
    }
    entriesRef.current.clear()
  }, [])

  const activeSlotRecording = (slotId: string) => activeList.find((item) => item.slotId === slotId)
  return {
    recording: activeList.length > 0,
    recordingCount: activeList.length,
    recordingSlotId: activeList.find((item) => item.slotId)?.slotId,
    activeSlotRecording,
    elapsed: activeList.length > 1 ? `${activeList.length}× · ${formatDuration(elapsedSec)}` : formatDuration(elapsedSec),
    busy,
    saved,
    dismissSaved: () => setSaved(null),
    start,
    stop
  }
}

function App() {
  const [desk, setDesk] = useState<DeskState>(blank)
  const [context, setContext] = useState<DesktopContext | undefined>(undefined)
  const update = useSoftwareUpdate(context === null)
  const wallpaper = useWallpaper(context === null)
  const projectTasks = useProjectTasks(context === null)
  const overviewTasks = overviewProjectTasks(projectTasks, Date.now())
  const [projectRunId, setProjectRunId] = useState<string>()
  const [focusedSlotId, setFocusedSlotId] = useState<string>()
  const focusSlotTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const focusSeatCard = (slotId: string) => {
    setFocusedSlotId(slotId)
    clearTimeout(focusSlotTimer.current)
    focusSlotTimer.current = setTimeout(() => setFocusedSlotId(undefined), 1500)
    document.querySelector<HTMLElement>(`.slot[data-slot-id="${CSS.escape(slotId)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }
  useEffect(() => () => clearTimeout(focusSlotTimer.current), [])
  const [updatesOpen, setUpdatesOpen] = useState(false)
  const [preferences, setPreferences] = useState<DesktopPreferences>({ temporary_start_url: '', theme: 'system' })
  const [isDark, setIsDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches)
  const [dialog, setDialog] = useState<'create' | 'settings' | 'project-task' | null>(null)
  const [settingsOverviewWidth, setSettingsOverviewWidth] = useState<number>()
  const [settingsReady, setSettingsReady] = useState(false)
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth)
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('extensions')
  const [settingsSlotId, setSettingsSlotId] = useState('')
  const [launchingTemp, setLaunchingTemp] = useState(false)
  const [pending, setPending] = useState<Target | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [stopId, setStopId] = useState<string>()
  const [stopping, setStopping] = useState(false)
  const [pendingRecord, setPendingRecord] = useState<{ slot: SlotState; page: PageState; mode: 'seat_window' | 'page' } | null>(null)
  const [splitSlotId, setSplitSlotId] = useState('')
  const [sidebarWidth, setSidebarWidth] = useState(380)
  const [tempLayoutMode, setTempLayoutMode] = useState<LayoutMode | null>(null)
  const [layoutTransition, setLayoutTransition] = useState<'expanding' | 'collapsing' | null>(null)
  const [portNotice, setPortNotice] = useState<{ preferred: number; actual: number }>()
  const [error, setError] = useState('')
  const [viewPageId, setViewPageId] = useState('')
  const [actualSize, setActualSize] = useState(false)
  const [editing, setEditing] = useState<{ pageId: string; address: string }>()
  const surface = useRef<HTMLDivElement>(null)
  const newMenu = useRef<HTMLDetailsElement>(null)
  const recordMenu = useRef<HTMLDetailsElement>(null)
  const seatContext = context && !('popover' in context) ? context : null
  const active = desk.takeover
  const splitMode = context === null && (tempLayoutMode ?? preferences.layout_mode ?? 'split') === 'split'
  const splitSlot = splitMode ? desk.slots.find((item) => item.slot_id === (active?.slot_id || splitSlotId)) : undefined
  const splitPage = splitSlot ? (splitSlot.pages.find((item) => item.page_id === (active?.page_id || viewPageId)) ?? rootPage(splitSlot)) : undefined
  const splitActive = splitMode && active && splitSlot && active.slot_id === splitSlot.slot_id ? active : null
  const settingsOpen = context === null && dialog === 'settings' && (!active || splitMode)
  const projectTaskOpen = context === null && dialog === 'project-task' && (!active || splitMode)
  const drawerOpen = settingsOpen || projectTaskOpen
  const drawerSpace = settingsOverviewWidth === undefined ? 0 : viewportWidth - settingsOverviewWidth
  const settingsBeside = !splitMode && drawerOpen && settingsReady && drawerSpace >= overviewSettingsMinBesideWidth
  const drawerWidth = splitMode
    ? Math.min(820, Math.max(540, viewportWidth - 80))
    : settingsBeside ? Math.min(overviewSettingsWidth, drawerSpace) : (settingsOverviewWidth ?? Math.min(540, Math.max(420, viewportWidth - 40)))
  const overviewWidthExpr = !splitMode && settingsOverviewWidth !== undefined ? `min(100%, ${settingsOverviewWidth}px)` : undefined
  const openDrawer = (kind: 'settings' | 'project-task') => {
    setError('')
    if (splitMode && active) void window.nagi.release().catch(() => undefined)
    const width = window.innerWidth
    setSettingsOverviewWidth(previous => previous ?? width)
    setDialog(kind)
  }
  const openSettings = (section: SettingsSection = 'extensions', slotId = '') => {
    setSettingsSlotId(slotId)
    setSettingsSection(section)
    openDrawer('settings')
  }
  const slot = desk.slots.find((item) => item.slot_id === (active?.slot_id ?? seatContext?.slotId))
  const selectedId = active?.page_id || viewPageId || seatContext?.pageId
  const page = slot?.pages.find((item) => item.page_id === selectedId) ?? (slot && rootPage(slot))
  const pendingSlot = desk.slots.find((item) => item.slot_id === pending?.slotId)
  const stopSlot = desk.slots.find((item) => item.slot_id === stopId)
  const canConfirm = pendingSlot?.controller === 'codex' && pendingSlot.pages.some((item) => item.page_id === pending?.pageId && item.ready)
  const area = () => {
    const bounds = surface.current?.getBoundingClientRect()
    if (!bounds) throw new Error('接管区域不可用')
    return { x: Math.ceil(bounds.x), y: Math.ceil(bounds.y), width: Math.floor(bounds.width), height: Math.floor(bounds.height) }
  }
  const fail = (problem: unknown) => setError(problem instanceof Error ? problem.message : String(problem))
  const recorder = useWindowRecorder(fail)
  const run: Run = (action) => {
    setError('')
    void Promise.resolve().then(action).catch(fail)
  }
  useEffect(() => {
    if (!window.nagi) {
      fail('窗口连接不可用')
      return
    }
    let unsubscribeDesk = () => {}
    let unsubscribeSettings = () => {}
    let unsubscribeWindowLayout = () => {}
    const unsubscribePreferences = window.nagi.subscribePreferences(setPreferences)
    void window.nagi.preferences().then(setPreferences).catch(() => undefined)
    void window.nagi.context().then((value) => {
      setContext(value)
      if (value && 'popover' in value) return
      unsubscribeDesk = window.nagi.subscribe(setDesk)
      void window.nagi.state().then(setDesk).catch(fail)
      if (value === null) {
        void window.nagi.connection().then(info => setPortNotice(info.fallback)).catch(fail)
        unsubscribeSettings = window.nagi.subscribeOpenSettings((nextSection) => {
          setError('')
          setSettingsSection(nextSection)
          setDialog('settings')
        })
        unsubscribeWindowLayout = window.nagi.subscribeWindowLayout(({ mode, sidebarWidth: nextSidebar }) => {
          if (mode === 'split') {
            if (typeof nextSidebar === 'number' && Number.isFinite(nextSidebar)) {
              setSidebarWidth(clampSplitSidebarWidth(nextSidebar, window.innerWidth))
            }
            setTempLayoutMode('split')
          } else {
            setSplitSlotId('')
            setViewPageId('')
            setTempLayoutMode('multi')
          }
        })
      }
    }).catch(fail)
    return () => {
      unsubscribeDesk()
      unsubscribeSettings()
      unsubscribeWindowLayout()
      unsubscribePreferences()
    }
  }, [])
  useEffect(() => {
    if (active) {
      setViewPageId(active.page_id)
      setActualSize(false)
    }
    else setEditing(undefined)
  }, [active?.page_id])
  useEffect(() => {
    const node = surface.current
    if (seatContext || !active || !node) return
    const observer = new ResizeObserver(() => { void window.nagi.resize(area()).catch(fail) })
    observer.observe(node)
    return () => observer.disconnect()
  }, [active?.page_id, seatContext, splitMode])
  const [savedShot, setSavedShot] = useState<ScreenshotSavedInfo | null>(null)
  useEffect(() => {
    if (!savedShot) return
    const timer = setTimeout(() => setSavedShot(null), 9000)
    return () => clearTimeout(timer)
  }, [savedShot])
  const language: UiLanguage = preferences.language ?? 'zh'
  const t = dictionaries[language]
  const windowTitle = context && 'popover' in context && context.popover === 'prompt'
    ? context.title
    : slot ? `NAGI · ${slotTitle(slot, language)}` : 'NAGI'
  useEffect(() => { document.title = windowTitle }, [windowTitle])
  useEffect(() => { document.documentElement.lang = htmlLang[language] }, [language])
  useEffect(() => {
    if (!window.nagi) return
    const apply = (theme: 'light' | 'dark') => {
      document.documentElement.dataset.theme = theme
      setIsDark(theme === 'dark')
    }
    const unsubscribe = window.nagi.subscribeTheme(apply)
    void window.nagi.resolvedTheme().then(apply).catch(() => undefined)
    return unsubscribe
  }, [])
  useEffect(() => {
    if (context !== null) return
    let current = true
    let restoredWidth: number | undefined
    const onResize = () => {
      const width = window.innerWidth
      setViewportWidth(width)
      setSidebarWidth((previous) => clampSplitSidebarWidth(previous, width))
      if (restoredWidth !== undefined && Math.abs(width - restoredWidth) <= 1) {
        restoredWidth = undefined
        setSettingsOverviewWidth(undefined)
      }
    }
    window.addEventListener('resize', onResize)
    if (drawerOpen) {
      void window.nagi.settingsLayout(true).catch(() => null).then(() => {
        if (!current) return
        onResize()
        setSettingsReady(true)
      })
    } else {
      setSettingsReady(false)
      void window.nagi.settingsLayout(false).catch(() => null).then(layout => {
        if (!current) return
        // Keep the cards pinned until the renderer observes the restored window size.
        restoredWidth = layout?.overviewWidth ?? window.innerWidth
        onResize()
      })
    }
    return () => {
      current = false
      window.removeEventListener('resize', onResize)
    }
  }, [context, drawerOpen])
  useEffect(() => {
    if (context !== null) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && drawerOpen && settingsBeside && !pending && !stopId && !event.defaultPrevented) {
        event.preventDefault()
        setDialog(null)
      }
      if ((event.metaKey || event.ctrlKey) && event.key === ',') {
        event.preventDefault()
        openSettings('extensions', '')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [context, drawerOpen, settingsBeside, pending, stopId])

  function confirm() {
    if (!pending || !canConfirm || confirming) return
    setConfirming(true)
    run(async () => {
      try {
        if (seatContext || splitMode) {
          if (splitMode) {
            if (active && active.slot_id !== pending.slotId) await window.nagi.release()
            setSplitSlotId(pending.slotId)
            setViewPageId(pending.pageId)
          }
          await window.nagi.takeover(pending.slotId, pending.pageId, area())
          if (pending.address) setEditing({ pageId: pending.pageId, address: pending.address })
        } else await window.nagi.openSeat(pending.slotId, pending.pageId, true)
        setPending(null)
      } finally {
        setConfirming(false)
      }
    })
  }

  async function launchTemporary() {
    if (launchingTemp) return
    setLaunchingTemp(true)
    setError('')
    try {
      const started = await window.nagi.startPersonal()
      const first = rootPage(started)
      if (first) {
        const ready = first.ready || await waitForReadyPage(started.slot_id, first.page_id)
        if (ready) {
          if (splitMode) {
            if (active) await window.nagi.release()
            setSplitSlotId(started.slot_id)
            setViewPageId(first.page_id)
            await window.nagi.takeover(started.slot_id, first.page_id, area())
          } else {
            await window.nagi.openSeat(started.slot_id, first.page_id, true)
          }
        }
      }
    } catch (problem) {
      fail(problem)
    } finally {
      setLaunchingTemp(false)
    }
  }

  if (context === undefined) return <main className="missing-window">
    <p role={error ? 'alert' : 'status'}>{error || t.openingNagi}</p>
    {error && <button onClick={() => window.location.reload()}>{t.reloadWindow}</button>}
  </main>
  if (context && 'popover' in context) {
    return <LanguageContext.Provider value={language}>
      {context.popover === 'prompt' ? <PromptDialogView context={context} />
        : context.popover === 'extensions' ? <ExtensionsPopover slotId={context.slotId} pageId={context.pageId} />
        : context.popover === 'viewport' ? <ViewportPopover slotId={context.slotId} />
        : <DownloadsPopover />}
    </LanguageContext.Provider>
  }
  return <LanguageContext.Provider value={language}>
    <DirectShareProvider overview={context === null}>
    {!splitMode && <div ref={surface} className={active ? 'browser-body page-surface visible' : 'browser-body page-surface'} />}
    {!splitMode && slot && page && (seatContext || active) ? <>
      <ControlLighting key={slot.slot_id} busy={Boolean(slot.automation_active)} />
      <BrowserToolbar key={'toolbar-' + slot.slot_id} slot={slot} page={page} active={active}
        recordingControl={<SeatRecordControl slot={slot} page={page} recorder={recorder} />}
        actualSize={actualSize} onToggleSize={() => setActualSize((previous) => !previous)}
        editing={active && editing?.pageId === page.page_id ? editing.address : undefined}
        setEditing={(address) => setEditing(address !== undefined ? { pageId: page.page_id, address } : undefined)}
        run={run} onTakeover={(address, anchor) => setPending({ slotId: slot.slot_id, pageId: page.page_id, address, anchor })}
        onChoose={(pageId) => {
          setEditing(undefined)
          if (active) run(() => window.nagi.choosePage(slot.slot_id, pageId, area()))
          else setViewPageId(pageId)
        }}
        onNewTab={() => run(() => window.nagi.openBlankTab(slot.slot_id, page.page_id, area()))}
        onCloseTab={(pageId) => run(async () => {
          const next = await window.nagi.closeTab(slot.slot_id, pageId)
          if (!active && next && pageId === page.page_id) setViewPageId(next)
        })}
        onScreenshot={async () => {
          try {
            const saved = await window.nagi.captureScreenshot(slot.slot_id, page.page_id)
            setSavedShot(saved)
          } catch (problem) {
            fail(problem)
            throw problem
          }
        }}
        onClose={() => run(window.nagi.closeSeat)} />
      {!active && <ReadOnlyFrame key={previewKey(page)} slotId={slot.slot_id} page={page} actualSize={actualSize} recording={recorder.recording} />}
    </> : seatContext ? <div className="missing-window">
      <div className="empty-orb empty-orb-sm"><div className="empty-icon"><Icon name="windows" /></div></div>
      <p>{t.seatEnded}</p>
      <button onClick={() => run(window.nagi.closeSeat)}>{t.closeWindowBtn}</button>
    </div> : <div className={splitMode ? 'workspace-split' : undefined} data-layout-transition={layoutTransition ?? undefined} style={splitMode ? { gridTemplateColumns: `${sidebarWidth}px 4px minmax(0, 1fr)` } : undefined}>
      <div className={splitMode ? 'overview workspace-sidebar' : 'overview'} style={overviewWidthExpr ? { width: overviewWidthExpr } : undefined}>
      <header className="bar drag-region">
        <div className="brand">
          <BrandMark />
          <span className="brand-name">NAGI</span>
        </div>
        <div className="bar-center" aria-hidden="true">
          {desk.slots.some((item) => item.automation_active) && <span className="bar-presence" data-busy="true">
            {t.aiAutomating}
          </span>}
        </div>
        <div className="actions bar-tools">
          <details ref={newMenu} className="bar-new-menu" onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
          }} onKeyDown={(event) => {
            if (event.key === 'Escape' && event.currentTarget.open) {
              event.preventDefault()
              event.currentTarget.open = false
              event.currentTarget.querySelector('summary')?.focus()
            }
          }}>
            <summary className="bar-settings bar-new-trigger" aria-label={t.newMenu} title={t.newMenuTitle}>
              <Icon name="plus" />
            </summary>
            <div className="bar-new-popover" role="menu">
              <button type="button" className="bar-new-item" role="menuitem" disabled={launchingTemp} onClick={() => {
                if (newMenu.current) newMenu.current.open = false
                void launchTemporary()
              }}>
                <span className="bar-new-icon" data-owner="personal"><Icon name="user" /></span>
                <span className="bar-new-copy">
                  <strong>{launchingTemp ? t.openingBrowser : t.openBrowser}</strong>
                  <span>{t.openBrowserDesc}</span>
                </span>
              </button>
              <button type="button" className="bar-new-item" role="menuitem" onClick={() => {
                if (newMenu.current) newMenu.current.open = false
                setError('')
                setDialog('create')
              }}>
                <span className="bar-new-icon" data-owner="ai"><Icon name="spark" /></span>
                <span className="bar-new-copy">
                  <strong>{t.newAiSlot}</strong>
                  <span>{t.newAiSlotDesc}</span>
                </span>
              </button>
            </div>
          </details>
          {recorder.recording ? <button type="button" className="record-pill record-pill-bar" disabled={recorder.busy}
            aria-label={t.stopRecording} title={t.stopRecording} onClick={() => void recorder.stop()}>
            <i className="record-dot" aria-hidden="true" /><span>{recorder.elapsed}</span>
          </button> : <details ref={recordMenu} className="bar-new-menu bar-record-menu" onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
          }} onKeyDown={(event) => {
            if (event.key === 'Escape' && event.currentTarget.open) {
              event.preventDefault()
              event.currentTarget.open = false
              event.currentTarget.querySelector('summary')?.focus()
            }
          }}>
            <summary className="bar-settings bar-new-trigger bar-record" aria-label={t.recordMenu} title={t.recordMenuTitle}>
              <Icon name="record" />
            </summary>
            <div className="bar-new-popover" role="menu">
              <button type="button" className="bar-new-item" role="menuitem" disabled={recorder.busy} onClick={() => {
                if (recordMenu.current) recordMenu.current.open = false
                void recorder.start({ kind: 'window', label: splitMode ? 'Nagi' : '总览' })
              }}>
                <span className="bar-new-icon record-menu-icon"><Icon name="record" /></span>
                <span className="bar-new-copy">
                  <strong>{splitMode ? t.recordWholeNagi : t.recordOverviewStart}</strong>
                  <span>{splitMode ? t.recordWholeNagiDesc : t.recordOverviewDesc}</span>
                </span>
              </button>
              {desk.slots.toSorted((a, b) => a.cell - b.cell).map((item) => {
                const itemRoot = rootPage(item)
                if (!itemRoot?.ready) return null
                const kinds = splitMode ? (['page'] as const) : (['seat_window', 'page'] as const)
                return <div key={item.slot_id} role="group" aria-label={slotTitle(item, language)}>
                  {kinds.map(kind => <button key={kind} type="button" className="bar-new-item" role="menuitem" disabled={recorder.busy}
                    onClick={() => {
                      if (recordMenu.current) recordMenu.current.open = false
                      void recorder.start({kind, slotId: item.slot_id, pageId: itemRoot.page_id, label: slotTitle(item, language)})
                    }}>
                    <span className="bar-new-icon" data-owner="ai"><Icon name={kind === 'page' ? 'fixedFrame' : 'windows'} /></span>
                    <span className="bar-new-copy"><strong>{kind === 'page' ? t.recordPageOnly : t.recordSeatWindow} · {slotTitle(item, language)}</strong>
                      <span>{kind === 'page' ? `${item.viewport.width} × ${item.viewport.height}` : t.recordSeatHint}</span></span>
                  </button>)}
                </div>
              })}
              <div className="menu-divider" role="separator" />
              <button type="button" className="bar-new-item" role="menuitem" onClick={() => {
                if (recordMenu.current) recordMenu.current.open = false
                run(() => window.nagi.recordingAction('folder'))
              }}>
                <span className="bar-new-icon" data-owner="personal"><Icon name="folder" /></span>
                <span className="bar-new-copy">
                  <strong>{t.recordOpenFolder}</strong>
                  <span>{t.recordOpenFolderDesc}</span>
                </span>
              </button>
            </div>
          </details>}
          <span className="bar-tools-sep" aria-hidden="true" />
          {update?.phase === 'available' && <button className="icon-button update-indicator" aria-label={t.availableUpdates}
            title={`Nagi ${update.latest}`} onClick={() => setUpdatesOpen(true)}>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>}
          <button className="icon-button bar-settings" aria-label={splitMode ? t.switchToMultiAria : t.switchToSplitAria}
            aria-pressed={splitMode}
            disabled={layoutTransition !== null}
            title={splitMode ? t.switchToMultiTip : t.switchToSplitTip}
            onClick={() => run(async () => {
              if (splitMode) {
                setLayoutTransition('collapsing')
                try {
                  await window.nagi.setWindowLayout('multi', { sidebarWidth: Math.min(540, sidebarWidth), animate: true })
                  setSplitSlotId('')
                  setViewPageId('')
                  setTempLayoutMode('multi')
                } finally {
                  setLayoutTransition(null)
                }
              } else {
                const lockedWidth = Math.max(290, Math.min(540, Math.round(window.innerWidth)))
                setSidebarWidth(lockedWidth)
                setLayoutTransition('expanding')
                setTempLayoutMode('split')
                try {
                  await window.nagi.setWindowLayout('split', { sidebarWidth: lockedWidth, animate: true })
                } finally {
                  setLayoutTransition(null)
                }
              }
            })}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="3" />
              <path d="M9.5 4v16" />
              {splitMode && <rect x="4.5" y="5.5" width="3.8" height="13" rx="1" fill="currentColor" stroke="none" opacity="0.45" />}
            </svg>
          </button>
          <button className="icon-button bar-settings" aria-label={isDark ? t.switchToLight : t.switchToDark}
            title={isDark ? t.switchToLight : t.switchToDark}
            onClick={() => run(async () => {
              const saved = await window.nagi.savePreferences({ theme: isDark ? 'light' : 'dark' })
              setPreferences(saved)
            })}>
            <Icon name={isDark ? 'sun' : 'moon'} />
          </button>
          <button className="icon-button bar-settings" aria-label={t.settings} aria-expanded={settingsOpen} title={`${t.settings} (${windowsDesktop ? 'Ctrl+,' : '⌘,'})`} onClick={() => {
            if (settingsOpen) setDialog(null)
            else openSettings('extensions', '')
          }}>
            <Icon name="settings" />
          </button>
          {windowsDesktop && !splitMode && <WindowControls overview onMaximize={() => run(async () => {
            const lockedWidth = Math.max(290, Math.min(540, Math.round(window.innerWidth)))
            setSidebarWidth(lockedWidth)
            setTempLayoutMode('split')
            await window.nagi.setWindowLayout('split', { sidebarWidth: lockedWidth, maximize: true })
          })} />}
        </div>
      </header>
      {desk.wos_config_access && <p className="drawer-issue wos-config-access" role="status">
        {desk.wos_config_access === 'waiting'
          ? '正在等待读取 WOS 项目配置。如 macOS 弹出文件访问提示，请先处理，再重试 WOS 操作。'
          : 'macOS 拒绝了读取 WOS 项目配置。请在系统设置中检查静航的文件访问权限，再重试 WOS 操作。'}
      </p>}
      <Gallery slots={desk.slots}
        taskActivityForSlot={(slotId) => activityForSlot(overviewTasks, slotId, language)}
        linkedSlotIds={new Set(projectTaskOpen ? (projectTasks.find(task => task.id === projectRunId)?.slotIds ?? []) : [])}
        focusedSlotId={focusedSlotId}
        onOpenTask={(id) => {
          setProjectRunId(id)
          openDrawer('project-task')
        }}
        projectTasks={overviewTasks.length > 0 && <ProjectTaskList tasks={overviewTasks} slots={desk.slots} slotTitle={(item) => slotTitle(item, language)}
          activeId={projectTaskOpen ? projectRunId : undefined}
          onFocusSeat={focusSeatCard}
          open={id => {
            setProjectRunId(id)
            openDrawer('project-task')
          }} />}
        launchingTemp={launchingTemp}
        recordingSlotId={recorder.recordingSlotId}
        recordingElapsed={recorder.elapsed}
        recordingActive={recorder.recording}
        onLaunchTemp={() => void launchTemporary()}
        onOpenProfile={() => { setError(''); setDialog('create') }}
        onOpen={(targetSlot, targetPage) => {
          if (splitMode) {
            run(async () => {
              if (active) await window.nagi.release()
              setSplitSlotId(targetSlot.slot_id)
              setViewPageId(targetPage.page_id)
            })
            return
          }
          run(() => window.nagi.openSeat(targetSlot.slot_id, targetPage.page_id, false))
        }}
        onTakeover={(slot, page, anchor) => setPending({ slotId: slot.slot_id, pageId: page.page_id, anchor })}
        onToggleRecordSlot={(targetSlot, targetPage) => {
          const existing = recorder.activeSlotRecording(targetSlot.slot_id)
          if (existing) {
            void recorder.stop(existing.id)
            return
          }
          setPendingRecord({ slot: targetSlot, page: targetPage, mode: 'seat_window' })
        }}
        onInspectExtensions={(slot) => {
          openSettings('extensions', slot.slot_id)
        }}
        onStop={(slot) => { setError(''); setStopId(slot.slot_id) }} />
      </div>
      {splitMode && <>
        <div className="workspace-splitter" role="separator" aria-orientation="vertical" aria-label={t.splitterAria}
          onPointerDown={(event) => {
            event.preventDefault()
            const startX = event.clientX
            const startW = sidebarWidth
            const onMove = (moveEvent: PointerEvent) => {
              const next = clampSplitSidebarWidth(startW + (moveEvent.clientX - startX), window.innerWidth)
              setSidebarWidth(next)
            }
            const onUp = () => {
              window.removeEventListener('pointermove', onMove)
              window.removeEventListener('pointerup', onUp)
            }
            window.addEventListener('pointermove', onMove)
            window.addEventListener('pointerup', onUp)
          }} />
        <section className="workspace-stage" aria-label={t.stageAria}>
          <div ref={surface} className={splitActive ? 'browser-body page-surface visible' : 'browser-body page-surface'} />
          {splitSlot && splitPage ? <>
            <ControlLighting key={splitSlot.slot_id} busy={Boolean(splitSlot.automation_active)} />
            <BrowserToolbar key={'split-toolbar-' + splitSlot.slot_id} slot={splitSlot} page={splitPage} active={splitActive}
              splitMode
              recordingControl={<SeatRecordControl slot={splitSlot} page={splitPage} splitMode recorder={recorder} />}
              actualSize={actualSize} onToggleSize={() => setActualSize((previous) => !previous)}
              editing={splitActive && editing?.pageId === splitPage.page_id ? editing.address : undefined}
              setEditing={(address) => setEditing(address !== undefined ? { pageId: splitPage.page_id, address } : undefined)}
              run={run} onTakeover={(address, anchor) => setPending({ slotId: splitSlot.slot_id, pageId: splitPage.page_id, address, anchor })}
              onChoose={(pageId) => {
                setEditing(undefined)
                if (splitActive) run(() => window.nagi.choosePage(splitSlot.slot_id, pageId, area()))
                else setViewPageId(pageId)
              }}
              onNewTab={() => run(() => window.nagi.openBlankTab(splitSlot.slot_id, splitPage.page_id, area()))}
              onCloseTab={(pageId) => run(async () => {
                const next = await window.nagi.closeTab(splitSlot.slot_id, pageId, area())
                if (!next) {
                  setSplitSlotId('')
                  setViewPageId('')
                } else if (!splitActive && pageId === splitPage.page_id) {
                  setViewPageId(next)
                }
              })}
              onScreenshot={async () => {
                try {
                  const saved = await window.nagi.captureScreenshot(splitSlot.slot_id, splitPage.page_id)
                  setSavedShot(saved)
                } catch (problem) {
                  fail(problem)
                  throw problem
                }
              }}
              onClose={() => run(async () => {
                if (splitActive) await window.nagi.release()
                setSplitSlotId('')
                setViewPageId('')
              })} />
            {!splitActive && <ReadOnlyFrame key={`${splitSlot.slot_id}:${splitPage.page_id}`} slotId={splitSlot.slot_id} page={splitPage} actualSize={actualSize} recording={recorder.recording} />}
          </> : <div className="workspace-stage-empty">
            {wallpaper.pair && <img className="workspace-stage-wallpaper" data-source={wallpaper.value.selected}
              ref={windowsDesktop && wallpaper.value.selected === 'custom' ? matchCaptionContrast : undefined}
              src={wallpaper.pair[isDark ? 'dark' : 'light']} alt="" draggable={false} />}
            {!drawerOpen && <div className="workspace-stage-drag drag-region" aria-hidden="true" />}
            {windowsDesktop && <div className="workspace-stage-win-controls"><WindowControls overview /></div>}
            {(desk.slots.length > 0 || overviewTasks.length === 0) && <div className="workspace-stage-glass">
              <BrandMark size={18} />
              <div className="workspace-stage-copy">
                <strong>{t.stageTitle}</strong>
                <span>{t.stageHint}</span>
              </div>
            </div>}
          </div>}
        </section>
      </>}
    </div>}
    {pending && (!active || splitMode) && <TakeoverConfirm
      anchor={pending.anchor}
      title={pendingSlot ? slotTitle(pendingSlot, language) : undefined}
      error={error}
      confirming={confirming}
      canConfirm={canConfirm}
      onCancel={() => { if (!confirming) setPending(null) }}
      onConfirm={confirm} />}
    {dialog === 'create' && <CreateSlot
      profiles={desk.profiles.filter((item) => !desk.slots.some((slot) => slot.profile_id === item.profile_id))}
      close={() => setDialog(null)}
      onOpenStarted={async (slotId, pageId) => {
        if (splitMode) {
          if (active) await window.nagi.release()
          setSplitSlotId(slotId)
          setViewPageId(pageId)
          setDialog(null)
          requestAnimationFrame(() => {
            void window.nagi.takeover(slotId, pageId, area()).catch(fail)
          })
          return
        }
        await window.nagi.openSeat(slotId, pageId, true)
      }} />}
    {updatesOpen && update?.phase === 'available' && <SoftwareUpdate state={update} close={() => setUpdatesOpen(false)} />}
    {projectTaskOpen && settingsReady && settingsOverviewWidth !== undefined && <ProjectTaskDrawer
      task={projectTasks.find(task => task.id === projectRunId)} slots={desk.slots} slotTitle={(item) => slotTitle(item, language)}
      onFocusSeat={focusSeatCard}
      beside={settingsBeside} width={drawerWidth} close={() => setDialog(null)} />}
    {settingsOpen && settingsReady && settingsOverviewWidth !== undefined && <SettingsDrawer wallpaper={wallpaper} slots={desk.slots} profiles={desk.profiles} beside={settingsBeside} drawerWidth={drawerWidth}
      appVersion={update?.current}
      openUpdates={() => { setDialog(null); setUpdatesOpen(true) }}
      preferences={preferences} initialSection={settingsSection} initialSlotId={settingsSlotId}
      onSavePreferences={async (next) => {
        const saved = await window.nagi.savePreferences(next)
        if (next.layout_mode !== undefined) setTempLayoutMode(null)
        setPreferences(saved)
      }}
      close={() => setDialog(null)} />}
    {pendingRecord && <Modal title={`${t.recordConfirmTitle} · ${slotTitle(pendingRecord.slot, language)}`} close={() => setPendingRecord(null)}>
      <p className="record-confirm-sub">{t.recordConfirmSubtitle}</p>
      <div className="record-mode-grid" role="radiogroup" aria-label={t.recordConfirmTitle}>
        <button type="button" role="radio" aria-checked={pendingRecord.mode === 'seat_window'}
          className={pendingRecord.mode === 'seat_window' ? 'record-mode-card active' : 'record-mode-card'}
          onClick={() => setPendingRecord(prev => prev ? { ...prev, mode: 'seat_window' } : null)}>
          <span className="record-mode-icon"><Icon name="windows" /></span>
          <span className="record-mode-copy">
            <strong>{splitMode ? t.recordWholeNagi : t.recordSeatWindow}</strong>
            <span>{splitMode ? t.recordWholeNagiModalDesc : t.recordSeatHint}</span>
          </span>
        </button>
        <button type="button" role="radio" aria-checked={pendingRecord.mode === 'page'}
          className={pendingRecord.mode === 'page' ? 'record-mode-card active' : 'record-mode-card'}
          onClick={() => setPendingRecord(prev => prev ? { ...prev, mode: 'page' } : null)}>
          <span className="record-mode-icon"><Icon name="fixedFrame" /></span>
          <span className="record-mode-copy">
            <strong>{t.recordPageOnly}</strong>
            <span>{pendingRecord.slot.viewport.width} × {pendingRecord.slot.viewport.height} · MP4</span>
          </span>
        </button>
      </div>
      <div className="record-confirm-footer">
        <button type="button" className="text-btn" onClick={() => {
          setPendingRecord(null)
          run(() => window.nagi.recordingAction('folder'))
        }}>{t.recordOpenFolder}</button>
        <div className="actions">
          <button type="button" className="btn-ghost" autoFocus onClick={() => setPendingRecord(null)}>{t.cancel}</button>
          <button type="button" className="danger-button record-confirm-go" disabled={recorder.busy} onClick={() => {
            const target = pendingRecord
            setPendingRecord(null)
            if (splitMode && target.mode === 'seat_window') {
              void recorder.start({ kind: 'window', label: 'Nagi' })
            } else {
              void recorder.start({
                kind: target.mode,
                slotId: target.slot.slot_id,
                pageId: target.page.page_id,
                label: slotTitle(target.slot)
              })
            }
          }}>
            <Icon name="record" />
            <span>{t.recordStartBtn}</span>
          </button>
        </div>
      </div>
    </Modal>}
    {stopId && <Modal title={t.stopSlotTitle} close={() => { if (!stopping) setStopId(undefined) }}>
      <p>{stopSlot ? t.stopSlotDetail(slotTitle(stopSlot, language)) : t.seatEnded}</p>
      {error && <p className="drawer-issue" role="alert">{error}</p>}
      <div className="actions">
        <button className="btn-ghost" autoFocus disabled={stopping} onClick={() => setStopId(undefined)}>{t.cancel}</button>
        <button className="danger-button" disabled={stopping || stopSlot?.controller !== 'codex' || stopSlot.automation_active}
          onClick={() => {
            setStopping(true)
            run(async () => {
              try { await window.nagi.stop(stopId); setStopId(undefined) }
              finally { setStopping(false) }
            })
          }}>{stopping ? t.stoppingSlot : t.stopSlotConfirm}</button>
      </div>
    </Modal>}
    {recorder.saved && !recorder.recording && !pending && !stopId && <div role="status"
      className={splitMode ? 'recording-toast split-recording-toast' : active ? 'recording-toast browser-recording-toast' : 'recording-toast'}
      style={splitMode ? { width: Math.min(520, Math.max(240, sidebarWidth - 24)) } : undefined}>
      <div className="recording-toast-info">
        <strong>{t.recordingSavedTitle}</strong>
        <span title={recorder.saved.path}>{recorder.saved.filename} · {formatBytes(recorder.saved.bytes)}</span>
      </div>
      <div className="recording-toast-actions">
        <button type="button" className="text-btn" onClick={() => run(() => window.nagi.recordingAction('open', recorder.saved!.path))}>{t.playVideo}</button>
        <button type="button" className="text-btn" onClick={() => run(() => window.nagi.recordingAction('reveal', recorder.saved!.path))}>
          {windowsDesktop ? t.fileManagerWin : t.fileManagerMac}
        </button>
        <button type="button" className="icon-button" aria-label={t.closeRecToast} onClick={recorder.dismissSaved}><Icon name="close" /></button>
      </div>
    </div>}
    {savedShot && !recorder.saved && !pending && !stopId && <div role="status"
      className={splitMode ? 'recording-toast split-recording-toast' : active || seatContext ? 'recording-toast browser-recording-toast' : 'recording-toast'}
      style={splitMode ? { width: Math.min(520, Math.max(240, sidebarWidth - 24)) } : undefined}>
      <div className="recording-toast-info">
        <strong>{t.screenshotSaved}</strong>
        <span title={savedShot.path}>{savedShot.filename} · {savedShot.width}×{savedShot.height} · {formatBytes(savedShot.bytes)}</span>
      </div>
      <div className="recording-toast-actions">
        <button type="button" className="text-btn" onClick={() => run(() => window.nagi.screenshotAction('open', savedShot.path))}>{t.openFile}</button>
        <button type="button" className="text-btn" onClick={() => run(() => window.nagi.screenshotAction('folder'))}>{t.openFolder}</button>
        <button type="button" className="text-btn" onClick={() => run(() => window.nagi.screenshotAction('reveal', savedShot.path))}>
          {windowsDesktop ? t.fileManagerWin : t.fileManagerMac}
        </button>
        <button type="button" className="icon-button" aria-label={t.closeNotice} onClick={() => setSavedShot(null)}><Icon name="close" /></button>
      </div>
    </div>}
    {portNotice && !error && !dialog && !pending && !stopId && !active && !savedShot &&
      <div role="status" className="mcp-port-notice" style={splitMode ? { maxWidth: sidebarWidth - 32 } : undefined}>
        <div>{t.portFallback(portNotice.preferred, portNotice.actual)}
          <button type="button" onClick={() => { setPortNotice(undefined); openSettings('mcp') }}>{t.navMcp} ↗</button>
        </div>
        <button type="button" className="icon-button" aria-label={t.closeNotice} onClick={() => setPortNotice(undefined)}>
          <Icon name="close" />
        </button>
      </div>}
    {error && !pending && !stopId && <div role="alert"
      className={splitMode ? 'error split-error' : active ? 'error browser-error' : 'error'}
      style={splitMode ? { width: Math.min(520, Math.max(240, sidebarWidth - 24)) } : undefined}><span>{error}</span>
      <button className="icon-button" aria-label={t.closeErrToast} onClick={() => setError('')}><Icon name="close" /></button></div>}
    </DirectShareProvider>
  </LanguageContext.Provider>
}

document.documentElement.style.setProperty('--browser-edge', browserFrameInset + 'px')
document.documentElement.style.setProperty('--browser-top', browserToolbarHeight + 'px')
createRoot(document.getElementById('root')!).render(<App />)
