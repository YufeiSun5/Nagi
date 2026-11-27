import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { Diagnostics } from '../browser/diagnostics'
import type { Page } from '../browser/page'
import { SlotError } from '../slots/write-gate'
import { observeClick, receiptSchema, textAt } from './action'
import { editorIdentity, readMonaco } from './monaco'

export const objectLocator = z.object({
  opener: z.string().min(1).max(512),
  frame_name: z.string().min(1).max(128),
  frame_url: z.url({ protocol: /^https?$/ }),
  object_id: editorIdentity.shape.object_id,
  identity_selector: editorIdentity.shape.identity_selector
})
export const saveRequest = z.object({
  editor: editorIdentity,
  open: objectLocator,
  save_selector: z.string().min(1).max(512),
  close_selector: z.string().min(1).max(512),
  expected_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  receipt: receiptSchema
})
type Location = z.infer<typeof objectLocator>

const matchingFrames = async (page: Page, location: Location) => {
  const url = new URL(location.frame_url)
  const expected = url.origin + url.pathname
  return (await page.frameList()).filter((frame) => frame.name === location.frame_name && frame.url === expected)
}

export async function openObject(page: Page, location: Location, ignoredFrames: Set<string> = new Set()) {
  const previous = new Set((await matchingFrames(page, location)).map((frame) => frame.id))
  if ([...previous].some((id) => !ignoredFrames.has(id))) {
    throw new SlotError('object_already_open', 'A matching editor frame already exists. Close it before opening a fresh one.')
  }
  await page.click(location.opener)
  const stop = Date.now() + 6000
  do {
    const frames = (await matchingFrames(page, location)).filter((frame) => !previous.has(frame.id))
    if (frames.length > 1) throw new SlotError('editor_frame_not_unique', 'Multiple new editor frames match this object.')
    if (frames.length === 1) {
      const [frame] = frames
      const observed = await textAt(page, location.identity_selector, frame.id).catch(() => null)
      if (observed === location.object_id) {
        return { status: 'object_opened' as const, object_id: observed, frame_id: frame.id, frame_url: frame.url }
      }
    }
    await delay(75)
  } while (Date.now() < stop)
  return { status: 'timeout_unknown' as const, object_id: location.object_id }
}

export async function saveAndVerify(page: Page, diagnostics: Diagnostics, request: z.infer<typeof saveRequest>) {
  const { editor, open, receipt } = request
  if (editor.object_id !== open.object_id || editor.identity_selector !== open.identity_selector ||
    !(await matchingFrames(page, open)).some((frame) => frame.id === editor.frame_id)) {
    throw new SlotError('editor_object_mismatch', 'The current editor and requested reopen object disagree.')
  }
  if (!Object.values(receipt.request_fields ?? {}).includes(editor.object_id) ||
    !Object.values(receipt.response_fields).includes(editor.object_id)) {
    throw new SlotError('receipt_object_required', 'The expected request and response must include the exact object identity.')
  }
  const before = await readMonaco(page, editor)
  if (before.sha256 !== request.expected_sha256) throw new SlotError('editor_baseline_drift', 'The source changed before saving.')
  const result = await observeClick(page, diagnostics, request.save_selector, editor.frame_id, receipt)
  if (result.status !== 'receipt_confirmed') return { ...result, object_id: editor.object_id }
  await page.click(request.close_selector)
  const deadline = Date.now() + 3000
  while ((await page.frameList()).some((frame) => frame.id === editor.frame_id)) {
    if (Date.now() >= deadline) return { ...result, status: 'saved_close_unverified', object_id: editor.object_id }
    await delay(50)
  }
  const opened = await openObject(page, open)
  if (opened.status !== 'object_opened') return { ...result, status: 'saved_reopen_unverified', object_id: editor.object_id }
  const newEditor = { ...editor, frame_id: opened.frame_id }
  const until = Date.now() + 4000
  let after: Awaited<ReturnType<typeof readMonaco>> | undefined
  let reason: string | undefined
  do {
    try {
      after = await readMonaco(page, newEditor)
      break
    } catch (error) {
      reason = error instanceof SlotError ? error.code : 'editor_read_failed'
      if (!['frame_context_missing', 'editor_asset_not_unique', 'editor_registry_unavailable', 'editor_registration_pending'].includes(reason)) {
        break
      }
      await delay(70)
    }
  } while (Date.now() < until)
  return { ...result, status: after?.sha256 === before.sha256 ? 'persisted' : 'saved_readback_unverified',
    object_id: editor.object_id, frame_id: opened.frame_id, previous_frame_id: editor.frame_id,
    expected_sha256: before.sha256, observed_sha256: after?.sha256, reason: after ? undefined : reason }
}
