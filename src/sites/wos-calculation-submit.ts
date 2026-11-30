// 修改人：S01孙宇飞
// 任务包：wos4-artifacts/tasks/S01孙宇飞-20261122-异常报警私人蓝端/
import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { Page, VisibleTarget } from '../browser/page'
import type { Diagnostics } from '../browser/diagnostics'
import { SlotError } from '../slots/write-gate'
import { observeClick } from './action'
import { monacoDocument, monacoRegistrySource, sha256 } from './monaco'

const hash = z.string().regex(/^[a-f0-9]{64}$/)
const method = z.string().regex(/^[A-Za-z_][A-Za-z_0-9]{0,119}$/)
export const calculationSubmitAuthority = z.strictObject({
  releaseId: z.uuid(), modelGuid: z.uuid(), calculation: z.strictObject({
    id: z.string().regex(/^[1-9][0-9]{0,19}$/), guid: z.uuid(), name: z.string().min(1).max(160)
  }),
  workerVersion: z.string().regex(/^[0-9]{1,10}$/), note: z.string().min(1).max(256),
  sources: z.record(method, hash).refine(value => Object.hasOwn(value, 'onCreate') && Object.keys(value).length <= 24)
})
export type CalculationSubmitAuthority = z.infer<typeof calculationSubmitAuthority>
export const calculationSubmitTicket = z.strictObject({
  frameId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/), document: hash,
  cursor: z.number().int().nonnegative(), dispatchId: z.uuid()
})
type Ticket = z.infer<typeof calculationSubmitTicket>
const CREATE = '/api/v1/Create'
const WORKER = '/worker-space/index.html'
const DIALOG = '.el-dialog:has(.el-dialog__title)'
const FIELD = ':is(textarea, input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]))'
const VERSION_DIALOG = DIALOG + ':has(' + FIELD + ')'
const ACTIVE = '.model-function-list-item:is(.active,.is-active) .model-function-list-item-text'
const JOURNAL_LIMIT = 512
const CONFIRM: VisibleTarget = { selector: VERSION_DIALOG + ' .el-dialog__footer button', text: '确认',
  within: { anchor: { selector: '.el-dialog__title', text: '版本提交' }, fence_selector: VERSION_DIALOG } }
const INPUT = VERSION_DIALOG + ' ' + FIELD
const blocked = (code: string) => new SlotError('calculation_submit_' + code, 'The native calculation version action could not be verified.')
type Obj = Record<string, unknown>
const object = (value: unknown): Obj | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Obj : undefined

function fields(value: unknown) {
  const rows = object(value)?.keyValueList
  if (!Array.isArray(rows) || rows.length > 52) return
  const result = new Map<string, Obj>()
  for (const item of rows) {
    const key = object(item)?.key, field = object(object(item)?.value)
    if (typeof key !== 'string' || !field || result.has(key.toLowerCase())) return
    result.set(key.toLowerCase(), field)
  }
  return result
}

const transportId = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0

export function projectCalculationSubmit(raw: unknown, response: unknown, target: CalculationSubmitAuthority) {
  // [伪代码-3] 被动核对原计算提交请求和对应成功版本，仅投影已验证标量及哈希。
  // 原理：实站 HTTP Create 请求头不携带 requestID（由同 request_id 响应头返回）；若请求携带 requestID 仍须严格一致。
  const request = object(raw), head = object(request?.header), data = object(request?.data)
  const input = fields(data?.input), param = fields(data?.param)
  const reqId = head?.requestID
  const dataType = param?.get('type')?.int32Value ?? head?.dataType
  if (head?.commandID !== 513 || (reqId !== undefined && !transportId(reqId)) || dataType !== 1005 || !input ||
      input.get('createmode')?.int32Value !== 4 || input.has('names')) return
  const idType = input.get('identifiertype')?.int32Value
  const rawIds = object(input.get('ids')?.uint64ArrayValue)?.uint64Array
    ?? object(input.get('ids')?.stringArrayValue)?.stringArray
  const rawGuids = object(input.get('guids')?.stringArrayValue)?.stringArray
  const matchesId = idType === 1 && Array.isArray(rawIds) && rawIds.length === 1 &&
    typeof rawIds[0] === 'string' && rawIds[0] === target.calculation.id && !rawGuids
  const matchesGuid = (idType === 5 || idType === undefined) && Array.isArray(rawGuids) && rawGuids.length === 1 &&
    rawGuids[0] === target.calculation.guid && !rawIds
  const notes = object(input.get('versionnames')?.stringArrayValue)?.stringArray
    ?? object(input.get('versiondescs')?.stringArrayValue)?.stringArray
  if ((!matchesId && !matchesGuid) || !Array.isArray(notes) || notes.length !== 1 || notes[0] !== target.note) return
  const packet = object(response), reply = object(packet?.header), output = fields(object(packet?.data)?.output)
  const replyId = reply?.requestID
  const errors = object(output?.get('errorcodes')?.int32ArrayValue)?.int32Array
  const versions = object(output?.get('versions')?.int32ArrayValue)?.int32Array
  if (reply?.commandID !== 513 || reply.packetType !== 2 || !transportId(replyId) ||
      (reqId !== undefined && replyId !== reqId) ||
      output?.get('ret')?.int32Value !== 0 || !Array.isArray(errors) || errors.length !== 1 || errors[0] !== 0 ||
      !Array.isArray(versions) || versions.length !== 1 || !transportId(versions[0])) return
  return { headerRequestId: replyId as number, version: versions[0] as number, requestSha256: sha256(JSON.stringify(request)),
    responseSha256: sha256(JSON.stringify(packet)), noteSha256: sha256(target.note) }
}

type Worker = { time: number; method: string; dirty: boolean; dialog: boolean; fieldReady: boolean; confirmReady: boolean }
async function worker(page: Page, frame: string, origin: string, target: CalculationSubmitAuthority,
  version: string, modal: 'none' | 'either' | 'submit') {
  return page.evaluateInFrame<Worker | null>(frame, `(() => {
    const expected = ${JSON.stringify({ origin, guid: target.calculation.guid, version, modal, note: target.note })};
    const url = new URL(location.href);
    if (url.origin !== expected.origin || url.pathname !== ${JSON.stringify(WORKER)} ||
        JSON.stringify(url.searchParams.getAll('guid')) !== JSON.stringify([expected.guid]) ||
        JSON.stringify(url.searchParams.getAll('version')) !== JSON.stringify([expected.version])) return null;
    const visible = node => node?.getClientRects().length && !node.closest('[hidden],[aria-hidden=true]') &&
      node.checkVisibility({visibilityProperty:true,opacityProperty:true});
    const shown = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
    const text = node => node?.innerText?.trim();
    const active = shown(document, ${JSON.stringify(ACTIVE)});
    const editors = shown(document, '.code-editor-body .monaco-editor');
    const rootEditors = editors.filter(node => !editors.some(other => other !== node && other.contains(node)));
    if (active.length !== 1 || rootEditors.length !== 1 ||
        shown(document, '.wos-editor-debug-stop,.debug-interrupt-line,.debug-interrupt-arrow').length) return null;
    const dialogs = shown(document, '.el-dialog,.el-message-box,dialog[open]');
    if (dialogs.length > 1) return null;
    const dialog = dialogs[0];
    if (dialog && text(dialog.querySelector('.el-dialog__title')) !== '版本提交') return null;
    if ((expected.modal === 'none' && dialog) || (expected.modal === 'submit' && !dialog)) return null;
    for (let view = window; view !== view.top;) {
      let owner, parent;
      try { owner = view.frameElement; parent = view.parent;
        if (!owner || parent.location.origin !== expected.origin || !visible(owner)) return null;
        if (shown(parent.document, '.el-dialog,.el-message-box,dialog[open]').some(item => !item.contains(owner))) return null;
      } catch { return null }
      view = parent;
    }
    const inputs = dialog ? shown(dialog,${JSON.stringify(FIELD)}) : [];
    const buttons = dialog ? shown(dialog,'.el-dialog__footer button').filter(node=>text(node)==='确认') : [];
    return {time:performance.timeOrigin,method:text(active[0]),
      dirty:!!shown(document,'.tab-un-save').length,dialog:!!dialog,
      fieldReady:inputs.length===1 && !inputs[0].disabled && !inputs[0].readOnly && inputs[0].value===expected.note,
      confirmReady:buttons.length===1 && !buttons[0].matches(':disabled,[aria-disabled=true],.is-disabled,.is-loading')};
  })()`)
}

async function uniqueWorker(page: Page, frame: string, origin: string, guid: string, version: string) {
  // 原理：同计算重复 worker 会让确认归属有歧义。其他候选帧只返回地址身份布尔值。
  const candidates = (await page.frameList()).filter(item => {
    const parsed = URL.parse(item.url)
    return Boolean(item.parentId && parsed?.origin === origin && parsed.pathname === WORKER)
  })
  if (candidates.length > 16 || !candidates.some(item => item.id === frame)) return false
  for (const other of candidates) {
    if (other.id === frame) continue
    const match = await page.evaluateInFrame<boolean>(other.id, `(() => {
      const url = new URL(location.href);
      return url.origin === ${JSON.stringify(origin)} && url.pathname === ${JSON.stringify(WORKER)} &&
        url.searchParams.getAll('guid').includes(${JSON.stringify(guid)}) &&
        url.searchParams.getAll('version').includes(${JSON.stringify(version)});
    })()`)
    if (match !== false) return false
  }
  return true
}

function documentOf(page: Page, frame: string, model: Worker | null) {
  return model ? monacoDocument(page.id, frame, model.time) : null
}

function formGuard(time: number, value: string, focused = false) {
  return `(() => {
    const active = [...document.querySelectorAll(${JSON.stringify(VERSION_DIALOG)})].filter(node =>
      node.getClientRects().length && !node.closest('[hidden],[aria-hidden=true]') &&
      node.checkVisibility({visibilityProperty:true,opacityProperty:true}));
    if (performance.timeOrigin !== ${JSON.stringify(time)} || active.length !== 1 ||
        active[0].querySelector('.el-dialog__title')?.innerText.trim() !== '版本提交') return false;
    const fields = [...active[0].querySelectorAll(${JSON.stringify(FIELD)})].filter(node => node.getClientRects().length &&
      node.checkVisibility({visibilityProperty:true,opacityProperty:true}));
    return fields.length === 1 && !fields[0].disabled && !fields[0].readOnly &&
      fields[0].value === ${JSON.stringify(value)} && (!${focused} || document.activeElement === fields[0]);
  })()`
}

async function currentSource(page: Page, frame: string, time: number) {
  return page.evaluateInFrame<{ text: string; revision: number; identity: string } | null>(frame, `(async () => {
    if (performance.timeOrigin !== ${JSON.stringify(time)}) return null;
    const registry = await (${monacoRegistrySource})(true);
    const surface = [...document.querySelectorAll('.code-editor-body .monaco-editor')].filter(node =>
      node.getClientRects().length && !node.closest('[hidden],[aria-hidden=true]') &&
      node.checkVisibility({visibilityProperty:true,opacityProperty:true}));
    const rootSurface = surface.filter(node => !surface.some(other => other !== node && other.contains(node)));
    if (!registry.map || rootSurface.length !== 1 || performance.timeOrigin !== ${JSON.stringify(time)}) return null;
    const editors = [...registry.map.keys()].filter(editor => surface.includes(editor.getDomNode?.()) && editor.getModel?.());
    const direct = editors.filter(editor => !editors.some(other => other !== editor && other.getDomNode?.()?.contains?.(editor.getDomNode?.())));
    const model = direct.length === 1 && direct[0].getModel();
    if (!model || model.isDisposed?.() || model.getValueLength()>524288) return null;
    return {text:model.getValue(),revision:model.getVersionId(),identity:model.id+':'+model.uri?.toString()};
  })()`)
}

export async function readCalculationSources(page: Page, frame: string, origin: string,
  authority: CalculationSubmitAuthority, version: string, recheck: () => Promise<void>) {
  // [伪代码-1] 原席、原生编辑器和整份冻结方法全文须先核验。
  const first = await worker(page, frame, origin, authority, version, 'none')
  if (!first || first.dirty || !await uniqueWorker(page, frame, origin, authority.calculation.guid, version)) {
    throw blocked('worker_unverified')
  }
  const selected = Object.keys(authority.sources).filter(name => name !== 'onCreate').concat('onCreate')
  const sourceFacts: Record<string, { sha256: string; revision: number; identity: string }> = {}
  for (const name of selected) {
    await recheck()
    const check = () => worker(page, frame, origin, authority, version, 'none')
    let current = await check()
    if (current?.time !== first.time || current.dirty) throw blocked('worker_changed')
    if (current.method !== name) {
      await page.click({ selector: '.model-function-list-item .model-function-list-item-text', text: name }, frame)
      const until = Date.now() + 1800
      do {
        current = await check()
        if (!current || current.time !== first.time || current.dirty) throw blocked('worker_changed')
        if (current.method === name) break
        await delay(40)
      } while (Date.now() < until)
    }
    if (current?.method !== name) throw blocked('method_unverified')
    const source = await currentSource(page, frame, first.time)
    const after = await check()
    if (!source || sha256(source.text) !== authority.sources[name] || after?.method !== name ||
        after.time !== first.time || after.dirty) throw blocked('source_mismatch')
    sourceFacts[name] = { sha256: authority.sources[name], revision: source.revision, identity: source.identity }
  }
  if (!await uniqueWorker(page, frame, origin, authority.calculation.guid, version)) throw blocked('worker_changed')
  return { frameId: frame, document: documentOf(page, frame, first)!, time: first.time, sources: sourceFacts }
}

export async function observeCalculationSubmit(page: Page, journal: Diagnostics, origin: string,
  authority: CalculationSubmitAuthority, ticket: Ticket) {
  const current = () => worker(page, ticket.frameId, origin, authority, authority.workerVersion, 'either')
  if (documentOf(page, ticket.frameId, await current()) !== ticket.document) {
    return { status: 'outcome_unknown' as const, reason: 'worker_before_unverified' as const }
  }
  const events = journal.query(ticket.cursor, JOURNAL_LIMIT, page.id)
  if (events.truncated || events.events.length >= JOURNAL_LIMIT) {
    return { status: 'outcome_unknown' as const, reason: 'events_truncated' as const }
  }
  const starts = events.events.filter(event => sameCreate(event, ticket.frameId, origin))
  if (starts.length !== 1 || !starts[0].request_id) {
    return { status: 'outcome_unknown' as const, reason: 'create_count_mismatch' as const, startsCount: starts.length }
  }
  const sent = starts[0], id = sent.request_id!
  const replies = events.events.filter(event => event.kind === 'response' && event.request_id === id)
  const endings = events.events.filter(event => ['finished','failed'].includes(event.kind) && event.request_id === id)
  if (replies.length !== 1 || endings.length !== 1 || replies[0].status !== 200 || replies[0].frame_id !== ticket.frameId ||
      replies[0].url !== sent.url || endings[0].kind !== 'finished' ||
      !(sent.seq < replies[0].seq && replies[0].seq < endings[0].seq)) {
    return { status: 'outcome_unknown' as const, reason: 'reply_unverified' as const,
      repliesCount: replies.length, endingsCount: endings.length, httpStatus: replies[0]?.status ?? null }
  }
  const raw = await page.originalRequestJson(id, ticket.frameId)
  const body = await page.responseBody(id, 16_384)
  if (body.status !== 'available' || body.encoding !== 'utf8' || body.truncated) {
    return { status: 'outcome_unknown' as const, reason: 'body_unavailable' as const, bodyStatus: body.status }
  }
  let reply: unknown
  try { reply = JSON.parse(body.body ?? '') } catch {
    return { status: 'outcome_unknown' as const, reason: 'body_json_invalid' as const }
  }
  if (!raw) return { status: 'outcome_unknown' as const, reason: 'request_json_unavailable' as const }
  const proof = projectCalculationSubmit(raw, reply, authority)
  if (!proof) {
    const req = object(raw), reqHead = object(req?.header), reqInput = fields(object(req?.data)?.input), reqParam = fields(object(req?.data)?.param)
    const rep = object(reply), repHead = object(rep?.header), repOutput = fields(object(rep?.data)?.output)
    const rawIds = object(reqInput?.get('ids')?.uint64ArrayValue)?.uint64Array ?? object(reqInput?.get('ids')?.stringArrayValue)?.stringArray
    const rawGuids = object(reqInput?.get('guids')?.stringArrayValue)?.stringArray
    const notes = object(reqInput?.get('versionnames')?.stringArrayValue)?.stringArray ?? object(reqInput?.get('versiondescs')?.stringArrayValue)?.stringArray
    return { status: 'outcome_unknown' as const, reason: 'request_proof_mismatch' as const,
      commandID: reqHead?.commandID ?? null,
      paramKeys: reqParam ? [...reqParam.keys()] : [],
      inputKeys: reqInput ? [...reqInput.keys()] : [],
      checks: {
        reqCommand513: reqHead?.commandID === 513,
        reqIdPresent: reqHead?.requestID !== undefined,
        dataType: reqParam?.get('type')?.int32Value ?? reqHead?.dataType ?? null,
        createMode: reqInput?.get('createmode')?.int32Value ?? null,
        idType: reqInput?.get('identifiertype')?.int32Value ?? null,
        idExactMatch: Array.isArray(rawIds) && rawIds.length === 1 && typeof rawIds[0] === 'string' && rawIds[0] === authority.calculation.id,
        guidExactMatch: Array.isArray(rawGuids) && rawGuids.length === 1 && rawGuids[0] === authority.calculation.guid,
        noteExactMatch: Array.isArray(notes) && notes.length === 1 && notes[0] === authority.note,
        replyCommand513: repHead?.commandID === 513,
        replyPacketType2: repHead?.packetType === 2,
        replyIdValid: transportId(repHead?.requestID),
        replyRet0: repOutput?.get('ret')?.int32Value === 0
      } }
  }
  if (documentOf(page, ticket.frameId, await current()) !== ticket.document) {
    return { status: 'outcome_unknown' as const, reason: 'worker_after_unverified' as const }
  }
  if (!unambiguousCreate(journal, ticket.cursor, page.id, ticket.frameId, origin, id)) {
    return { status: 'outcome_unknown' as const, reason: 'ambiguous_create' as const }
  }
  return { status: 'original-receipt-observed' as const, requestId: id,
    requestSeq: sent.seq, resultSeq: replies[0].seq, finishedSeq: endings[0].seq,
    requestAt: sent.at, resultAt: replies[0].at, httpStatus: 200, ...proof,
    responseSha256: createHash('sha256').update(body.body!).digest('hex') }
}

function sameCreate(event: { kind: string; method?: string; frame_id?: string; url?: string }, frame: string, origin: string) {
  return event.kind === 'request' && event.method === 'POST' && event.frame_id === frame && event.url === origin + CREATE
}

function unambiguousCreate(journal: Diagnostics, cursor: number, page: string, frame: string, origin: string, id?: string) {
  const window = journal.query(cursor, JOURNAL_LIMIT, page, 'request')
  if (window.truncated || window.events.length >= JOURNAL_LIMIT) return false
  const creates = window.events.filter(event => sameCreate(event, frame, origin))
  return id === undefined ? creates.length === 0 : creates.length === 1 && creates[0].request_id === id
}

export async function dispatchCalculationSubmit(page: Page, journal: Diagnostics, frame: string, origin: string,
  authority: CalculationSubmitAuthority, recheck: () => Promise<void>,
  claim: (stage: 'arm-open' | 'claim', ticket: Ticket) => Promise<void>) {
  const before = await readCalculationSources(page, frame, origin, authority, authority.workerVersion, recheck)
  await recheck()
  const ready = async (modal: 'none' | 'submit') => {
    if (!await uniqueWorker(page, frame, origin, authority.calculation.guid, authority.workerVersion)) throw blocked('worker_changed')
    const observed = await worker(page, frame, origin, authority, authority.workerVersion, modal)
    if (observed?.time !== before.time || observed.method !== 'onCreate' || observed.dirty) throw blocked('worker_changed')
    const source = await currentSource(page, frame, before.time), expected = before.sources.onCreate
    if (!source || source.revision !== expected.revision || source.identity !== expected.identity ||
        sha256(source.text) !== expected.sha256) throw blocked('source_changed')
    return observed
  }
  await ready('none')
  const original = { frameId: frame, document: before.document, cursor: journal.cursor, dispatchId: randomUUID() }
  // 原理：打开工具栏前留原票。如果原生版本改成直接提交，也只能观察该票。
  await claim('arm-open', original)
  await recheck()
  const opened = await observeClick(page, journal, { selector: '.code-editor-toolbar-right button', text: '提交' },
    frame, undefined, { target: { selector: VERSION_DIALOG + ' .el-dialog__title', text: '版本提交' } }, undefined, () => {
      if (!unambiguousCreate(journal, original.cursor, page.id, frame, origin)) throw blocked('unexpected_create_before_click')
    })
  if (opened.status !== 'ui_changed' || !opened.dispatched) return { status: 'outcome_unknown' as const }
  let dialog = await ready('submit')
  if (!dialog.fieldReady) {
    await recheck()
    await page.click(INPUT, frame, undefined, undefined, formGuard(before.time, ''))
    if (!await page.evaluateInFrame<boolean>(frame, formGuard(before.time, '', true))) throw blocked('description_focus_unverified')
    await page.type(authority.note)
    dialog = await ready('submit')
  }
  if (!dialog.fieldReady || !dialog.confirmReady) throw blocked('dialog_not_ready')
  // [伪代码-2] 在同一 worker 的唯一确认前烧录原票，随后只允许单次原生派发。
  await recheck()
  if (!unambiguousCreate(journal, original.cursor, page.id, frame, origin)) return { status: 'outcome_unknown' as const }
  const ticket = { ...original, cursor: journal.cursor }
  await claim('claim', ticket)
  dialog = await ready('submit')
  if (!dialog.fieldReady || !dialog.confirmReady) throw blocked('dialog_changed_after_claim')
  await page.click(CONFIRM, frame, () => {
    if (!unambiguousCreate(journal, original.cursor, page.id, frame, origin)) throw blocked('unexpected_create_before_click')
  }, undefined, formGuard(before.time, authority.note))
  const until = Date.now() + 6_000
  do {
    const result = await observeCalculationSubmit(page, journal, origin, authority, ticket)
    if (result.status === 'original-receipt-observed') return result
    await delay(70)
  } while (Date.now() < until)
  return { status: 'outcome_unknown' as const }
}
