import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { Page } from '../browser/page'
import type { StateCheck, StateFilter, StateGuard } from '../browser/page-state-world'
import type { Diagnostics } from '../browser/diagnostics'
import { SlotError } from '../slots/write-gate'

const bounded = z.string().trim().min(1).max(160)
export const stateQuery = z.object({
  region: bounded.optional(), role: bounded.optional(), name: bounded.optional(), record: bounded.optional(),
  field: bounded.optional(), include_value: z.boolean().optional(), after: bounded.optional(),
  limit: z.number().int().min(1).max(120).optional(), max_text: z.number().int().min(1).max(160).optional()
})
const check = z.object({ query: stateQuery, equals: z.string().max(160).optional(), absent: z.literal(true).optional() })
  .refine(value => !value.absent || value.equals === undefined)
const outcome = z.object({
  id: bounded, result: z.enum(['success', 'business_rejected']),
  all: z.array(check).min(1).max(5), read: stateQuery.optional()
})
export const stateOutcomes = z.array(outcome).min(1).max(4)
  .refine(entries => new Set(entries.map(entry => entry.id)).size === entries.length)
const timeout = z.number().int().min(100).max(9000).default(2500)
export const stateAction = z.object({ ref: bounded, outcomes: stateOutcomes.optional(), timeout_ms: timeout })
export const stateResume = z.object({ action_id: z.uuid(), timeout_ms: timeout })
export const stateFlow = z.object({
  steps: z.array(z.object({ target: stateQuery, outcomes: stateOutcomes, timeout_ms: timeout })).min(1).max(4)
})

type Item = { role: string; name: string; status: string; value?: string; ref?: string; record?: string }
type Result = { status: string; document?: string; version?: string; items: Item[]; truncated?: boolean;
  regions?: { name: string; ref: string; kind: string }[] }
type Outcome = z.infer<typeof outcome>
type Pending = { frame: string; document: string; outcomes: Outcome[]; eligible: boolean[];
  after: number; action_ms: number; expires: number }

const pendingByPage = new WeakMap<Page, Map<string, Pending>>()

export async function stateFrame(page: Page, frameId?: string) {
  const frame = await page.observationFrame(frameId)
  if (!frame) throw new SlotError('frame_unobservable', 'The page has no observable frame.')
  return frame
}

export async function queryState(page: Page, frame: string, filter: StateFilter = {}, guard?: StateGuard) {
  if (!page.state().ready) return { status: 'loading', frame_id: frame, items: [], regions: [] } satisfies Result & { frame_id: string }
  const response = await page.documentState<Result | { code: string }>(frame, guard ? 'guard' : 'query', guard ? { guard, filter } : filter)
  if ('code' in response) throw new SlotError(response.code, 'The approved WOS property target could not be identified.')
  const redact = (value?: string) => value === undefined ? undefined : page.sanitizeStateText(value)
  return { ...response, frame_id: frame,
    items: response.items.map(item => ({ ...item, name: redact(item.name)!, value: redact(item.value), record: redact(item.record) })),
    regions: response.regions?.map(region => ({ ...region, name: redact(region.name)! })) }
}

async function evaluateOutcomes(page: Page, frame: string, expected: Outcome[]) {
  const tests: StateCheck[] = expected.flatMap(entry => entry.all)
  const conditions = await page.documentState<{ document: string; matches: boolean[] }>(frame, 'checks', tests)
  let offset = 0
  return { document: conditions.document, matched: expected.map(entry => {
    const result = conditions.matches.slice(offset, offset + entry.all.length).every(Boolean)
    offset += entry.all.length
    return result
  }) }
}

async function verify(page: Page, actionId: string, pending: Pending, timeoutMs: number) {
  const base = { action_id: actionId, dispatched: true, after: pending.after, browser_action_ms: pending.action_ms }
  const deadline = performance.now() + timeoutMs
  do {
    const now = await evaluateOutcomes(page, pending.frame, pending.outcomes).catch(() => undefined)
    if (!now || now.document !== pending.document) return { ...base, status: 'outcome_unknown' as const }
    const hits = []
    for (const [index, matches] of now.matched.entries()) {
      if (!matches) pending.eligible[index] = true
      else if (pending.eligible[index]) hits.push(pending.outcomes[index])
    }
    if (hits.length > 1) return { ...base, status: 'outcome_unknown' as const }
    if (hits.length === 1) {
      const match = hits[0]
      const read = match.read ? await queryState(page, pending.frame, match.read).catch(() => undefined) : undefined
      if (match.read && read?.document !== pending.document) return { ...base, status: 'outcome_unknown' as const }
      return { ...base, status: match.result, outcome: match.id, evidence: { conditions_met: match.all.length }, read }
    }
    await delay(30)
  } while (performance.now() < deadline)
  return { ...base, status: 'timeout' as const }
}

export async function actOnState(page: Page, journal: Diagnostics, frame: string,
  args: Omit<z.infer<typeof stateAction>, 'ref'> & { ref: string | StateGuard },
  recheck?: () => Promise<void>) {
  const started = performance.now()
  const actionId = randomUUID()
  const initial = args.outcomes ? await evaluateOutcomes(page, frame, args.outcomes) : undefined
  let after = journal.cursor
  let attempted = false
  try {
    await recheck?.()
    await page.clickStateReference(frame, args.ref, () => { after = journal.cursor; attempted = true })
  } catch (error) {
    if (!attempted) throw error
    return { action_id: actionId, status: 'outcome_unknown' as const, dispatched: null, after }
  }
  const action_ms = performance.now() - started
  if (!initial || !args.outcomes) return { action_id: actionId, status: 'dispatched' as const, dispatched: true,
    after, browser_action_ms: action_ms }
  const pending = { frame, document: initial.document, outcomes: args.outcomes, eligible: initial.matched.map(v => !v),
    after, action_ms, expires: Date.now() + 90_000 }
  const result = await verify(page, actionId, pending, args.timeout_ms)
  if (result.status === 'timeout') {
    let actions = pendingByPage.get(page)
    if (!actions) pendingByPage.set(page, actions = new Map())
    for (const [key, value] of actions) if (value.expires < Date.now()) actions.delete(key)
    if (actions.size >= 32) actions.delete(actions.keys().next().value!)
    actions.set(actionId, pending)
  }
  return result
}

export async function resumeState(page: Page, args: z.infer<typeof stateResume>) {
  const actions = pendingByPage.get(page)
  const pending = actions?.get(args.action_id)
  if (!pending || pending.expires < Date.now()) throw new SlotError('action_unavailable', 'This page has no pending observation with that ID.')
  const result = await verify(page, args.action_id, pending, args.timeout_ms)
  if (result.status !== 'timeout') actions?.delete(args.action_id)
  return result
}

export async function runStateFlow(page: Page, journal: Diagnostics, frame: string, args: z.infer<typeof stateFlow>) {
  const steps = []
  for (const [index, step] of args.steps.entries()) {
    const target = await queryState(page, frame, { ...step.target, after: undefined, limit: 2 })
    const ref = target.status === 'ready' && target.items.length === 1 && target.items[0].ref
    if (!ref) return { status: 'target_unavailable', step: index + 1, reason: target.status, steps }
    let result
    try { result = await actOnState(page, journal, frame, { ...step, ref }) }
    catch (error) {
      if (!(error instanceof SlotError)) throw error
      return { status: 'target_unavailable', step: index + 1, reason: error.code, steps }
    }
    steps.push(result)
    if (result.status !== 'success') return { status: result.status, step: index + 1, steps }
  }
  return { status: 'success', steps }
}
