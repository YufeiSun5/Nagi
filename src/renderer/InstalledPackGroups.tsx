import type { ReactNode } from 'react'
import { productForPack } from '../packs/product'
import type { PackSummary } from '../packs/types'
import { useI18n } from './i18n'

const groupPriority = ['core','kf36','wos']

function installedProduct(pack: PackSummary) {
  // A pack whose manifest cannot load may only have its ID in the platform field.
  if (pack.status === 'unavailable' && (!pack.platform || pack.platform === pack.id)) {
    if (/^kf36-/u.test(pack.id)) return productForPack({...pack,platform:'kf36'})
    if (/^(?:wos|wos45)-/u.test(pack.id)) return productForPack({...pack,platform:'wos'})
  }
  return productForPack(pack)
}

export function InstalledPackGroups({packs, renderPack}: {
  packs: PackSummary[]
  renderPack(pack: PackSummary): ReactNode
}) {
  const {t} = useI18n()
  const groups = new Map<string,{name:string; packs:PackSummary[]}>()
  for (const pack of packs) {
    const product = pack.kind === 'core' ? {id:'core',name:t.packSharedCore} :
      installedProduct(pack) ?? {id:pack.id,name:pack.name}
    const group = groups.get(product.id) ?? {name:product.name,packs:[]}
    group.packs.push(pack)
    groups.set(product.id,group)
  }
  const priority = (id: string) => groupPriority.includes(id) ? groupPriority.indexOf(id) : groupPriority.length
  return <>{[...groups].sort(([a],[b]) => priority(a) - priority(b)).map(([id,group]) => {
    const toolCount = group.packs.reduce((sum, pack) => sum + pack.tools.length, 0)
    return <details key={id} className="pack-installed-group" data-pack-product={id}>
      <summary className="pack-installed-group-summary">
        <svg className="summary-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
          <path d="m9 6 6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <strong>{group.name}</strong>
        <span className="pack-meta-inline">{t.packProductSummary(group.packs.length, toolCount)}</span>
      </summary>
      <ul className="pack-list">{group.packs.map(renderPack)}</ul>
    </details>
  })}</>
}
