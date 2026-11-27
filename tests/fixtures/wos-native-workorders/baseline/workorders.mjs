// Original dispatch-list behavior. Existing list and detail fields are consumed by the page.
const listDefaults = { page: 1, pageSize: 20 }
const success = data => ({ ok: true, data })
const failure = (code, field, message) => ({ ok: false, error: { code, field, message } })

export function queryWorkOrders(rows, request = {}) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    return failure('INVALID_REQUEST', 'request', '查询参数必须是对象。')
  }
  const { plant, keyword = '', page, pageSize } = { ...listDefaults, ...request }
  if (typeof keyword !== 'string') return failure('INVALID_FILTER', 'keyword', '关键词必须是文本。')
  if (!Number.isInteger(page) || page < 1) return failure('INVALID_PAGINATION', 'page', '页码必须为正整数。')
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 50) {
    return failure('INVALID_PAGINATION', 'pageSize', '每页条数须为 1 至 50 的整数。')
  }
  try {
    const text = keyword.trim().toLowerCase()
    const matches = rows.filter(row => (!plant || row.plant === plant) &&
      (!text || row.title.toLowerCase().includes(text) || row.id.toLowerCase().includes(text)))
    matches.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
    const offset = (page - 1) * pageSize
    return success({ items: matches.slice(offset, offset + pageSize), total: matches.length, page, pageSize })
  } catch {
    return failure('QUERY_FAILED', 'request', '工单查询失败，请稍后重试。')
  }
}

export function getWorkOrder(rows, id) {
  if (typeof id !== 'string' || !/^WO-[0-9]{4}$/.test(id)) return failure('INVALID_ID', 'id', '工单编号格式无效。')
  try {
    const record = rows.find(row => row.id === id)
    return record ? success(record) : failure('NOT_FOUND', 'id', '该工单不存在。')
  } catch {
    return failure('QUERY_FAILED', 'id', '读取工单失败，请稍后重试。')
  }
}
