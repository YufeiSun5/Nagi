import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Page, SocketFrameObservation } from '../browser/page'
import { SlotError } from '../slots/write-gate'

const identifier = z.string().min(1).max(160)
const decimalId = z.string().regex(/^[1-9][0-9]{0,19}$/)
const zone = z.number().int().min(0).max(2147483647)
const queryFunction = 'IQueryModelByGroup'
const maxPayloadBytes = 262_144
const captureLifetime = 30_000

export const modelDirectoryAuthority = z.strictObject({
  page_id: z.uuid(), frame_id: z.string().min(1).max(128), target: z.string().min(1).max(380),
  group: identifier, groupGuid: z.uuid(), name: identifier,
  route: z.strictObject({ repositoryGuid: z.uuid(), cloudId: zone, areaId: zone })
}).refine(({ target, group, name }) => target === `model:${group}/${name}`)
export const modelDirectoryAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('arm') }),
  z.strictObject({ action: z.literal('take'), capture_id: z.uuid() }),
  z.strictObject({ action: z.literal('cancel'), capture_id: z.uuid() })
])
type Permit = z.infer<typeof modelDirectoryAuthority>
type ObjectMap = Record<string, unknown>
type Pointer = NonNullable<SocketFrameObservation['diagnostic']>
type Dispatch = { connection: string; id: number; request: Pointer; ack?: Pointer }
const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectMap : undefined
const rejected = (code: string) => new SlotError(code, 'The authorized WOS native model directory could not be verified.')

function dictionary(value: unknown) {
  const entries = object(value)?.keyValueList
  if (!Array.isArray(entries) || entries.length > 128) return undefined
  const fields = new Map<string, ObjectMap>()
  for (const entry of entries) {
    const pair = object(entry), typed = object(pair?.value)
    if (typeof pair?.key !== 'string' || !typed || fields.has(pair.key)) return undefined
    fields.set(pair.key, typed)
  }
  return fields
}

function matchesRequest(data: ObjectMap, permit: Permit) {
  const route = dictionary(data.param), input = dictionary(data.input)
  if (route?.get('type')?.int32Value !== 21001 || route.get('cloudid')?.int32Value !== permit.route.cloudId ||
      route.get('areaid')?.int32Value !== permit.route.areaId || input?.get('identifiertype')?.int32Value !== 2 ||
      input.get('name')?.stringValue !== '数字孪生建模_配置后台' || input.get('funcname')?.stringValue !== queryFunction) return false
  const params = object(input.get('params')?.valueArrayValue)?.values
  if (!Array.isArray(params) || params.length !== 1) return false
  const query = dictionary(object(params[0])?.stringDictionaryValue)
  return query?.size === 3 && query.get('modelgroupguid')?.stringValue === permit.groupGuid &&
    query.get('digitaltwinrepoguid')?.stringValue === permit.route.repositoryGuid && query.get('querymode')?.stringValue === 'byGroup'
}

function modelId(value: ObjectMap | undefined) {
  const key = value && Object.keys(value)
  if (key?.length !== 1 || !['uint64Value', 'int64Value', 'stringValue'].includes(key[0])) return undefined
  const id = decimalId.safeParse(value?.[key[0]])
  return id.success ? id.data : undefined
}

function findModel(input: Map<string, ObjectMap>, name: string) {
  const body = dictionary(input.get('returndata')?.stringDictionaryValue)
  const rows = object(body?.get('returnInfo')?.stringDictionaryArrayValue)?.keyValueList
  if (body?.get('errorcode')?.int64Value !== '0' || !Array.isArray(rows) || rows.length > 1000) return undefined
  let model: {id: string; guid: string; name: string; type: '普通'} | null = null
  for (const entry of rows) {
    const row = dictionary(object(entry)?.stringDictionaryValue ?? entry)
    const modelName = row?.get('modelname')?.stringValue
    if (!row || typeof modelName !== 'string' || !modelName) return undefined
    // A conflicting alias for the target is an identity failure, even when modelname is different.
    const nativeName = row.get('name')?.stringValue
    if (modelName !== name && nativeName !== name) continue
    const id = modelId(row.get('modelid')), guid = z.uuid().safeParse(row.get('modelguid')?.stringValue)
    if (model || !id || !guid.success || modelName !== name || nativeName !== name ||
        modelId(row.get('id')) !== id || row.get('guid')?.stringValue !== guid.data || row.get('type')?.stringValue !== '普通')
      return undefined
    model = { id, guid: guid.data, name, type: '普通' }
  }
  return { rowCount: rows.length, model }
}

function success(body: Map<string, ObjectMap> | undefined): body is Map<string, ObjectMap> {
  if (body?.get('ret')?.int32Value !== 0) return false
  if (!body.has('errorcodes')) return true
  const errors = object(body.get('errorcodes')?.int32ArrayValue)?.int32Array
  return Array.isArray(errors) && errors.length <= 8 && errors.every(code => code === 0)
}

export function modelDirectoryMatcher(permit: Permit) {
  let sent: Dispatch | undefined
  let outcome: 'pending' | 'ambiguous' | 'invalid' | ReturnType<typeof receipt> = 'pending'
  function receipt(dispatch: Dispatch, ack: Pointer, result: Pointer, directory: NonNullable<ReturnType<typeof findModel>>) {
    const { group, groupGuid, target, frame_id: frameId } = permit
    return { status: 'model-directory-observed' as const, provider: 'nagi' as const, group, groupGuid, target, frameId,
      ...directory, function: queryFunction, requestId: dispatch.id, connectionId: dispatch.request.requestId,
      requestSeq: dispatch.request.seq, requestAt: dispatch.request.at, ackSeq: ack.seq, ackAt: ack.at,
      resultSeq: result.seq, resultAt: result.at, ret: 0, errorcode: '0' }
  }
  return {
    accept(frame: SocketFrameObservation) {
      const pointer = frame.diagnostic
      if (outcome === 'ambiguous' || outcome === 'invalid' || !pointer || frame.opcode !== 1 ||
          Buffer.byteLength(frame.payload) > maxPayloadBytes) return
      let packet: ObjectMap | undefined
      try { packet = object(JSON.parse(frame.payload)) } catch { return }
      const header = object(packet?.header), data = object(packet?.data), id = header?.requestID
      if (!header || !data || typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return
      if (frame.sent) {
        if (header.commandID !== 28944 || (header.packetType !== undefined && header.packetType !== 1) || !matchesRequest(data, permit)) return
        if (sent) { outcome = 'ambiguous'; return }
        sent = { connection: frame.connection, id, request: pointer }
        return
      }
      if (!sent || id !== sent.id || frame.connection !== sent.connection || pointer.requestId !== sent.request.requestId) return
      if (header.commandID === 28944 && header.packetType === 2) {
        if (sent.ack) { outcome = 'ambiguous'; return }
        if (pointer.seq <= sent.request.seq || !success(dictionary(data.output))) { outcome = 'invalid'; return }
        sent.ack = pointer
      } else if (header.commandID === 28945 && header.packetType === 3) {
        if (outcome !== 'pending') { outcome = 'ambiguous'; return }
        const input = dictionary(data.input)
        if (!sent.ack || pointer.seq <= sent.ack.seq || !success(input)) { outcome = 'invalid'; return }
        const directory = findModel(input, permit.name)
        outcome = directory ? receipt(sent, sent.ack, pointer, directory) : 'invalid'
      }
    },
    get outcome() { return outcome }
  }
}

type Stamp = ReturnType<Page['observationStamp']>
type Capture = { id: string; owner: string; permit: Permit; stamp: Stamp; close: () => void;
  matcher: ReturnType<typeof modelDirectoryMatcher> }
const captures = new WeakMap<Page, Capture>()
function sameDocument(page: Page, before: Stamp) {
  const now = page.observationStamp()
  return now.ready && now.navigation === before.navigation && now.privacy === before.privacy && now.url === before.url
}

export async function verifyModelDirectory(page: Page, permit: Permit, origin: string, selected = true) {
  const before = page.observationStamp()
  const sameOrigin = new Set<string>()
  for (const frame of await page.frameList()) {
    if (URL.parse(frame.url)?.origin === origin && (!frame.parentId || sameOrigin.has(frame.parentId))) sameOrigin.add(frame.id)
  }
  if (page.id !== permit.page_id || !before.ready || !sameOrigin.has(permit.frame_id) || page.dialog())
    throw rejected('model_directory_document_changed')
  const point = await page.evaluateInFrame<{x: number; y: number} | null>(permit.frame_id, `(() => {
    const visible = el => el.getClientRects().length && el.checkVisibility({visibilityProperty:true, opacityProperty:true});
    const text = el => el.innerText.trim();
    const panes = [...document.querySelectorAll('[page-name="建模系统_框架页面"]')].filter(visible);
    if (panes.length !== 1) return null;
    const pane = panes[0];
    const tabs = [...pane.querySelectorAll('[role=tab].is-active')].filter(visible);
    const groups = [...pane.querySelectorAll('.el-tree-node > .el-tree-node__content')].filter(el => visible(el) &&
      text(el) === ${JSON.stringify(permit.group)});
    if (tabs.length !== 1 || text(tabs[0]) !== '管控单元建模' || groups.length !== 1 ||
        (${selected} && !groups[0].parentElement.matches('.el-tree-node.is-current'))) return null;
    const r = groups[0].getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    return groups[0].contains(document.elementFromPoint(x, y)) ? {x,y} : null;
  })()`)
  if (!point || (await page.frameOwnerHit(permit.frame_id, origin, point)).code || !sameDocument(page, before))
    throw rejected('model_directory_document_changed')
}

export function armModelDirectory(page: Page, owner: string, permit: Permit) {
  if (captures.has(page)) throw rejected('model_directory_already_armed')
  const id = randomUUID(), stamp = page.observationStamp(), matcher = modelDirectoryMatcher(permit)
  const detach = page.observeSocketFrames(frame => {
    if (!sameDocument(page, stamp)) { close(); return }
    matcher.accept(frame)
  })
  function close() {
    clearTimeout(expiry)
    page.contents.removeListener('destroyed', close)
    detach()
    if (captures.get(page)?.id === id) captures.delete(page)
  }
  const expiry = setTimeout(close, captureLifetime)
  expiry.unref()
  page.contents.once('destroyed', close)
  captures.set(page, { id, owner, permit, stamp, matcher, close })
  return { status: 'armed' as const, capture_id: id, expires_in_ms: captureLifetime }
}

export function inspectModelDirectory(page: Page, owner: string, id: string, cancel: boolean) {
  const capture = captures.get(page)
  if (!capture) return undefined
  if (capture.owner !== owner || capture.id !== id) throw rejected('model_directory_ticket_mismatch')
  if (cancel || !sameDocument(page, capture.stamp)) { capture.close(); return undefined }
  return capture
}
