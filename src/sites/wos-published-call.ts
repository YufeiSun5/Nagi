import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Page, SocketFrameObservation } from '../browser/page'
import { SlotError } from '../slots/write-gate'
import { blueRuntimeAuthority, readBlueClientRuntime } from './wos-blue-client-runtime'
import { exactPreview } from './wos-layout'

const decimal = z.string().regex(/^[1-9][0-9]{0,19}$/)
const method = z.string().regex(/^[A-Za-z_][A-Za-z_0-9]{0,80}$/)
const name = z.string().min(1).max(160)
const zone = z.number().int().min(0).max(2147483647)
const MAX_PACKET_BYTES = 96 * 1024
const MAX_TYPED_FIELDS = 18
const field = z.string().regex(/^[a-z][a-z0-9]{0,35}$/).refine(key => key !== 'requestid' && key !== 'spacetimeguid')
const scalar = z.union([z.string(), z.number()])
const fieldValue = z.union([scalar, z.array(z.string()).nonempty(), z.array(z.number()).nonempty()])
const fieldKind = z.enum(['string', 'int32', 'double', 'decimal-id', 'decimal-id-array', 'number-array'])
type FieldKind = z.infer<typeof fieldKind>
const typedFields = z.record(field, fieldKind)
  .refine(keys => Object.keys(keys).length > 0 && Object.keys(keys).length <= MAX_TYPED_FIELDS)
export const publishedCallAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('arm'), method, request: z.record(field, fieldValue)
    .refine(dto => Object.keys(dto).length <= MAX_TYPED_FIELDS && Buffer.byteLength(JSON.stringify(dto)) <= MAX_PACKET_BYTES),
    source_fu_id: decimal.optional() }),
  z.strictObject({ action: z.literal('take'), capture_id: z.uuid() }),
  z.strictObject({ action: z.literal('cancel'), capture_id: z.uuid() })
])

const sha256 = z.string().regex(/^[a-f0-9]{64}$/)
const evidenceRef = z.strictObject({ path: z.string().min(1).max(400), sha256 })
const frameId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const timestamp = z.number().int().positive()
const appResource = z.strictObject({ guid: z.uuid(), version: z.number().int().positive() })
export const blueClientOpenAfter = z.strictObject({
  desktopFrameId: frameId, desktopDocumentId: sha256, publicShellFrameId: frameId, documentId: frameId,
  sourceFuId: decimal, mountId: sha256, appResource, sourceSha256: z.array(sha256).min(1).max(48), observedAt: timestamp
})
export const blueClientOpenReceipt = z.strictObject({
  operation_id: z.uuid(), after: blueClientOpenAfter, evidence: evidenceRef
})
const callAuthority = z.strictObject({
  release_sha256: sha256, document_id: z.string().min(1).max(128),
  page_name: name, file_id: decimal, file_guid: z.uuid(),
  data_spacetime_guid: z.uuid().optional(),
  runtime: z.strictObject({ name, id: decimal, guid: z.uuid(), cloudId: zone, areaId: zone,
    spacetimeGuid: z.uuid(), repositoryGuid: z.uuid(), modelGuid: z.uuid(), copyGuid: z.uuid(),
    modelVersion: z.number().int().positive(), observedAt: z.number().int().positive() }),
  methods: z.record(method, z.union([z.array(field).min(1).max(12), typedFields]))
})
export const publishedCallAuthority = callAuthority.extend({ opener_page_id: z.uuid(), preview_page_id: z.uuid() })
export const blueClientOpenAuthority = z.object({
  release_sha256: sha256, page_name: name, file_id: decimal, file_guid: z.uuid(),
  blue_runtime: blueRuntimeAuthority,
  blue_release: z.strictObject({
    client_package_version: z.number().int().positive(),
    deployment: z.strictObject({ package_evidence: evidenceRef, client_cold_evidence: evidenceRef, release_plan_sha256: sha256 }),
    source: z.strictObject({ page_version_evidence: evidenceRef, files: z.array(evidenceRef).min(1).max(48),
      sha256: z.array(sha256).min(1).max(48),
      app_resource: appResource })
  })
})
export const bluePublishedCallAuthority = blueClientOpenAuthority.extend({
  ...callAuthority.shape,
  desktop_page_id: z.uuid(), document_id: frameId, desktop_open: blueClientOpenReceipt.optional()
}).strict()

export type PublishedCallAuthority = z.infer<typeof publishedCallAuthority>
export type BluePublishedCallAuthority = z.infer<typeof bluePublishedCallAuthority>
type CallPermit = PublishedCallAuthority | BluePublishedCallAuthority
type Arm = Extract<z.infer<typeof publishedCallAction>, {action: 'arm'}>
type Obj = Record<string, unknown>
const object = (x: unknown): Obj | undefined => x !== null && typeof x === 'object' && !Array.isArray(x) ? x as Obj : undefined

function fields(value: unknown) {
  const entries = object(value)?.keyValueList
  if (!Array.isArray(entries) || entries.length > 80) return undefined
  const result = new Map<string, Obj>()
  for (const entry of entries) {
    const row = object(entry), payload = object(row?.value)
    if (typeof row?.key !== 'string' || !payload || result.has(row.key)) return undefined
    result.set(row.key, payload)
  }
  return result
}

function wirePair(key: string, value: Obj | undefined) { return value ? [{ key, value }] : [] }
const encoded = (value: string | number) => typeof value === 'string' ? { stringValue: value } : { int32Value: value }
const TTL = 30_000
const int32 = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) &&
  value >= -2147483648 && value <= 2147483647
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const decimalId = (value: unknown): value is string => typeof value === 'string' &&
  decimal.safeParse(value).success && BigInt(value) < (1n << 64n)

function validField(value: unknown, kind: FieldKind) {
  switch (kind) {
    case 'string': return typeof value === 'string'
    case 'decimal-id': return decimalId(value)
    case 'int32': return int32(value)
    case 'double': return finite(value)
    case 'decimal-id-array': return Array.isArray(value) && value.length >= 1 && value.length <= 100 &&
      value.every(decimalId) && new Set(value).size === value.length
    case 'number-array': return Array.isArray(value) && value.length > 0 && value.every(finite)
  }
}

function only(obj: Obj | undefined, key: string) {
  return obj && Object.keys(obj).length === 1 && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function matchesField(actual: Obj, value: Arm['request'][string], kind: FieldKind) {
  if (!Array.isArray(value)) {
    const key = kind === 'double' ? 'doubleValue' : kind === 'int32' ? 'int32Value' : 'stringValue'
    return only(actual, key) === value
  }
  // 原理：按原生 SDK 容器和元素逐项核对，不转换 uint64[]、字符串数值或数组顺序。
  const variants = only(object(only(actual, 'valueArrayValue')), 'values')
  if (Array.isArray(variants)) return variants.length === value.length && value.every((entry, index) => {
    const item = object(variants[index])
    return kind === 'decimal-id-array' ? only(item, 'stringValue') === entry :
      only(item, 'doubleValue') === entry || (int32(entry) && only(item, 'int32Value') === entry)
  })
  const keys = kind === 'decimal-id-array' ? ['stringArray'] : ['doubleArray', 'int32Array']
  return keys.some(key => {
    const items = only(object(only(actual, key + 'Value')), key)
    return Array.isArray(items) && items.length === value.length &&
      value.every((entry, index) => entry === items[index] && (key !== 'int32Array' || int32(entry)))
  })
}

function requestId(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ||
      typeof value === 'string' && decimal.safeParse(value).success ? value as number | string : undefined
}

function requestDto(input: Map<string, Obj>, expected: Arm['request'], types: Record<string, FieldKind>, leaf: string) {
  const values = object(input.get('params')?.valueArrayValue)?.values
  if (!Array.isArray(values) || values.length !== 1) return undefined
  const dto = fields(object(values[0])?.stringDictionaryValue)
  const id = only(dto?.get('requestid'), 'stringValue')
  if (!dto || typeof id !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{1,127}$/.test(id) ||
      only(dto.get('spacetimeguid'), 'stringValue') !== leaf || dto.size !== Object.keys(expected).length + 2) return undefined
  for (const [key, value] of Object.entries(expected)) {
    const actual = dto.get(key)
    if (!actual || !matchesField(actual, value, types[key])) return undefined
  }
  return { id, dto }
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex')

type Witness = { connectionId: string; observedAt: number; packet: { header: Obj; data: Obj } }
type Dispatch = { id: number | string; request: Witness; source: string; dtoId: string; ack?: Witness;
  requestProof?: { fields: Record<string, FieldKind>; sha256: string } }

export function publishedCallMatcher(permit: CallPermit, arm: Arm, now = Date.now) {
  const allowed = Object.hasOwn(permit.methods, arm.method) ? permit.methods[arm.method] : undefined
  const invalid = () => new SlotError('published_call_request_unauthorized', 'The published method or input does not match this task.')
  if (!allowed) throw invalid()
  const legacy = Array.isArray(allowed)
  const types: Record<string, FieldKind> = {}
  for (const [key, value] of Object.entries(arm.request)) {
    if (!field.safeParse(key).success) throw invalid()
    if (legacy) {
      const scalar = typeof value === 'string' && value.length >= 1 && value.length <= 200
      if (!allowed.includes(key) || (!scalar && !int32(value))) throw invalid()
      types[key] = scalar ? 'string' : 'int32'
    } else {
      if (!Object.hasOwn(allowed, key) || !validField(value, allowed[key])) throw invalid()
      types[key] = allowed[key]
    }
  }
  let sent: Dispatch | undefined
  let observed: ReturnType<typeof receipt> | undefined
  let conflict = false
  const runtime = permit.runtime
  const dataLeaf = permit.data_spacetime_guid ?? runtime.spacetimeGuid
  function receipt(dispatch: Dispatch, ack: Witness, notification: Witness, business?: { ok: boolean; code: string; sha256: string }) {
    return { status: 'native-call-observed' as const, provider: 'nagi' as const,
      scope: { kind: 'published-runtime' as const, page: { fileGuid: permit.file_guid, fileId: permit.file_id,
        documentId: permit.document_id, sourceFuId: dispatch.source }, runtime },
      request: dispatch.request, ack, notification,
      ...(business && dispatch.requestProof ? { evidence: { releaseSha256: permit.release_sha256, method: arm.method,
        request: dispatch.requestProof, result: business } } : {}) }
  }
  return {
    accept(frame: SocketFrameObservation) {
      if (conflict || frame.opcode !== 1 || Buffer.byteLength(frame.payload) > MAX_PACKET_BYTES) return
      let packet: Obj | undefined
      try { packet = object(JSON.parse(frame.payload)) } catch { return }
      const header = object(packet?.header), data = object(packet?.data), id = requestId(header?.requestID)
      if (!header || !data || id === undefined) return
      const witness = (headerFields: Obj, dataFields: Obj): Witness => ({ observedAt: now(), connectionId: frame.connection,
        packet: { header: headerFields, data: dataFields } })
      if (frame.sent) {
        const route = fields(data.param), input = fields(data.input), source = String(requestId(header.srcFuID) ?? '')
        if (!route || !input || header.commandID !== 28944 || (header.packetType !== undefined && header.packetType !== 1) ||
            !decimal.safeParse(source).success || (arm.source_fu_id !== undefined && source !== arm.source_fu_id) ||
            route.get('type')?.int32Value !== 21001 || route.get('cloudid')?.int32Value !== runtime.cloudId ||
            route.get('areaid')?.int32Value !== runtime.areaId || input.get('identifiertype')?.int32Value !== 2 ||
            input.get('appspacetimeguid')?.stringValue !== runtime.spacetimeGuid ||
            input.get('name')?.stringValue !== runtime.name || input.get('funcname')?.stringValue !== arm.method) return
        const matched = requestDto(input, arm.request, types, dataLeaf)
        if (!matched || now() < runtime.observedAt) return
        if (sent) { conflict = true; observed = undefined; return }
        // 原理：旧票继续输出原格式。正式类型票只留字段类型和摘要，避免输出原因、记录 ID 和业务行。
        const keys = Object.keys(types).sort()
        const requestProof = legacy ? undefined : { fields: Object.fromEntries(keys.map(key => [key, types[key]])),
          sha256: digest(JSON.stringify(['requestid', 'spacetimeguid', ...keys].map(key => [key, matched.dto.get(key)]))) }
        const params = legacy ? wirePair('params', { valueArrayValue: { values: [{ stringDictionaryValue: { keyValueList:
          ['requestid', 'spacetimeguid', ...Object.keys(arm.request)].flatMap(key => wirePair(key, matched.dto.get(key))) } }] } }) : []
        const request = witness({ requestID: id, commandID: 28944, srcFuID: source,
          ...(header.packetType !== undefined ? { packetType: 1 } : {}) }, {
          param: { keyValueList: ['type','cloudid','areaid'].flatMap(key => wirePair(key, encoded(route.get(key)!.int32Value as number))) },
          input: { keyValueList: [{ key: 'identifiertype', value: encoded(2) }, { key: 'name', value: encoded(runtime.name) },
            { key: 'funcname', value: encoded(arm.method) }, { key: 'appspacetimeguid', value: encoded(runtime.spacetimeGuid) },
            ...params] } })
        sent = { id, request, source, dtoId: matched.id, requestProof }
        return
      }
      if (!sent || String(id) !== String(sent.id) || frame.connection !== sent.request.connectionId) return
      const kind = header.packetType
      const isAck = kind === 2 && header.commandID === 28944
      const isEnd = kind === 3 && header.commandID === 28945
      if (!isAck && !isEnd) return
      if (isAck ? sent.ack : !sent.ack || observed) { conflict = true; observed = undefined; return }
      const body = fields(isAck ? data.output : data.input)
      const ret = body?.get('ret')?.int32Value
      const errors = object(body?.get('errorcodes')?.int32ArrayValue)?.int32Array
      if (!body || ret !== 0 || !Array.isArray(errors) || errors.length > 8 || errors.some(code => code !== 0)) return
      const items = [...wirePair('ret', { int32Value: ret }), ...wirePair('errorcodes', { int32ArrayValue: { int32Array: errors } })]
      const resultHeader = { requestID: id, commandID: header.commandID, packetType: kind }
      if (isAck) { sent.ack = witness(resultHeader, { output: { keyValueList: items } }); return }
      const content = body.get('returndata')?.stringValue
      if (typeof content !== 'string' || Buffer.byteLength(content) > MAX_PACKET_BYTES) return
      let dto: Obj | undefined
      try { const raw = object(JSON.parse(content)); dto = object(raw?.map) ?? raw } catch { return }
      if (dto?.requestid !== sent.dtoId || typeof dto.code !== 'string' ||
          ((!legacy || 'blue_runtime' in permit) && (typeof dto.ok !== 'boolean' || !dto.code || (dto.ok && !object(dto.data))))) return
      const result = witness(resultHeader, { input: { keyValueList: legacy ?
        [...items, { key: 'returndata', value: { stringValue: content } }] : items } })
      if (legacy) {
        observed = receipt(sent, sent.ack!, result)
      } else if (typeof dto.ok === 'boolean' && /^[A-Z][A-Z0-9_]{0,63}$/.test(dto.code)) {
        observed = receipt(sent, sent.ack!, result, { ok: dto.ok, code: dto.code, sha256: digest(content) })
      }
    },
    get outcome() { return conflict ? 'ambiguous' as const : observed ?? 'pending' as const }
  }
}

type Capture = { id: string; owner: string; permit: CallPermit; stamp: ReturnType<Page['observationStamp']>;
  armedAt: number; blueMount?: BlueCallMount; matcher: ReturnType<typeof publishedCallMatcher>; close: () => void }
const captures = new WeakMap<Page, Capture>()

function fixedStamp(page: Page, before: Capture['stamp']) {
  try {
    const now = page.observationStamp()
    return now.ready && now.navigation === before.navigation && now.privacy === before.privacy && now.url === before.url
  } catch { return false }
}

export async function verifyCapturePage(page: Page, permit: PublishedCallAuthority, origin: string) {
  const stamp = page.observationStamp()
  if (page.id !== permit.preview_page_id || page.openerId !== permit.opener_page_id || !page.ready ||
      !exactPreview(stamp.url, origin, { page_id: permit.file_id, page_guid: permit.file_guid, page_name: permit.page_name }))
    throw new SlotError('published_call_preview_changed', 'The native preview page does not match the authorized file.')
  const frames = await page.frameList()
  const sameOrigin = new Set<string>()
  for (const frame of frames)
    if (URL.parse(frame.url)?.origin === origin && (!frame.parentId || sameOrigin.has(frame.parentId))) sameOrigin.add(frame.id)
  if (!sameOrigin.has(permit.document_id))
    throw new SlotError('published_call_preview_changed', 'The verified WOS document is no longer available.')
  const point = await page.evaluateInFrame<{x: number; y: number} | null>(permit.document_id, `(() => {
    const roots = [...document.querySelectorAll('#pageView')].filter(node => node.getClientRects().length
      && node.checkVisibility({visibilityProperty: true, opacityProperty: true}));
    if (roots.length !== 1 || roots[0].__vue__?.data?.pageProperty?.name !== ${JSON.stringify(permit.page_name)}) return null;
    const r = roots[0].getBoundingClientRect();
    return {x:r.left+Math.min(12,r.width/2),y:r.top+Math.min(12,r.height/2)};
  })()`)
  if (!point || (await page.frameOwnerHit(permit.document_id, origin, point)).code || !fixedStamp(page, stamp))
    throw new SlotError('published_call_preview_changed', 'The verified native workspace no longer owns the preview document.')
}

export async function verifyBlueCapturePage(page: Page, permit: z.infer<typeof blueClientOpenAuthority> & {
  desktop_page_id: string; document_id: string
}, origin: string) {
  const blocked = () => new SlotError('published_call_blue_screen_unverified',
    'The active desktop client does not have the approved deployed screen and source.')
  const stamp = page.observationStamp()
  const { screen } = permit.blue_runtime
  if (page.id !== permit.desktop_page_id || page.openerId || !stamp.ready ||
      screen.source_file_id !== permit.file_id || screen.source_file_guid !== permit.file_guid ||
      screen.name !== permit.page_name) throw blocked()
  const rootNode = await page.visibleFrameNodeIdentity(permit.document_id, '#pageView')
  if (!rootNode) throw blocked()
  const current = await readBlueClientRuntime(page, origin, permit.blue_runtime)
  if (current.status !== 'blue-runtime-observed' || current.screen.frame_id !== permit.document_id ||
      current.app_resource.guid !== permit.blue_release.source.app_resource.guid ||
      current.app_resource.version !== permit.blue_release.source.app_resource.version ||
      current.running_source.status !== 'digest-observed' ||
      JSON.stringify(current.running_source.sha256) !== JSON.stringify(permit.blue_release.source.sha256) ||
      rootNode !== await page.visibleFrameNodeIdentity(permit.document_id, '#pageView') ||
      !fixedStamp(page, stamp)) throw blocked()
  const desktopDocumentId = await page.visibleFrameNodeIdentity(current.desktop_frame_id, 'body')
  if (!desktopDocumentId || !fixedStamp(page, stamp)) throw blocked()
  return { mountId: rootNode, desktopFrameId: current.desktop_frame_id, desktopDocumentId, publicShellFrameId: current.public_shell_frame_id,
    sourceFuId: current.screen.runtime_fu_id, appResource: current.app_resource, sourceSha256: current.running_source.sha256 }
}

type BlueCallMount = Awaited<ReturnType<typeof verifyBlueCapturePage>>

export function sameBlueClientOpenMount(after: z.infer<typeof blueClientOpenAfter>, mount: BlueCallMount, documentId: string) {
  return after.documentId === documentId && after.desktopFrameId === mount.desktopFrameId &&
    after.desktopDocumentId === mount.desktopDocumentId && after.publicShellFrameId === mount.publicShellFrameId &&
    after.sourceFuId === mount.sourceFuId && after.mountId === mount.mountId &&
    after.appResource.guid === mount.appResource.guid && after.appResource.version === mount.appResource.version &&
    JSON.stringify(after.sourceSha256) === JSON.stringify(mount.sourceSha256)
}

export function armPublishedCall(page: Page, owner: string, permit: CallPermit, arm: Arm, blueMount?: BlueCallMount) {
  if (captures.has(page)) throw new SlotError('published_call_already_armed', 'Finish or cancel the current capture before arming another.')
  if ('blue_runtime' in permit && (!blueMount || (arm.source_fu_id !== undefined && arm.source_fu_id !== blueMount.sourceFuId)))
    throw new SlotError('published_call_source_fu_mismatch', 'The Call must originate from the verified mounted screen.')
  const id = randomUUID(), stamp = page.observationStamp(), armedAt = Date.now()
  const matcher = publishedCallMatcher(permit, blueMount ? { ...arm, source_fu_id: blueMount.sourceFuId } : arm)
  const detach = page.observeSocketFrames(frame => {
    if (!fixedStamp(page, stamp)) { close(); return }
    matcher.accept(frame)
  })
  function close() {
    clearTimeout(expiry)
    page.contents.removeListener('destroyed', close)
    detach()
    if (captures.get(page)?.id === id) captures.delete(page)
  }
  const expiry = setTimeout(close, TTL)
  expiry.unref()
  page.contents.once('destroyed', close)
  captures.set(page, { id, owner, permit, stamp, armedAt, blueMount, matcher, close })
  return { status: 'armed' as const, capture_id: id, expires_in_ms: TTL, ...(blueMount ? { armed_at: armedAt } : {}) }
}

export function inspectPublishedCall(page: Page, owner: string, id: string, cancel: boolean) {
  const live = captures.get(page)
  if (!live || live.id !== id || live.owner !== owner) return undefined
  if (cancel || !fixedStamp(page, live.stamp)) { live.close(); return undefined }
  return live
}

type BlueLeaseBinding = { session: string; slotId: string; pageId: string; generation: number; sha256: string }

export function completeBluePublishedCall(page: Page, owner: string, id: string, permit: BluePublishedCallAuthority,
  mount: BlueCallMount, leaseBinding: BlueLeaseBinding) {
  const live = inspectPublishedCall(page, owner, id, false)
  if (!live) return { status: 'closed' }
  const outcome = live.matcher.outcome
  live.close()
  if (JSON.stringify(live.permit) !== JSON.stringify(permit) || JSON.stringify(live.blueMount) !== JSON.stringify(mount))
    throw new SlotError('published_call_blue_mount_changed', 'The deployed screen or release changed while the Call was being observed.')
  if (typeof outcome === 'string') return { status: outcome }
  const { blue_runtime: blue, blue_release: release } = permit
  const open = permit.desktop_open
  const observedOpen = open && open.after.observedAt <= live.armedAt &&
    sameBlueClientOpenMount(open.after, mount, permit.document_id)
  return { ...outcome, captureId: live.id, scope: { ...outcome.scope, surface: 'deployed-desktop-client' as const,
    blueClient: { client: blue.client, deploymentLeaf: blue.leaf, clientPackageVersion: release.client_package_version,
      deployment: { packageEvidence: release.deployment.package_evidence,
        clientColdEvidence: release.deployment.client_cold_evidence, releasePlanSha256: release.deployment.release_plan_sha256 },
      screen: { id: blue.screen.id, name: blue.screen.name, fileId: permit.file_id, fileGuid: permit.file_guid,
        sourceVersion: blue.screen.registered_source_version },
      desktopFrameId: mount.desktopFrameId, desktopDocumentId: mount.desktopDocumentId, publicShellFrameId: mount.publicShellFrameId,
      appResource: mount.appResource, source: { pageVersionEvidence: release.source.page_version_evidence,
        files: release.source.files, sha256: mount.sourceSha256 },
      mountId: mount.mountId, backendReleaseSha256: permit.release_sha256,
      desktopOpen: observedOpen ? { status: 'observed' as const, observedOpen: true, operationId: open.operation_id,
        evidence: open.evidence } : { status: 'already-selected' as const, observedOpen: false },
      observation: { armedAt: live.armedAt, takenAt: Date.now() },
      leaseBinding
    } } }
}
