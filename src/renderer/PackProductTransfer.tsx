import { useEffect, useId, useRef, useState } from 'react'
import type { PackSummary } from '../packs/types'
import { productForPack, type PackArchivePreview, type PackProduct } from '../packs/product'
import { useI18n } from './i18n'

export type PendingPackImport = { ticket: string; preview: PackArchivePreview }

export function collectPackProducts(packs: PackSummary[]) {
  const groups = new Map<string, { product: PackProduct; packs: PackSummary[] }>()
  for (const pack of packs) {
    if (pack.kind !== 'site' || pack.status === 'unavailable') continue
    const product = productForPack(pack)
    if (!product) continue
    const group = groups.get(product.id) ?? { product, packs: [] }
    group.packs.push(pack)
    groups.set(product.id, group)
  }
  return [...groups.values()]
}

export function PackProductTransfer({ packs, busy, onExport, onShare }: {
  packs: PackSummary[]
  busy: boolean
  onExport(productId: string, packIds: string[]): void
  onShare(productId: string, packIds: string[]): void
}) {
  const { t } = useI18n()
  const id = useId()
  const [productId, setProductId] = useState('')
  const [selections, setSelections] = useState(new Map<string, string[]>())
  const products = collectPackProducts(packs)
  const active = products.find(group => group.product.id === productId) ?? products[0]
  if (!active) return null
  const { product } = active
  const chosen = selections.get(product.id) ?? []
  const selected = active.packs.filter(pack => chosen.includes(pack.id)).map(pack => pack.id)
  const allSelected = selected.length === active.packs.length
  const setSelected = (packIds: string[]) => setSelections(previous => new Map(previous).set(product.id, packIds))

  return <section className="pack-product-section" aria-labelledby={id}>
    <div className="pref-heading"><span id={id}>{t.packProducts}</span></div>
    <div className="pref-group pack-product">
      <div className="pack-product-header">
        {products.length > 1 && <label className="lan-field">
          <span className="lan-field-label">{t.packProductLabel}</span>
          <select value={product.id} disabled={busy} onChange={event => setProductId(event.target.value)}>
            {products.map(group => <option key={group.product.id} value={group.product.id}>{group.product.name}</option>)}
          </select>
        </label>}
        <div className="pref-info">
          <strong>{product.name}</strong>
          {product.description && <span>{product.description}</span>}
        </div>
      </div>
      <fieldset className="pack-product-choices" disabled={busy}>
        <legend>{t.packProductSelection(selected.length, active.packs.length)}</legend>
        {active.packs.map(pack => <label key={pack.id} className="pack-product-choice">
          <input type="checkbox" checked={selected.includes(pack.id)} onChange={event => {
            setSelected(event.target.checked ? [...selected, pack.id] : selected.filter(id => id !== pack.id))
          }} />
          <span className="pref-info">
            <strong>{pack.name}</strong>
            <span>{pack.id} · v{pack.version}</span>
            {pack.description && <span>{pack.description}</span>}
          </span>
        </label>)}
      </fieldset>
      <p className="pack-desc pack-product-note">{t.packExportNoteHint}</p>
      <div className="pack-product-actions">
        <button type="button" className="text-btn" disabled={busy} onClick={() => {
          setSelected(allSelected ? [] : active.packs.map(pack => pack.id))
        }}>{allSelected ? t.packClearSelection : t.packSelectAll}</button>
        <button type="button" className="text-btn" disabled={busy || !selected.length}
          onClick={() => onExport(product.id, selected)}>{t.packExportSelected}</button>
        <button type="button" className="primary compact-primary" disabled={busy || !selected.length}
          onClick={() => onShare(product.id, selected)}>{t.lanShareSelected}</button>
      </div>
    </div>
  </section>
}

export function PackImportReview({ preview, busy, issue, onCancel, onConfirm }: {
  preview: PackArchivePreview
  busy: boolean
  issue: string
  onCancel(): void
  onConfirm(activatePackIds: string[]): void
}) {
  const { t } = useI18n()
  const id = useId()
  const ref = useRef<HTMLDialogElement>(null)
  const [activation, setActivation] = useState<string[]>([])
  useEffect(() => {
    const dialog = ref.current
    if (dialog && !dialog.open) dialog.showModal()
  }, [])
  const hasConflicts = preview.packs.some(pack => pack.disposition === 'conflict')
  const issues = preview.issues ?? []
  const blocked = hasConflicts || issues.length > 0
  const issueLabels = {
    missing_dependency: t.packImportMissingDependency,
    dependency_version: t.packImportDependencyVersion,
    incompatible_dependency: t.packImportIncompatibleDependency,
    core_api_unsupported: t.packImportUnsupportedCore,
    product_compatibility_invalid: t.packImportIncompatibleProduct,
  }
  const dependencySpec = ({id,minVersion,maxVersionExclusive}: {id:string;minVersion?:string;maxVersionExclusive?:string}) =>
    [id, minVersion && ('≥ v' + minVersion), maxVersionExclusive && ('< v' + maxVersionExclusive)].filter(Boolean).join(' ')
  const hasChanges = !!preview.toolNoteCount || activation.length > 0 ||
    preview.packs.some(pack => pack.disposition === 'new' || pack.disposition === 'new_version')
  const labels = {
    new: t.packImportNew, new_version: t.packImportNewVersion, existing: t.packImportExisting, conflict: t.packImportConflict
  }
  return <dialog ref={ref} className="pack-import-dialog" aria-labelledby={id}
    onKeyDown={event => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      if (!busy) onCancel()
    }}
    onCancel={event => { event.preventDefault(); if (!busy) onCancel() }}>
    <div className="pack-import-body">
      <div className="pref-info">
        <h3 id={id}>{t.packImportReview}</h3>
        {preview.product && <strong>{preview.product.name}</strong>}
        {preview.product?.description && <span>{preview.product.description}</span>}
      </div>
      {preview.compatibility && <p className="pack-desc">
        {t.packImportCore(preview.compatibility.coreApiVersion)}
        {!!preview.compatibility.compatibleWith.length && ` · ${t.packImportCompatible(preview.compatibility.compatibleWith.join(', '))}`}
      </p>}
      <p className="pack-desc">{t.packImportMergeHint}</p>
      {!!preview.toolNoteCount && <p className="pack-desc">{t.packImportNoteCount(preview.toolNoteCount)}</p>}
      <ul className="pack-list pref-group">
        {preview.packs.map(pack => <li key={pack.id} className="pack-import-row">
          <div className="pref-info">
            <strong>{pack.name}</strong>
            <span>{pack.id} · v{pack.version}{pack.activeVersion ? ` · ${t.packImportActiveVersion(pack.activeVersion)}` : ''}</span>
            {pack.description && <span>{pack.description}</span>}
            {!!pack.dependencies?.length && <span>{t.packImportDependencies(pack.dependencies.map(dependencySpec).join(', '))}</span>}
            {pack.activeVersion && pack.activeVersion !== pack.version && pack.disposition !== 'conflict' &&
              <label className="pack-product-choice pack-version-choice">
                <input type="checkbox" disabled={busy || blocked} checked={activation.includes(pack.id)}
                  onChange={event => setActivation(selected => event.target.checked
                    ? [...selected, pack.id] : selected.filter(id => id !== pack.id))} />
                {t.packImportActivate(pack.version)}
              </label>}
          </div>
          <span className={pack.disposition === 'conflict' ? 'drawer-issue' : 'pref-meta-text'}>{labels[pack.disposition]}</span>
        </li>)}
      </ul>
      {preview.sha256 && <details className="pack-import-digest">
        <summary>SHA-256</summary>
        <code>{preview.sha256}</code>
      </details>}
      {hasConflicts && <p className="drawer-issue" role="alert">{t.packImportHasConflicts}</p>}
      {!!issues.length && <ul className="drawer-issue pack-import-issues" role="alert">
        {issues.map((item, index) => <li key={item.packId + '-' + item.code + '-' + index}>
          {item.packId} · {issueLabels[item.code]}
          {item.dependencyId && ` · ${dependencySpec({ ...item, id:item.dependencyId })}`}
          {item.actualVersion && ` · ${t.packImportActiveVersion(item.actualVersion)}`}
        </li>)}
      </ul>}
      {issue && <p className="drawer-issue" role="alert">{issue}</p>}
      <div className="pack-import-actions">
        <button type="button" className="text-btn" autoFocus disabled={busy} onClick={onCancel}>{t.cancel}</button>
        <button type="button" className="primary compact-primary" disabled={busy || blocked || !hasChanges}
          onClick={() => onConfirm(activation)}>{t.packImportConfirm}</button>
      </div>
    </div>
  </dialog>
}

