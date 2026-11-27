import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { Diagnostics } from '../browser/diagnostics'
import type { Page } from '../browser/page'
import { SlotError } from '../slots/write-gate'
import { receiptSchema } from './action'
import { baselineHash, businessMethodName, editorDiscovery, inspectEditor, prepareWorkerSave, probeEditor, type EditorAuthority } from './editor-probe'
import { sha256 } from './monaco'
import { backendMethod, workerVersion } from './wos-backend-editor'

const id = z.string().min(1).max(512)
const legacySaveReceipt = z.object({
  engine: z.literal('monaco'), object_id: z.literal('onCreate'), fixture: z.literal('INagiEditorProbe'),
  operation: z.literal('comment-save-verify'), calculation_guid: z.uuid(), operation_id: id,
  baseline_sha256: baselineHash, baseline_bytes: z.number().int().nonnegative().max(8192),
  candidate_sha256: baselineHash, candidate_bytes: z.number().int().nonnegative().max(8192),
  save_selector: z.string().min(1).max(512), receipt: receiptSchema.optional()
})
const businessSaveReceipt = legacySaveReceipt.extend({
  object_id: businessMethodName, fixture: z.literal('nonproduction-business-method'),
  operation: z.literal('business-method-save'), operation_id: z.uuid(), worker_version: z.literal('0'),
  baseline_bytes: z.number().int().nonnegative().max(524_288), candidate_bytes: z.number().int().nonnegative().max(524_288),
  restore_original_empty: z.literal(true).optional(), save_selector: z.literal('.wos-editor-save')
})
export const workerSaveReceipt = z.discriminatedUnion('operation', [legacySaveReceipt, businessSaveReceipt]).refine(authority => {
  if (authority.operation !== 'business-method-save') return true
  if (authority.candidate_bytes > 0) return !authority.restore_original_empty
  return authority.restore_original_empty === true && authority.object_id === 'onCreate' &&
    authority.candidate_sha256 === sha256('') && authority.baseline_bytes > 0
})
export const workerSaveExpected = z.strictObject({
  calculation_guid: z.uuid(), method: backendMethod, worker_version: workerVersion,
  baseline_sha256: baselineHash, baseline_bytes: z.number().int().nonnegative().max(524_288),
  candidate_sha256: baselineHash, candidate_bytes: z.number().int().nonnegative().max(524_288),
  revision: z.number().int().positive().optional(), document: baselineHash.optional()
})
const expectedSave = workerSaveExpected.optional()
export const workerSaveInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('apply-save'), editor: probeEditor, candidate_text: z.string().max(524_288), expected: expectedSave }),
  z.object({ action: z.literal('observe'), expected: expectedSave }),
  z.object({ action: z.literal('verify-closed'), expected: expectedSave }),
  z.object({ action: z.literal('verify-reopened'), editor: editorDiscovery.required({ frame_id: true }), expected: expectedSave })
])
export type WorkerSaveAuthority = z.infer<typeof workerSaveReceipt>
type Binding = { task_path: string; session: string; owner: string }
type Attempt = {
  authority: WorkerSaveAuthority; binding: Binding; page_id: string; frame_id: string
  stage: 'reserved' | 'dispatched' | 'unknown' | 'closed' | 'persisted'
  after?: number; save_dispatched: boolean | null; reopened_frame_id?: string; model_identity?: string
  worker_version?: string; revision?: number; reopened_document?: string
}

const attempts = new Map<string, Promise<unknown>>()

function commentsOnly(source: string) {
  let rest = source.trimStart()
  while (rest) {
    if (rest.startsWith('//')) {
      const end = rest.search(/[\r\n\u2028\u2029]/)
      rest = end < 0 ? '' : rest.slice(end).trimStart()
    } else if (rest.startsWith('/*')) {
      const end = rest.indexOf('*/', 2)
      if (end < 0) return false
      rest = rest.slice(end + 2).trimStart()
    } else return false
  }
  return true
}

async function attemptPath(configPath: string, operationId: string) {
  const dir = join(dirname(configPath), 'worker-save-attempts')
  await mkdir(dir, { mode: 0o700 })
    .catch(error => { if (error.code !== 'EEXIST') throw error })
  const stat = await lstat(dir)
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) {
    throw new SlotError('worker_save_journal_unavailable', 'The save journal must be a private local directory.')
  }
  return join(dir, sha256(operationId) + '.json')
}

async function load(path: string) {
  try { return JSON.parse(await readFile(path, 'utf8')) as Attempt }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new SlotError('worker_save_journal_unavailable', 'The recorded save cannot be verified.')
  }
}

async function reserve(path: string, state: Attempt) {
  try {
    const file = await open(path, 'wx', 0o600)
    try { await file.writeFile(JSON.stringify(state)); await file.sync() } finally { await file.close() }
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}

async function update(path: string, state: Attempt) {
  const temporary = path + '.' + randomUUID()
  try { await writeFile(temporary, JSON.stringify(state), { flag: 'wx', mode: 0o600 }); await rename(temporary, path) }
  finally { await rm(temporary, { force: true }) }
}

function matches(value: unknown, fields: object) {
  return value !== null && typeof value === 'object' && Object.entries(fields).every(([key, expected]) =>
    Object.hasOwn(value, key) && (value as Record<string, unknown>)[key] === expected)
}

async function readReceipt(page: Page, diagnostics: Diagnostics, state: Attempt) {
  const receipt = state.authority.receipt
  if (!receipt || state.after === undefined || state.page_id !== page.id) return 'save_outcome_unknown'
  const { events, truncated } = diagnostics.query(state.after, 1200, page.id)
  const expected = new URL(receipt.url)
  const requests = events.filter(event => event.kind === 'request' && event.frame_id === state.frame_id &&
    event.method === receipt.method && event.url === expected.origin + expected.pathname && event.request_id &&
    matches(page.requestJson(event.request_id), receipt.request_fields ?? {}))
  if (requests.length > 1 || truncated) return 'save_outcome_unknown'
  const request = requests[0]?.request_id
  if (!request) return 'save_pending'
  if (events.some(event => event.request_id === request && (event.kind === 'failed' ||
      (event.kind === 'response' && (event.status ?? 0) >= 400)))) return 'save_outcome_unknown'
  if (!events.some(event => event.request_id === request && event.kind === 'finished')) return 'save_pending'
  try {
    const body = await page.responseBody(request, 65536)
    if (!body.truncated && body.encoding === 'utf8' && matches(JSON.parse(body.body ?? ''), receipt.response_fields)) {
      return 'save_receipt_confirmed'
    }
  } catch {}
  return 'save_outcome_unknown'
}

function discovery(authority: WorkerSaveAuthority, candidate = false, worker_version?: string): EditorAuthority {
  const source = { engine: 'monaco' as const, calculation_guid: authority.calculation_guid,
    baseline_sha256: candidate ? authority.candidate_sha256 : authority.baseline_sha256,
    baseline_bytes: candidate ? authority.candidate_bytes : authority.baseline_bytes }
  return authority.operation === 'business-method-save'
    ? { ...source, object_id: authority.object_id, operation: 'read-business-method', worker_version: authority.worker_version }
    : { ...source, object_id: authority.object_id, operation: 'read-undo-no-save', worker_version }
}

export async function runWorkerSave(page: Page, diagnostics: Diagnostics, origin: string, configPath: string,
  authority: WorkerSaveAuthority, binding: Binding, args: z.infer<typeof workerSaveInput>, recheck: () => Promise<void>) {
  const expected = args.expected
  if (authority.operation === 'business-method-save' && (!expected || expected.worker_version !== authority.worker_version ||
      (args.action === 'apply-save' && (!expected.document || !expected.revision)))) {
    throw new SlotError('worker_business_baseline_required', 'The business-method save must bind the independently verified source and native document.')
  }
  if (expected && (expected.calculation_guid !== authority.calculation_guid || expected.method !== authority.object_id ||
      expected.baseline_sha256 !== authority.baseline_sha256 || expected.baseline_bytes !== authority.baseline_bytes ||
      expected.candidate_sha256 !== authority.candidate_sha256 || expected.candidate_bytes !== authority.candidate_bytes)) {
    throw new SlotError('worker_save_target_mismatch', 'The host-approved save does not match the requested calculation, method, or source hashes.')
  }
  const path = await attemptPath(configPath, authority.operation_id)
  const previous = attempts.get(path)
  if (previous) throw new SlotError('worker_save_busy', 'This operation already has a request in flight.')
  const operation = (async () => {
    const fields = { operation_id: authority.operation_id, calculation_guid: authority.calculation_guid, method: authority.object_id,
      baseline_sha256: authority.baseline_sha256, candidate_sha256: authority.candidate_sha256 }
    const meta = (record: Attempt) => ({ ...fields, frame_id: record.frame_id, after: record.after,
      save_dispatched: record.save_dispatched, utf8_bytes: authority.candidate_bytes, worker_version: record.worker_version })
    let current = await load(path)
    if (current && (JSON.stringify(current.authority) !== JSON.stringify(authority) ||
        JSON.stringify(current.binding) !== JSON.stringify(binding) || (expected && current.worker_version !== expected.worker_version))) {
      throw new SlotError('worker_save_operation_mismatch', 'The operation ID is bound to a different approved attempt.')
    }
    if (args.action === 'apply-save') {
      if (current) return { ...meta(current), status: 'already_claimed' }
      if ((authority.operation === 'comment-save-verify' && !commentsOnly(args.candidate_text)) ||
          sha256(args.candidate_text) !== authority.candidate_sha256 ||
          Buffer.byteLength(args.candidate_text) !== authority.candidate_bytes || authority.candidate_sha256 === authority.baseline_sha256) {
        throw new SlotError('worker_candidate_unverified', 'The candidate does not meet the frozen source and operation scope.')
      }
      current = { authority, binding, page_id: page.id, frame_id: args.editor.frame_id, stage: 'reserved', save_dispatched: null,
        worker_version: expected?.worker_version }
      const state = current
      let issued = false
      await recheck()
      if (!await reserve(path, state)) return { ...fields, status: 'already_claimed', save_dispatched: null }
      try {
        await prepareWorkerSave(page, origin, args.editor, discovery(authority, false, state.worker_version), args.candidate_text,
          authority.save_selector, recheck, () => { issued = true; state.after = diagnostics.cursor }, expected)
      } catch (error) {
        state.stage = 'unknown'
        state.save_dispatched = issued ? null : false
        await update(path, state)
        return { ...meta(state), status: issued ? 'save_outcome_unknown' : 'candidate_or_save_unverified',
          reason: error instanceof SlotError ? error.code : 'editor_operation_failed' }
      }
      state.stage = 'dispatched'
      state.save_dispatched = true
      await update(path, state)
      const observed = await readReceipt(page, diagnostics, state)
      return { ...meta(state), status: observed === 'save_receipt_confirmed' ? observed : 'save_dispatched' }
    }
    if (!current) throw new SlotError('worker_save_operation_unavailable', 'No save attempt has been registered with this ID.')
    await recheck()
    if (args.action === 'observe') {
      const status = current.stage === 'closed' || current.stage === 'persisted' ? current.stage :
        await readReceipt(page, diagnostics, current)
      return { ...meta(current), status, reopened_frame_id: current.reopened_frame_id,
        model_identity: current.model_identity, revision: current.revision, reopened_document: current.reopened_document,
        observed_sha256: status === 'persisted' ? authority.candidate_sha256 : undefined }
    }
    if (args.action === 'verify-closed') {
      if (current.stage === 'closed' || current.stage === 'persisted') return { ...meta(current), status: current.stage }
      if (current.save_dispatched === false || current.page_id !== page.id || !page.state().ready ||
          (await page.frameList()).some(frame => frame.id === current!.frame_id)) {
        throw new SlotError('worker_close_unverified', 'The original worker has not been proven closed in its original page.')
      }
      current.stage = 'closed'
      await update(path, current)
      return { ...meta(current), status: 'closed' }
    }
    if (!['closed', 'persisted'].includes(current.stage) || args.editor.frame_id === current.frame_id) {
      throw new SlotError('worker_reopen_unverified', 'Record a real close, then provide the new native worker frame.')
    }
    const opened = await inspectEditor(page, origin, args.editor, discovery(authority, true, current.worker_version))
    await recheck()
    current.stage = 'persisted'
    current.reopened_frame_id = opened.frame_id
    current.model_identity = opened.model_identity
    current.revision = typeof opened.revision === 'number' ? opened.revision : undefined
    current.reopened_document = opened.document
    await update(path, current)
    return { ...meta(current), status: 'persisted', reopened_frame_id: opened.frame_id, model_identity: opened.model_identity, observed_sha256: opened.sha256,
      revision: current.revision, reopened_document: current.reopened_document, save_receipt: await readReceipt(page, diagnostics, current) }
  })()
  attempts.set(path, operation)
  try { return await operation } finally { attempts.delete(path) }
}
