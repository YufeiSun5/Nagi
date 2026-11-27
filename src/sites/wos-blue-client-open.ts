import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { Page } from '../browser/page'
import { SlotError } from '../slots/write-gate'
import { blueDesktopCardGuard, readBlueClientRuntime } from './wos-blue-client-runtime'
import { blueClientOpenAuthority, blueClientOpenReceipt, sameBlueClientOpenMount, verifyBlueCapturePage } from './wos-published-call'

const frameId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const sha256 = z.string().regex(/^[a-f0-9]{64}$/)
const timestamp = z.number().int().positive()
const beforeSchema = z.strictObject({
  desktopFrameId: frameId, desktopDocumentId: sha256, cardNodeId: sha256,
  cardMatchedCount: z.literal(1), observedAt: timestamp
})
const dispatchSchema = z.strictObject({
  actionId: z.uuid(), mode: z.literal('native-center-click'), status: z.literal('dispatched'), dispatchedAt: timestamp
})
const response = z.object({ status: z.literal('pass'), authority: blueClientOpenAuthority })
const authorization = z.discriminatedUnion('phase', [
  response.extend({ phase: z.literal('unclaimed') }),
  response.extend({ phase: z.literal('claimed') }),
  response.extend({ phase: z.literal('dispatched'), before: beforeSchema, dispatch: dispatchSchema }),
  response.extend({ phase: z.literal('verified'), desktop_open: blueClientOpenReceipt })
])

type Host = (mode: 'authorize' | 'claim' | 'record-dispatch' | 'complete', body?: object) => Promise<unknown>
type OpenRequest = { client_resource: string; screen_id: string; operation_id: string; action: 'open' | 'observe' }

export function blueClientOpenBlocked() {
  return new SlotError('wos_blue_client_open_unverified', 'The registered desktop card or native opening receipt could not be verified.')
}

export async function runBlueClientOpen(page: Page, origin: string, request: OpenRequest, host: Host,
  checkIdentity: () => Promise<void>) {
  await checkIdentity()
  const permit = authorization.parse(await host('authorize'))
  const { authority } = permit
  const { operation_id: operationId } = request
  if (authority.blue_runtime.client.resource !== request.client_resource ||
      authority.blue_runtime.screen.id !== request.screen_id) throw blueClientOpenBlocked()

  const observe = () => readBlueClientRuntime(page, origin, authority.blue_runtime)
  type Runtime = Extract<Awaited<ReturnType<typeof observe>>, { status: 'blue-runtime-observed' }>
  const verify = async (runtime: Runtime) => verifyBlueCapturePage(page, {
    ...authority, desktop_page_id: page.id, document_id: runtime.screen.frame_id
  }, origin)
  const verified = (raw: unknown) => {
    const receipt = blueClientOpenReceipt.parse(raw)
    if (receipt.operation_id !== operationId) throw blueClientOpenBlocked()
    return { status: 'verified' as const, operationId, observedOpen: true,
      evidence: receipt.evidence, after: receipt.after }
  }
  let original: { before: z.infer<typeof beforeSchema>; dispatch: z.infer<typeof dispatchSchema> } | undefined
  if (permit.phase === 'dispatched') {
    original = permit
  } else {
    const current = await observe()
    if (current.status === 'blue-runtime-observed') {
      const mount = await verify(current)
      await checkIdentity()
      if (permit.phase === 'verified' &&
          sameBlueClientOpenMount(permit.desktop_open.after, mount, current.screen.frame_id)) return verified(permit.desktop_open)
      return { status: 'already-selected' as const, operationId, observedOpen: false, ...mount,
        documentId: current.screen.frame_id }
    }
    if (permit.phase !== 'unclaimed' || request.action === 'observe') {
      await checkIdentity()
      return { status: permit.phase === 'claimed' ? 'dispatch-unconfirmed' : 'desktop-card-observed',
        operationId, observedOpen: false }
    }

    const readCard = async () => {
      const desktopDocumentId = await page.visibleFrameNodeIdentity(current.desktop_frame_id, 'body')
      const cardNodeId = await page.visibleFrameNodeIdentity(current.desktop_frame_id, current.card.selector)
      return { desktopDocumentId, cardNodeId }
    }
    const before = beforeSchema.parse({ ...await readCard(), desktopFrameId: current.desktop_frame_id,
      cardMatchedCount: 1, observedAt: Date.now() })
    await checkIdentity()
    // A lost receipt can be examined by observe. A claimed operation cannot click a second time.
    const claim = z.object({ status: z.literal('pass'), phase: z.literal('claimed'), action_id: z.uuid() })
      .parse(await host('claim', before))
    await checkIdentity()
    const card = await readCard()
    if (before.desktopDocumentId !== card.desktopDocumentId || before.cardNodeId !== card.cardNodeId) throw blueClientOpenBlocked()
    await page.click(current.card.selector, before.desktopFrameId, undefined, undefined,
      blueDesktopCardGuard(authority.blue_runtime, origin))
    const dispatch = { actionId: claim.action_id, mode: 'native-center-click' as const,
      status: 'dispatched' as const, dispatchedAt: Date.now() }
    z.object({ status: z.literal('pass'), phase: z.literal('dispatched') }).parse(await host('record-dispatch', dispatch))
    original = { before, dispatch }
  }

  const { before, dispatch } = original
  const deadline = Math.min(Date.now() + (request.action === 'open' ? 8000 : 1000), dispatch.dispatchedAt + 60_000)
  while (Date.now() < deadline) {
    const current = await observe().catch(error => {
      if (error instanceof SlotError && ['wos_blue_runtime_desktop_client_unverified', 'wos_blue_runtime_public_screen_unverified']
        .includes(error.code)) return undefined
      throw error
    })
    if (current?.status === 'blue-runtime-observed') {
      const mount = await verify(current)
      const after = { ...mount, documentId: current.screen.frame_id, observedAt: Date.now() }
      if (after.desktopFrameId !== before.desktopFrameId || after.desktopDocumentId !== before.desktopDocumentId)
        throw blueClientOpenBlocked()
      if (after.observedAt > dispatch.dispatchedAt) {
        await checkIdentity()
        const result = z.object({ status: z.literal('pass'), phase: z.literal('verified'), desktop_open: blueClientOpenReceipt })
          .parse(await host('complete', after))
        if (result.desktop_open.after.observedAt !== after.observedAt ||
            !sameBlueClientOpenMount(result.desktop_open.after, mount, current.screen.frame_id)) throw blueClientOpenBlocked()
        return verified(result.desktop_open)
      }
    }
    await delay(200)
  }
  return { status: 'pending' as const, operationId, observedOpen: false, dispatch }
}
