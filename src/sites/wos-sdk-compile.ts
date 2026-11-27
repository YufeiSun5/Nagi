import { setTimeout as delay } from 'node:timers/promises'
import { inflateSync } from 'node:zlib'
import type { Diagnostics } from '../browser/diagnostics'
import type { Page, SocketFrameObservation } from '../browser/page'

type Data = Record<string, unknown>
type Receipt = 'receipt_confirmed' | 'receipt_mismatch' | 'timeout_unknown' | 'ambiguous_receipt' | 'failed' | 'result_unknown'
const object = (value: unknown): Data | undefined => value !== null && typeof value === 'object' && !Array.isArray(value)
  ? value as Data : undefined
const list = (value: unknown) => Array.isArray(value) ? value : undefined
const scalar = (value: unknown) => typeof value === 'string' || typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined

function field(value: unknown, key: string): unknown {
  const current = object(value)
  if (!current) return undefined
  const wrapped = object(current.stringDictionaryValue) ?? current
  const entries = list(wrapped.keyValueList)
  if (!entries) return Object.hasOwn(wrapped, key) ? wrapped[key] : undefined
  const matches = entries.map(object).filter(item => item?.key === key)
  return matches.length === 1 ? matches[0]?.value : undefined
}

function scalarField(root: unknown, key: string) {
  const value = field(root, key)
  const wrapped = object(value)
  return scalar(value) ?? scalar(wrapped?.int32Value) ?? scalar(wrapped?.uint64Value) ?? scalar(wrapped?.stringValue)
}

function dictionaryArray(value: unknown) {
  return list(value) ?? list(object(object(value)?.stringDictionaryArrayValue)?.keyValueList)
}

function sdkErrors(root: unknown) {
  return list(object(object(field(root, 'errorcodes'))?.int32ArrayValue)?.int32Array)
}

function noSdkErrors(root: unknown) {
  const errors = sdkErrors(root)
  return !!errors?.length && errors.every(code => code === 0)
}

function matchesCompile(value: Data, modelId: string, version: string) {
  const data = object(value.data) ?? value
  const param = data.param
  const input = data.input
  const configs = dictionaryArray(field(input, 'configs'))
  if (scalarField(param, 'type') !== 1062 || scalarField(input, 'taskKind') !== 6 || configs?.length !== 1) return false
  const config = configs[0]
  const names = field(config, 'functionnames')
  const functions = list(names) ?? list(object(object(names)?.stringArrayValue)?.stringArray)
  return scalarField(config, 'objectType') === 1005 && scalarField(config, 'identifierType') === 1 && String(scalarField(config, 'id')) === modelId &&
    String(scalarField(config, 'version')) === version && functions?.length === 0
}

function compileOutput(value: unknown) {
  const data = object(value)
  for (const result of [data?.callback, data?.output, value]) {
    const task = scalarField(result, 'taskid')
    if (task !== undefined && /^[1-9][0-9]{0,19}$/.test(String(task)) && dictionaryArray(field(result, 'returninfo')) &&
        (field(result, 'errorcodes') === undefined || noSdkErrors(result))) return true
  }
  return false
}

function decode(frame: SocketFrameObservation): Data | undefined {
  try {
    const text = frame.opcode === 1 ? frame.payload : frame.opcode === 2
      ? inflateSync(Buffer.from(frame.payload, 'base64'), { maxOutputLength: 524_288 }).toString('utf8') : undefined
    return text ? object(JSON.parse(text)) : undefined
  } catch { return undefined }
}

export function sdkCompileSocketMatcher(modelId: string, version: string) {
  const requests = new Map<string, { accepted: boolean; completed: boolean; failed: boolean }>()
  let duplicate = false
  return {
    accept(frame: SocketFrameObservation) {
      const payload = decode(frame)
      const header = object(payload?.header)
      const id = scalar(header?.requestID)
      if (!payload || !header || !frame.connection || id === undefined) return
      const key = JSON.stringify([frame.connection, String(id)])
      if (frame.sent) {
        if ((header.packetType !== undefined && header.packetType !== 1) || header.commandID !== 769 ||
            !matchesCompile(payload, modelId, version)) return
        if (requests.has(key)) duplicate = true
        requests.set(key, { accepted: false, completed: false, failed: false })
        return
      }
      const request = requests.get(key)
      if (!request) return
      const data = object(payload.data)
      if (header.packetType === 2 && header.commandID === 769) {
        const ret = scalarField(data?.output, 'ret')
        const errors = sdkErrors(data?.output)
        if (ret === 0 && noSdkErrors(data?.output)) request.accepted = true
        else if ((typeof ret === 'number' && ret !== 0) || errors?.some(code => typeof code === 'number' && code !== 0)) request.failed = true
      }
      if (header.packetType === 3 && header.commandID === 770 && compileOutput(data)) {
        if (typeof data?.ret === 'number' && data.ret !== 0) request.failed = true
        else request.completed = true
      }
    },
    get count() { return requests.size + Number(duplicate) },
    get status(): Receipt | undefined {
      const state = requests.values().next().value
      return duplicate || requests.size > 1 ? 'ambiguous_receipt' : state?.failed ? 'failed' :
        state?.accepted && state.completed ? 'receipt_confirmed' : undefined
    }
  }
}

export async function observeSdkCompile(page: Page, diagnostics: Diagnostics, origin: string, frame: string,
  modelId: string, version: string, send: () => Promise<void>): Promise<Receipt> {
  const sockets = sdkCompileSocketMatcher(modelId, version)
  const detach = page.observeSocketFrames(frame => sockets.accept(frame))
  const cursor = diagnostics.cursor
  const endpoint = origin + '/api/v1/AsyncCreate'
  try {
    await send()
    const until = Date.now() + 9000
    do {
      if (page.state().site_notice?.blocking) return 'result_unknown'
      const observed = diagnostics.query(cursor, 1200, page.id)
      if (observed.truncated) return 'result_unknown'
      const http = observed.events.filter(event => event.kind === 'request' && event.url === endpoint && event.method === 'POST' &&
        event.frame_id === frame && !!event.request_id && matchesCompile(object(page.requestJson(event.request_id)) ?? {}, modelId, version))
      if (http.length + sockets.count > 1) return 'ambiguous_receipt'
      if (sockets.status) return sockets.status
      const request = http[0]?.request_id
      if (request) {
        const events = observed.events.filter(event => event.request_id === request)
        if (events.some(event => event.kind === 'failed' || (event.kind === 'response' && (event.status ?? 0) >= 400))) return 'failed'
        if (events.some(event => event.kind === 'finished')) {
          try {
            const captured = await page.responseBody(request, 65536)
            const value = !captured.truncated && captured.encoding === 'utf8' ? object(JSON.parse(captured.body ?? '')) : undefined
            const data = object(value?.data) ?? value
            if (data?.ret === 0 && compileOutput(data)) return 'receipt_confirmed'
            return typeof data?.ret === 'number' && data.ret !== 0 ? 'receipt_mismatch' : 'timeout_unknown'
          } catch { return 'result_unknown' }
        }
      }
      await delay(75)
    } while (Date.now() < until)
    return 'timeout_unknown'
  } finally { detach() }
}
