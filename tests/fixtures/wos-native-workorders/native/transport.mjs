export const nativeMethod = 'IQueryWorkOrders'
const guidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const digestPattern = /^[a-f0-9]{64}$/
const safeId = /^[a-zA-Z0-9_-]{8,80}$/

export function validateBinding(binding, expectedDataset) {
  const integer = value => Number.isInteger(value) && value >= 0 && value <= 2147483647
  if (!binding || binding.nonproduction !== true || binding.method !== nativeMethod ||
      !guidPattern.test(binding.spaceTime) || !integer(binding.cloudId) || !integer(binding.areaId) ||
      typeof binding.objectName !== 'string' || !binding.objectName.trim() || binding.objectName.length > 192 ||
      /[\u0000-\u001f\u007f]/.test(binding.objectName) || !safeId.test(binding.runId) ||
      !guidPattern.test(binding.calculationGuid) || !digestPattern.test(binding.sourceSha256) ||
      !digestPattern.test(binding.releaseProofSha256) || !digestPattern.test(expectedDataset) ||
      binding.dataset !== expectedDataset || binding.revision !== 'native-v1' ||
      (binding.expiresAt !== undefined && (!Number.isSafeInteger(binding.expiresAt) || binding.expiresAt <= 0))) {
    throw new Error('BOUNDARY_CONTRACT_UNVERIFIED')
  }
  const keys = [
    'nonproduction', 'method', 'spaceTime', 'cloudId', 'areaId', 'objectName', 'runId',
    'calculationGuid', 'sourceSha256', 'releaseProofSha256', 'dataset', 'revision'
  ]
  if (binding.expiresAt !== undefined) keys.push('expiresAt')
  return Object.fromEntries(keys.map(key => [key, binding[key]]))
}

// This function is staged verbatim into the WOS data-change script. It has no live access here.
export function createNativeTransport(sdk, binding, sequence) {
  const map = (value, code = 'RETURN_CONTAINER_MISMATCH') => {
    if (typeof value?.map !== 'object' || value.map === null || Array.isArray(value.map)) throw new Error(code)
    return value.map
  }
  const elements = value => {
    if (!Array.isArray(value?.elements)) throw new Error('RETURN_CONTAINER_MISMATCH')
    return value.elements
  }
  const integer = value => {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('RETURN_CONTAINER_MISMATCH')
    return value
  }
  const row = value => {
    const fields = map(value)
    const text = key => {
      if (typeof fields[key] !== 'string') throw new Error('ROW_NORMALIZATION_FAILED')
      return fields[key]
    }
    for (const key of ['createdat', 'updatedat']) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text(key))) throw new Error('ROW_NORMALIZATION_FAILED')
    }
    if (!/^WO-\d{4}$/.test(text('id')) || !/^P0[1-3]$/.test(text('plant')) || !/^A0[1-9]$/.test(text('area')) ||
        !['NEW', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'].includes(text('status')) ||
        !/^P[1-4]$/.test(text('priority'))) throw new Error('ROW_NORMALIZATION_FAILED')
    return {
      id: text('id'), plant: text('plant'), plantName: text('plantname'), area: text('area'), areaName: text('areaname'),
      equipment: text('equipment'), title: text('title'), description: text('description'), requestedBy: text('requestedby'),
      technician: text('technician') || null, status: text('status'), priority: text('priority'), createdAt: text('createdat'),
      updatedAt: text('updatedat'), downtimeMinutes: integer(fields.downtime), estimatedMinutes: integer(fields.estimated)
    }
  }
  const decode = (raw, request) => {
    if (raw?.ret !== 0 || !Array.isArray(raw.errorcodes) || raw.errorcodes.some(code => code !== 0)) {
      throw new Error('CALL_PLATFORM_FAILED')
    }
    if (typeof raw.returndata !== 'string') throw new Error('RETURN_CONTAINER_MISMATCH')
    const response = map(JSON.parse(raw.returndata))
    if (response.requestid !== request.requestid || response.operation !== request.operation ||
        response.dataset !== binding.dataset || response.revision !== binding.revision) throw new Error('CALL_CORRELATION_FAILED')
    const receipt = { requestid: request.requestid, operation: request.operation, dataset: response.dataset,
      revision: response.revision, platform_ret: raw.ret, platform_errorcodes: raw.errorcodes,
      ...(binding.expiresAt === undefined ? {} : { request, release_proof_sha256: binding.releaseProofSha256 }) }
    if (response.ok === false || response.ok === 0) {
      const error = map(response.error)
      if (!/^[A-Z][A-Z_]+$/.test(error.code) || typeof error.field !== 'string' || typeof error.message !== 'string') {
        throw new Error('RETURN_CONTAINER_MISMATCH')
      }
      return { ok: false, error, receipt: { ...receipt, outcome: error.code, field: error.field } }
    }
    if (response.ok !== true && response.ok !== 1) throw new Error('RETURN_CONTAINER_MISMATCH')
    if (request.operation === 'detail') {
      const data = row(response.data)
      if (data.id !== request.id) throw new Error('CALL_CORRELATION_FAILED')
      return { ok: true, data, receipt: { ...receipt, outcome: 'OK', id: data.id, title: data.title, equipment: data.equipment,
        technician: data.technician, priority: data.priority, status: data.status, createdAt: data.createdAt,
        downtimeMinutes: data.downtimeMinutes } }
    }
    const data = map(response.data)
    const total = integer(data.total), page = integer(data.page), pageSize = integer(data.pagesize)
    const items = elements(data.items).map(row)
    const aggregates = map(data.aggregates)
    const byStatus = elements(aggregates.bystatus).map(value => {
      const item = map(value)
      return { status: item.status, count: integer(item.count) }
    })
    const byArea = elements(aggregates.byarea).map(value => {
      const item = map(value)
      if (!/^P0[1-3]$/.test(item.plant) || !/^A0[1-9]$/.test(item.area)) throw new Error('RETURN_CONTAINER_MISMATCH')
      return { plant: item.plant, area: item.area, count: integer(item.count), totalDowntimeMinutes: integer(item.downtime) }
    })
    const statuses = ['NEW', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']
    if (page !== (request.page ?? 1) || pageSize !== (request.pagesize ?? 20) ||
        items.length !== Math.min(pageSize, Math.max(0, total - (page - 1) * pageSize)) ||
        new Set(items.map(item => item.id)).size !== items.length ||
        byStatus.length !== statuses.length || byStatus.some((item, index) => item.status !== statuses[index]) ||
        byStatus.reduce((count, item) => count + item.count, 0) !== total ||
        byArea.reduce((count, item) => count + item.count, 0) !== total ||
        new Set(byArea.map(item => item.area)).size !== byArea.length) throw new Error('CALL_RESULT_INCONSISTENT')
    return { ok: true, data: { items, total, page, pageSize, aggregates: { byStatus, byArea } },
      receipt: { ...receipt, outcome: 'OK', total, page, pageSize, ids: items.map(item => item.id), byStatus, byArea } }
  }
  const withinWindow = () => binding.expiresAt === undefined || Date.now() < binding.expiresAt
  const call = async (operation, value) => {
    if (!withinWindow()) throw new Error('TEMPORARY_RUNTIME_EXPIRED')
    if (![sdk.SetRunInfo, sdk.Call, sdk.StringMap, sdk.Variant].every(fn => typeof fn === 'function')) {
      throw new Error('BOUNDARY_CONTRACT_UNVERIFIED')
    }
    const request = { requestid: binding.runId + '-' + sequence, operation }
    if (operation === 'detail') {
      request.id = value
    } else {
      const keys = { plant: 'plant', area: 'area', statuses: 'statuses', priorities: 'priorities',
        from: 'from', to: 'to', keyword: 'keyword', page: 'page', pageSize: 'pagesize', sortBy: 'sortby', sortDirection: 'sortdirection' }
      for (const [field, item] of Object.entries(value)) {
        if (!Object.hasOwn(keys, field)) throw new Error('REQUEST_ADAPTER_INVALID')
        if (field === 'statuses' || field === 'priorities') {
          if (!Array.isArray(item) || item.some(entry => typeof entry !== 'string' || entry.includes(','))) {
            throw new Error('REQUEST_ADAPTER_INVALID')
          }
          request[keys[field]] = item.join(',')
        } else {
          request[keys[field]] = item
        }
      }
    }
    let timer
    let active = true
    try {
      return await Promise.race([
        (async () => {
          await new Promise((resolve, reject) => {
            sdk.SetRunInfo({ stType: 4, spaceTime: binding.spaceTime }, state => {
              if (state === false || (state && state.ret !== undefined && Number(state.ret) !== 0)) {
                reject(new Error('RUN_CONTEXT_FAILED'))
              } else {
                resolve()
              }
            })
          })
          if (!active || !sdk.isCurrent()) throw new Error('REQUEST_ADAPTER_STALE')
          if (!withinWindow()) throw new Error('TEMPORARY_RUNTIME_EXPIRED')
          const dto = new sdk.StringMap({})
          for (const [key, item] of Object.entries(request)) {
            if (typeof item === 'string') dto._insert(key, item, 'string')
            else if (Number.isInteger(item) && item >= -2147483648 && item <= 2147483647) dto._insert(key, item, 'int32')
            else throw new Error('REQUEST_ADAPTER_INVALID')
          }
          const param = new sdk.StringMap({ type: 21001, cloudID: binding.cloudId, timeout: 5000 })
          param._insert('areaID', binding.areaId, 'int32')
          const input = new sdk.StringMap({ identifierType: 2, name: binding.objectName,
            funcname: binding.method, params: [new sdk.Variant(dto)] })
          const reply = await sdk.Call(param, input)
          if (!withinWindow()) throw new Error('TEMPORARY_RUNTIME_EXPIRED')
          return decode(reply, request)
        })(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('CALL_TIMEOUT')), 9000) })
      ])
    } finally {
      active = false
      clearTimeout(timer)
    }
  }
  // The page state event sends exactly one approved call, with no mock fallback.
  return { query: request => call('query', request), detail: id => call('detail', id) }
}
