import { useEffect, useRef, useState } from 'react'
import type { LanShareState, PackSummary } from '../packs/types'
import { useI18n } from './i18n'
import { collectPackProducts, PackProductTransfer, type PendingPackImport } from './PackProductTransfer'

export function LanPackSharing({ packs, onInstalled, onReview }: {
  packs: PackSummary[]; onInstalled(): void; onReview(review: PendingPackImport): void
}) {
  const { t } = useI18n()
  const [state, setState] = useState<LanShareState>()
  type Method = 'export' | 'send' | 'receive'
  const [chosenMethod, setMethod] = useState<Method>()
  const revision = useRef(0)
  const [peer, setPeer] = useState('')
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let alive = true
    const refresh = async () => {
      try {
        const before = revision.current
        const value = await window.nagi.lanShare()
        if (alive && before === revision.current) setState(value)
      } catch { if (alive) setNotice(t.lanReadFailed) }
    }
    void refresh()
    const timer = setInterval(refresh, 1000)
    return () => { alive = false; clearInterval(timer) }
  }, [])

  const method = chosenMethod ?? (state?.role === 'receiver' ? 'receive' : state?.role === 'sender' ? 'send' : 'export')
  const offers = state?.offers ?? []
  const selectedOffer = offers.find(item => item.id === peer) ?? offers[0]
  useEffect(() => { setPin('') }, [selectedOffer?.id])

  async function changeMethod(next: Method) {
    setBusy(true); setNotice(''); setPin('')
    try {
      if (next === 'receive' || state?.role === 'receiver') {
        update(await window.nagi.setLanShare(next === 'receive' ? 'receiver' : 'off'))
      }
      setMethod(next)
    } catch (error) { setNotice((error as Error).message.replace(/^.*?Error: /, '')) }
    finally { setBusy(false) }
  }

  function update(value: LanShareState) {
    revision.current++
    setState(value)
  }

  async function transfer(productId: string, packIds: string[], action: 'export' | 'send') {
    if (action === 'send') {
      return packIds.length === 1 ? startSharing(packIds[0]) : startSharing(productId, packIds)
    }
    setBusy(true); setNotice('')
    try {
      const exported = await window.nagi.exportProduct(productId, packIds)
      if (exported) setNotice(t.packExported(exported.path))
    } catch (error) { setNotice((error as Error).message.replace(/^.*?Error: /, '')) }
    finally { setBusy(false) }
  }

  async function startSharing(id: string, packIds?: string[]) {
    setBusy(true); setNotice('')
    try { update(packIds ? await window.nagi.shareProduct(id, packIds) : await window.nagi.setLanShare('sender', id)) }
    catch (error) { setNotice((error as Error).message.replace(/^.*?Error: /, '')) }
    finally { setBusy(false) }
  }

  async function stop() {
    setBusy(true); setNotice('')
    try { update(await window.nagi.setLanShare('off')) }
    catch (error) { setNotice((error as Error).message.replace(/^.*?Error: /, '')) }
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

  const sharedLabel = state?.packId
    ? (state.productPackIds?.length
      ? (collectPackProducts(packs).find(group => group.product.id === state.packId)?.product.name ?? state.packId)
      : (packs.find(pack => pack.id === state.packId)?.name ?? state.packId))
    : ''

  return <details className="pack-transfer pref-group">
    <summary className="pack-transfer-summary">
      <span className="summary-left">
        <svg className="summary-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
          <path d="m9 6 6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <strong>{t.packProducts}</strong>
      </span>
      <span className="summary-right">
        {state?.code && <span className="status-dot pack-transfer-badge" data-state="sharing">{t.lanSharingNow} · {state.code}</span>}
        <span className="pack-meta-inline">{t.lanSharedCount(state?.count ?? 0)}</span>
      </span>
    </summary>
    <div className="pack-transfer-body" data-method={method}>
      <label className="lan-field transfer-method">
        <span className="lan-field-label">{t.transferMethod}</span>
        <select value={method} disabled={busy || !state} onChange={event => void changeMethod(event.target.value as Method)}>
          <option value="export">{t.transferExport}</option>
          <option value="send">{t.transferSend}</option>
          <option value="receive">{t.transferReceive}</option>
        </select>
      </label>
      <PackProductTransfer packs={packs} busy={busy} method={method} onTransfer={transfer} />
      {state?.code && <div className="lan-code">
          <div className="lan-code-meta">
            <span className="status-dot pack-transfer-badge" data-state="sharing">{t.lanSharingNow}</span>
            <span className="lan-code-pack">
              {sharedLabel}{state.productPackIds?.length ? ` · ${t.packProductCount(state.productPackIds.length)}` : ''}
            </span>
          </div>
          <div className="lan-code-right">
            <strong className="lan-pin-digits" title={t.lanCodeCaption}>{state.code}</strong>
            <div className="lan-code-actions">
              <button type="button" className="text-btn" disabled={busy} onClick={() => {
                if (state.packId) void startSharing(state.packId, state.productPackIds)
              }}>{t.lanRotateCode}</button>
              <button type="button" className="text-btn text-btn-danger" disabled={busy} onClick={() => void stop()}>{t.transferStop}</button>
            </div>
          </div>
        </div>}

      {method === 'receive' && <div className="lan-body">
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
  </details>
}
