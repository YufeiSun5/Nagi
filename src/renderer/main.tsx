import { noticeLabels } from '../browser/site-notice'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode, type RefObject } from 'react'
import { createRoot } from 'react-dom/client'
import type { DeskState, PageState, Platform, SlotState } from '../shared/contracts'
import { browserFrameInset, browserToolbarHeight, type BrowserAction, type BrowserExtension, type ChromeExtensionCandidate, type DesktopContext, type DesktopPreferences, type DesktopPreferencesPatch, type DownloadInfo, type InstalledExtensionInfo, type PackShareTransportStatus, type PackSummary, type RecordingSavedInfo, type RecordingTarget, type SettingsSection, type ThemeMode, type ToolDisableRule, type WorkflowPlugin } from '../shared/desktop'
import { overviewDefaultWidth, overviewSettingsWidth } from '../shared/overview-layout'
import './style.css'
import { LanPackSharing } from './LanPackSharing'
import { SoftwareUpdate, UpdateCheck, useSoftwareUpdate } from './SoftwareUpdate'

const blank: DeskState = { slots: [], profiles: [], takeover: null }
const windowsDesktop = window.nagi.windows
document.documentElement.classList.toggle('windows', windowsDesktop)

function WindowControls({ overview = false }: { overview?: boolean }) {
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    const update = () => { void window.nagi.windowAction('state').then(setMaximized) }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  const maximizeLabel = maximized ? '还原窗口' : '最大化窗口'
  return <div className="window-controls" role="group" aria-label="窗口控制">
    <button aria-label="最小化窗口" title={overview ? '最小化到系统托盘' : '最小化'} onClick={() => void window.nagi.windowAction('minimize')}>
      <svg viewBox="0 0 16 16"><path d="M3 8.5h10" /></svg>
    </button>
    <button aria-label={maximizeLabel} title={maximizeLabel} onClick={() => void window.nagi.windowAction('maximize').then(setMaximized)}>
      <svg viewBox="0 0 16 16">{maximized ? <path d="M5.5 4.5v-2h8v8h-2m-9-6h9v9h-9z" /> : <rect x="3.5" y="3.5" width="9" height="9" />}</svg>
    </button>
    <button aria-label="关闭当前窗口" title="关闭" onClick={() => void window.nagi.windowAction('close')}>
      <svg viewBox="0 0 16 16"><path d="m3.5 3.5 9 9m0-9-9 9" /></svg>
    </button>
  </div>
}
const platformLabels = { web: '网页', wos: 'WOS 4.5' }
function slotTitle(slot: SlotState) {
  return slot.automatic_title ? `${platformLabels[slot.platform]}席位 ${slot.cell + 1}` : slot.profile_id
}

function hostLabel(url?: string) {
  if (!url || url === 'about:blank') return ''
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

function actualAccountLabel(slot: SlotState) {
  if (slot.wos_identity_status === 'mismatch') {
    return slot.actual_account ? `${slot.actual_account}（账号不匹配）` : '账号不匹配'
  }
  return slot.actual_account ?? '尚未核实'
}

const authenticationIssueLabels = {
  password_expired: '密码已过期，请由账号持有人更新本机凭据',
  account_locked: '平台账号已锁定',
  account_disabled: '平台账号已停用',
  invalid_credentials: '账号或密码校验失败',
  duplicate_login: '平台报告重复登录'
}

function activityLabel(slot: SlotState, ready?: boolean) {
  if (slot.automation_active) return '自动操作'
  if (slot.controller === 'human') return slot.personal ? '个人浏览' : '协同操作'
  if (slot.controller === 'handover') return '正在交接'
  if (!ready) return '未就绪'
  return '待命'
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

function CreateSlot({ profiles, close }: {
  profiles: DeskState['profiles']; close(): void
}) {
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
    return item.profile_id.toLowerCase().includes(q)
      || item.platform.toLowerCase().includes(q)
      || platformLabels[item.platform].toLowerCase().includes(q)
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
        if (ready) await window.nagi.openSeat(started.slot_id, page.page_id, true)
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
      if (!targetUrl) throw new Error('请输入起始网址')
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
        if (ready) await window.nagi.openSeat(started.slot_id, page.page_id, true)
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
          <h2>启动 AI 席位</h2>
          <p className="dialog-subtitle">独立隔离的浏览环境，供 Codex 自动化或专用账号使用</p>
        </div>
        <button type="button" className="icon-button soft-close" aria-label="关闭弹窗" disabled={busy} onClick={close}><Icon name="close" /></button>
      </div>
      {profiles.length > 0 && <div className="segmented-control" role="tablist" aria-label="创建方式">
        <button type="button" role="tab" aria-selected={mode === 'new'} onClick={() => setMode('new')}>新建席位</button>
        <button type="button" role="tab" aria-selected={mode === 'saved'} onClick={() => {
          setMode('saved')
          if (!saved && profiles[0]) setSaved(profiles[0].profile_id)
        }}>已有资料 ({profiles.length})</button>
      </div>}
      {mode === 'saved' && profiles.length > 0 ? <div className="saved-profile-panel">
        {profiles.length > 4 && <div className="profile-search">
          <Icon name="search" />
          <input type="text" value={query} autoFocus placeholder="搜索资料名称或平台…"
            aria-label="搜索已保存资料"
            onChange={(event) => setQuery(event.target.value)} />
          {query && <button type="button" className="icon-button profile-search-clear" aria-label="清空搜索"
            onClick={() => setQuery('')}><Icon name="close" /></button>}
        </div>}
        {filteredProfiles.length > 0 ? <div className="saved-profile-list" role="radiogroup" aria-label="选择已保存资料">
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
                  <span className="saved-profile-badge">{platformLabels[item.platform]}</span>
                  <span className="saved-profile-host">{item.viewport.width}×{item.viewport.height}</span>
                </span>
              </div>
              <button type="button" className="saved-profile-go" disabled={busy}
                onClick={(event) => { event.stopPropagation(); void launchSaved(item.profile_id) }}>
                {launching ? '启动中…' : '启动'}
              </button>
            </div>
          })}
        </div> : <div className="saved-profile-empty">
          <span>未找到包含「{query}」的资料</span>
          <button type="button" className="btn-ghost" onClick={() => setQuery('')}>清空筛选</button>
        </div>}
      </div> : <div className="create-form-fields">
        <label>席位名称<input name="profile" placeholder="例如：工作账号、资料整理" required maxLength={64} autoFocus /></label>
        <label>起始网址<input name="url" type="text" placeholder="例如：github.com 或 https://..." required /></label>
        <details className="advanced-options">
          <summary>更多设置（平台与窗口尺寸）</summary>
          <div className="advanced-body">
            <div className="field-block">
              <span className="field-label">运行平台</span>
              <div className="segmented-control segmented-compact" role="radiogroup" aria-label="平台">
                <button type="button" role="radio" aria-checked={platform === 'web'} onClick={() => selectPlatform('web')}>常规网页</button>
                <button type="button" role="radio" aria-checked={platform === 'wos'} onClick={() => selectPlatform('wos')}>WOS 4.5</button>
              </div>
            </div>
            <div className="dimensions" key={platform}>
              <label>视口宽度<input name="width" type="number" min={320} max={2560} readOnly={platform === 'wos'} defaultValue={platform === 'wos' ? 1920 : 1440} required /></label>
              <label>视口高度<input name="height" type="number" min={240} max={1600} readOnly={platform === 'wos'} defaultValue={platform === 'wos' ? 1080 : 900} required /></label>
            </div>
          </div>
        </details>
      </div>}
      {formError && <p className="drawer-issue" role="alert">{formError}</p>}
      <div className="create-footer">
        <label className="inline-toggle">
          <input type="checkbox" checked={openNow} onChange={(event) => setOpenNow(event.target.checked)} />
          <span className="inline-toggle-track" aria-hidden="true" />
          <span>启动后打开窗口</span>
        </label>
        <div className="actions">
          <button type="button" className="btn-ghost" disabled={busy} onClick={close}>取消</button>
          <button className="btn-hero" disabled={busy || (mode === 'saved' && filteredProfiles.length === 0)}>
            {busy ? '正在启动…' : openNow ? '启动并打开' : '后台启动'}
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
  arrowUpRight: <path d="M7 17 17 7M9 7h8v8"/>,
  search: <><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/></>,
  adaptive: <path d="M15 4h5v5M20 4l-6 6M9 20H4v-5M4 20l6-6"/>,
  fixedFrame: <><rect x="3.5" y="5.5" width="17" height="13" rx="2.2"/><rect x="7.5" y="9" width="9" height="6" rx="1"/></>,
  record: <><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none"/></>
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

function TakeoverConfirm({ anchor, title, error, confirming, canConfirm, onCancel, onConfirm }: {
  anchor?: AnchorRect; title?: string; error: string; confirming: boolean; canConfirm: boolean;
  onCancel(): void; onConfirm(): void
}) {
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

  return <dialog ref={dialogRef} className="confirm-popover" aria-label="确认接管"
    onCancel={(event) => { event.preventDefault(); if (!confirming) onCancel() }}
    onClick={(event) => { if (event.target === event.currentTarget && !confirming) onCancel() }}>
    <div className="confirm-popover-body">
      <div className="confirm-popover-row">
        <button type="button" className="confirm-popover-cancel" disabled={confirming} autoFocus onClick={onCancel}>
          取消
        </button>
        <button ref={confirmBtnRef} type="button" className="confirm-popover-go"
          disabled={confirming || !canConfirm} onClick={onConfirm}>
          {confirming ? '正在接管' : '确认接管'}
        </button>
      </div>
      <p className="confirm-popover-note">
        {title ? '你和 AI 可以继续操作同一个页面' : '席位已结束'}
      </p>
      {error && <p className="drawer-issue" role="alert">{error}</p>}
    </div>
  </dialog>
}

function WorkflowSettings() {
  const [packState, setPackState] = useState<{ directory: string; platforms: string[]; packs: PackSummary[]; transports: PackShareTransportStatus[] }>()
  const [expandedPack, setExpandedPack] = useState<string | null>(null)
  const [toolFilter, setToolFilter] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(true)
  const [issue, setIssue] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let current = true
    setBusy(true)
    setIssue('')
    void window.nagi.capabilityPacks().then(packData => {
      if (current) setPackState(packData)
    }).catch((error: Error) => {
      if (current) setIssue(error.message.replace(/^.*?Error: /, ''))
    }).finally(() => { if (current) setBusy(false) })
    return () => { current = false }
  }, [refresh])

  async function onImportPack() {
    setBusy(true); setIssue(''); setNotice('')
    try {
      const imported = await window.nagi.importCapabilityPack()
      if (imported) {
        setNotice(`已导入能力包：${imported.name} v${imported.version}`)
        setRefresh(v => v + 1)
      }
    } catch (error) {
      setIssue((error as Error).message.replace(/^.*?Error: /, ''))
    } finally { setBusy(false) }
  }

  async function onExportPack(id: string) {
    setBusy(true); setIssue(''); setNotice('')
    try {
      const exported = await window.nagi.exportCapabilityPack(id)
      if (exported) setNotice(`已导出整包：${exported.path}`)
    } catch (error) {
      setIssue((error as Error).message.replace(/^.*?Error: /, ''))
    } finally { setBusy(false) }
  }

  async function onTogglePack(pack: PackSummary, enabled: boolean) {
    setBusy(true); setIssue(''); setNotice('')
    try {
      const next = await window.nagi.toggleCapabilityPack(pack.id, enabled)
      setPackState(prev => prev ? { ...prev, packs: next } : prev)
      setNotice(`已${enabled ? '启用' : '停用'}能力包：${pack.name}`)
    } catch (error) {
      setIssue((error as Error).message.replace(/^.*?Error: /, ''))
    } finally { setBusy(false) }
  }

  async function onUninstallPack(pack: PackSummary) {
    if (!window.confirm(`确定卸载能力包「${pack.name}」吗？卸载后可随时重新导入 .nagi-pack。`)) return
    setBusy(true); setIssue(''); setNotice('')
    try {
      const next = await window.nagi.uninstallCapabilityPack(pack.id)
      setPackState(prev => prev ? { ...prev, packs: next } : prev)
      if (expandedPack === pack.id) setExpandedPack(null)
      setNotice(`已卸载能力包：${pack.name}`)
    } catch (error) {
      setIssue((error as Error).message.replace(/^.*?Error: /, ''))
    } finally { setBusy(false) }
  }

  async function onUpdateToolRule(toolName: string, rule: ToolDisableRule | null) {
    setBusy(true); setIssue(''); setNotice('')
    try {
      const next = await window.nagi.setCapabilityToolRule(toolName, rule)
      setPackState(prev => prev ? { ...prev, packs: next } : prev)
      setNotice(rule === null ? `已恢复 ${toolName} 默认策略` : `已更新 ${toolName} 禁用条件`)
    } catch (error) {
      setIssue((error as Error).message.replace(/^.*?Error: /, ''))
    } finally { setBusy(false) }
  }

  async function onReloadPacks() {
    setBusy(true); setIssue(''); setNotice('')
    try {
      const next = await window.nagi.reloadCapabilityPacks()
      setPackState(prev => prev ? { ...prev, packs: next } : prev)
      setNotice('已热重载本地能力包。')
    } catch (error) {
      setIssue((error as Error).message.replace(/^.*?Error: /, ''))
    } finally { setBusy(false) }
  }

  const statusLabels: Record<PackSummary['status'], string> = {
    ready: '可用',
    disabled: '已停用',
    previous_version_active: '沿用上一版',
    unavailable: '加载失败'
  }

  const platforms = packState?.platforms ?? ['web', 'wos']

  return <section className="settings-section" aria-labelledby="plugin-settings">
    <div className="pref-heading"><span>已装能力包</span>
      {packState && <span className="count-pill">{packState.packs.length} 个</span>}
    </div>
    <div className="pref-group">
      <div className="pack-toolbar">
        <button type="button" disabled={busy} onClick={() => void onImportPack()}>导入能力包</button>
        <button type="button" onClick={() => void window.nagi.openPacksDirectory()
          .catch(() => setIssue('无法打开能力包目录。'))}><Icon name="folder" />打开目录</button>
        <button type="button" disabled={busy} onClick={() => void onReloadPacks()}>
          {busy ? '刷新中…' : '热重载'}
        </button>
      </div>
      {!!packState?.packs.length && <ul className="pack-list ext-border-top">{packState.packs.map(pack => {
        const isOpen = expandedPack === pack.id
        const filteredTools = isOpen
          ? pack.toolPolicies.filter(item => !toolFilter.trim() || item.name.toLowerCase().includes(toolFilter.trim().toLowerCase()))
          : []
        return <li key={pack.id} className="pack-card">
          <div className="pack-card-head">
            <div className="extension-main">
              <ExtensionThumb off={pack.status === 'unavailable' || !pack.enabled} />
              <div className="extension-meta">
                <span className="extension-name">
                  {pack.name}{pack.kind === 'core' ? '（预装）' : ''}
                </span>
                <span className="extension-id">
                  {pack.id} · v{pack.version} · {pack.tools.length} 个能力
                </span>
              </div>
            </div>
            <div className="pack-card-actions">
              <span className={`pack-status pack-status-${pack.status}`}>{statusLabels[pack.status]}</span>
              <button type="button" className="pack-btn" onClick={() => {
                setExpandedPack(isOpen ? null : pack.id)
                setToolFilter('')
              }}>
                {isOpen ? '收起' : `浏览 (${pack.tools.length})`}
              </button>
              {pack.kind !== 'core' && <>
                <button type="button" className="pack-btn" disabled={busy} onClick={() => void onTogglePack(pack, !pack.enabled)}>
                  {pack.enabled ? '停用' : '启用'}
                </button>
                <button type="button" className="pack-btn" disabled={busy} onClick={() => void onExportPack(pack.id)}>
                  导出
                </button>
                <button type="button" className="pack-btn pack-btn-danger" disabled={busy} onClick={() => void onUninstallPack(pack)}>
                  卸载
                </button>
              </>}
            </div>
          </div>
          {pack.description && <p className="pack-desc">{pack.description}</p>}
          {pack.disabledGenericTools.length > 0 && <div className="pack-filter-row">
            <span className="pack-filter-label">生效时屏蔽通用能力：</span>
            {pack.disabledGenericTools.map(tool => <code key={tool} className="pack-chip">{tool}</code>)}
          </div>}
          {isOpen && <div className="pack-tools-drawer">
            <input
              type="search"
              className="pack-tool-search"
              placeholder="筛选能力名称…"
              value={toolFilter}
              onChange={e => setToolFilter(e.target.value)}
            />
            <ul className="pack-tool-list">
              {filteredTools.map(item => {
                const selectedPlatforms = item.rule.mode === 'disable_on_platforms' ? item.rule.platforms : []
                return <li key={item.name} className="pack-tool-item">
                  <div className="pack-tool-top">
                    <div className="pack-tool-title">
                      <code className="pack-tool-name">{item.name}</code>
                      {item.customized && <span className="pack-custom-tag">已自定义</span>}
                    </div>
                    <div className="pack-tool-controls">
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
                        <option value="allow">始终允许</option>
                        <option value="disable_on_platforms">指定平台禁用</option>
                        <option value="disable_all">全局禁用</option>
                      </select>
                      {item.customized && <button type="button" className="pack-btn" disabled={busy}
                        onClick={() => void onUpdateToolRule(item.name, null)}>恢复默认</button>}
                    </div>
                  </div>
                  {item.rule.mode === 'disable_on_platforms' && <div className="pack-platform-row">
                    <span className="pack-filter-label">禁用条件（命中以下平台时禁用）：</span>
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
              {filteredTools.length === 0 && <li className="pack-tool-empty">没有匹配的能力</li>}
            </ul>
          </div>}
          {pack.error && <p className="drawer-issue" role="alert">{pack.error}</p>}
        </li>
      })}</ul>}
    </div>

    {packState && <LanPackSharing packs={packState.packs} onInstalled={() => setRefresh(v => v + 1)} />}
    {!!packState?.transports.length && <>
      <div className="pref-heading" style={{ marginTop: 14 }}><span>联机共享与包源</span>
      </div>
      <div className="pref-group">
        <ul className="pack-list">{packState.transports.filter(t => t.kind !== 'lan-multicast').map(t =>
          <li key={t.kind} className="pack-transport-row">
            <div className="extension-meta">
              <span className="extension-name">{t.label}</span>
              <span className="pack-desc">{t.detail}</span>
            </div>
            <span className={`pack-status ${t.status === 'active' ? 'pack-status-ready' : 'pack-status-disabled'}`}>
              {t.status === 'active' ? '已启用' : '待实现'}
            </span>
          </li>)}</ul>
      </div>
    </>}
    {notice && <p className="pref-hint" role="status">{notice}</p>}
    {issue && <p className="drawer-issue" role="alert">{issue}</p>}
  </section>
}

function SettingsDrawer({ slots, profiles, preferences, initialSection = 'extensions', initialSlotId = '', beside, drawerWidth, onSavePreferences, openUpdates, close }: {
  slots: SlotState[]; profiles: DeskState['profiles']; preferences: DesktopPreferences;
  initialSection?: SettingsSection; initialSlotId?: string; beside: boolean; drawerWidth: number;
  onSavePreferences(next: DesktopPreferencesPatch): Promise<void>; openUpdates(): void; close(): void
}) {
  const drawer = useRef<HTMLDialogElement>(null)
  const [section, setSection] = useState<SettingsSection>(initialSection)
  useEffect(() => { setSection(initialSection) }, [initialSection])
  const [slotId, setSlotId] = useState(initialSlotId)
  useEffect(() => { if (initialSlotId) setSlotId(initialSlotId) }, [initialSlotId])
  const [extensions, setExtensions] = useState<BrowserExtension[]>()
  const [installed, setInstalled] = useState<InstalledExtensionInfo[]>([])
  const [chromeCandidates, setChromeCandidates] = useState<ChromeExtensionCandidate[] | null>(null)
  const [extBusy, setExtBusy] = useState(false)
  const [extNotice, setExtNotice] = useState('')
  const [connection, setConnection] = useState<{ url: string }>()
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
        }).catch(() => { if (current) setIssue('扩展列表暂不可用') })
      }
      load()
      const unsubscribe = window.nagi.subscribeExtensions(load)
      return () => { current = false; unsubscribe() }
    } else if (section === 'mcp') {
      void window.nagi.connection().then((value) => {
        if (current) setConnection(value)
      }).catch(() => { if (current) setIssue('MCP 连接暂不可用') })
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
        setExtNotice(`已安装「${added.name}」`)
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
      setExtNotice(`已导入「${added.name}」`)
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
      setExtNotice(item.pinned ? `已取消固定「${item.name}」` : `已固定「${item.name}」到工具栏`)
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
      setExtNotice(`已移除「${item.name}」`)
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
      setIssue('请输入有效的 http:// 或 https:// 网址，或留空使用空白页')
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
      setIssue('外观设置保存失败')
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
      setIssue('起始页设置保存失败')
    } finally {
      setSavingPref(false)
    }
  }

  const startExtensions = installed.filter(item => item.enabled && item.has_new_tab)
  const startExtension = startExtensions.find(item => item.id === preferences.personal_start_extension)
  const sectionMeta = {
    plugins: { id: 'plugin-settings', title: '能力包', desc: '管理预装基础能力包与可迁移平台能力包' },
    extensions: { id: 'extension-settings', title: '浏览器扩展', desc: '管理个人浏览的 Chrome 扩展，与 AI 席位彼此独立' },
    mcp: { id: 'mcp-settings', title: 'MCP 接入', desc: '复制配置即可将 NAGI 接入 Codex 或其他本机 MCP 客户端' },
    workspace: { id: 'workspace-settings', title: '常规与工作区', desc: '设置个人浏览起始页，查看当前席位与已保存资料' }
  }[section]

  const busyCount = slots.filter((slot) => slot.automation_active).length
  const humanCount = slots.filter((slot) => slot.controller === 'human').length

  return <dialog ref={drawer} className="dialog settings-drawer" aria-label="设置" data-beside={beside}
    style={{ '--settings-width': `${drawerWidth}px` } as CSSProperties}
    onCancel={(event) => { event.preventDefault(); close() }}
    onClick={(event) => { if (!beside && event.target === event.currentTarget) close() }}>
    <div className="settings-shell">
      <aside className="settings-sidebar">
        <div className="settings-sidebar-head">
          <h2>设置</h2>
        </div>
        <nav className="settings-nav" aria-label="设置分类">
          <span className="settings-group-caption">浏览体验</span>
          <button aria-pressed={section === 'extensions'} onClick={() => setSection('extensions')}>
            <Icon name="puzzle" />浏览器扩展
          </button>
          <button aria-pressed={section === 'workspace'} onClick={() => setSection('workspace')}>
            <Icon name="sliders" />常规与工作区
          </button>
          <span className="settings-group-caption settings-group-gap">AI 协作</span>
          <button aria-pressed={section === 'plugins'} onClick={() => setSection('plugins')}>
            <Icon name="layers" />能力包
          </button>
          <button aria-pressed={section === 'mcp'} onClick={() => setSection('mcp')}>
            <Icon name="terminal" />MCP 接入
          </button>
        </nav>
        {windowsDesktop && <div className="settings-update"><UpdateCheck onAvailable={openUpdates} /></div>}
        <div className="settings-sidebar-foot" aria-hidden="true">
          <BrandMark size={15} />
          <div>
            <strong>NAGI</strong>
            {!windowsDesktop && <span>macOS</span>}
          </div>
        </div>
      </aside>
      <div className="settings-main">
        <header className="settings-topbar">
          <div>
            <h3 id={sectionMeta.id}>{sectionMeta.title}</h3>
            <p className="settings-desc">{sectionMeta.desc}</p>
          </div>
          <button className="icon-button soft-close" aria-label="关闭设置" onClick={close}><Icon name="close" /></button>
        </header>
        <div className="settings-scroll">
          {section === 'extensions' && <section className="settings-section" aria-labelledby="extension-settings">
            <div className="pref-heading">
              <span>个人浏览扩展</span>
              {extNotice ? <span className="live-badge" data-ready="true">{extNotice}</span> :
                <span className="count-pill">{installed.length} 个已安装</span>}
            </div>
            <div className="pref-group pref-card">
              <div className="pref-info">
                <strong>导入 Chrome 扩展</strong>
                <span>支持 .crx、.zip、扩展文件夹，或直接从本机 Chrome 导入</span>
              </div>
              <div className="ext-action-row">
                <button className="primary" type="button" disabled={extBusy} onClick={() => void installLocal()}>
                  <Icon name="folder" />安装本地扩展…
                </button>
                <button type="button" disabled={extBusy} onClick={() => void scanChrome()}>
                  <Icon name="download" />{chromeCandidates !== null ? '收起 Chrome 列表' : '从本机 Chrome 导入'}
                </button>
              </div>
              {chromeCandidates !== null && <div className="chrome-import-box">
                {chromeCandidates.length === 0 ? <p className="pref-hint">未在本机 Chrome 目录检测到可扩展包，可点左侧安装已下载的 .crx 或文件夹。</p> :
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
                      <button type="button" className="mini-btn" disabled={extBusy} onClick={() => void importFromChrome(cand)}>
                        {already ? '重新导入' : '导入'}
                      </button>
                    </li>
                  })}</ul>}
              </div>}
            </div>
            {installed.length > 0 && <div className="pref-group" style={{ marginTop: 10 }}>
              <ul className="extension-list">{installed.map((item) =>
                <li key={item.id}>
                  <div className="extension-main">
                    <ExtensionThumb icon={item.icon_data_url} off={!item.enabled} />
                    <div className="extension-meta">
                      <span className="extension-name">{item.name}</span>
                      <span className="extension-id">
                        v{item.version}{!item.enabled ? ' · 已停用' : item.pinned ? ' · 已固定' : ' · 已启用'}
                      </span>
                    </div>
                  </div>
                  <div className="ext-item-tools">
                    <button type="button" className="mini-btn mini-pin"
                      aria-pressed={item.pinned}
                      data-pinned={item.pinned || undefined}
                      title={item.pinned ? '从工具栏取消固定' : '固定到个人浏览工具栏'}
                      disabled={extBusy || !item.enabled}
                      onClick={() => void togglePin(item)}>
                      <Icon name="pin" />{item.pinned ? '已固定' : '固定'}
                    </button>
                    <button type="button" className="mini-btn" disabled={extBusy} onClick={() => void toggleInstalled(item)}>
                      {item.enabled ? '停用' : '启用'}
                    </button>
                    <button type="button" className="mini-btn mini-danger" disabled={extBusy} onClick={() => void removeInstalled(item)}>
                      移除
                    </button>
                  </div>
                </li>
              )}</ul>
            </div>}
            <div className="pref-heading">
              <span>席位扩展核对</span>
              {extensions && <span className="count-pill">{extensions.length} 个</span>}
            </div>
            <div className="pref-group">
              <div className="pref-row">
                <div className="pref-info">
                  <strong>检查席位</strong>
                  <span>查看某个运行中席位当前实际加载的扩展</span>
                </div>
                <div className="pref-control">
                  {slots.length > 0 ? <select aria-label="席位" value={selected} onChange={(event) => setSlotId(event.target.value)}>
                    {slots.map((slot) => <option value={slot.slot_id} key={slot.slot_id}>{slotTitle(slot)}</option>)}
                  </select> : <span className="pref-muted">暂无运行席位</span>}
                </div>
              </div>
              {!selected ? <div className="drawer-empty"><Icon name="puzzle" /><p>启动席位后可查看它已加载的扩展。</p></div> :
                !extensions ? !issue && <div className="drawer-empty"><p role="status">正在读取扩展</p></div> :
                  extensions.length === 0 ? <div className="drawer-empty"><Icon name="puzzle" /><p>此席位没有已加载的扩展。</p></div> :
                    <ul className="extension-list ext-border-top">{extensions.map((extension) =>
                      <li key={extension.id}>
                        <div className="extension-main">
                          <ExtensionThumb icon={extension.icon_data_url} />
                          <div className="extension-meta">
                            <span className="extension-name">{extension.name}</span>
                            <span className="extension-id">{extension.id}</span>
                          </div>
                        </div>
                        <span className="extension-ver">{extension.version}</span>
                      </li>
                    )}</ul>}
            </div>
          </section>}
          {section === 'plugins' && <WorkflowSettings />}
          {section === 'mcp' && <section className="settings-section" aria-labelledby="mcp-settings">
            <div className="pref-heading">
              <span>快速接入</span>
              <span className="live-badge" data-ready={Boolean(connection) || undefined}>{connection ? '服务运行中' : '读取中'}</span>
            </div>
            <div className="pref-group pref-card">
              <p>复制下方配置并粘贴到 Codex 的 <code>config.toml</code> 或其他 MCP 客户端即可使用。</p>
              <pre className="config-preview" aria-hidden="true"><code>{`[mcp_servers.nagi]\nurl = "${connection?.url ?? 'http://127.0.0.1:47136/mcp'}"\nhttp_headers = { Authorization = "Bearer ••••••••••••" }`}</code></pre>
              <div className="pref-card-actions">
                <span className="pref-hint">复制时自动填充本机访问令牌</span>
                <button className="btn-hero" disabled={!connection} onClick={() => {
                  void window.nagi.copyConnection().then(() => setCopied(true)).catch(() => setIssue('复制配置失败'))
                }}><Icon name={copied ? 'check' : 'copy'} />{copied ? '已复制' : '复制配置'}</button>
              </div>
            </div>
            <div className="pref-heading"><span>连接详情</span></div>
            <div className="pref-group">
              <div className="pref-row pref-row-stack">
                <div className="pref-info"><strong>本机端点</strong></div>
                <output className="endpoint-output">{connection?.url ?? '正在读取连接地址'}</output>
              </div>
              <div className="pref-row">
                <div className="pref-info"><strong>传输方式</strong><span>仅限本机回环访问，拒绝外部来源</span></div>
                <span className="pref-value">Streamable HTTP</span>
              </div>
              <div className="pref-row">
                <div className="pref-info"><strong>身份校验</strong><span>随机生成的本机令牌</span></div>
                <span className="pref-value">127.0.0.1 · Bearer Token</span>
              </div>
            </div>
          </section>}
          {section === 'workspace' && <section className="settings-section" aria-labelledby="workspace-settings">
            <div className="pref-heading">
              <span>外观主题</span>
              {savedPref && <span className="live-badge" data-ready="true">已保存</span>}
            </div>
            <div className="pref-group">
              <div className="pref-row">
                <div className="pref-info">
                  <strong>界面模式</strong>
                  <span>支持日间、夜间或自动跟随 macOS 外观</span>
                </div>
                <div className="segmented-control segmented-theme" role="radiogroup" aria-label="界面模式">
                  <button type="button" role="radio" aria-checked={preferences.theme === 'system'} disabled={savingPref}
                    onClick={() => void saveTheme('system')}>自动</button>
                  <button type="button" role="radio" aria-checked={preferences.theme === 'light'} disabled={savingPref}
                    onClick={() => void saveTheme('light')}>日间</button>
                  <button type="button" role="radio" aria-checked={preferences.theme === 'dark'} disabled={savingPref}
                    onClick={() => void saveTheme('dark')}>夜间</button>
                </div>
              </div>
            </div>
            <div className="pref-heading">
              <span>个人浏览</span>
            </div>
            {startExtensions.length > 0 && <div className="pref-group">
              <div className="pref-row">
                <label className="pref-info" htmlFor="personal-start-extension">
                  <strong>扩展起始页</strong>
                  <span>同时用于打开浏览器和新建标签页</span>
                </label>
                <select id="personal-start-extension" value={startExtension?.id ?? ''} disabled={savingPref}
                  onChange={(event) => void saveStartExtension(event.currentTarget.value)}>
                  <option value="">使用下方网址</option>
                  {startExtensions.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </div>
            </div>}
            <form className="pref-group pref-card" onSubmit={(event) => { event.preventDefault(); void saveTempStart(tempStartInput) }}>
              <div className="pref-info">
                <strong>{startExtension ? '备用起始网址' : '起始网址'}</strong>
                <span>用于打开浏览器，留空时使用空白页</span>
              </div>
              <div className="pref-inline-form">
                <input aria-label="个人浏览起始页" type="text" value={tempStartInput}
                  onChange={(event) => setTempStartInput(event.target.value)}
                  placeholder="默认空白页，例如 https://www.bing.com" />
                {preferences.temporary_start_url && <button type="button" disabled={savingPref}
                  onClick={() => void saveTempStart('')}>恢复空白页</button>}
                <button className="primary" type="submit" disabled={savingPref || tempStartInput.trim() === preferences.temporary_start_url}>
                  {savingPref ? '保存中' : '保存'}
                </button>
              </div>
            </form>
            <div className="pref-heading"><span>运行概览</span></div>
            <div className="stat-grid">
              <div className="stat-card">
                <span className="stat-num">{slots.length}</span>
                <span className="stat-label">运行中席位</span>
              </div>
              <div className="stat-card">
                <span className="stat-num" data-accent={busyCount > 0 ? 'ai' : undefined}>{busyCount}</span>
                <span className="stat-label">AI 操作中</span>
              </div>
              <div className="stat-card">
                <span className="stat-num" data-accent={humanCount > 0 ? 'human' : undefined}>{humanCount}</span>
                <span className="stat-label">接管中</span>
              </div>
            </div>
            <div className="pref-heading">
              <span>已保存 AI 资料</span>
              <span className="count-pill">{profiles.length} 份</span>
            </div>
            <div className="pref-group">
              {profiles.length === 0 ? <div className="drawer-empty"><Icon name="layers" /><p>暂无已保存的浏览器资料。</p></div> :
                <ul className="extension-list">{profiles.map((profile) => {
                  const running = slots.some((slot) => slot.profile_id === profile.profile_id)
                  return <li key={profile.profile_id}>
                    <div className="extension-meta">
                      <span className="extension-name">{profile.profile_id}</span>
                      <span className="extension-id">{platformLabels[profile.platform]} · {profile.viewport.width}×{profile.viewport.height}</span>
                    </div>
                    <span className={running ? 'live-badge' : 'count-pill'} data-ready={running || undefined}>{running ? '运行中' : '已保存'}</span>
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
  return slot.pages.find((page) => !page.opener_id) ?? slot.pages[0]
}
const previewKey = (page: PageState) => `${page.page_id}:${page.url}`

function SlotCard({ slot, preview, recordingSlotId, onView, onTakeover, onToggleRecord, onInspectExtensions, onStop }: {
  slot: SlotState; preview?: string; recordingSlotId?: string; onView(page: PageState): void; onTakeover(page: PageState, anchor?: AnchorRect): void; onToggleRecord(page: PageState): void; onInspectExtensions(): void; onStop(): void
}) {
  const menu = useRef<HTMLDetailsElement>(null)
  const root = rootPage(slot)
  const pageNotice = slot.pages.find((page) => page.site_notice?.blocking)?.site_notice ??
    slot.pages.find((page) => page.site_notice)?.site_notice
  const notice = slot.wos_authentication_issue ? authenticationIssueLabels[slot.wos_authentication_issue] :
    pageNotice ? noticeLabels[pageNotice.code] : ''
  const actual = actualAccountLabel(slot)
  const rootLabel = root?.url === 'about:blank' ? '新标签页' : root?.title || hostLabel(root?.url) || root?.url || '网页'
  const account = slot.platform === 'wos' ? slot.assigned_account ?? actual : rootLabel
  const host = hostLabel(root?.url)
  const seatLabel = slot.personal ? '个人' : `${platformLabels[slot.platform]} · ${String(slot.cell + 1).padStart(2, '0')}`
  const accountDetail = slot.assigned_account ? `分配账号 ${slot.assigned_account} · 实际登录账号 ${actual}` : account
  const accountIssue = slot.assigned_account && actual !== account ? `实际登录账号 ${actual}` : ''
  const alertText = [accountIssue, notice].filter(Boolean).join(' · ')
  const viewportDetail = `${slot.viewport.width}×${slot.viewport.height} · ${slot.pages.length} 个页面`
  const alertState = slot.wos_identity_status === 'mismatch' || Boolean(slot.wos_authentication_issue) || Boolean(pageNotice?.blocking)
  return <article className="slot" data-slot={slot.profile_id} data-cell={slot.cell}
    data-owner={slot.personal ? 'personal' : 'ai'}
    data-controller={slot.controller} data-busy={slot.automation_active || undefined}
    data-alert={alertState || undefined}>
    <ControlLighting busy={Boolean(slot.automation_active)} surface="card" />
    <div className="slot-preview">
      <div className="slot-chrome">
        <span className="owner-chip" data-owner={slot.personal ? 'personal' : 'ai'}
          title={`${slot.personal ? '个人浏览' : 'AI 席位'} · ${viewportDetail}`}>
          <Icon name={slot.personal ? 'user' : 'spark'} />{seatLabel}
        </span>
        <span className="chrome-bar" title={host || rootLabel}>{host || (slot.personal ? '新标签页' : platformLabels[slot.platform])}</span>
        <span className="chrome-meta">{slot.pages.length > 1 ? `${slot.pages.length} 页` : `${slot.viewport.width}×${slot.viewport.height}`}</span>
        <span className="control" data-controller={slot.controller} data-busy={slot.automation_active || undefined}
          title={viewportDetail}>{activityLabel(slot, root?.ready)}</span>
      </div>
      <div className="preview-content" aria-hidden="true" onDoubleClick={() => { if (root?.ready) onView(root) }}>
        {preview ? <img src={preview} alt="" draggable={false} /> :
          <div className="preview-placeholder" />}
      </div>
      <div className="card-actions">
        <button className="action-pill" disabled={!root?.ready} onClick={() => root && onView(root)}><Icon name="eye" />查看</button>
        <button className="action-pill action-takeover" disabled={!root?.ready || slot.controller !== 'codex'}
          onClick={(event) => root && onTakeover(root, rectOf(event.currentTarget))}><Icon name="expand" />接管</button>
      </div>
    </div>
    <footer className="slot-footer">
      <div className="slot-label">
        <h2 title={slotTitle(slot)}>{slotTitle(slot)}</h2>
        <span className="slot-account" title={accountDetail} data-identity={slot.platform === 'wos' ? slot.wos_identity_status : undefined}>
          <Icon name={slot.platform === 'wos' ? 'user' : 'globe'} /><span>{slot.platform === 'wos' && slot.actual_account ? actual : account}</span>
        </span>
      </div>
      <div className="slot-tools">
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
          <summary aria-label="席位更多操作" title="更多操作"><Icon name="more" /></summary>
          <div className="slot-menu-content">
            <button type="button" className="menu-item" disabled={!root?.ready}
              onClick={() => { if (menu.current) menu.current.open = false; if (root) onView(root) }}>
              <Icon name="eye" />查看实时画面
            </button>
            <button type="button" className={recordingSlotId === slot.slot_id ? 'menu-item danger-text' : 'menu-item'}
              disabled={!root?.ready || (Boolean(recordingSlotId) && recordingSlotId !== slot.slot_id)}
              onClick={() => { if (menu.current) menu.current.open = false; if (root) onToggleRecord(root) }}>
              <Icon name={recordingSlotId === slot.slot_id ? 'stop' : 'record'} />
              {recordingSlotId === slot.slot_id ? '停止录制此席位' : '录制此席位画面 (MP4)'}
            </button>
            <button type="button" className="menu-item"
              onClick={() => { if (menu.current) menu.current.open = false; onInspectExtensions() }}>
              <Icon name="puzzle" />检查已加载扩展
            </button>
            <div className="menu-divider" role="separator" />
            <button type="button" className="menu-item danger-text" disabled={slot.controller !== 'codex' || slot.automation_active}
              onClick={() => { if (menu.current) menu.current.open = false; onStop() }}>
              <Icon name="stop" />停止席位…
            </button>
          </div>
        </details>
      </div>
    </footer>
  </article>
}

function Gallery({ slots, launchingTemp, recordingSlotId, recordingActive, onLaunchTemp, onOpenProfile, onOpen, onTakeover, onToggleRecordSlot, onInspectExtensions, onStop }: {
  slots: SlotState[]; launchingTemp: boolean; recordingSlotId?: string; recordingActive?: boolean;
  onLaunchTemp(): void; onOpenProfile(): void;
  onOpen(slot: SlotState, page: PageState): void; onTakeover(slot: SlotState, page: PageState, anchor?: AnchorRect): void;
  onToggleRecordSlot(slot: SlotState, page: PageState): void;
  onInspectExtensions(slot: SlotState): void; onStop(slot: SlotState): void
}) {
  const [previews, setPreviews] = useState<Record<string, string>>({})
  const targets = useRef<{ slotId: string; page: PageState }[]>([])
  useEffect(() => {
    targets.current = slots.flatMap((slot) => {
      const page = rootPage(slot)
      return page?.ready && slot.controller === 'codex' ? [{ slotId: slot.slot_id, page }] : []
    })
    const keys = new Set(targets.current.map(({ page }) => previewKey(page)))
    setPreviews((previous) => Object.keys(previous).every((key) => keys.has(key)) ? previous :
      Object.fromEntries(Object.entries(previous).filter(([key]) => keys.has(key))))
  }, [slots])
  const hasSeats = slots.length > 0
  useEffect(() => {
    if (!hasSeats) return
    let current = 0
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    async function poll() {
      const list = targets.current
      const target = list[current % list.length]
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
    {slots.length ? <div className="grid">
      {slots.toSorted((left, right) => left.cell - right.cell).map((slot) => {
        const page = rootPage(slot)
        return <SlotCard key={slot.slot_id} slot={slot} preview={page && previews[previewKey(page)]}
          recordingSlotId={recordingSlotId}
          onView={(page) => onOpen(slot, page)} onTakeover={(page, anchor) => onTakeover(slot, page, anchor)}
          onToggleRecord={(page) => onToggleRecordSlot(slot, page)}
          onInspectExtensions={() => onInspectExtensions(slot)}
          onStop={() => onStop(slot)} />
      })}
    </div> : <div className="empty">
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
          <h2>暂无运行中的席位</h2>
          <p>随时开启个人浏览器，或启动独立隔离的 AI 协同席位</p>
        </div>
        <div className="empty-deck">
          <button type="button" className="launch-card launch-card-personal" disabled={launchingTemp} onClick={onLaunchTemp}>
            <div className="launch-card-head">
              <span className="launch-card-icon" data-owner="personal"><Icon name="user" /></span>
              <span className="launch-card-right">
                <span className="launch-card-tag" data-owner="personal">个人</span>
                <span className="launch-card-arrow" aria-hidden="true"><Icon name="arrowUpRight" /></span>
              </span>
            </div>
            <div className="launch-card-body">
              <strong>{launchingTemp ? '正在打开浏览器…' : '打开浏览器'}</strong>
              <span>像日常浏览器一样上网，支持导入并固定 Chrome 扩展</span>
            </div>
          </button>
          <button type="button" className="launch-card launch-card-ai" onClick={onOpenProfile}>
            <div className="launch-card-head">
              <span className="launch-card-icon" data-owner="ai"><Icon name="spark" /></span>
              <span className="launch-card-right">
                <span className="launch-card-tag" data-owner="ai">AI 协同</span>
                <span className="launch-card-arrow" aria-hidden="true"><Icon name="arrowUpRight" /></span>
              </span>
            </div>
            <div className="launch-card-body">
              <strong>新建 AI 席位</strong>
              <span>独立会话隔离，供 Codex 自动操作并随时上手协作</span>
            </div>
          </button>
        </div>
      </div>
    </div>}
  </main>
}

function ReadOnlyFrame({ slotId, page, actualSize, recording }: { slotId: string; page: PageState; actualSize: boolean; recording?: boolean }) {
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
      role="region" aria-label="只读页面画面" tabIndex={actualSize ? 0 : undefined}>
      <img src={frame} alt="当前页面实时画面" draggable={false} onLoad={matchFrame} />
    </div> :
      <div className="frame-loading"><span className="frame-spinner" aria-hidden="true" /><p>{page.ready ? '正在读取页面画面' : '页面暂不可用'}</p></div>}
    {unavailable && <p className="frame-status" role="status">画面暂未更新</p>}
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

function BrowserToolbar({ slot, page, active, actualSize, onToggleSize, editing, setEditing, run, onTakeover, onChoose, onNewTab, onCloseTab, onClose }: {
  slot: SlotState; page: PageState; active: DeskState['takeover']; editing?: string; setEditing(value?: string): void;
  actualSize: boolean; onToggleSize(): void;
  run: Run; onTakeover(address?: string, anchor?: AnchorRect): void; onChoose(pageId: string): void;
  onNewTab(): void; onCloseTab(pageId: string): void; onClose(): void
}) {
  const [copied, setCopied] = useState(false)
  const [dismissedBlank, setDismissedBlank] = useState(false)
  const [loadedExtensions, setLoadedExtensions] = useState<BrowserExtension[]>([])
  const [downloads, setDownloads] = useState<DownloadInfo[]>([])
  const takeoverBtnRef = useRef<HTMLButtonElement>(null)
  const isBlank = !page.url || page.url === 'about:blank'
  const activeEditing = editing !== undefined ? editing : (active && isBlank && !dismissedBlank ? '' : undefined)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1400)
    return () => clearTimeout(timer)
  }, [copied])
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
    const address = await window.nagi.addressMenu(slot.slot_id, page.page_id)
    if (address === null) return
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
    aria-label="视口与缩放"
    title={viewportMode === 'adaptive'
      ? `自适应窗口 · ${zoomPercent}%`
      : `固定分辨率 ${vpW}×${vpH} · ${zoomPercent}%`}
    onClick={(event) => {
      const rect = event.currentTarget.getBoundingClientRect()
      run(() => window.nagi.openViewportPopover(slot.slot_id, page.page_id, Math.round(rect.right)))
    }}>
    <Icon name={viewportMode === 'adaptive' ? 'adaptive' : 'fixedFrame'} />
  </button>

  return <header className="browser-shell" data-mode={active ? 'human' : 'view'} data-owner={slot.personal ? 'personal' : 'ai'}>
    <div className="page-tabs drag-region" aria-label={active ? '接管标签' : '查看标签'}>
      <div className="tab-strip">
        {slot.pages.map((item, index) => {
          const selected = item.page_id === page.page_id
          const title = item.url === 'about:blank' ? '空白页' : item.title || (!item.url ? '空白页' : index ? '预览' : '主页面')
          return <div key={item.page_id} className="browser-tab" data-selected={selected || undefined}>
            <button type="button" className="tab-label" aria-pressed={selected} disabled={!item.ready}
              title={title} onClick={() => onChoose(item.page_id)}>
              <Icon name="globe" /><span>{title}</span>
            </button>
            <button type="button" className="tab-close" title="关闭标签页" aria-label={`关闭标签页：${title}`}
              onClick={() => onCloseTab(item.page_id)}><Icon name="close" /></button>
          </div>
        })}
        {active && slot.personal && <button className="icon-button new-tab-btn" aria-label="新建标签页" title="新建标签页" onClick={onNewTab}>
          <Icon name="plus" />
        </button>}
      </div>
      <div className="seat-identity">
        {slot.assigned_account && <span className="assigned" title={slot.assigned_account}>分配账号 {slot.assigned_account}</span>}
        {slot.personal ? <span className="owner-chip owner-chip-solo" data-owner="personal" title={slotTitle(slot)}>
          <Icon name="user" />{slotTitle(slot)}
        </span> : <>
          <span className="owner-chip" data-owner="ai"><Icon name="spark" />AI</span>
          <strong className="browser-seat" title={slotTitle(slot)}>{slotTitle(slot)}</strong>
        </>}
      </div>
      {windowsDesktop && <WindowControls />}
    </div>
    <div className="browser-toolbar">
      <div className="browser-navigation">
        <button className="icon-button" aria-label="后退" title="后退" disabled={!active?.can_go_back} onClick={() => browserAction('back')}><Icon name="back"/></button>
        <button className="icon-button" aria-label="前进" title="前进" disabled={!active?.can_go_forward} onClick={() => browserAction('forward')}><Icon name="forward"/></button>
        <button className="icon-button" aria-label="刷新" title="刷新" disabled={!active} onClick={() => browserAction('reload')}><Icon name="reload"/></button>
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
        <input aria-label="修改网址" type="text" name="address" defaultValue={activeEditing}
          placeholder="输入网址并按回车访问，如 github.com" autoFocus required
          onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); cancelEditing() } }} />
        <button className="bare address-go" type="submit">前往</button>
        <button className="icon-button" type="button" aria-label="取消修改网址" onClick={cancelEditing}><Icon name="close" /></button>
      </form> : <div className="address" onContextMenu={(event) => { event.preventDefault(); contextMenu() }}>
        <Icon name="globe" />
        <span className="address-text"
          style={active && slot.personal ? { cursor: 'text' } : undefined}
          title={active && slot.personal ? '点击编辑网址，右键打开菜单' : '右键打开网址菜单'}
          tabIndex={0} aria-label="当前网址"
          onClick={() => { if (active && slot.personal) setEditing(isBlank ? '' : page.url) }}
          onKeyDown={(event) => {
            if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
              event.preventDefault()
              contextMenu()
            }
          }}>{isBlank ? '空白页' : page.url}</span>
        <button className="icon-button" aria-label={copied ? '已复制网址' : '复制网址'} title={copied ? '已复制' : '复制网址'}
          disabled={!page.url || page.url === 'about:blank'} onClick={() => run(async () => {
            await window.nagi.copyAddress(slot.slot_id, page.page_id)
            setCopied(true)
          })}><Icon name={copied ? 'check' : 'copy'} /></button>
      </div>}
      {active && slot.personal && <div className="toolbar-ext-group" role="group" aria-label="扩展工具栏">
        {pinnedExtensions.length > 0 && <div className="toolbar-pinned-exts">
          {pinnedExtensions.map((ext) => <button key={ext.id} type="button" className="toolbar-pin-btn"
            data-extension-id={ext.id}
            aria-label={ext.name}
            title={`${ext.name} · 左键打开面板，右键设置或取消固定`}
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
          aria-label="扩展程序" title="管理扩展与固定到工具栏"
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
        aria-label="下载" title={activeDownloads.length > 0 ? '查看正在进行的下载' : '查看下载记录与文件夹'}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          run(() => window.nagi.openDownloadsPopover(Math.round(rect.right)))
        }}>
        <Icon name="download" />
        {activeDownloads.length > 0 ? <span>{downloadPercent !== null ? `${downloadPercent}%` : '下载中'}</span> :
          completedDownloads.length > 0 ? <span>{completedDownloads.length}</span> : null}
      </button>}
      <div className="browser-controls">{active ? slot.personal ? <>
        {viewportPill}
        <button className="toolbar-cta toolbar-personal-return" title="收起交互窗口" onClick={() => run(window.nagi.release)}>
          <Icon name="return" />交还
        </button>
        <button className="icon-button toolbar-close" aria-label="关闭窗口" title="关闭窗口" onClick={onClose}><Icon name="close" /></button>
      </> : <>
        <span className="seat-mode-label" data-busy={slot.automation_active || undefined} role="status"
          title={slot.automation_active ? 'AI 正在操作' : undefined}><Icon name={slot.automation_active ? 'spark' : 'user'} />
          协同操作</span>
        {viewportPill}
        <button className="toolbar-cta toolbar-return" title="收起交互窗口" onClick={() => run(window.nagi.release)}><Icon name="return" />交还</button>
        <button className="icon-button toolbar-close" aria-label="关闭窗口" title="关闭窗口" onClick={onClose}><Icon name="close" /></button>
      </> : <>
        <span className="seat-mode-label" data-busy={slot.automation_active || undefined} role="status"><Icon name={slot.automation_active ? 'spark' : 'eye'} />
          {slot.automation_active || !page.ready || slot.controller !== 'codex' ? activityLabel(slot, page.ready) : '只读查看'}</span>
        <button type="button" className="viewport-circle" aria-pressed={actualSize} disabled={!page.ready}
          aria-label={actualSize ? '适配窗口' : '按 100% 原尺寸显示'}
          title={actualSize ? '适配窗口' : '按 100% 原尺寸显示'} onClick={onToggleSize}>
          <Icon name={actualSize ? 'fixedFrame' : 'adaptive'} />
        </button>
        <button ref={takeoverBtnRef} className="toolbar-cta toolbar-return toolbar-takeover" disabled={!page.ready || slot.controller !== 'codex'}
          onClick={(event) => onTakeover(undefined, rectOf(event.currentTarget))}><Icon name="expand" />接管</button>
        <button className="icon-button toolbar-close" aria-label="关闭查看" title="关闭查看" onClick={onClose}><Icon name="close" /></button>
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

function ExtensionsPopover({ slotId, pageId }: { slotId: string; pageId: string }) {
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

  return <div ref={rootRef} className="popover-card" role="dialog" aria-label="扩展程序">
    <header className="popover-header">
      <div className="popover-title-wrap">
        <h2>扩展程序</h2>
        {items.length > 0 && <span className="popover-count">{items.length}</span>}
      </div>
      <span className="popover-caption">个人浏览专用</span>
    </header>
    <div className="popover-body">
      {items.length === 0 ? <div className="popover-empty">
        <span className="popover-empty-icon"><Icon name="puzzle" /></span>
        <p>暂未安装 Chrome 扩展</p>
        <span>支持本地 .crx / .zip / 文件夹，或从 Chrome 导入</span>
      </div> : <ul className="popover-list">
        {items.map((ext) => <li key={ext.id} className="popover-ext-row">
          <button type="button" className="popover-ext-trigger"
            title={ext.has_popup ? `点击打开「${ext.name}」面板` : ext.has_options ? `点击打开「${ext.name}」设置` : ext.name}
            disabled={!ext.has_popup && !ext.has_options}
            onClick={() => {
              if (ext.has_popup) void window.nagi.openExtensionPopup(slotId, pageId, ext.id)
              else if (ext.has_options) void window.nagi.openExtensionOptions(slotId, pageId, ext.id)
            }}>
            <ExtensionThumb icon={ext.icon_data_url} />
            <span className="popover-ext-info">
              <span className="popover-ext-name" title={ext.name}>{ext.name}</span>
              <span className="popover-ext-sub">v{ext.version}{ext.pinned ? ' · 已固定' : ''}</span>
            </span>
          </button>
          <div className="popover-row-actions">
            {ext.store_id && <button type="button" className="popover-icon-btn popover-pin-toggle"
              aria-label={ext.pinned ? '从工具栏取消固定' : '固定到工具栏'}
              aria-pressed={Boolean(ext.pinned)}
              data-pinned={ext.pinned || undefined}
              title={ext.pinned ? '从工具栏取消固定' : '固定到工具栏'}
              disabled={busyId === ext.id}
              onClick={() => void togglePin(ext)}>
              <Icon name="pin" />
            </button>}
            {ext.has_options && <button type="button" className="popover-icon-btn"
              aria-label="扩展设置与授权" title="扩展设置与授权"
              onClick={() => void window.nagi.openExtensionOptions(slotId, pageId, ext.id)}>
              <Icon name="settings" />
            </button>}
          </div>
        </li>)}
      </ul>}
    </div>
    <footer className="popover-footer">
      <button type="button" className="popover-foot-btn" onClick={() => void window.nagi.pickAndInstallExtension()}>
        <Icon name="plus" />安装本地扩展…
      </button>
      <button type="button" className="popover-foot-btn popover-foot-primary" onClick={() => void window.nagi.openSettingsFromPopover('extensions')}>
        <Icon name="settings" />管理扩展
      </button>
    </footer>
  </div>
}

function DownloadsPopover() {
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

  return <div ref={rootRef} className="popover-card" role="dialog" aria-label="下载记录">
    <header className="popover-header">
      <div className="popover-title-wrap">
        <h2>下载记录</h2>
        {items.length > 0 && <span className="popover-count">{items.length}</span>}
      </div>
      <button type="button" className="popover-header-btn" onClick={() => void window.nagi.downloadAction('folder')}>
        <Icon name="folder" />打开文件夹
      </button>
    </header>
    <div className="popover-body">
      {items.length === 0 ? <div className="popover-empty">
        <span className="popover-empty-icon"><Icon name="download" /></span>
        <p>暂无下载记录</p>
        <span>个人浏览下载的文件会自动保存至「下载」文件夹</span>
      </div> : <ul className="popover-list">
        {items.slice(0, 12).map((item) => {
          const pct = item.state === 'progressing' && item.total_bytes > 0
            ? Math.min(99, Math.round((item.received_bytes / item.total_bytes) * 100)) : null
          return <li key={item.id} className="popover-dl-row">
            <div className="popover-dl-main">
              <span className="popover-ext-name" title={item.filename}>{item.filename}</span>
              <span className="popover-ext-sub">
                {item.state === 'progressing'
                  ? (pct !== null ? `下载中 ${pct}% · ${formatBytes(item.received_bytes)} / ${formatBytes(item.total_bytes)}` : `下载中 · ${formatBytes(item.received_bytes)}`)
                  : item.state === 'completed'
                    ? `已完成 · ${formatBytes(item.total_bytes || item.received_bytes)}`
                    : item.state === 'cancelled' ? '已取消' : '下载中断'}
                {item.extension === 'checking' && ' · 正在识别扩展'}
                {item.extension === 'recognized' && ' · Chrome 扩展'}
                {item.extension === 'other' && ' · 普通压缩包'}
                {item.extension === 'unreadable' && ' · 无法识别压缩包'}
              </span>
              {item.installation?.state === 'installed' && <span className="popover-ext-sub" role="status">扩展已安装</span>}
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
                aria-label="取消下载" title="取消下载"
                onClick={() => void window.nagi.downloadAction('cancel', item.id)}>
                <Icon name="close" />
              </button>}
              {item.extension === 'recognized' && item.installation?.state !== 'installed' &&
                <button type="button" className="popover-install-pill"
                disabled={item.installation?.state === 'installing'}
                onClick={() => {
                  setInstallError(undefined)
                  void window.nagi.downloadAction('install', item.id).catch(() => {
                    setInstallError({ id: item.id, message: '无法启动安装，请重新下载后再试。' })
                  })
                }}>
                {item.installation?.state === 'installing' ? '安装中…' : '安装扩展'}
              </button>}
              {item.state === 'completed' && <button type="button" className="popover-icon-btn"
                aria-label="在访达中显示" title="在访达中显示"
                onClick={() => void window.nagi.downloadAction('reveal', item.id)}>
                <Icon name="folder" />
              </button>}
              {item.state === 'completed' && <button type="button" className="popover-icon-btn"
                aria-label="打开文件" title="打开文件"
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
      <span className="vp-label">缩放</span>
      <div className="vp-zoom-ctrl">
        {mode === 'fixed' && <button type="button" className="vp-fit-link" data-active={isFill || undefined}
          title="按当前窗口宽或高自动撑满"
          onClick={() => apply('fixed', 'fill')}>适配</button>}
        <button type="button" className="vp-icon-btn" aria-label="缩小" disabled={scale <= (mode === 'fixed' ? 0.26 : 0.51)}
          onClick={() => step(-0.1)}><Icon name="minus" /></button>
        <button type="button" className="vp-pct-btn" title="重置为 100%"
          onClick={() => apply(mode, 1)}>{pct}%</button>
        <button type="button" className="vp-icon-btn" aria-label="放大" disabled={scale >= 2.99}
          onClick={() => step(0.1)}><Icon name="plus" /></button>
      </div>
    </div>
    <div className="vp-sep" />
    <div className="vp-modes" role="radiogroup" aria-label="视口模式">
      <button type="button" className="vp-mode-item" role="radio" aria-checked={mode === 'adaptive'}
        onClick={() => apply('adaptive')}>
        <span className="vp-mode-lead"><Icon name="adaptive" />自适应</span>
        <span className="vp-mode-right">{mode === 'adaptive' && <Icon name="check" />}</span>
      </button>
      <button type="button" className="vp-mode-item" role="radio" aria-checked={mode === 'fixed'}
        onClick={() => apply('fixed')}>
        <span className="vp-mode-lead"><Icon name="fixedFrame" />固定分辨率</span>
        <span className="vp-mode-right">{mode === 'fixed' && <Icon name="check" />}</span>
      </button>
    </div>
    {mode === 'fixed' && <div className="vp-res-section">
      <form className="vp-custom-row" onSubmit={applyCustom}>
        <input type="number" min={320} max={3840} aria-label="宽度" value={customW}
          onChange={(event) => setCustomW(event.target.value)} />
        <span className="vp-times">×</span>
        <input type="number" min={240} max={2160} aria-label="高度" value={customH}
          onChange={(event) => setCustomH(event.target.value)} />
        <button type="submit" className="vp-apply-btn">应用</button>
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

function pickRecordingMime() {
  if (typeof MediaRecorder === 'undefined') return { mimeType: '', extension: 'mp4' as const }
  const candidates = [
    'video/mp4;codecs=avc1.4D4028',
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4;codecs=avc1',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm'
  ]
  const mimeType = candidates.find((item) => MediaRecorder.isTypeSupported(item)) ?? ''
  return {
    mimeType,
    extension: mimeType.startsWith('video/webm') ? 'webm' as const : 'mp4' as const
  }
}

type ActiveRecRef = {
  id: string
  slotId?: string
  label: string
  startedAt: number
  recorder: MediaRecorder
  stream: MediaStream
  stopPump?: () => void
  writeQueue: Promise<void>
  stopped: Promise<void>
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
      current.stopPump?.()
      if (current.recorder.state !== 'inactive') {
        current.recorder.stop()
      }
      await current.stopped
      current.stream.getTracks().forEach((track) => track.stop())
      await current.writeQueue
      const info = await window.nagi.finishRecording(current.id)
      setSaved(info)
      return info
    } catch (problem) {
      await window.nagi.cancelRecording(current.id).catch(() => undefined)
      if (silentError) throw problem
      onError(problem)
      return null
    } finally {
      setBusy(false)
    }
  }

  async function start(target: RecordingTarget, silentError = false) {
    setBusy(true)
    setSaved(null)
    let sessionId = ''
    let stream: MediaStream | null = null
    let stopPump: (() => void) | undefined
    try {
      const { mimeType, extension } = pickRecordingMime()
      const session = await window.nagi.startRecording({ ...target, extension })
      sessionId = session.id
      if (session.capture_mode === 'canvas' && target.kind === 'page') {
        const canvas = document.createElement('canvas')
        canvas.width = session.width
        canvas.height = session.height
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('无法初始化页面录制画布。')
        let pumpStopped = false
        let pumpTimer: ReturnType<typeof setTimeout> | undefined
        stopPump = () => {
          pumpStopped = true
          if (pumpTimer) clearTimeout(pumpTimer)
        }
        const drawOnce = async () => {
          const bytes = await window.nagi.recordingFrame(target.slotId, target.pageId).catch(() => null)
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
        await drawOnce()
        stream = canvas.captureStream(15)
        const loop = async () => {
          if (pumpStopped) return
          try { await drawOnce() } catch { /* ignore transient navigation frame */ }
          if (!pumpStopped) pumpTimer = setTimeout(() => { void loop() }, 85)
        }
        pumpTimer = setTimeout(() => { void loop() }, 85)
      } else {
        const constraints: MediaStreamConstraints = {
          audio: false,
          video: {
            mandatory: {
              chromeMediaSource: 'tab',
              chromeMediaSourceId: session.source_id,
              maxFrameRate: 30,
              maxWidth: session.width,
              maxHeight: session.height
            }
          } as unknown as MediaTrackConstraints
        }
        stream = await navigator.mediaDevices.getUserMedia(constraints)
      }
      const recorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: session.capture_mode === 'canvas' ? 10_000_000 : 8_000_000
      })
      let resolveStop!: () => void
      const stopped = new Promise<void>((resolve) => { resolveStop = resolve })
      const entry: ActiveRecRef = {
        id: session.id,
        slotId: target.kind === 'page' ? target.slotId : undefined,
        label: target.label ?? '画面',
        startedAt: Date.now(),
        recorder,
        stream,
        stopPump,
        writeQueue: Promise.resolve(),
        stopped
      }
      recorder.ondataavailable = (event) => {
        if (!event.data || event.data.size <= 0) return
        const chunkBlob = event.data
        entry.writeQueue = entry.writeQueue.then(async () => {
          const bytes = new Uint8Array(await chunkBlob.arrayBuffer())
          await window.nagi.writeRecordingChunk(session.id, bytes)
        }).catch((problem) => onError(problem))
      }
      recorder.onstop = () => resolveStop()
      const track = stream.getVideoTracks()[0]
      if (track) {
        track.onended = () => {
          if (entriesRef.current.has(session.id)) void stop(session.id)
        }
      }
      entriesRef.current.set(session.id, entry)
      recorder.start(400)
      syncList()
      return {
        recording_id: session.id,
        capture_mode: session.capture_mode,
        filename: session.filename,
        path: session.path,
        width: session.width,
        height: session.height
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
      try { if (current.recorder.state !== 'inactive') current.recorder.stop() } catch { /* ignore */ }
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
    elapsed: activeList.length > 1 ? `${activeList.length} 路 · ${formatDuration(elapsedSec)}` : formatDuration(elapsedSec),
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
  const update = useSoftwareUpdate(windowsDesktop && context === null)
  const [updatesOpen, setUpdatesOpen] = useState(false)
  const [preferences, setPreferences] = useState<DesktopPreferences>({ temporary_start_url: '', theme: 'system' })
  const [isDark, setIsDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches)
  const [dialog, setDialog] = useState<'create' | 'settings' | null>(null)
  const [settingsOverviewWidth, setSettingsOverviewWidth] = useState<number>()
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth)
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('extensions')
  const [settingsSlotId, setSettingsSlotId] = useState('')
  const [launchingTemp, setLaunchingTemp] = useState(false)
  const [pending, setPending] = useState<Target | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [stopId, setStopId] = useState<string>()
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState('')
  const [viewPageId, setViewPageId] = useState('')
  const [actualSize, setActualSize] = useState(false)
  const [editing, setEditing] = useState<{ pageId: string; address: string }>()
  const surface = useRef<HTMLDivElement>(null)
  const newMenu = useRef<HTMLDetailsElement>(null)
  const recordMenu = useRef<HTMLDetailsElement>(null)
  const seatContext = context && !('popover' in context) ? context : null
  const active = desk.takeover
  const settingsOpen = context === null && dialog === 'settings' && !active
  const settingsBeside = settingsOverviewWidth !== undefined && viewportWidth >= 760
  const leftColumn = Math.min(settingsOverviewWidth ?? overviewDefaultWidth, Math.max(260, viewportWidth - 540))
  const drawerWidth = settingsBeside ? Math.min(overviewSettingsWidth, viewportWidth - leftColumn) : overviewSettingsWidth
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
    let unsubscribePreferences = () => {}
    void window.nagi.context().then((value) => {
      setContext(value)
      if (value && 'popover' in value) return
      unsubscribeDesk = window.nagi.subscribe(setDesk)
      void window.nagi.state().then(setDesk).catch(fail)
      if (value === null) {
        unsubscribePreferences = window.nagi.subscribePreferences(setPreferences)
        void window.nagi.preferences().then(setPreferences).catch(() => undefined)
        unsubscribeSettings = window.nagi.subscribeOpenSettings((nextSection) => {
          setError('')
          setSettingsSection(nextSection)
          setDialog('settings')
        })
      }
    }).catch(fail)
    return () => {
      unsubscribeDesk()
      unsubscribeSettings()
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
  }, [active?.page_id, seatContext])
  const windowTitle = slot ? `NAGI · ${slotTitle(slot)}` : 'NAGI'
  useEffect(() => { document.title = windowTitle }, [windowTitle])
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
    if (!settingsOpen) {
      void window.nagi.settingsLayout(false).catch(() => null).then(() => {
        if (current) setSettingsOverviewWidth(undefined)
      })
      return () => { current = false }
    }
    const onResize = () => setViewportWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    const open = (overviewWidth: number) => {
      if (!current) return
      onResize()
      setSettingsOverviewWidth(overviewWidth)
    }
    void window.nagi.settingsLayout(true)
      .then((layout) => open(layout?.overviewWidth ?? overviewDefaultWidth))
      .catch(() => open(overviewDefaultWidth))
    return () => {
      current = false
      window.removeEventListener('resize', onResize)
    }
  }, [context, settingsOpen])
  useEffect(() => {
    if (context !== null) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && settingsOpen && settingsBeside && !pending && !stopId && !event.defaultPrevented) {
        event.preventDefault()
        setDialog(null)
      }
      if ((event.metaKey || event.ctrlKey) && event.key === ',') {
        event.preventDefault()
        setError('')
        setSettingsSlotId('')
        setSettingsSection('extensions')
        setDialog('settings')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [context, settingsOpen, settingsBeside, pending, stopId])

  function confirm() {
    if (!pending || !canConfirm || confirming) return
    setConfirming(true)
    run(async () => {
      try {
        if (seatContext) {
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
        if (ready) await window.nagi.openSeat(started.slot_id, first.page_id, true)
      }
    } catch (problem) {
      fail(problem)
    } finally {
      setLaunchingTemp(false)
    }
  }

  if (context === undefined) return <main className="missing-window">
    <p role={error ? 'alert' : 'status'}>{error || '正在打开静航'}</p>
    {error && <button onClick={() => window.location.reload()}>重新加载窗口</button>}
  </main>
  if (context && 'popover' in context) {
    if (context.popover === 'extensions') return <ExtensionsPopover slotId={context.slotId} pageId={context.pageId} />
    if (context.popover === 'viewport') return <ViewportPopover slotId={context.slotId} />
    return <DownloadsPopover />
  }
  return <>
    <div ref={surface} className={active ? 'browser-body page-surface visible' : 'browser-body page-surface'} />
    {slot && page && (seatContext || active) ? <>
      <ControlLighting key={slot.slot_id} busy={Boolean(slot.automation_active)} />
      <BrowserToolbar key={page.page_id} slot={slot} page={page} active={active}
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
        onClose={() => run(window.nagi.closeSeat)} />
      {!active && <ReadOnlyFrame key={previewKey(page)} slotId={slot.slot_id} page={page} actualSize={actualSize} recording={recorder.recording} />}
    </> : seatContext ? <div className="missing-window">
      <div className="empty-orb empty-orb-sm"><div className="empty-icon"><Icon name="windows" /></div></div>
      <p>席位已结束</p>
      <button onClick={() => run(window.nagi.closeSeat)}>关闭窗口</button>
    </div> : <div className="overview" style={settingsBeside ? { width: `calc(100% - ${drawerWidth}px)` } : undefined}>
      <header className="bar drag-region">
        <div className="brand">
          <BrandMark />
          <span className="brand-name">NAGI</span>
        </div>
        <div className="bar-center" aria-hidden="true">
          {desk.slots.some((item) => item.automation_active) && <span className="bar-presence" data-busy="true">
            自动操作
          </span>}
        </div>
        <div className="actions bar-tools">
          {update?.phase === 'available' && <button className="icon-button update-indicator" aria-label="查看可用更新"
            title={'Nagi ' + update.latest + ' 可更新'} onClick={() => setUpdatesOpen(true)}>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>}
          {recorder.recording ? <button type="button" className="record-pill record-pill-bar" disabled={recorder.busy}
            aria-label="停止录制" title="点击停止录制并保存 MP4" onClick={() => void recorder.stop()}>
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
            <summary className="bar-settings bar-new-trigger bar-record" aria-label="录制菜单" title="录制画面 (MP4)">
              <Icon name="record" />
            </summary>
            <div className="bar-new-popover" role="menu">
              <button type="button" className="bar-new-item" role="menuitem" disabled={recorder.busy} onClick={() => {
                if (recordMenu.current) recordMenu.current.open = false
                void recorder.start({ kind: 'window', label: '总览' })
              }}>
                <span className="bar-new-icon record-menu-icon"><Icon name="record" /></span>
                <span className="bar-new-copy">
                  <strong>开始录制总览窗口</strong>
                  <span>录制多席位排布、光轨与缩放</span>
                </span>
              </button>
              {desk.slots.toSorted((a, b) => a.cell - b.cell).map((item) => {
                const itemRoot = rootPage(item)
                if (!itemRoot?.ready) return null
                return <button key={item.slot_id} type="button" className="bar-new-item" role="menuitem" disabled={recorder.busy}
                  onClick={() => {
                    if (recordMenu.current) recordMenu.current.open = false
                    void recorder.start({ kind: 'page', slotId: item.slot_id, pageId: itemRoot.page_id, label: slotTitle(item) })
                  }}>
                  <span className="bar-new-icon" data-owner="ai"><Icon name="fixedFrame" /></span>
                  <span className="bar-new-copy">
                    <strong>录制 {slotTitle(item)}</strong>
                    <span>后台纯净 {item.viewport.width}×{item.viewport.height} MP4</span>
                  </span>
                </button>
              })}
              <div className="menu-divider" role="separator" />
              <button type="button" className="bar-new-item" role="menuitem" onClick={() => {
                if (recordMenu.current) recordMenu.current.open = false
                run(() => window.nagi.recordingAction('folder'))
              }}>
                <span className="bar-new-icon" data-owner="personal"><Icon name="folder" /></span>
                <span className="bar-new-copy">
                  <strong>打开录制文件夹</strong>
                  <span>查看已保存的 MP4 视频</span>
                </span>
              </button>
            </div>
          </details>}
          <details ref={newMenu} className="bar-new-menu" onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
          }} onKeyDown={(event) => {
            if (event.key === 'Escape' && event.currentTarget.open) {
              event.currentTarget.open = false
              event.currentTarget.querySelector('summary')?.focus()
            }
          }}>
            <summary className="bar-settings bar-new-trigger" aria-label="新建" title="打开浏览器或新建 AI 席位">
              <Icon name="plus" />
            </summary>
            <div className="bar-new-popover" role="menu">
              <button type="button" className="bar-new-item" role="menuitem" disabled={launchingTemp} onClick={() => {
                if (newMenu.current) newMenu.current.open = false
                void launchTemporary()
              }}>
                <span className="bar-new-icon" data-owner="personal"><Icon name="user" /></span>
                <span className="bar-new-copy">
                  <strong>{launchingTemp ? '正在打开…' : '打开浏览器'}</strong>
                  <span>个人上网，支持 Chrome 扩展</span>
                </span>
              </button>
              <button type="button" className="bar-new-item" role="menuitem" onClick={() => {
                if (newMenu.current) newMenu.current.open = false
                setError('')
                setDialog('create')
              }}>
                <span className="bar-new-icon" data-owner="ai"><Icon name="spark" /></span>
                <span className="bar-new-copy">
                  <strong>新建 AI 席位…</strong>
                  <span>独立隔离环境，供 Codex 操作</span>
                </span>
              </button>
            </div>
          </details>
          <button className="icon-button bar-settings" aria-label={isDark ? '切换至日间模式' : '切换至夜间模式'}
            title={isDark ? '切换至日间模式' : '切换至夜间模式'}
            onClick={() => run(async () => {
              const saved = await window.nagi.savePreferences({ theme: isDark ? 'light' : 'dark' })
              setPreferences(saved)
            })}>
            <Icon name={isDark ? 'sun' : 'moon'} />
          </button>
          <button className="icon-button bar-settings" aria-label="设置" aria-expanded={settingsOpen} title="设置 (⌘,)" onClick={() => {
            setError('')
            setSettingsSlotId('')
            setSettingsSection('extensions')
            setDialog('settings')
          }}>
            <Icon name="settings" />
          </button>
          {windowsDesktop && <WindowControls overview />}
        </div>
      </header>
      {desk.wos_config_access && <p className="drawer-issue wos-config-access" role="status">
        {desk.wos_config_access === 'waiting'
          ? '正在等待读取 WOS 项目配置。如 macOS 弹出文件访问提示，请先处理，再重试 WOS 操作。'
          : 'macOS 拒绝了读取 WOS 项目配置。请在系统设置中检查静航的文件访问权限，再重试 WOS 操作。'}
      </p>}
      <Gallery slots={desk.slots}
        launchingTemp={launchingTemp}
        recordingSlotId={recorder.recordingSlotId}
        recordingActive={recorder.recording}
        onLaunchTemp={() => void launchTemporary()}
        onOpenProfile={() => { setError(''); setDialog('create') }}
        onOpen={(slot, page) => run(() => window.nagi.openSeat(slot.slot_id, page.page_id, false))}
        onTakeover={(slot, page, anchor) => setPending({ slotId: slot.slot_id, pageId: page.page_id, anchor })}
        onToggleRecordSlot={(targetSlot, targetPage) => {
          const existing = recorder.activeSlotRecording(targetSlot.slot_id)
          if (existing) {
            void recorder.stop(existing.id)
            return
          }
          void recorder.start({ kind: 'page', slotId: targetSlot.slot_id, pageId: targetPage.page_id, label: slotTitle(targetSlot) })
        }}
        onInspectExtensions={(slot) => {
          setError('')
          setSettingsSlotId(slot.slot_id)
          setSettingsSection('extensions')
          setDialog('settings')
        }}
        onStop={(slot) => { setError(''); setStopId(slot.slot_id) }} />
    </div>}
    {pending && !active && <TakeoverConfirm
      anchor={pending.anchor}
      title={pendingSlot ? slotTitle(pendingSlot) : undefined}
      error={error}
      confirming={confirming}
      canConfirm={canConfirm}
      onCancel={() => { if (!confirming) setPending(null) }}
      onConfirm={confirm} />}
    {dialog === 'create' && <CreateSlot
      profiles={desk.profiles.filter((item) => !desk.slots.some((slot) => slot.profile_id === item.profile_id))}
      close={() => setDialog(null)} />}
    {updatesOpen && update?.phase === 'available' && <SoftwareUpdate state={update} close={() => setUpdatesOpen(false)} />}
    {settingsOpen && settingsOverviewWidth !== undefined && <SettingsDrawer slots={desk.slots} profiles={desk.profiles} beside={settingsBeside} drawerWidth={drawerWidth}
      openUpdates={() => { setDialog(null); setUpdatesOpen(true) }}
      preferences={preferences} initialSection={settingsSection} initialSlotId={settingsSlotId}
      onSavePreferences={async (next) => {
        const saved = await window.nagi.savePreferences(next)
        setPreferences(saved)
      }}
      close={() => setDialog(null)} />}
    {stopId && <Modal title="停止席位" close={() => { if (!stopping) setStopId(undefined) }}>
      <p>{stopSlot ? `停止「${slotTitle(stopSlot)}」会关闭它的所有网页。网页中未保存的内容可能丢失。` : '席位已结束。'}</p>
      {error && <p className="drawer-issue" role="alert">{error}</p>}
      <div className="actions">
        <button className="btn-ghost" autoFocus disabled={stopping} onClick={() => setStopId(undefined)}>取消</button>
        <button className="danger-button" disabled={stopping || stopSlot?.controller !== 'codex' || stopSlot.automation_active}
          onClick={() => {
            setStopping(true)
            run(async () => {
              try { await window.nagi.stop(stopId); setStopId(undefined) }
              finally { setStopping(false) }
            })
          }}>{stopping ? '正在停止' : '停止席位'}</button>
      </div>
    </Modal>}
    {recorder.saved && !recorder.recording && !pending && !stopId && <div role="status" className={active ? 'recording-toast browser-recording-toast' : 'recording-toast'}>
      <div className="recording-toast-info">
        <strong>录制已保存</strong>
        <span title={recorder.saved.path}>{recorder.saved.filename} · {formatBytes(recorder.saved.bytes)}</span>
      </div>
      <div className="recording-toast-actions">
        <button type="button" className="mini-btn" onClick={() => run(() => window.nagi.recordingAction('open', recorder.saved!.path))}>播放</button>
        <button type="button" className="mini-btn" onClick={() => run(() => window.nagi.recordingAction('reveal', recorder.saved!.path))}>访达</button>
        <button type="button" className="icon-button" aria-label="关闭录制提示" onClick={recorder.dismissSaved}><Icon name="close" /></button>
      </div>
    </div>}
    {error && !pending && !stopId && <div role="alert" className={active ? 'error browser-error' : 'error'}><span>{error}</span>
      <button className="icon-button" aria-label="关闭错误提示" onClick={() => setError('')}><Icon name="close" /></button></div>}
  </>
}

document.documentElement.style.setProperty('--browser-edge', browserFrameInset + 'px')
document.documentElement.style.setProperty('--browser-top', browserToolbarHeight + 'px')
createRoot(document.getElementById('root')!).render(<App />)
