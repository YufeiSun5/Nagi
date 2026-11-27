import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Diagnostics } from '../browser/diagnostics'
import type { Page } from '../browser/page'

const id = z.string().regex(/^[1-9][0-9]{0,19}$/)
export const wosNativeQuery = z.strictObject({
  frame_id: z.string().min(1).max(128), request_seq: z.number().int().positive(),
  spacetime_guid: z.uuid(), spacetime_id: id, repository_guid: z.uuid().optional(),
  table_name: z.string().min(1).max(160).regex(/^[\p{L}\p{N}_@.-]+$/u)
})
export const wosNativeAuRoleQuery = z.strictObject({
  frame_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), request_seq: z.number().int().positive(),
  client_guid: z.uuid(), spacetime_guid: z.uuid()
})
export const wosNativeAuRoleCreate = wosNativeAuRoleQuery.extend({
  cloud_id: z.number().int().min(1).max(255), area_id: z.number().int().nonnegative(),
  role_name: z.string().regex(/^[^\p{Cc}/\\<>]{1,160}$/u)
})
export const wosNativeClientScreenBind = z.strictObject({
  frame_id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), after_seq: z.number().int().nonnegative(),
  copy_request_seq: z.number().int().positive(), repository_request_id: z.string().min(1).max(200),
  repository_request_seq: z.number().int().positive(), client_guid: z.uuid(), group_guid: z.uuid(),
  page_name: z.string().regex(/^[^\p{Cc}/\\<>]{1,160}$/u), source_file_guid: z.uuid(),
  source_file_version: z.number().int().min(0).max(0x7fffffff)
}).refine(target => target.after_seq < target.repository_request_seq &&
  target.repository_request_seq < target.copy_request_seq)
type ClientScreenBind = z.infer<typeof wosNativeClientScreenBind>
type Query = z.infer<typeof wosNativeQuery>
type Dict = Record<string, unknown>
const object = (value: unknown): Dict | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Dict : undefined
const allowed = new Set(['mode', 'mainmode', 'spacetimemode', 'spacetimeidentifiertype', 'spacetimeguid',
  'spacetimeguids', 'spacetimeid', 'spacetimeids', 'spacetimescope', 'spacetimeas', 'objectidentifiertype', 'objectcondition', 'objectrecords',
  'recordspacetimemode', 'recordspacetimeidentifiertype', 'recordspacetimeguid', 'recordspacetimeguids', 'recordspacetimeids',
  'identifiertype', 'repoguid', 'modelguid', 'modelversion', 'guid', 'guids', 'ids', 'recordids', 'name', 'names',
  'returnfields', 'returnmode', 'offset', 'limit', 'conditions', 'aggregate', 'aggregates', 'orders', 'field', 'asname', 'filter'])
const scalar = /^[\p{L}\p{N}_$@.-]{1,160}$/u

const recordTimeFields = new Set(['starttime', 'endtime'])
const recordVersionFields = new Set(['timescopeversion', 'recordversion'])
const dateTimeBounds: Record<string, [number, number]> = {
  year: [1, 9999], month: [1, 12], day: [1, 31], hour: [0, 23], minute: [0, 59],
  second: [0, 59], millisecond: [0, 999], microsecond: [0, 999]
}

function projectRecordTime(value: unknown) {
  const typed = object(value)
  const dateTime = object(typed?.dateTimeValue)
  if (!typed || Object.keys(typed).length !== 1 || !dateTime ||
      !['year', 'month', 'day'].every(field => Object.hasOwn(dateTime, field))) return
  for (const [field, number] of Object.entries(dateTime)) {
    const bounds = Object.hasOwn(dateTimeBounds, field) ? dateTimeBounds[field] : undefined
    if (!bounds || typeof number !== 'number' || !Number.isInteger(number) || number < bounds[0] || number > bounds[1]) return
  }
  return { dateTimeValue: dateTime }
}

function projectRecordVersion(value: unknown) {
  const typed = object(value)
  const version = typed?.int32Value
  if (typed && Object.keys(typed).length === 1 && typeof version === 'number' &&
      Number.isInteger(version) && version >= 0 && version <= 0x7fffffff) return { int32Value: version }
}

function projectValue(value: unknown, table: string, recordQuery: boolean, depth = 0): unknown {
  if (depth > 12) return undefined
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value
  if (typeof value === 'boolean') return value
  if (typeof value === 'string' && (value === '' || scalar.test(value) || value === '$name=="' + table + '"')) return value
  if (Array.isArray(value)) {
    if (value.length > 128) return undefined
    const values = value.map(item => projectValue(item, table, recordQuery, depth + 1))
    return values.every(item => item !== undefined) ? values : undefined
  }
  const row = object(value)
  if (!row || Object.keys(row).length !== 1) return undefined
  const [key, data] = Object.entries(row)[0]
  if (key === 'stringDictionaryArrayValue') {
    const list = object(data)?.keyValueList
    if (!Array.isArray(list) || list.length > 16) return
    const items = list.map(item => projectValue(item, table, recordQuery, depth + 1))
    if (items.every(item => item !== undefined)) return { stringDictionaryArrayValue: { keyValueList: items } }
    return
  }
  if (key === 'keyValueList' && Array.isArray(data) && data.length <= 40) {
    const fields = []
    for (const item of data) {
      const entry = object(item)
      if (typeof entry?.key !== 'string') return
      const field = entry.key.toLowerCase()
      let projected: unknown
      if (recordQuery && recordTimeFields.has(field)) projected = projectRecordTime(entry.value)
      else if (recordQuery && recordVersionFields.has(field)) projected = projectRecordVersion(entry.value)
      else if (allowed.has(field)) projected = projectValue(entry.value, table, recordQuery, depth + 1)
      if (projected === undefined) return
      fields.push({key: entry.key, value: projected})
    }
    return {keyValueList: fields}
  }
  if (['stringValue', 'int32Value', 'int64Value', 'uint64Value', 'boolValue', 'stringArray', 'uint64Array',
    'int32Array', 'stringDictionaryValue', 'stringArrayValue', 'uint64ArrayValue',
    'int32ArrayValue', 'valueArrayValue', 'values'].includes(key)) {
    const projected = projectValue(data, table, recordQuery, depth + 1)
    if (projected !== undefined) return { [key]: projected }
  }
}

const fieldsOf = (value: unknown): Dict | undefined => {
  const fields = object(value)?.keyValueList
  if (!Array.isArray(fields) || fields.length > 40) return
  const result: Dict = {}
  for (const row of fields) {
    const entry = object(row)
    if (typeof entry?.key !== 'string' || !/^[a-z][a-z0-9]{0,80}$/i.test(entry.key)) return
    const key = entry.key.toLowerCase()
    if (Object.hasOwn(result, key)) return
    result[key] = entry.value
  }
  return result
}

export function projectWosNativeQuery(payload: unknown, query: Query) {
  const data = object(object(payload)?.data)
  const param = fieldsOf(data?.param)
  const input = fieldsOf(data?.input)
  const type = object(param?.type)?.int32Value
  const cloud = object(param?.cloudid)?.int32Value
  const area = object(param?.areaid)?.int32Value
  if (![4006, 4106, 4806].includes(Number(type)) || typeof type !== 'number' ||
      typeof cloud !== 'number' || !Number.isInteger(cloud) || cloud < 0 ||
      typeof area !== 'number' || !Number.isInteger(area) || area < 0) return
  const application = object(input?.appspacetimeguid)?.stringValue
  const conditions = projectValue(input?.conditions, query.table_name, type === 4106)
  if (!conditions) return
  const normalized = JSON.stringify(conditions)
  const has = (value: string) => normalized.includes('"' + value + '"')
  if (application !== query.spacetime_guid && !has(query.spacetime_guid) && !has(query.spacetime_id) &&
      !(type === 4806 && query.repository_guid && has(query.repository_guid))) return
  const target = typeof application === 'string' && z.uuid().safeParse(application).success
    ? [{ key: 'appspacetimeguid', value: { stringValue: application } }] : []
  return {
    param: { keyValueList: Object.entries({ type, cloudid: cloud, areaid: area }).map(([key, int32Value]) => ({key, value: { int32Value }})) },
    input: { keyValueList: [...target, { key: 'conditions', value: conditions }] }
  }
}

export async function observeWosNativeQuery(page: Page, diagnostics: Diagnostics, requestId: string, query: Query) {
  const match = diagnostics.query(query.request_seq - 1, 1, page.id, 'request').events[0]
  if (match?.seq !== query.request_seq || match.request_id !== requestId ||
      match.frame_id !== query.frame_id || match.method !== 'POST') return
  try {
    const url = new URL(match.url ?? '')
    if (url.origin !== new URL(page.state().url).origin || url.pathname !== '/api/v1/Query') return
  } catch { return }
  const projected = projectWosNativeQuery(await page.originalRequestJson(requestId, query.frame_id), query)
  if (!projected) return
  return { path: '/api/v1/Query', requestId, at: match.at, seq: match.seq, data: projected }
}

export function projectWosNativeAuRoleQuery(raw: unknown, target: z.infer<typeof wosNativeAuRoleQuery>) {
  // 原理：只投影原生 516/1116 对当前客户端的单个角色查询。不给任意安全查询增加请求或回放入口。
  const packet = object(raw), header = object(packet?.header)
  const input = object(object(packet?.data)?.input)?.keyValueList
  if (header?.commandID !== 516 || header.dataType !== 1116 || header.serviceType !== 1 ||
      typeof header.requestID !== 'number' || !Number.isSafeInteger(header.requestID) || header.requestID <= 0 ||
      !Array.isArray(input) || input.length !== 2) return
  const entries = new Map(input.map(item => [object(item)?.key, object(item)?.value]))
  const leaf = object(entries.get('spacetimeguid')), targets = object(entries.get('auguids'))
  const array = object(targets?.stringArrayValue)
  if (!leaf || Object.keys(leaf).length !== 1 || leaf.stringValue !== target.spacetime_guid ||
      !targets || Object.keys(targets).length !== 1 || !array || Object.keys(array).length !== 1 ||
      !Array.isArray(array.stringArray) || array.stringArray.length !== 1 || array.stringArray[0] !== target.client_guid) return
  return { header: { commandID: 516, dataType: 1116, serviceType: 1, requestID: header.requestID },
    data: { input: { spacetimeguid: target.spacetime_guid, auguids: [target.client_guid] } } }
}

export async function observeWosNativeAuRoleQuery(page: Page, diagnostics: Diagnostics, requestId: string,
  target: z.infer<typeof wosNativeAuRoleQuery>) {
  const match = diagnostics.query(target.request_seq - 1, 1, page.id, 'request').events[0]
  if (match?.seq !== target.request_seq || match.request_id !== requestId ||
      match.frame_id !== target.frame_id || match.method !== 'POST') return
  const address = URL.parse(match.url ?? ''), visible = URL.parse(page.state().url)
  if (!address || address.origin !== visible?.origin || address.pathname !== '/api/v1/Query') return
  const projected = projectWosNativeAuRoleQuery(await page.originalRequestJson(requestId, target.frame_id), target)
  if (projected) return { path: '/api/v1/Query', requestId, at: match.at, seq: match.seq, ...projected }
}

export function projectWosNativeAuRoleCreate(raw: unknown, result: unknown, target: z.infer<typeof wosNativeAuRoleCreate>) {
  // 原理：只保留同客户端、时空、云区及唯一已批准角色。请求与回执均投影，不带安全账号或其他响应字段。
  const packet = object(raw), header = object(packet?.header), data = object(packet?.data)
  const input = fieldsOf(data?.input), param = fieldsOf(data?.param)
  const roles = object(object(input?.rolenames)?.stringArrayValue)?.stringArray
  const cloudID = target.cloud_id, desDataAreaID = target.area_id
  if (header?.commandID !== 513 || header.dataType !== 1116 || header.serviceType !== 1 ||
      header.cloudID !== cloudID || header.desDataAreaID !== desDataAreaID ||
      !input || Object.keys(input).length !== 3 || !param || Object.keys(param).length !== 3 ||
      object(param.type)?.int32Value !== 1116 || object(param.cloudid)?.int32Value !== cloudID ||
      object(param.areaid)?.int32Value !== desDataAreaID || object(input.auguid)?.stringValue !== target.client_guid ||
      object(input.spacetimeguid)?.stringValue !== target.spacetime_guid ||
      !Array.isArray(roles) || roles.length !== 1 || roles[0] !== target.role_name) return
  const received = object(result), reply = object(received?.header)
  const output = fieldsOf(object(received?.data)?.output)
  const errors = object(object(output?.errorcodes)?.int32ArrayValue)?.int32Array
  const requestID = reply?.requestID
  if (reply?.commandID !== 513 || reply.packetType !== 2 || typeof requestID !== 'number' ||
      !Number.isSafeInteger(requestID) || requestID <= 0 ||
      (header.requestID !== undefined && header.requestID !== requestID) || object(output?.ret)?.int32Value !== 0 ||
      !Array.isArray(errors) || errors.length !== 1 || errors[0] !== 0) return
  return { header: { commandID: 513, dataType: 1116, cloudID, desDataAreaID,
      ...(header.requestID === undefined ? {} : { requestID }) },
    data: { param: { type: 1116, cloudid: cloudID, areaid: desDataAreaID },
      input: { auguid: target.client_guid, spacetimeguid: target.spacetime_guid, rolenames: [target.role_name] } },
    response: { header: { commandID: 513, packetType: 2, requestID }, data: { output: { ret: 0, errorcodes: [0] } } } }
}

export async function observeWosNativeAuRoleCreate(page: Page, diagnostics: Diagnostics, requestId: string,
  target: z.infer<typeof wosNativeAuRoleCreate>, body: string) {
  const match = diagnostics.query(target.request_seq - 1, 1, page.id, 'request').events[0]
  if (match?.seq !== target.request_seq || match.request_id !== requestId ||
      match.frame_id !== target.frame_id || match.method !== 'POST') return
  const address = URL.parse(match.url ?? ''), visible = URL.parse(page.state().url)
  if (!address || address.origin !== visible?.origin || address.pathname !== '/api/v1/Create') return
  let payload: unknown
  try { payload = JSON.parse(body) } catch { return }
  const projected = projectWosNativeAuRoleCreate(await page.originalRequestJson(requestId, target.frame_id), payload, target)
  if (projected) return { requestId, seq: match.seq, at: match.at, bodySha256: createHash('sha256').update(body).digest('hex'), ...projected }
}

const screenRepositoryFields = ['$name', '$description', '$parentguid', '$label1', '$label2', '$label3', '$auType', '$webAuType']
const screenCopyFields = ['$name', 'quotedtype', '$repositoryGUID', 'spaceTime']

function typedField(value: unknown, key: string) {
  const row = object(value)
  return row && Object.keys(row).length === 1 ? row[key] : undefined
}

function typedList(value: unknown, type: string, items: string) {
  const list = typedField(typedField(value, type), items)
  return Array.isArray(list) ? list : undefined
}

function sameValues(actual: readonly unknown[] | undefined, expected: readonly unknown[]) {
  return actual?.length === expected.length && expected.every((value, index) => value === actual[index])
}

function screenCreateInput(raw: unknown, kind: 1001 | 1005, columns: readonly string[]) {
  const packet = object(raw)
  const header = object(packet?.header)
  const input = fieldsOf(object(packet?.data)?.input)
  if (header?.commandID !== 513 || header.serviceType !== 1 || header.packetType !== 2 || header.dataType !== kind ||
      !input || Object.keys(input).length !== (kind === 1001 ? 4 : 6) ||
      !sameValues(typedList(input.datafields, 'stringArrayValue', 'stringArray'), columns)) return
  const rows = typedList(input.datavalues, 'valueArray2DValue', 'arrays')
  if (rows?.length !== 1) return
  const values = typedField(rows[0], 'values')
  if (!Array.isArray(values) || values.length !== columns.length) return
  return { header, input, values }
}

function screenCreateResult(raw: unknown, requestHeader: Dict) {
  const packet = object(raw)
  const header = object(packet?.header)
  const output = fieldsOf(object(packet?.data)?.output)
  const nativeRequestId = header?.requestID
  if (header?.commandID !== 513 || header.serviceType !== 1 || header.packetType !== 2 ||
      typeof requestHeader.clientID !== 'number' || !Number.isSafeInteger(requestHeader.clientID) ||
      header.clientID !== requestHeader.clientID || typeof nativeRequestId !== 'number' ||
      !Number.isSafeInteger(nativeRequestId) || nativeRequestId <= 0 ||
      (requestHeader.requestID !== undefined && requestHeader.requestID !== nativeRequestId) ||
      !output || typedField(output.ret, 'int32Value') !== 0 ||
      !sameValues(typedList(output.errorcodes, 'int32ArrayValue', 'int32Array'), [0])) return
  const ids = typedList(output.ids, 'uint64ArrayValue', 'uint64Array')
  const guids = typedList(output.guids, 'stringArrayValue', 'stringArray')
  if (ids?.length !== 1 || guids?.length !== 1) return
  const parsedId = id.safeParse(ids[0])
  const parsedGuid = z.uuid().safeParse(guids[0])
  if (parsedId.success && parsedGuid.success) {
    return { nativeRequestId, id: parsedId.data, guid: parsedGuid.data }
  }
}

export function projectWosNativeClientScreenBind(repositoryRaw: unknown, repositoryResult: unknown,
  copyRaw: unknown, copyResult: unknown, target: ClientScreenBind) {
  // 原理：第一次原生请求创建目标客户端的画面引用仓。第二次仅可把冻结源文件复制到这个新仓。
  const repositoryInput = screenCreateInput(repositoryRaw, 1001, screenRepositoryFields)
  if (!repositoryInput || typedField(repositoryInput.input.createmode, 'int32Value') !== 1 ||
      typedField(repositoryInput.input.kind, 'int32Value') !== 3) return
  const repoValues = repositoryInput.values
  if (typedField(repoValues[0], 'stringValue') !== target.page_name ||
      typedField(repoValues[2], 'stringValue') !== target.client_guid ||
      typedField(repoValues[3], 'stringValue') !== '{"FUType":"21","type":1025}' ||
      typedField(repoValues[4], 'stringValue') !== target.group_guid) return
  const repository = screenCreateResult(repositoryResult, repositoryInput.header)
  if (!repository || [target.client_guid, target.group_guid, target.source_file_guid].includes(repository.guid)) return
  const copyInput = screenCreateInput(copyRaw, 1005, screenCopyFields)
  if (!copyInput || typedField(copyInput.input.createmode, 'int32Value') !== 3 ||
      typedField(copyInput.input.identifiertype, 'int32Value') !== 5 ||
      !sameValues(typedList(copyInput.input.guids, 'stringArrayValue', 'stringArray'), [target.source_file_guid]) ||
      !sameValues(typedList(copyInput.input.versions, 'int32ArrayValue', 'int32Array'), [target.source_file_version]) ||
      !sameValues(copyInput.values.map(value => typedField(value, 'stringValue')), ['App', 'add', repository.guid, ''])) return
  const copy = screenCreateResult(copyResult, copyInput.header)
  if (!copy || copy.nativeRequestId === repository.nativeRequestId ||
      [repository.guid, target.client_guid, target.group_guid, target.source_file_guid].includes(copy.guid)) return
  return { clientGuid: target.client_guid, groupGuid: target.group_guid,
    page: { name: target.page_name, sourceFileGuid: target.source_file_guid, sourceFileVersion: target.source_file_version },
    repository, copy }
}

export async function observeWosNativeClientScreenBind(page: Page, diagnostics: Diagnostics, copyRequestId: string,
  target: ClientScreenBind, copyBody: string, maximum: number) {
  if (copyRequestId === target.repository_request_id) return
  const stamp = page.observationStamp()
  const address = URL.parse(stamp.url)
  if (!address || !stamp.ready) return
  const path = address.origin + '/api/v1/Create'
  const observed = diagnostics.query(target.after_seq, 1200, page.id)
  if (observed.truncated) return
  const pick = (requestId: string, requestSeq: number) => {
    const retained = observed.events.filter(event => event.request_id === requestId)
    if (retained.length !== 3) return
    const [request, response, finished] = retained
    if (request.kind !== 'request' || request.seq !== requestSeq || request.method !== 'POST' ||
        request.frame_id !== target.frame_id || response.kind !== 'response' ||
        response.status !== 200 || response.frame_id !== target.frame_id || finished.kind !== 'finished' ||
        !retained.every(event => event.url === path)) return
    return { requestId, requestSeq, responseSeq: response.seq, finishedSeq: finished.seq, requestAt: request.at }
  }
  const repositoryTrace = pick(target.repository_request_id, target.repository_request_seq)
  const copyTrace = pick(copyRequestId, target.copy_request_seq)
  if (!repositoryTrace || !copyTrace || repositoryTrace.responseSeq >= copyTrace.requestSeq) return

  const [repoRaw, copyRaw, repoBody] = await Promise.all([
    page.originalRequestJson(target.repository_request_id, target.frame_id),
    page.originalRequestJson(copyRequestId, target.frame_id),
    page.responseBody(target.repository_request_id, maximum)
  ])
  const current = page.observationStamp()
  if (repoBody.status !== 'available' || repoBody.truncated || repoBody.encoding !== 'utf8' ||
      !current.ready || stamp.navigation !== current.navigation || stamp.privacy !== current.privacy ||
      stamp.url !== current.url || !page.requestBelongsToDocument(target.repository_request_id, target.frame_id) ||
      !page.requestBelongsToDocument(copyRequestId, target.frame_id)) return
  let projected: ReturnType<typeof projectWosNativeClientScreenBind>
  try {
    projected = projectWosNativeClientScreenBind(repoRaw, JSON.parse(repoBody.body), copyRaw, JSON.parse(copyBody), target)
  } catch { return }
  if (projected) return {
    ...projected, frameId: target.frame_id, afterSeq: target.after_seq,
    repository: { ...projected.repository, ...repositoryTrace,
      bodySha256: createHash('sha256').update(repoBody.body).digest('hex') },
    copy: { ...projected.copy, ...copyTrace, bodySha256: createHash('sha256').update(copyBody).digest('hex') }
  }
}
