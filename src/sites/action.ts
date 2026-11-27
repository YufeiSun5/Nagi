import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { webUrl } from '../shared/contracts'
import { safeUrl, type Diagnostics } from '../browser/diagnostics'
import { visibleTargetQuery, type InputPrecondition, type Page, type VisibleTarget } from '../browser/page'
import { SlotError } from '../slots/write-gate'

const fields = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
export const receiptSchema = z.object({
  url: webUrl,
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
  request_fields: fields.optional(),
  response_fields: fields,
  timeout_ms: z.number().int().min(150).max(9000).default(4000)
})
type Receipt = z.infer<typeof receiptSchema>
const selector = z.string().trim().min(1).max(512)
export const inputPreconditionSchema = z.object({ selector, value: z.string().max(2000) })
export const visibleTargetSchema = z.object({ selector: selector.optional(), text: z.string().trim().min(1).max(2000),
  role: z.enum(['button', 'link', 'tab', 'menuitem', 'heading']).optional(),
  within: z.union([
    z.object({ row_selector: selector, cell_selector: selector, cell_text: z.string().trim().min(1).max(2000) }).strict(),
    z.object({ anchor: z.object({ selector, text: z.string().trim().min(1).max(2000) }).strict(), fence_selector: selector }).strict()
  ]).optional()
}).refine(value => value.selector || value.role)

type UIEffect = { selector: string; text: string } | { target: VisibleTarget; hash?: string; origin?: string }

export async function matchesVisibleEffect(page: Page, effect: UIEffect, frameId?: string) {
  if ('selector' in effect) return await textAt(page, effect.selector, frameId) === effect.text
  const expression = `(() => {
    if (${JSON.stringify(effect.origin ?? null)} && location.origin !== ${JSON.stringify(effect.origin ?? null)}) return false
    if (${JSON.stringify(effect.hash ?? null)} && location.hash !== ${JSON.stringify(effect.hash ?? null)}) return false
    return ${visibleTargetQuery(effect.target)}.length === 1
  })()`
  return frameId ? page.evaluateInFrame<boolean>(frameId, expression) : page.evaluate<boolean>(expression)
}

function matches(record: unknown, expected: Record<string, unknown>) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false
  const actual = record as Record<string, unknown>
  return Object.entries(expected).every(([key, value]) => Object.hasOwn(actual, key) && actual[key] === value)
}

export async function textAt(page: Page, selector: string, frameId?: string): Promise<string | null> {
  const expression = `(() => {
    const nodes = [...document.querySelectorAll(${JSON.stringify(selector)})].filter(e => e.getClientRects().length)
    return nodes.length === 1 ? nodes[0].innerText.trim() : null
  })()`
  return frameId ? page.evaluateInFrame(frameId, expression) : page.evaluate(expression)
}

export async function observeClick(page: Page, diagnostics: Diagnostics, selector: string | VisibleTarget, frameId?: string,
  receipt?: Receipt, ui?: UIEffect, privateSubmit?: () => Promise<void>, onDispatch?: () => void, requireInput?: InputPrecondition,
  readyTimeoutMs = 0, beforeAttempt?: () => Promise<void>) {
  if (!receipt && !ui) throw new SlotError('effect_required', 'Specify the expected UI or network effect.')
  if (receipt && !Object.keys(receipt.response_fields).length) {
    throw new SlotError('receipt_fields_required', 'Provide at least one expected business response field.')
  }
  const frame = frameId ?? (await page.frameList())[0]?.id
  const action_id = randomUUID()
  let after = diagnostics.cursor
  if (ui && await matchesVisibleEffect(page, ui, frameId)) {
    return { action_id, status: 'effect_already_present' as const, dispatched: false }
  }
  if (privateSubmit) {
    after = diagnostics.cursor
    await privateSubmit()
  } else {
    // [伪代码-1] 只在原文档、原点击尚未派发时等待原目标就绪。
    // 原理：底层 click 在派发鼠标事件前回调。进入该边界后，任何结果不确定都沿原动作收据处理。
    const stamp = readyTimeoutMs ? page.observationStamp() : undefined
    const deadline = performance.now() + readyTimeoutMs
    let armed = false
    let waitingForTarget = false
    for (;;) {
      if (stamp) {
        const current = page.observationStamp()
        if (current.navigation !== stamp.navigation || current.privacy !== stamp.privacy || current.url !== stamp.url)
          throw new SlotError('document_changed', 'The target document changed before dispatch.')
        if (page.dialog() || page.state().site_notice?.blocking)
          throw new SlotError('site_action_blocked', 'The current page requires attention.')
      }
      await beforeAttempt?.()
      if (waitingForTarget && ui && await matchesVisibleEffect(page, ui, frameId)) {
        return { action_id, status: 'effect_already_present' as const, dispatched: false }
      }
      try {
        await page.click(selector, frameId, () => { armed = true; after = diagnostics.cursor; onDispatch?.() }, requireInput)
        break
      } catch (error) {
        if (armed) return { action_id, status: 'timeout_unknown' as const, dispatched: true, cursor: after }
        if (!(error instanceof SlotError) || error.code !== 'target_not_interactable' ||
            performance.now() >= deadline) throw error
        await delay(Math.min(300, deadline - performance.now()))
        waitingForTarget = true
      }
    }
  }
  const deadline = Date.now() + (receipt?.timeout_ms ?? 4000)
  const endpoint = receipt ? safeUrl(receipt.url) : undefined
  let uiChanged = !ui
  let confirmedRequest: string | undefined
  let responseStatus: number | undefined
  do {
    if (page.state().site_notice?.code === 'session_expired') {
      return { action_id, status: 'result_unknown' as const, dispatched: true, cursor: after, detail: 'session_expired' }
    }
    if (ui && !uiChanged) uiChanged = await matchesVisibleEffect(page, ui, frameId).catch(() => false)
    if (receipt && !confirmedRequest) {
      const snapshot = diagnostics.query(after, 1200, page.id)
      if (snapshot.truncated) break
      const started = snapshot.events.filter((event) => event.kind === 'request' &&
        event.url === endpoint && event.method === receipt.method && event.frame_id === frame &&
        (!receipt.request_fields || matches(page.requestJson(event.request_id!), receipt.request_fields)))
      if (started.length > 1) {
        return { action_id, status: 'ambiguous_receipt' as const, dispatched: true, cursor: after }
      }
      const requestId = started[0]?.request_id
      const response = snapshot.events.find((event) => event.kind === 'response' && event.request_id === requestId)
      const ending = snapshot.events.find((event) => event.kind === 'finished' && event.request_id === requestId)
      const failed = snapshot.events.find((event) => event.kind === 'failed' && event.request_id === requestId)
      if (failed || (response?.status && response.status >= 400)) {
        return { action_id, status: 'failed' as const, dispatched: true, cursor: after,
          request_id: requestId, http_status: response?.status, detail: failed?.message }
      }
      if (requestId && response && ending) {
        const captured = await page.responseBody(requestId, 65536, privateSubmit ? diagnostics : undefined)
        if (captured.status !== 'available' || captured.truncated || captured.encoding !== 'utf8') break
        let payload: unknown
        try { payload = JSON.parse(captured.body ?? '') } catch { break }
        if (!matches(payload, receipt.response_fields)) {
          return { action_id, status: 'receipt_mismatch' as const, dispatched: true, cursor: after,
            request_id: requestId, http_status: response.status }
        }
        confirmedRequest = requestId
        responseStatus = response.status
      }
    }
    if (uiChanged && (!receipt || confirmedRequest)) return {
      action_id, status: receipt ? 'receipt_confirmed' as const : 'ui_changed' as const, dispatched: true,
      cursor: after, request_id: confirmedRequest, http_status: responseStatus,
      ui_changed: ui ? uiChanged : undefined
    }
    await delay(50)
  } while (Date.now() < deadline)
  return { action_id, status: 'timeout_unknown' as const, dispatched: true, cursor: after,
    request_id: confirmedRequest, ui_changed: ui ? uiChanged : undefined }
}
