import { z } from 'zod'

export const platforms = ['web', 'wos'] as const
export const profileId = z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N}_ -]+$/u)
export const webUrl = z.url({ protocol: /^https?$/ }).max(2048).pipe(z.string().refine((value) => {
  const { username, password } = new URL(value)
  return !username && !password
}, 'URL must not contain credentials'))
export const viewportSchema = z.object({
  width: z.number().int().min(320).max(2560),
  height: z.number().int().min(240).max(1600)
})
export const startSchema = z.object({
  profile_id: profileId,
  platform: z.enum(platforms).optional(),
  url: webUrl.optional(),
  viewport: viewportSchema.optional(),
  ephemeral: z.boolean().optional(),
  automatic_title: z.boolean().optional()
})
export const slotTarget = z.object({ slot_id: z.uuid() })
export const pageTarget = slotTarget.extend({ page_id: z.uuid() })
export type StartRequest = z.infer<typeof startSchema>
export type Viewport = z.infer<typeof viewportSchema>
export type Platform = typeof platforms[number]
export type Controller = 'codex' | 'handover' | 'human'
export type PageState = {
  site_notice?: import('../browser/site-notice').SiteNotice
  page_id: string
  opener_id: string | null
  url: string
  title: string
  favicon?: string
  loading?: boolean
  ready: boolean
}
export type WosAuthenticationIssue = 'password_expired' | 'account_locked' | 'account_disabled' | 'invalid_credentials' | 'duplicate_login'
export type SlotState = {
  slot_id: string
  cell: number
  profile_id: string
  platform: Platform
  actual_account: string | null
  account_verified?: boolean
  wos_account?: string
  assigned_account?: string
  wos_identity_status?: 'verified' | 'mismatch' | 'pending'
  automatic_title?: boolean
  ephemeral?: boolean
  personal?: boolean
  wos_authentication_issue?: WosAuthenticationIssue
  viewport: Viewport
  controller: Controller
  automation_active?: boolean
  automation_page_id?: string
  pages: PageState[]
}
export type WosConfigAccess = 'waiting' | 'permission_required'
export type DeskState = {
  wos_config_access?: WosConfigAccess
  slots: SlotState[]
  profiles: { profile_id: string; platform: Platform; viewport: Viewport }[]
  takeover: {
    slot_id: string; page_id: string; can_go_back?: boolean; can_go_forward?: boolean;
    viewport_mode?: 'fixed' | 'adaptive'; zoom_scale?: number; viewport_fill?: boolean;
    viewport_width?: number; viewport_height?: number
  } | null
}
export type Area = { x: number; y: number; width: number; height: number }
export type Connection = { url: string; token: string }
export const wosViewport: Viewport = { width: 1920, height: 1080 }
