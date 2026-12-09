import { useEffect, useRef, useState } from 'react'
import type { LanOffer, LanShareState, PackSummary } from '../packs/types'
import { useI18n } from './i18n'
import { collectPackProducts, type PendingPackImport } from './PackProductTransfer'
import { P2PSharePanel, type DirectP2PController } from './DirectP2PSharing'

export type LanShareController = ReturnType<typeof useLanShare>

export function useLanShare() {
  const { t } = useI18n()
  const [state, setState] = useState<LanShareState>()
  const [busy, setBusy] = useState(false)
  const [receiveOpen, setReceiveOpen] = useState(false)
  const [shareNotice, setShareNotice] = useState('')
  const [receiveNotice, setReceiveNotice] = useState('')
  const [receiveError, setReceiveError] = useState('')
  const revision = useRef(0)

  useEffect(() => {
    let alive = true
    const refresh = async () => {
      try {
        const before = revision.current
        const value = await window.nagi.lanShare()
        if (alive && before === revision.current) {
          setState(value)
          if (value.role === 'receiver') setReceiveOpen(true)
        }
      } catch {
        if (alive) setShareNotice(t.lanReadFailed)
      }
    }
    void refresh()
    const timer = setInterval(refresh, 1000)
    return () => { alive = false; clearInterval(timer) }
  }, [])

  function update(value: LanShareState) {
    revision.current++
    setState(value)
  }

  async function toggleReceive() {
    setBusy(true); setReceiveNotice(''); setReceiveError('')
    try {
      if (receiveOpen || state?.role === 'receiver') {
        if (state?.role === 'receiver') update(await window.nagi.setLanShare('off'))
        setReceiveOpen(false)
      } else {
        setReceiveOpen(true)
        update(await window.nagi.setLanShare('receiver'))
      }
    } catch (error) {
      setReceiveError((error as Error).message.replace(/^.*?Error: /, ''))
    } finally {
      setBusy(false)
    }
  }

  async function exportSelected(productId: string, packIds: string[]) {
    setBusy(true); setShareNotice('')
    try {
      const exported = await window.nagi.exportProduct(productId, packIds)
      if (exported) setShareNotice(t.packExported(exported.path))
    } catch (error) {
      setShareNotice((error as Error).message.replace(/^.*?Error: /, ''))
    } finally {
      setBusy(false)
    }
  }

  async function startSharing(id: string, packIds?: string[]) {
    setBusy(true); setShareNotice(''); setReceiveOpen(false)
    try {
      update(packIds ? await window.nagi.shareProduct(id, packIds) : await window.nagi.setLanShare('sender', id))
    } catch (error) {
      setShareNotice((error as Error).message.replace(/^.*?Error: /, ''))
    } finally {
      setBusy(false)
    }
  }

  async function stopSharing() {
    setBusy(true); setShareNotice('')
    try {
      update(await window.nagi.setLanShare('off'))
    } catch (error) {
      setShareNotice((error as Error).message.replace(/^.*?Error: /, ''))
    } finally {
      setBusy(false)
    }
  }

  async function receiveOffer(
    offer: LanOffer,
    pin: string,
    onInstalled: () => void,
    onReview: (review: PendingPackImport) => void
  ) {
    setBusy(true); setReceiveNotice(''); setReceiveError('')
    try {
      if (offer.kind === 'product') {
        const review = await window.nagi.previewLanProduct(offer.id, pin)
        onReview(review)
      } else {
        const result = await window.nagi.receiveLanPack(offer.id, pin)
        setReceiveNotice(t.lanInstalled(result.pack.name, result.pack.version, result.counted))
        onInstalled()
      }
      return true
    } catch (error) {
      setReceiveError((error as Error).message.replace(/^.*?Error: /, ''))
      return false
    } finally {
      setBusy(false)
    }
  }

  const isReceiving = receiveOpen || state?.role === 'receiver'

  return {
    state, busy, isReceiving,
    shareNotice, setShareNotice,
    receiveNotice, receiveError,
    toggleReceive, exportSelected, startSharing, stopSharing, receiveOffer
  }
}

export function LanReceivePanel({ lan, onInstalled, onReview }: {
  lan: LanShareController
  onInstalled(): void
  onReview(review: PendingPackImport): void
}) {
  const { t } = useI18n()
  const [peer, setPeer] = useState('')
  const [pin, setPin] = useState('')
  const offers = lan.state?.offers ?? []
  const selectedOffer = offers.find(item => item.id === peer) ?? offers[0]

  useEffect(() => { setPin('') }, [selectedOffer?.id])

  if (!lan.isReceiving) return null

  return <div className="lan-receive-panel pref-group" role="region" aria-label={t.lanReceiveBtn}>
    <div className="lan-receive-head">
      <div className="lan-receive-title-group">
        <div className="lan-receive-title-line">
          <span className="lan-radar-dot" aria-hidden="true" />
          <strong>{t.lanReceiveBtn}</strong>
        </div>
        <span className="lan-receive-sub">{t.lanReceiveDesc}</span>
      </div>
      <button type="button" className="text-btn" disabled={lan.busy} onClick={() => void lan.toggleReceive()}>
        {t.lanStopReceive}
      </button>
    </div>

    <div className="lan-receive-body">
      {offers.length > 0 ? <>
        <div className="lan-offer-list" role="radiogroup" aria-label={t.lanFoundShares}>
          {offers.map(offer => {
            const active = selectedOffer?.id === offer.id
            return <button
              key={offer.id}
              type="button"
              role="radio"
              aria-checked={active}
              className="lan-offer-card"
              disabled={lan.busy}
              onClick={() => { setPeer(offer.id); setPin('') }}
            >
              <span className="lan-offer-radio" aria-hidden="true" />
              <span className="lan-offer-info">
                <strong>{offer.name}</strong>
                {offer.kind !== 'product' && <span className="lan-offer-ver">v{offer.version}</span>}
              </span>
              <span className="lan-offer-addr">{offer.address}</span>
            </button>
          })}
        </div>

        <div className="lan-pin-entry-row">
          <label className="lan-field lan-pin-field">
            <span className="lan-field-label">{t.lanPinLabel}</span>
            <input
              inputMode="numeric"
              autoComplete="off"
              maxLength={4}
              placeholder={t.lanPinPlaceholder}
              value={pin}
              onChange={e => setPin(e.target.value.replace(/\D/g, ''))}
              onKeyDown={e => {
                if (e.key === 'Enter' && selectedOffer && pin.length === 4 && !lan.busy) {
                  void lan.receiveOffer(selectedOffer, pin, onInstalled, onReview).then(ok => { if (ok) setPin('') })
                }
              }}
            />
          </label>
          <button
            type="button"
            className="primary lan-action-btn"
            disabled={lan.busy || !selectedOffer || pin.length !== 4}
            onClick={() => {
              if (!selectedOffer) return
              void lan.receiveOffer(selectedOffer, pin, onInstalled, onReview).then(ok => { if (ok) setPin('') })
            }}
          >
            {selectedOffer?.kind === 'product' ? t.packImportReview : t.lanReceiveInstall}
          </button>
        </div>
      </> : <div className="lan-scanning" role="status">
        <span className="lan-radar-dot" aria-hidden="true" />
        <p>{t.lanScanning}</p>
      </div>}

      {lan.receiveNotice && <p className="lan-notice-msg" role="status">{lan.receiveNotice}</p>}
      {(lan.receiveError || lan.state?.error) && <p className="drawer-issue lan-status-msg" role="status">
        {lan.receiveError || lan.state?.error}
      </p>}
    </div>
  </div>
}

export function PackShareExportCard({ packs, lan, p2p }: {
  packs: PackSummary[]
  lan: LanShareController
  p2p: DirectP2PController
}) {
  const { t } = useI18n()
  const [productId, setProductId] = useState('')
  const [selections, setSelections] = useState(new Map<string, string[]>())

  const products = collectPackProducts(packs)
  const active = products.find(group => group.product.id === productId) ?? products[0]
  const chosen = active ? (selections.get(active.product.id) ?? []) : []
  const selected = active ? active.packs.filter(pack => chosen.includes(pack.id)).map(pack => pack.id) : []
  const allSelected = active ? selected.length === active.packs.length : false
  const setSelected = (packIds: string[]) => {
    if (!active) return
    lan.setShareNotice('')
    setSelections(previous => new Map(previous).set(active.product.id, packIds))
  }

  const state = lan.state
  const sharedLabel = state?.packId
    ? (state.productPackIds?.length
      ? (products.find(group => group.product.id === state.packId)?.product.name ?? state.packId)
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

    <div className="pack-transfer-body">
      {active ? <>
        <div className="pack-product-picker">
          <span className="lan-field-label">{t.packProductLabel}</span>
          <div className="pack-product-pills" role="radiogroup" aria-label={t.packProductLabel}>
            {products.map(group => {
              const isSelected = group.product.id === active.product.id
              return <button
                key={group.product.id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                className="pack-product-pill"
                disabled={lan.busy}
                onClick={() => { setProductId(group.product.id); lan.setShareNotice('') }}
              >
                <span>{group.product.name}</span>
                <span className="pack-product-pill-count">{group.packs.length}</span>
              </button>
            })}
          </div>
        </div>

        <fieldset className="pack-product-choices" disabled={lan.busy}>
          <div className="pack-choices-head">
            <legend>{t.packProductSelection(selected.length, active.packs.length)}</legend>
            <button type="button" className="text-btn pack-select-toggle" disabled={lan.busy} onClick={() => {
              setSelected(allSelected ? [] : active.packs.map(pack => pack.id))
            }}>{allSelected ? t.packClearSelection : t.packSelectAll}</button>
          </div>
          <div className="pack-choice-list">
            {active.packs.map(pack => <label key={pack.id} className="pack-product-choice">
              <input
                type="checkbox"
                checked={selected.includes(pack.id)}
                onChange={event => {
                  setSelected(event.target.checked ? [...selected, pack.id] : selected.filter(id => id !== pack.id))
                }}
              />
              <span className="pref-info">
                <strong>{pack.name}</strong>
                <span className="pack-choice-sub">{pack.id}</span>
              </span>
              <span className="pack-choice-ver">v{pack.version}</span>
            </label>)}
          </div>
        </fieldset>

        <div className="share-channels-section">
          <span className="lan-field-label">{t.shareChannelsLabel}</span>
          <div className="share-channel-grid">
            <button
              type="button"
              className={state?.code ? 'share-channel-card active' : 'share-channel-card'}
              disabled={lan.busy || !selected.length}
              onClick={() => {
                if (selected.length === 1) void lan.startSharing(selected[0])
                else void lan.startSharing(active.product.id, selected)
              }}
            >
              <span className="share-channel-icon" aria-hidden="true">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                  <path d="M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 14 0M12 20h.01" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
              <strong>{t.shareChannelLan}</strong>
              <span>{t.shareChannelLanSub}</span>
            </button>
            <button
              type="button"
              className={p2p.isSending ? 'share-channel-card active' : 'share-channel-card'}
              disabled={lan.busy || p2p.busy || !selected.length}
              onClick={() => void p2p.startShare(active.product.id, selected)}
            >
              <span className="share-channel-icon" aria-hidden="true">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
              <strong>{t.shareChannelP2p}</strong>
              <span>{t.shareChannelP2pSub}</span>
            </button>
            <button
              type="button"
              className="share-channel-card"
              disabled={lan.busy || !selected.length}
              onClick={() => void lan.exportSelected(active.product.id, selected)}
            >
              <span className="share-channel-icon" aria-hidden="true">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                  <path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
              <strong>{t.shareChannelFile}</strong>
              <span>{t.shareChannelFileSub}</span>
            </button>
          </div>
        </div>
      </> : <p className="lan-empty-hint">{t.lanNeedImport}</p>}

      <P2PSharePanel p2p={p2p} />

      {state?.code && <div className="lan-code">
        <div className="lan-code-top">
          <div className="lan-code-meta">
            <span className="status-dot pack-transfer-badge" data-state="sharing">{t.lanSharingNow}</span>
            <span className="lan-code-pack">
              {sharedLabel}{state.productPackIds?.length ? ` · ${t.packProductCount(state.productPackIds.length)}` : ''}
            </span>
          </div>
          <div className="lan-code-actions">
            <button type="button" className="text-btn" disabled={lan.busy} onClick={() => {
              if (state.packId) void lan.startSharing(state.packId, state.productPackIds)
            }}>{t.lanRotateCode}</button>
            <button type="button" className="text-btn text-btn-danger" disabled={lan.busy} onClick={() => void lan.stopSharing()}>
              {t.transferStop}
            </button>
          </div>
        </div>
        <div className="lan-code-pin-box">
          <strong className="lan-pin-digits" title={t.lanCodeCaption}>{state.code}</strong>
          <span className="lan-pin-guidance">{t.lanPinGuidance}</span>
        </div>
      </div>}

      {lan.shareNotice && <p className="lan-notice-msg" role="status">{lan.shareNotice}</p>}
      {!lan.isReceiving && state?.error && <p className="drawer-issue lan-status-msg" role="status">{state.error}</p>}
    </div>
  </details>
}
