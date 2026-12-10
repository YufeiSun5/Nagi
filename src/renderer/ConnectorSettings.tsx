import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { ConnectorAdmin, ConnectorConnection, ConnectorPlugin, ConnectorState } from '../shared/connectors'
import { useI18n } from './i18n'

const words = {
  zh: {
    installed: '已安装连接器',
    browse: '查看官方连接器（联网）',
    hideCatalog: '收起官方连接器',
    importPackage: '导入插件包',
    install: '安装',
    installedTag: '已安装',
    inUseTag: '使用中',
    uninstall: '卸载',
    catalogTitle: '官方连接器',
    connections: '数据库连接',
    add: '新建连接',
    editTitle: '编辑连接',
    name: '名称',
    namePlaceholder: '例如：生产库、本地 Access',
    version: '连接器版本',
    dsn: '连接字符串',
    dsnPlaceholder: '输入数据库连接字符串（DSN）',
    dsnExample: '示例',
    showDsn: '显示连接字符串',
    hideDsn: '隐藏连接字符串',
    save: '保存',
    cancel: '取消',
    edit: '编辑',
    remove: '删除连接',
    test: '测试连接',
    connected: '连接测试成功',
    identities: '身份码',
    noIdentities: '尚未签发身份码',
    identityName: '身份名称',
    identityPlaceholder: '输入调用方名称，如 报表服务…',
    issue: '生成身份码',
    copyIdentity: '复制身份码',
    issuedCopiedHint: (name: string) => `已生成「${name}」并自动复制到剪贴板，可随时点击右侧按钮再次复制。`,
    issuedManualHint: (name: string) => `已生成「${name}」，点击右侧「复制身份码」即可复制。`,
    legacyIdentityHint: '该身份码为旧版生成，未保存可复用的明文，请重新生成一个新身份码。',
    revoke: '撤销',
    close: '关闭',
    http: 'HTTP 接入',
    enable: '启用 HTTP 接入',
    enableDesc: '允许外部脚本或局域网设备通过身份码调用连接器',
    address: '监听地址',
    addressDesc: '仅本机回环或对同网段局域网开放',
    adapterLabel: '广播网卡',
    adapterDesc: '选择请求地址展示的局域网 IPv4 地址',
    local: '仅本机',
    lan: '局域网',
    port: '监听端口',
    portDesc: '默认监听端口，修改后点击保存立即生效',
    online: '在线',
    offline: '离线',
    drivers: '系统 ODBC 驱动',
    driversTitle: '已检测到的 ODBC 驱动',
    noPlugins: '尚未安装连接器',
    noPluginsHint: '点击上方「查看官方连接器（联网）」或「导入插件包」安装数据库驱动。',
    noConnections: '尚无数据库连接',
    noConnectionsHint: '先安装连接器后，点击右上角「新建连接」配置数据源。',
    confirmAction: '确认',
    confirmRevokeTitle: (name: string) => `撤销身份码「${name}」？`,
    confirmRevokeDetail: '撤销后，使用该身份码的外部脚本和服务将立即失去访问权限，且无法恢复。',
    confirmRevokeBtn: '确认撤销',
    confirmRemoveTitle: (name: string) => `删除连接「${name}」？`,
    confirmRemoveDetail: '该连接及其关联的所有身份码将被永久删除，无法恢复。',
    confirmRemoveBtn: '确认删除',
    confirmUninstallTitle: (name: string, ver: string) => `卸载连接器「${name} v${ver}」？`,
    confirmUninstallDetail: '卸载后将移除本地连接器程序，后续可随时重新安装。',
    confirmUninstallBtn: '确认卸载',
    keepDsn: '留空则保留已保存的连接字符串',
    noVersions: '没有适配当前平台的版本',
    copy: '复制',
    copied: '已复制',
    endpoint: '请求地址',
    noLan: '未检测到可用的局域网 IPv4 地址',
    cloud: '云端 MCP',
    cloudHint: '使用已登录的云端 MCP 会话直接调用本机连接器。',
    unpaired: '尚未配对云端中转，请前往「MCP 用户管理」完成配对。',
    idCount: (n: number) => `${n} 个身份码`
  },
  en: {
    installed: 'Installed Connectors',
    browse: 'Browse Official Connectors (Online)',
    hideCatalog: 'Hide Official Connectors',
    importPackage: 'Import Package',
    install: 'Install',
    installedTag: 'Installed',
    inUseTag: 'In Use',
    uninstall: 'Uninstall',
    catalogTitle: 'Official Connectors',
    connections: 'Database Connections',
    add: 'New Connection',
    editTitle: 'Edit Connection',
    name: 'Name',
    namePlaceholder: 'e.g. Prod DB, Local Access',
    version: 'Connector Version',
    dsn: 'Connection String',
    dsnPlaceholder: 'Enter database connection string (DSN)',
    dsnExample: 'Example',
    showDsn: 'Show connection string',
    hideDsn: 'Hide connection string',
    save: 'Save',
    cancel: 'Cancel',
    edit: 'Edit',
    remove: 'Delete',
    test: 'Test',
    connected: 'Connected successfully',
    identities: 'Identity Codes',
    noIdentities: 'No identity codes issued yet',
    identityName: 'Identity Name',
    identityPlaceholder: 'Caller name, e.g. Report Job…',
    issue: 'Create Code',
    copyIdentity: 'Copy Code',
    issuedCopiedHint: (name: string) => `Created "${name}" and copied to clipboard. You can copy it again anytime.`,
    issuedManualHint: (name: string) => `Created "${name}". Click "Copy Code" beside it to copy.`,
    legacyIdentityHint: 'This identity code was created in an earlier version and cannot be retrieved. Please create a new one.',
    revoke: 'Revoke',
    close: 'Dismiss',
    http: 'HTTP Access',
    enable: 'Enable HTTP Access',
    enableDesc: 'Allow external scripts or LAN clients to invoke connectors via identity codes',
    address: 'Listen Address',
    addressDesc: 'Restrict to local loopback or expose on your LAN subnet',
    adapterLabel: 'LAN Interface',
    adapterDesc: 'Choose which LAN IPv4 address is shown in request URLs',
    local: 'This Device',
    lan: 'LAN',
    port: 'Listen Port',
    portDesc: 'TCP port for HTTP requests; click Save to apply',
    online: 'Online',
    offline: 'Offline',
    drivers: 'System ODBC Drivers',
    driversTitle: 'Detected System ODBC Drivers',
    noPlugins: 'No installed connectors',
    noPluginsHint: 'Use "Browse Official Connectors (Online)" or "Import Package" above to install a connector.',
    noConnections: 'No database connections',
    noConnectionsHint: 'Install a connector first, then click "New Connection" to configure a data source.',
    confirmAction: 'Confirm',
    confirmRevokeTitle: (name: string) => `Revoke identity code "${name}"?`,
    confirmRevokeDetail: 'External scripts and services using this code will immediately lose access. This cannot be undone.',
    confirmRevokeBtn: 'Revoke Code',
    confirmRemoveTitle: (name: string) => `Delete connection "${name}"?`,
    confirmRemoveDetail: 'This connection and all of its identity codes will be permanently removed.',
    confirmRemoveBtn: 'Delete Connection',
    confirmUninstallTitle: (name: string, ver: string) => `Uninstall "${name} v${ver}"?`,
    confirmUninstallDetail: 'The local connector binary will be removed. You can reinstall it anytime.',
    confirmUninstallBtn: 'Uninstall',
    keepDsn: 'Leave blank to keep saved connection string',
    noVersions: 'No releases available for this platform',
    copy: 'Copy',
    copied: 'Copied',
    endpoint: 'Request URL',
    noLan: 'No LAN IPv4 address detected',
    cloud: 'Cloud MCP',
    cloudHint: 'Use your authenticated cloud MCP session to invoke local connectors.',
    unpaired: 'Not paired yet — configure a relay under MCP Users.',
    idCount: (n: number) => `${n} ${n === 1 ? 'code' : 'codes'}`
  },
  ja: {
    installed: 'インストール済みコネクター',
    browse: '公式コネクターを確認（オンライン）',
    hideCatalog: '公式一覧を閉じる',
    importPackage: 'パッケージ読込',
    install: 'インストール',
    installedTag: '導入済み',
    inUseTag: '使用中',
    uninstall: 'アンインストール',
    catalogTitle: '公式コネクター',
    connections: 'データ接続',
    add: '接続を追加',
    editTitle: '接続を編集',
    name: '名前',
    namePlaceholder: '例: 本番 DB、ローカル Access',
    version: 'コネクター版',
    dsn: '接続文字列',
    dsnPlaceholder: 'データベース接続文字列 (DSN) を入力',
    dsnExample: '例',
    showDsn: '接続文字列を表示',
    hideDsn: '接続文字列を隠す',
    save: '保存',
    cancel: 'キャンセル',
    edit: '編集',
    remove: '削除',
    test: 'テスト',
    connected: '接続テストに成功しました',
    identities: '認証コード',
    noIdentities: '認証コードはまだありません',
    identityName: '認証名',
    identityPlaceholder: '呼び出し元名（例: レポート処理…）',
    issue: 'コードを作成',
    copyIdentity: 'コードをコピー',
    issuedCopiedHint: (name: string) => `「${name}」を作成し、クリップボードへ自動コピーしました。いつでも右のボタンから再コピーできます。`,
    issuedManualHint: (name: string) => `「${name}」を作成しました。右の「コードをコピー」からコピーできます。`,
    legacyIdentityHint: '旧バージョンで作成された認証コードは再取得できません。新しいコードを作成してください。',
    revoke: '失効',
    close: '閉じる',
    http: 'HTTP 接続',
    enable: 'HTTP 接続を有効化',
    enableDesc: '認証コードを使って外部スクリプトや LAN 端末から呼び出します',
    address: '待受アドレス',
    addressDesc: 'この端末のみ、または同一 LAN サブネットへ公開',
    adapterLabel: 'LAN インターフェース',
    adapterDesc: 'リクエスト URL に表示する LAN IPv4 アドレスを選択',
    local: 'この端末',
    lan: 'LAN',
    port: 'ポート番号',
    portDesc: '変更後は「保存」をクリックして反映',
    online: 'オンライン',
    offline: 'オフライン',
    drivers: 'ODBC ドライバー一覧',
    driversTitle: '検出されたシステム ODBC ドライバー',
    noPlugins: 'コネクターは未インストールです',
    noPluginsHint: '上の「公式コネクターを確認（オンライン）」または「パッケージ読込」から導入してください。',
    noConnections: 'データ接続はまだありません',
    noConnectionsHint: 'コネクター導入後、右上の「接続を追加」から設定できます。',
    confirmAction: '確定',
    confirmRevokeTitle: (name: string) => `認証コード「${name}」を失効させますか？`,
    confirmRevokeDetail: '失効後、この認証コードを使う外部スクリプトやサービスは直ちにアクセスできなくなります。元に戻せません。',
    confirmRevokeBtn: '失効させる',
    confirmRemoveTitle: (name: string) => `接続「${name}」を削除しますか？`,
    confirmRemoveDetail: 'この接続と紐づくすべての認証コードが完全に削除されます。',
    confirmRemoveBtn: '接続を削除',
    confirmUninstallTitle: (name: string, ver: string) => `「${name} v${ver}」をアンインストールしますか？`,
    confirmUninstallDetail: 'ローカルのコネクター本体を削除します。必要に応じて後から再導入できます。',
    confirmUninstallBtn: 'アンインストール',
    keepDsn: '空欄のままにすると保存済みの接続文字列を維持',
    noVersions: 'このプラットフォーム向けの版はありません',
    copy: 'コピー',
    copied: 'コピー済み',
    endpoint: 'リクエスト URL',
    noLan: '利用可能な LAN IPv4 アドレスが見つかりません',
    cloud: 'クラウド MCP',
    cloudHint: 'ログイン済みのクラウド MCP からローカルコネクターを呼び出せます。',
    unpaired: '未ペアリングです。「MCP ユーザー管理」でリレーを設定してください。',
    idCount: (n: number) => `${n} 件`
  }
} as const

function PlugIcon() {
  return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 22v-5M9 8V2M15 8V2M18 8v5a6 6 0 0 1-12 0V8Z" />
  </svg>
}

function DbIcon() {
  return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <ellipse cx="12" cy="5.5" rx="7.5" ry="3" />
    <path d="M4.5 5.5v13c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3v-13M4.5 12c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3" />
  </svg>
}

function KeyIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="8" cy="15" r="4" />
    <path d="m10.85 12.15 8.15-8.15M16 7l2.5 2.5M19 4l2 2" />
  </svg>
}

function CopyIcon({ copied }: { copied: boolean }) {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {copied
      ? <path d="m5 12 4.5 4.5L19 7" />
      : <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3" /></>}
  </svg>
}

function WarningIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 9v4m0 4h.01" />
    <path d="M10.3 3.9 2.8 17a2 2 0 0 0 1.7 3h15a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
  </svg>
}

function ConnConfirmDialog({ message, detail, cancelLabel, confirmLabel, busy, onCancel, onConfirm }: {
  message: string
  detail: string
  cancelLabel: string
  confirmLabel: string
  busy?: boolean
  onCancel(): void
  onConfirm(): void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (!dialog.open) dialog.showModal()
    cancelRef.current?.focus()
  }, [])
  return <dialog ref={ref} className="confirm-dialog" aria-label={message} onCancel={(event) => {
    event.preventDefault()
    if (!busy) onCancel()
  }}>
    <div className="prompt-body">
      <span className="prompt-badge" data-tone="danger" aria-hidden="true">
        <WarningIcon />
      </span>
      <div className="prompt-copy">
        <h2 className="prompt-heading">{message}</h2>
        <p className="prompt-detail">{detail}</p>
      </div>
    </div>
    <footer className="prompt-actions">
      <button ref={cancelRef} type="button" className="btn-ghost" disabled={busy} onClick={onCancel}>{cancelLabel}</button>
      <button type="button" className="danger-button" disabled={busy} onClick={onConfirm}>{confirmLabel}</button>
    </footer>
  </dialog>
}

function CopyPill({ value, copyLabel, copiedLabel, onError }: {
  value: string
  copyLabel: string
  copiedLabel: string
  onError(msg: string): void
}) {
  const [copied, setCopied] = useState(false)
  const doCopy = () => {
    void navigator.clipboard.writeText(value).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    }, (err) => onError((err as Error).message))
  }
  return <div className="conn-copy-pill" data-copied={copied || undefined}>
    <code className="conn-copy-code" title={value}>{value}</code>
    <button type="button" className={copied ? 'conn-copy-btn copied' : 'conn-copy-btn'} onClick={doCopy}>
      <CopyIcon copied={copied} />
      <span>{copied ? copiedLabel : copyLabel}</span>
    </button>
  </div>
}

export function ConnectorSettings() {
  const { lang } = useI18n()
  const w = words[lang]
  const [state, setState] = useState<ConnectorState>()
  const [catalog, setCatalog] = useState<ConnectorPlugin[]>()
  const [edit, setEdit] = useState<Partial<ConnectorConnection>>()
  const [selected, setSelected] = useState('')
  const [showDsn, setShowDsn] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [issuedTokens, setIssuedTokens] = useState<Record<string, string>>({})
  const [copiedId, setCopiedId] = useState('')
  const [identityNotice, setIdentityNotice] = useState<{ connId: string; text: string } | null>(null)
  const [drivers, setDrivers] = useState<string[]>()
  const [adapter, setAdapter] = useState('')
  const [relay, setRelay] = useState<{ mcpUrl: string; online: boolean }>()
  const [pendingConfirm, setPendingConfirm] = useState<{
    message: string
    detail: string
    confirmLabel: string
    run: () => void
  } | null>(null)

  // Controlled HTTP gateway draft state so Segmented Control + Toggle stay responsive
  const [gwEnabled, setGwEnabled] = useState(false)
  const [gwHost, setGwHost] = useState('127.0.0.1')
  const [gwPort, setGwPort] = useState('47138')

  useEffect(() => {
    let live = true
    const refresh = () => {
      void window.nagi.connectorState().then(v => {
        if (!live) return
        setState(v)
      }, e => {
        if (live) setNotice({ tone: 'error', text: String(e).replace(/^.*?Error:\s*/, '') })
      })
      void window.nagi.productionStatus().then(v => { if (live) setRelay(v) }, () => {})
    }
    refresh()
    window.addEventListener('focus', refresh)
    const timer = setInterval(() => { if (!document.hidden) refresh() }, 15000)
    return () => { live = false; window.removeEventListener('focus', refresh); clearInterval(timer) }
  }, [])

  useEffect(() => {
    if (!state) return
    setGwEnabled(state.gateway.enabled)
    setGwHost(state.gateway.host)
    setGwPort(String(state.gateway.port))
  }, [state?.gateway.enabled, state?.gateway.host, state?.gateway.port])

  const addresses = state?.gateway.addresses ?? []
  const lan = addresses.find(i => i.address === adapter)?.address ?? addresses[0]?.address
  const address = state?.gateway.host === '127.0.0.1' ? '127.0.0.1' : lan
  const key = (p: ConnectorPlugin) => `${p.id}@${p.version}`

  async function act(a: ConnectorAdmin, done?: (v: unknown) => void) {
    setBusy(true)
    setNotice(null)
    setPendingConfirm(null)
    try {
      const result = await window.nagi.connectorAdmin(a)
      setState(await window.nagi.connectorState())
      done?.(result)
    } catch (error) {
      setNotice({ tone: 'error', text: ((error as Error).message || String(error)).replace(/^.*?Error:\s*/, '') })
    } finally {
      setBusy(false)
    }
  }

  function begin(c: Partial<ConnectorConnection>) {
    setShowDsn(false)
    setEdit(c)
    setSelected(c.plugin ? `${c.plugin}@${c.version}` : state?.plugins[0] ? key(state.plugins[0]) : '')
  }

  function formDataOf(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    return new FormData(event.currentTarget)
  }

  const plugin = state?.plugins.find(p => key(p) === selected)
  const platformLabel = state
    ? `${({ win32: 'Windows', linux: 'Linux', darwin: 'macOS' } as Record<string, string>)[state.platform] ?? state.platform} ${state.arch}`
    : ''

  const copyIdentityToken = async (connId: string, identityId: string) => {
    try {
      let tokenValue = issuedTokens[identityId]
      if (!tokenValue) {
        const res = await window.nagi.connectorAdmin({ op: 'reveal', id: connId, identity: identityId }) as { token?: string }
        if (!res?.token) throw Error('LEGACY_IDENTITY_SECRET_UNAVAILABLE')
        tokenValue = res.token
        setIssuedTokens(prev => ({ ...prev, [identityId]: tokenValue }))
      }
      await navigator.clipboard.writeText(tokenValue)
      setCopiedId(identityId)
      setTimeout(() => setCopiedId(cur => cur === identityId ? '' : cur), 1800)
    } catch (err) {
      const msg = ((err as Error).message || String(err)).replace(/^.*?Error:\s*/, '')
      setNotice({ tone: 'error', text: msg.includes('LEGACY_IDENTITY_SECRET_UNAVAILABLE') ? w.legacyIdentityHint : msg })
    }
  }

  return <section className="settings-section connector-settings" aria-labelledby="connector-settings">
    {notice && <div className="conn-banner" data-tone={notice.tone} role="status">
      <span className="conn-banner-text">{notice.text}</span>
      <button type="button" className="conn-banner-close" aria-label={w.close} onClick={() => setNotice(null)}>×</button>
    </div>}

    {state && <fieldset disabled={busy} className="conn-fieldset"><div className="conn-stack">
      {/* 1. Installed Connectors */}
      <div className="pref-heading">
        <span>{w.installed}{state.plugins.length > 0 ? ` (${state.plugins.length})` : ''}</span>
        <span className="conn-plat-chip">{platformLabel}</span>
      </div>
      <div className="pref-group">
        <div className="conn-toolbar">
          <div className="conn-toolbar-actions">
            <button type="button" className="conn-outline-btn" onClick={() => {
              if (catalog) { setCatalog(undefined); return }
              void act({ op: 'catalog' }, v => setCatalog(v as ConnectorPlugin[]))
            }}>{catalog ? w.hideCatalog : w.browse}</button>
            <button type="button" className="conn-outline-btn" onClick={() => void act({ op: 'import' })}>
              {w.importPackage}
            </button>
            {state.plugins.some(p => p.id === 'odbc') && <button type="button" className="text-btn" onClick={() => {
              if (drivers) { setDrivers(undefined); return }
              void act({ op: 'drivers' }, v => setDrivers(v as string[]))
            }}>{w.drivers}</button>}
          </div>
        </div>

        {state.plugins.length === 0 ? <div className="conn-empty-box">
          <span className="conn-empty-icon"><PlugIcon /></span>
          <strong>{w.noPlugins}</strong>
          <span>{w.noPluginsHint}</span>
        </div> : <div className="conn-list">
          {state.plugins.map(p => {
            const pKey = key(p)
            const inUse = state.connections.some(c => c.plugin === p.id && c.version === p.version)
            return <div className="conn-item-row" key={pKey}>
              <div className="conn-item-lead">
                <span className="conn-item-icon" data-tone="plugin"><PlugIcon /></span>
                <div className="conn-item-meta">
                  <div className="conn-item-title-line">
                    <strong>{p.name}</strong>
                    <span className="conn-ver-chip">v{p.version}</span>
                    {inUse && <span className="conn-tag-chip" data-tone="ok">{w.inUseTag}</span>}
                  </div>
                  <span className="conn-item-sub">{p.id}</span>
                </div>
              </div>
              <div className="conn-item-actions">
                <button type="button" className="text-btn text-btn-danger" disabled={inUse} onClick={() => setPendingConfirm({
                  message: w.confirmUninstallTitle(p.name, p.version),
                  detail: w.confirmUninstallDetail,
                  confirmLabel: w.confirmUninstallBtn,
                  run: () => void act({ op: 'uninstall', plugin: p.id, version: p.version })
                })}>
                  {w.uninstall}
                </button>
              </div>
            </div>
          })}
        </div>}

        {catalog && <div className="conn-subpanel">
          <div className="conn-subpanel-head">
            <span>{w.catalogTitle}</span>
            <button type="button" className="text-btn" onClick={() => setCatalog(undefined)}>{w.close}</button>
          </div>
          {catalog.length === 0 ? <p className="conn-muted-line">{w.noVersions}</p> : <div className="conn-catalog-list">
            {catalog.map(p => {
              const pKey = key(p)
              const already = state.plugins.some(i => key(i) === pKey)
              return <div className="conn-catalog-row" key={pKey}>
                <div className="conn-item-title-line">
                  <strong>{p.name}</strong>
                  <span className="conn-ver-chip">v{p.version}</span>
                </div>
                {already ? <span className="conn-tag-chip" data-tone="ok">{w.installedTag}</span>
                  : <button type="button" className="conn-outline-btn conn-btn-sm" onClick={() => void act({ op: 'install', plugin: p.id, version: p.version })}>{w.install}</button>}
              </div>
            })}
          </div>}
        </div>}

        {drivers && <div className="conn-subpanel">
          <div className="conn-subpanel-head">
            <span>{w.driversTitle}</span>
            <button type="button" className="text-btn" onClick={() => setDrivers(undefined)}>{w.close}</button>
          </div>
          {drivers.length === 0 ? <p className="conn-muted-line">—</p> : <div className="conn-driver-tags">
            {drivers.map(d => <span className="conn-driver-chip" key={d}>{d}</span>)}
          </div>}
        </div>}
      </div>

      {/* 2. Database Connections */}
      <div className="pref-heading">
        <span>{w.connections}{state.connections.length > 0 ? ` (${state.connections.length})` : ''}</span>
        <button type="button" className="primary compact-primary conn-head-btn" disabled={!state.plugins.length} onClick={() => begin({})}>
          + {w.add}
        </button>
      </div>

      {edit && <form className="pref-group conn-editor-card" key={edit.id ?? 'new'} onSubmit={e => {
        const data = formDataOf(e)
        if (plugin) {
          void act({
            op: 'save',
            id: edit.id,
            name: String(data.get('name')),
            plugin: plugin.id,
            version: plugin.version,
            dsn: String(data.get('dsn')) || undefined
          }, () => setEdit(undefined))
        }
      }}>
        <div className="conn-editor-head">
          <strong>{edit.id ? w.editTitle : w.add}</strong>
          <button type="button" className="text-btn" onClick={() => setEdit(undefined)}>{w.cancel}</button>
        </div>
        <div className="conn-form-grid">
          <label className="conn-field">
            <span className="conn-field-label">{w.name}</span>
            <input name="name" defaultValue={edit.name} placeholder={w.namePlaceholder} required maxLength={100} />
          </label>
          <label className="conn-field">
            <span className="conn-field-label">{w.version}</span>
            <select value={selected} onChange={e => setSelected(e.target.value)}>
              {state.plugins.map(p => <option key={key(p)} value={key(p)}>{p.name} · v{p.version}</option>)}
            </select>
          </label>
        </div>
        <label className="conn-field">
          <div className="conn-field-label-row">
            <span className="conn-field-label">{w.dsn}</span>
            <button type="button" className="conn-micro-link" onClick={() => setShowDsn(v => !v)}>
              {showDsn ? w.hideDsn : w.showDsn}
            </button>
          </div>
          <input name="dsn" type={showDsn ? 'text' : 'password'} autoComplete="off" required={!edit.id}
            placeholder={edit.id ? w.keepDsn : w.dsnPlaceholder} />
        </label>
        {plugin?.example && <div className="conn-example-box">
          <span className="conn-example-tag">{w.dsnExample}</span>
          <code>{plugin.example}</code>
        </div>}
        <div className="conn-editor-foot">
          <button type="button" className="btn-ghost" onClick={() => setEdit(undefined)}>{w.cancel}</button>
          <button type="submit" className="primary compact-primary">{w.save}</button>
        </div>
      </form>}

      <div className="pref-group">
        {state.connections.length === 0 ? <div className="conn-empty-box">
          <span className="conn-empty-icon"><DbIcon /></span>
          <strong>{w.noConnections}</strong>
          <span>{w.noConnectionsHint}</span>
        </div> : <div className="conn-cards-list">
          {state.connections.map(c => {
            const endpointUrl = address ? `http://${address}:${state.gateway.port}/v1/connections/${c.id}/run` : ''
            return <details className="conn-card" key={c.id}>
              <summary className="conn-card-summary">
                <div className="conn-card-lead">
                  <svg className="summary-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                    <path d="m9 6 6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span className="conn-item-icon" data-tone="db"><DbIcon /></span>
                  <div className="conn-item-meta">
                    <div className="conn-item-title-line">
                      <strong>{c.name}</strong>
                      <span className="conn-ver-chip">{c.plugin} · v{c.version}</span>
                    </div>
                  </div>
                </div>
                <span className="conn-id-pill">{w.idCount(c.identities.length)}</span>
              </summary>

              <div className="conn-card-body">
                <div className="conn-card-actions">
                  <button type="button" className="conn-outline-btn conn-btn-sm" onClick={() => void act({ op: 'ping', id: c.id }, () => setNotice({ tone: 'ok', text: `${c.name} · ${w.connected}` }))}>
                    {w.test}
                  </button>
                  <button type="button" className="text-btn" onClick={() => begin(c)}>{w.edit}</button>
                  <button type="button" className="text-btn text-btn-danger" onClick={() => setPendingConfirm({
                    message: w.confirmRemoveTitle(c.name),
                    detail: w.confirmRemoveDetail,
                    confirmLabel: w.confirmRemoveBtn,
                    run: () => void act({ op: 'remove', id: c.id }, () => {
                      setIssuedTokens(prev => {
                        const next = { ...prev }
                        for (const item of c.identities) delete next[item.id]
                        return next
                      })
                      if (identityNotice?.connId === c.id) setIdentityNotice(null)
                      setEdit(undefined)
                    })
                  })}>
                    {w.remove}
                  </button>
                </div>

                <div className="conn-block">
                  <div className="conn-block-head">
                    <span>{w.endpoint}</span>
                    <span className="conn-tag-chip">{state.gateway.host === '127.0.0.1' ? w.local : w.lan}</span>
                  </div>
                  {endpointUrl
                    ? <CopyPill value={endpointUrl} copyLabel={w.copy} copiedLabel={w.copied} onError={text => setNotice({ tone: 'error', text })} />
                    : <p className="conn-muted-line">{w.noLan}</p>}
                </div>

                <div className="conn-block">
                  <div className="conn-block-head">
                    <span>{w.identities}</span>
                    <span className="conn-block-count">{c.identities.length}</span>
                  </div>
                  {c.identities.length === 0
                    ? <p className="conn-muted-line">{w.noIdentities}</p>
                    : <div className="conn-identities-list">
                      {c.identities.map(i => {
                        const isCopied = copiedId === i.id
                        return <div className="conn-identity-row" key={i.id}>
                          <span className="conn-identity-lead">
                            <KeyIcon />
                            <span>{i.name}</span>
                          </span>
                          <div className="conn-item-actions">
                            <button type="button"
                              className={isCopied ? 'conn-id-copy-btn copied' : 'conn-id-copy-btn'}
                              onClick={() => void copyIdentityToken(c.id, i.id)}>
                              <CopyIcon copied={isCopied} />
                              <span>{isCopied ? w.copied : w.copyIdentity}</span>
                            </button>
                            <button type="button" className="text-btn text-btn-danger" onClick={() => setPendingConfirm({
                              message: w.confirmRevokeTitle(i.name),
                              detail: w.confirmRevokeDetail,
                              confirmLabel: w.confirmRevokeBtn,
                              run: () => void act({ op: 'revoke', id: c.id, identity: i.id }, () => {
                                setIssuedTokens(prev => { const next = { ...prev }; delete next[i.id]; return next })
                              })
                            })}>{w.revoke}</button>
                          </div>
                        </div>
                      })}
                    </div>}
                  {identityNotice?.connId === c.id && <div className="conn-id-toast" role="status">
                    <span>{identityNotice.text}</span>
                    <button type="button" className="conn-banner-close" aria-label={w.close} onClick={() => setIdentityNotice(null)}>×</button>
                  </div>}
                  <form className="conn-issue-form" onSubmit={e => {
                    const el = e.currentTarget
                    const data = formDataOf(e)
                    const issuedName = String(data.get('name')).trim()
                    void act({ op: 'issue', id: c.id, name: issuedName }, v => {
                      const issued = v as { id?: string; token: string }
                      if (issued.id && issued.token) {
                        setIssuedTokens(prev => ({ ...prev, [issued.id!]: issued.token }))
                      }
                      void navigator.clipboard.writeText(issued.token).then(() => {
                        if (issued.id) {
                          setCopiedId(issued.id)
                          setTimeout(() => setCopiedId(cur => cur === issued.id ? '' : cur), 2000)
                        }
                        setIdentityNotice({ connId: c.id, text: w.issuedCopiedHint(issuedName) })
                      }, () => {
                        setIdentityNotice({ connId: c.id, text: w.issuedManualHint(issuedName) })
                      })
                      el.reset()
                    })
                  }}>
                    <input name="name" aria-label={w.identityName} placeholder={w.identityPlaceholder} required maxLength={100} />
                    <button type="submit" className="primary compact-primary">{w.issue}</button>
                  </form>
                </div>
              </div>
            </details>
          })}
        </div>}
      </div>

      {/* 3. HTTP Access */}
      <div className="pref-heading">
        <span>{w.http}</span>
        <span className="status-dot" data-state={state.gateway.online ? 'ready' : 'idle'}>
          {state.gateway.online ? w.online : w.offline}
        </span>
      </div>
      <form className="pref-group conn-gw-form" onSubmit={e => {
        e.preventDefault()
        void act({ op: 'gateway', enabled: gwEnabled, host: gwHost, port: Number(gwPort) })
      }}>
        <div className="pref-row">
          <div className="pref-info">
            <strong>{w.enable}</strong>
            <span>{w.enableDesc}</span>
          </div>
          <label className="inline-toggle conn-switch">
            <input type="checkbox" checked={gwEnabled} onChange={e => setGwEnabled(e.target.checked)} />
            <span className="inline-toggle-track" aria-hidden="true" />
          </label>
        </div>

        <div className="pref-row">
          <div className="pref-info">
            <strong>{w.address}</strong>
            <span>{w.addressDesc}</span>
          </div>
          <div className="segmented-control" role="radiogroup" aria-label={w.address}>
            <button type="button" role="radio" aria-checked={gwHost === '127.0.0.1'} onClick={() => setGwHost('127.0.0.1')}>{w.local}</button>
            <button type="button" role="radio" aria-checked={gwHost === '0.0.0.0'} onClick={() => setGwHost('0.0.0.0')}>{w.lan}</button>
          </div>
        </div>

        {gwHost === '0.0.0.0' && addresses.length > 1 && <div className="pref-row">
          <div className="pref-info">
            <strong>{w.adapterLabel}</strong>
            <span>{w.adapterDesc}</span>
          </div>
          <div className="pref-control">
            <select className="conn-adapter-select" aria-label={w.adapterLabel} value={lan ?? ''} onChange={e => setAdapter(e.target.value)}>
              {addresses.map(i => <option key={i.name + i.address} value={i.address}>{i.name} · {i.address}</option>)}
            </select>
          </div>
        </div>}

        <div className="pref-row">
          <div className="pref-info">
            <strong>{w.port}</strong>
            <span>{w.portDesc}</span>
          </div>
          <div className="conn-port-controls">
            <input className="conn-port-input" aria-label={w.port} type="number" value={gwPort} min={1} max={65535} required
              onChange={e => setGwPort(e.target.value)} />
            <button type="submit" className="primary compact-primary">{w.save}</button>
          </div>
        </div>

        {state.gateway.error && <div className="conn-gw-error" role="alert">{state.gateway.error}</div>}
      </form>

      {/* 4. Cloud MCP */}
      <div className="pref-heading">
        <span>{w.cloud}</span>
        {relay?.mcpUrl && <span className="status-dot" data-state={relay.online ? 'ready' : 'idle'}>
          {relay.online ? w.online : w.offline}
        </span>}
      </div>
      <div className="pref-group">
        {relay?.mcpUrl ? <div className="conn-cloud-card">
          <p className="conn-cloud-hint">{w.cloudHint}</p>
          <CopyPill value={relay.mcpUrl} copyLabel={w.copy} copiedLabel={w.copied} onError={text => setNotice({ tone: 'error', text })} />
        </div> : <div className="conn-empty-box conn-empty-compact">
          <span>{w.unpaired}</span>
        </div>}
      </div>
    </div></fieldset>}
    {pendingConfirm && <ConnConfirmDialog
      message={pendingConfirm.message}
      detail={pendingConfirm.detail}
      cancelLabel={w.cancel}
      confirmLabel={pendingConfirm.confirmLabel}
      busy={busy}
      onCancel={() => setPendingConfirm(null)}
      onConfirm={pendingConfirm.run}
    />}
  </section>
}
