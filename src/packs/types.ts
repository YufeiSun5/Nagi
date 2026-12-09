import type { z } from 'zod'
import type { Slots } from '../slots/service'
import type { SlotError } from '../slots/write-gate'

export type PackSourceKind = 'builtin' | 'local-file' | 'lan-multicast' | 'p2p-room' | 'remote-registry'
export type LanRole = 'off' | 'sender' | 'receiver'
export type LanOffer = { kind?: 'product' | 'pack'; id: string; packId: string; name: string; version: string; address: string }
export type LanShareState = { productPackIds?:string[]; role: LanRole; count: number; offers: LanOffer[]; code?: string; packId?: string; error?: string }

export type PackPermission = 'cdp_eval' | 'websocket_observe' | 'account_pool' | 'network_read'

export type ToolDisableRule =
  | { mode: 'allow' }
  | { mode: 'disable_all' }
  | { mode: 'disable_on_platforms'; platforms: string[] }

export type PackToolPolicyView = {
  name: string
  rule: ToolDisableRule
  defaultRule: ToolDisableRule
  customized: boolean
}

export type PackDependency = { id:string; minVersion?:string; maxVersionExclusive?:string }

export type PackManifest = {
  apiVersion: 1
  id: string
  name: string
  version: string
  description?: string
  platform?: string
  urlMatchers?: string[]
  tools?: string[]
  disabledGenericTools?: string[]
  permissions?: PackPermission[]
  entry?: string
  files?: Record<string, string>
  dependencies?: PackDependency[]
}

export type PackSummary = {
  id: string
  name: string
  version: string
  description: string
  kind: 'core' | 'site'
  platform: string | null
  status: 'ready' | 'disabled' | 'previous_version_active' | 'unavailable'
  enabled: boolean
  tools: string[]
  toolPolicies: PackToolPolicyView[]
  disabledGenericTools: string[]
  urlMatchers: string[]
  source: PackSourceKind
  directory: string
  error?: string
}

export type PackToolRegistrar = <T extends z.ZodRawShape>(
  name: string,
  description: string,
  input: z.ZodObject<T>,
  handler: (args: z.infer<z.ZodObject<T>>) => unknown,
  options?: { readOnly?: boolean; nonDestructive?: boolean }
) => void

export type SitePackContext = {
  slots: Slots
  localWosLogin?: string
  SlotError: typeof SlotError
  registerTool: PackToolRegistrar
}

export type SitePackModule = {
  packApiVersion?: number
  registerSitePack: (ctx: SitePackContext) => void | Promise<void>
}

export type PackShareTransportStatus = {
  kind: Exclude<PackSourceKind, 'builtin'>
  label: string
  ready: boolean
  status: 'active' | 'planned'
  detail: string
}

export const PACK_SHARE_TRANSPORTS: PackShareTransportStatus[] = [
  { kind: 'local-file', label: '本地导入 / 导出', ready: true, status: 'active', detail: '支持产品选包、单包归档与 SHA-256 校验' },
  { kind: 'lan-multicast', label: '局域网分享', ready: true, status: 'active', detail: '自动发现分享方，以四位验证码接收 Toolset' },
  { kind: 'p2p-room', label: '公网直连分享 (P2P)', ready: true, status: 'active', detail: '免中间服务器、默认关闭；小包一步口令秒传，大包国内 STUN WebRTC 点对点加密直传' },
  { kind: 'remote-registry', label: '自定义包源 (HTTP / Git)', ready: false, status: 'planned', detail: '待实现：接入团队内网或个人静态 registry.json' }
]
