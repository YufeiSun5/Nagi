import { z } from 'zod'

const packId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/)
const token = z.string().trim().min(1).max(512 * 1024)

export const directShareAction = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('status') }),
  z.strictObject({ op: z.literal('start'), product_id: packId, pack_ids: z.array(packId).min(1).max(64) }),
  z.strictObject({ op: z.literal('receive'), token }),
  z.strictObject({ op: z.literal('apply_answer'), token }),
  z.strictObject({ op: z.enum(['use_webrtc', 'use_inline', 'stop']) })
])
export type DirectShareAction = z.infer<typeof directShareAction>
export type DirectShareCommand = { id: string; action: DirectShareAction }
export type DirectShareResult = { value: unknown } | { error: string }
