import { z } from 'zod'
import { safeUrl } from '../browser/diagnostics'
import { pageTarget, webUrl } from '../shared/contracts'
import type { Slots } from '../slots/service'
import { SlotError } from '../slots/write-gate'

const request = z.object({
  url: webUrl.optional(),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']).optional(),
  request_id: z.string().min(1).max(200).optional()
}).refine(value => value.url || value.request_id)
const body = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('text'), max_bytes: z.number().int().min(1).max(16384).default(4096) }),
  z.object({ mode: z.literal('fields'), fields: z.array(z.string().min(1).max(80)).min(1).max(16) })
])
const query = pageTarget.extend({
  frame_id: z.string().min(1).max(128).optional(),
  after: z.number().int().nonnegative().default(0),
  dom: z.object({ selector: z.string().trim().min(1).max(512),
    max_text: z.number().int().min(0).max(4000).default(1500),
    max_controls: z.number().int().min(0).max(24).default(12) }).optional(),
  request: request.optional(),
  body: body.optional()
}).refine(value => (value.dom || value.request) && (!value.body || value.request))

export const observePagesSchema = z.object({ queries: z.array(query).min(1).max(12) })

type Query = z.infer<typeof query>
async function observePage(slots: Slots, args: Query) {
  const target = { slot_id: args.slot_id, page_id: args.page_id }
  let cursor = 0
  const unavailable = (status: string) => ({ ...target, cursor, status, pending: true, truncated: false })
  try {
    const journal = slots.diagnostics(args.slot_id)
    cursor = journal.cursor
    const page = slots.page(args.slot_id, args.page_id)
    const before = page.observationStamp()
    if (!before.ready) return unavailable('page_not_ready')
    const snapshot = args.request && journal.query(args.after, 1200, page.id)
    const readNetwork = async () => {
      if (!args.request || !snapshot) return undefined
      const frame = await page.observationFrame(args.frame_id)
      if (!frame) return undefined
      const criteria = args.request
      const url = criteria.url && safeUrl(criteria.url)
      const currentRequests = new Map(snapshot.events.filter(event => event.kind === 'request' && event.request_id)
        .map(event => [event.request_id, event.seq]))
      const started = snapshot.events.findLast(event => event.kind === 'request' && event.frame_id === frame &&
        currentRequests.get(event.request_id) === event.seq && event.request_id &&
        page.requestBelongsToDocument(event.request_id, frame) &&
        (!url || event.url === url) && (!criteria.method || event.method === criteria.method) &&
        (!criteria.request_id || event.request_id === criteria.request_id))
      if (!started?.request_id) return undefined
      const id = started.request_id
      const matching = snapshot.events.filter(event => event.request_id === id && event.seq >= started.seq)
      const headers = matching.findLast(event => event.kind === 'response')
      const end = matching.findLast(event => event.kind === 'finished' || event.kind === 'failed')
      const state = end?.kind ?? (headers ? 'response' : 'pending')
      const details = { request_id: id, frame_id: frame, state, http_status: headers?.status }
      if (!args.body || state !== 'finished') return details
      const limit = args.body.mode === 'text' ? args.body.max_bytes : 32768
      const retained = await page.responseBody(id, limit)
      if (retained.status !== 'available') return { ...details, body: { status: retained.status } }
      const { bytes, truncated, encoding } = retained
      if (args.body.mode === 'text') return { ...details, body: { status: retained.status, bytes, truncated, encoding, text: retained.body } }
      const metadata = { bytes, truncated }
      if (truncated || encoding !== 'utf8') return { ...details, body: { ...metadata, status: 'fields_unavailable' } }
      try {
        const decoded: unknown = JSON.parse(retained.body)
        if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw new Error()
        const values = decoded as Record<string, unknown>
        const fields = Object.fromEntries(args.body.fields.flatMap(key => {
          const value = Object.hasOwn(values, key) ? values[key] : undefined
          return value === null || typeof value === 'boolean' || typeof value === 'number' ||
            (typeof value === 'string' && value.length <= 512) ? [[key, value]] : []
        }))
        return { ...details, body: { ...metadata, status: 'available', fields } }
      } catch {
        return { ...details, body: { ...metadata, status: 'fields_unavailable' } }
      }
    }
    const [dom, network] = await Promise.allSettled([
      args.dom ? page.inspect(args.dom.selector, args.frame_id, { text: args.dom.max_text, controls: args.dom.max_controls }) : undefined,
      readNetwork()
    ])
    try {
      if (slots.page(args.slot_id, args.page_id) !== page) return unavailable('page_changed')
    } catch { return unavailable('page_changed') }
    const after = page.observationStamp()
    if (before.privacy !== after.privacy) return unavailable('private_observation')
    if (before.navigation !== after.navigation || before.url !== after.url || !after.ready) return unavailable('frame_or_url_changed')
    if (dom.status === 'rejected') throw dom.reason
    if (network.status === 'rejected') throw network.reason
    const response = network.value && 'body' in network.value ? network.value.body : undefined
    return { ...target, site_notice: page.state().site_notice, cursor, status: 'observed', document: dom.value, request: network.value ?? (args.request ? null : undefined),
      pending: Boolean(args.request && (!network.value || ['pending', 'response'].includes(network.value.state))),
      truncated: Boolean((snapshot && snapshot.truncated) || dom.value?.truncated || (response && 'truncated' in response && response.truncated)) }
  } catch (error) {
    return unavailable(error instanceof SlotError ? error.code : 'observation_failed')
  }
}

export function observePages(slots: Slots, args: z.infer<typeof observePagesSchema>) {
  return Promise.all(args.queries.map(query => observePage(slots, query)))
}
