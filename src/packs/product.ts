import type { PackDependency } from './types'

export const CORE_API_VERSION = 1
export const CORE_PACK_VERSION = '1.0.0'
export type PackProduct = { id: string; name: string; description: string }
export type PackArchiveEntry = {
  id: string
  name: string
  version: string
  description: string
  platform: string | null
  disposition: 'new' | 'new_version' | 'existing' | 'conflict'
  activeVersion?: string
  dependencies?: PackDependency[]
}
export type PackArchiveCompatibility = { productId:string; coreApiVersion:number; compatibleWith:string[] }
export type PackArchiveIssue = {
  packId:string
  code:'missing_dependency' | 'dependency_version' | 'incompatible_dependency' |
    'core_api_unsupported' | 'product_compatibility_invalid'
  dependencyId?:string
  minVersion?:string
  maxVersionExclusive?:string
  actualVersion?:string
}
export type PackArchivePreview = {
  kind: 'product' | 'pack'
  product?: PackProduct
  packs: PackArchiveEntry[]
  sha256: string
  toolNoteCount?: number
  compatibility?: PackArchiveCompatibility
  issues?: PackArchiveIssue[]
}
export type PackArchiveImport = PackArchivePreview & { installed: string[]; skipped: string[]; toolNotesStatus?: 'merged' | 'pending_registration' | 'retry_required' }

const products: Record<string, PackProduct> = {
  kf36: {id:'kf36', name:'KingFusion 3.6', description:'开发中心、运维权限、画面编辑与正式客户端工具。'},
  wos: {id:'wos', name:'WOS 4.5', description:'建模开发、任务席位、工程编辑与运行客户端工具。'}
}

export function compatibilityForProduct(product: PackProduct): PackArchiveCompatibility {
  return {productId:product.id,coreApiVersion:CORE_API_VERSION,compatibleWith:['core',product.id]}
}

export function productForPack(pack: {id: string; name: string; platform?: string | null}): PackProduct | undefined {
  if (pack.id === 'core' || pack.platform === 'core') return undefined
  const platform = pack.platform ?? pack.id
  const id = platform === 'wos45' ? 'wos' : platform
  return Object.hasOwn(products, id) ? products[id] :
    {id, name:platform === pack.id ? pack.name : platform, description:'已安装的站点 Toolset。'}
}
