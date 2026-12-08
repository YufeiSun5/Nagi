import { useEffect, useState } from 'react'
import type { LanRole, LanShareState, PackSummary } from '../packs/types'
import { useI18n } from './i18n'
import { PackProductTransfer, type PendingPackImport } from './PackProductTransfer'

export function LanPackSharing({ packs, onInstalled, onReview }: {
  packs: PackSummary[]; onInstalled(): void; onReview(review: PendingPackImport): void
}) {
  const { t } = useI18n()
  const [state, setState] = useState<LanShareState>()
  const [draftSender, setDraftSender] = useState(false)
  const [pack, setPack] = useState('')
  const [peer, setPeer] = useState('')
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let alive = true
    const refresh = async () => {
      try {
        const value = await window.nagi.lanShare()
        if (alive) setState(value)
      } catch { if (alive) setNotice(t.lanReadFailed) }
    }
    void refresh()
    const timer = setInterval(refresh, 1000)
    return () => { alive = false; clearInterval(timer) }
  }, [])

  const available = packs.filter(item => item.kind === 'site' && item.status !== 'unavailable')
  const role = draftSender ? 'sender' : state?.role ?? 'off'
  const selectedPack = available.find(item => item.id === (pack || state?.packId))?.id ?? available[0]?.id
  const offers = state?.offers ?? []
  const selectedOffer = offers.find(item => item.id === peer) ?? offers[0]
  useEffect(() => { setPin('') }, [selectedOffer?.id])

  async function configure(next: LanRole, id?: string) {
    setBusy(true); setNotice(''); setPin(''); setPeer('')
    try {
      setState(await window.nagi.setLanShare(next, id))
      setDraftSender(false)
    } catch (e) { setNotice((e as Error).message.replace(/^.*?Error: /, '')) }
    finally { setBusy(false) }
  }

  async function transferProduct(action: 'export' | 'share', productId: string, packIds: string[]) {
    setBusy(true); setNotice('')
    try {
      if (action === 'share') {
        setState(await window.nagi.shareProduct(productId, packIds))
        setDraftSender(false)
      } else {
        const exported = await window.nagi.exportProduct(productId, packIds)
        if (exported) setNotice(t.packExported(exported.path))
      }
    } catch (error) { setNotice((error as Error).message.replace(/^.*?Error: /, '')) }
    finally { setBusy(false) }
  }

  async function receive() {
    if (!selectedOffer) return
    setBusy(true); setNotice('')
    try {
      if (selectedOffer.kind === 'product') {
        const review = await window.nagi.previewLanProduct(selectedOffer.id, pin)
        setPin('')
        onReview(review)
      } else {
        const result = await window.nagi.receiveLanPack(selectedOffer.id, pin)
        setPin('')
        setNotice(t.lanInstalled(result.pack.name, result.pack.version, result.counted))
        onInstalled()
      }
    } catch (error) { setNotice((error as Error).message.replace(/^.*?Error: /, '')) }
    finally { setBusy(false) }
  }

  const roleLabels = [t.lanOff, t.lanSender, t.lanReceiver]

  return <>
    <PackProductTransfer packs={packs} busy={busy}
      onExport={(productId, packIds) => void transferProduct('export', productId, packIds)}
      onShare={(productId, packIds) => void transferProduct('share', productId, packIds)} />
    <section className="lan-share" aria-label={t.lanSharing}>
    <div className="pref-heading">
      <span>{t.lanSharing}</span>
      <span className="pref-meta-text">{t.lanSharedCount(state?.count ?? 0)}</span>
    </div>
    <div className="pref-group lan-controls">
      <div className="lan-header">
        <div className="pref-info">
          <strong>{t.lanPeerTitle}</strong>
          <span>{t.lanPeerDesc}</span>
        </div>
        <div className="segmented-control lan-roles" role="group" aria-label={t.lanRoleAria}>
          {(['off', 'sender', 'receiver'] as const).map((value, i) =>
            <button type="button" key={value} className="pack-btn" aria-pressed={role === value} disabled={busy || !state}
              onClick={async () => {
                if (value === role) return
                if (value === 'sender') { await configure('off'); setDraftSender(true) }
                else await configure(value)
              }}>{roleLabels[i]}</button>)}
        </div>
      </div>

      {role === 'sender' && <div className="lan-body">
        {available.length > 0 ? <div className="lan-field-row">
          <label className="lan-field">
            <span className="lan-field-label">{t.lanPackToShare}</span>
            <select value={selectedPack} disabled={busy} onChange={e => setPack(e.target.value)}>
              {available.map(p => <option key={p.id} value={p.id}>{p.name} · v{p.version}</option>)}
            </select>
          </label>
          {selectedPack && <button type="button" className="pack-btn primary lan-action-btn" disabled={busy}
            onClick={() => void configure('sender', selectedPack)}>
            {state?.code ? (selectedPack === state.packId ? t.lanRotateCode : t.lanShareSelected) : t.lanStartShare}
          </button>}
        </div> : !state?.code && <p className="lan-empty-hint">{t.lanNeedImport}</p>}

        {state?.code && <div className="lan-code">
          <div className="lan-code-meta">
            <span className="status-dot" data-state="ready">{t.lanSharingNow}</span>
            <span className="lan-code-pack">
              {state.packId}{state.productPackIds?.length ? ` · ${t.packProductCount(state.productPackIds.length)}` : ''}
            </span>
          </div>
          <div className="lan-pin-display">
            <span className="lan-pin-caption">{t.lanCodeCaption}</span>
            <strong className="lan-pin-digits">{state.code}</strong>
          </div>
        </div>}
      </div>}

      {role === 'receiver' && <div className="lan-body">
        {offers.length ? <div className="lan-receive-grid">
          <label className="lan-field">
            <span className="lan-field-label">{t.lanFoundShares}</span>
            <select value={selectedOffer?.id} disabled={busy} onChange={e => { setPeer(e.target.value); setPin('') }}>
              {offers.map(p => <option key={p.id} value={p.id}>
                {p.kind === 'product' ? p.name : `${p.name} · v${p.version}`} · {p.address}
              </option>)}
            </select>
          </label>
          <div className="lan-pin-entry-row">
            <label className="lan-field lan-pin-field">
              <span className="lan-field-label">{t.lanPinLabel}</span>
              <input inputMode="numeric" autoComplete="off" maxLength={4} placeholder={t.lanPinPlaceholder} value={pin}
                onChange={e => setPin(e.target.value.replace(/\D/g, ''))} />
            </label>
            <button type="button" className="pack-btn primary lan-action-btn" disabled={busy || pin.length !== 4}
              onClick={() => void receive()}>{selectedOffer?.kind === 'product' ? t.packImportReview : t.lanReceiveInstall}</button>
          </div>
        </div> : <div className="lan-scanning" role="status">
          <span className="lan-radar-dot" aria-hidden="true" />
          <p>{t.lanScanning}</p>
        </div>}
      </div>}

      {(notice || state?.error) && <p className={state?.error ? 'drawer-issue lan-status-msg' : 'lan-notice-msg'} role="status">{notice || state?.error}</p>}
    </div>
    </section>
  </>
}
