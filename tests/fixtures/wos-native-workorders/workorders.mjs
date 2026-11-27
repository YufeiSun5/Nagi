export const plants = [
  { id: 'P01', name: '北区示范厂', areas: [
    { id: 'A01', name: '循环水站' }, { id: 'A02', name: '空压站' }, { id: 'A03', name: '配电室' }
  ] },
  { id: 'P02', name: '中区示范厂', areas: [
    { id: 'A04', name: '供水车间' }, { id: 'A05', name: '动力车间' }, { id: 'A06', name: '装配车间' }
  ] },
  { id: 'P03', name: '南区示范厂', areas: [
    { id: 'A07', name: '输送工段' }, { id: 'A08', name: '冷却塔区' }, { id: 'A09', name: '污水处理区' }
  ] }
]
export const statuses = ['NEW', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']
export const statusNames = { NEW: '待派工', ASSIGNED: '已派工', IN_PROGRESS: '检修中', COMPLETED: '已完工', CANCELLED: '已取消' }
export const priorities = ['P1', 'P2', 'P3', 'P4']
export const defaultQuery = Object.freeze({ page: 1, pageSize: 20, sortBy: 'createdAt', sortDirection: 'desc' })
export const taskChange = Object.freeze({
  id: 'maintenance-workorder-dispatch-v1',
  title: '检修派工看板从示例列表接入可核对的业务查询',
  instruction: '在两份相同基线副本中完成同一个查询和详情改动。按工厂、区域、状态、优先级、报修日期和关键词组合查询，后端排序分页。状态数量和区域数量及停机时长均按筛选后的全量结果计算。详情按工单 ID 独立回读。展示有数据、空结果和结构化参数错误。',
  request: Object.freeze({ plant: 'P02', area: 'A05', statuses: Object.freeze(['NEW', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED']),
    priorities: Object.freeze(['P1', 'P2', 'P3']), from: '2026-01-15', to: '2026-06-15', keyword: '检修',
    page: 2, pageSize: 3, sortBy: 'downtimeMinutes', sortDirection: 'desc' })
})

const equipmentTypes = ['循环泵', '换热泵', '冷却风机', '液压站', '输送机', '变频柜', '压缩机', '滤网机']
const issues = ['计划检修', '巡视异常复核', '检修后复测', '异常报警处置', '停机保养']
const inspections = ['核对运行电流及稳定性', '记录轴承温度和振动', '复核管路压力及泄漏', '校核联锁保护并记录结果']
const sortFields = ['createdAt', 'priority', 'downtimeMinutes', 'id']
const supportedFields = ['plant', 'area', 'statuses', 'priorities', 'from', 'to', 'keyword', ...Object.keys(defaultQuery)]
const dayMs = 86_400_000
const start = Date.UTC(2026, 0, 1)
const dateFor = day => new Date(start + day * dayMs).toISOString().slice(0, 10)
const compare = (left, right) => left === right ? 0 : left < right ? -1 : 1

export function generateWorkOrders() {
  let seed = 4323985
  const next = max => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return (seed >>> 8) % max
  }
  return Array.from({ length: 480 }, (_, index) => {
    const site = plants[index % plants.length]
    const area = site.areas[Math.floor(index / plants.length) % site.areas.length]
    const type = equipmentTypes[next(equipmentTypes.length)]
    const equipment = `${area.id}-${String(1 + next(12)).padStart(2, '0')} ${type}`
    const issue = issues[next(issues.length)]
    const status = statuses[next(statuses.length)]
    const priority = priorities[next(priorities.length)]
    const reported = next(180)
    const downtimeMinutes = status === 'NEW' || status === 'CANCELLED' ? 0 : next(301)
    return {
      id: 'WO-' + String(index + 1).padStart(4, '0'), plant: site.id, plantName: site.name, area: area.id, areaName: area.name,
      equipment, title: `${type}${issue}`, description: `${area.name} ${equipment}，${inspections[next(inspections.length)]}。`,
      requestedBy: '模拟报修员-' + String(1 + next(18)).padStart(2, '0'),
      technician: status === 'NEW' || status === 'CANCELLED' ? null : '模拟检修组-' + String(1 + next(9)).padStart(2, '0'),
      status, priority, createdAt: dateFor(reported), updatedAt: dateFor(reported + next(15)), downtimeMinutes,
      estimatedMinutes: 15 + 5 * next(49)
    }
  })
}

const failed = (code, field, message) => ({ ok: false, error: { code, field, message } })
const success = data => ({ ok: true, data })

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(value + 'T00:00:00.000Z')
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function validateRequest(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) return failed('INVALID_REQUEST', 'request', '查询参数必须是对象。')
  const unsupported = Object.keys(request).find(key => !supportedFields.includes(key))
  if (unsupported) return failed('INVALID_REQUEST', 'request', '查询包含不支持的字段。')
  const query = { ...defaultQuery, ...request }
  const site = plants.find(plant => plant.id === query.plant)
  if (query.plant !== undefined && !site) return failed('INVALID_FILTER', 'plant', '工厂编号无效。')
  if (query.area !== undefined && !(site ? [site] : plants).some(plant => plant.areas.some(area => area.id === query.area))) {
    return failed('INVALID_FILTER', 'area', '区域编号无效或与工厂不一致。')
  }
  for (const [field, allowed] of [['statuses', statuses], ['priorities', priorities]]) {
    const values = query[field]
    if (values !== undefined && (!Array.isArray(values) || new Set(values).size !== values.length ||
        !values.every(value => allowed.includes(value)))) return failed('INVALID_FILTER', field, '筛选选项无效或重复。')
  }
  for (const field of ['from', 'to']) {
    if (query[field] !== undefined && !validDate(query[field])) return failed('INVALID_DATE_RANGE', field, '日期必须为有效的 YYYY-MM-DD。')
  }
  if (query.from && query.to && query.from > query.to) return failed('INVALID_DATE_RANGE', 'to', '结束日期不得早于起始日期。')
  if (query.keyword !== undefined && (typeof query.keyword !== 'string' || query.keyword.length > 80)) {
    return failed('INVALID_FILTER', 'keyword', '关键词须为最多 80 个字符的文本。')
  }
  if (!Number.isInteger(query.page) || query.page < 1 || query.page > 10000) return failed('INVALID_PAGINATION', 'page', '页码须为 1 至 10000 的整数。')
  if (!Number.isInteger(query.pageSize) || query.pageSize < 1 || query.pageSize > 50) return failed('INVALID_PAGINATION', 'pageSize', '每页条数须为 1 至 50 的整数。')
  if (!sortFields.includes(query.sortBy)) return failed('INVALID_SORT', 'sortBy', '排序字段无效。')
  if (!['asc', 'desc'].includes(query.sortDirection)) return failed('INVALID_SORT', 'sortDirection', '排序方向须为 asc 或 desc。')
  return success({ ...query, keyword: query.keyword?.trim().toLowerCase() })
}

export function queryWorkOrders(rows, request = {}) {
  try {
    const validated = validateRequest(request)
    if (!validated.ok) return validated
    const { plant, area, statuses: selectedStatuses, priorities: selectedPriorities, from, to, keyword,
      page, pageSize, sortBy, sortDirection } = validated.data
    const filtered = rows.filter(row =>
      (!plant || row.plant === plant) && (!area || row.area === area) &&
      (!selectedStatuses?.length || selectedStatuses.includes(row.status)) &&
      (!selectedPriorities?.length || selectedPriorities.includes(row.priority)) &&
      (!from || row.createdAt >= from) && (!to || row.createdAt <= to) &&
      (!keyword || [row.id, row.title, row.equipment, row.description].some(value => value.toLowerCase().includes(keyword))))

    const counts = new Map(statuses.map(status => [status, 0]))
    const groups = new Map()
    for (const row of filtered) {
      counts.set(row.status, counts.get(row.status) + 1)
      const group = groups.get(row.area) ?? { plant: row.plant, area: row.area, count: 0, totalDowntimeMinutes: 0 }
      group.count++
      group.totalDowntimeMinutes += row.downtimeMinutes
      groups.set(row.area, group)
    }
    const direction = sortDirection === 'asc' ? 1 : -1
    filtered.sort((left, right) => direction * compare(left[sortBy], right[sortBy]) || compare(left.id, right.id))
    const startIndex = (page - 1) * pageSize
    return success({ items: filtered.slice(startIndex, startIndex + pageSize), total: filtered.length, page, pageSize,
      aggregates: {
        byStatus: [...counts].map(([status, count]) => ({ status, count })),
        byArea: [...groups.values()].sort((left, right) => compare(left.area, right.area))
      } })
  } catch {
    return failed('QUERY_FAILED', 'request', '工单查询失败，请稍后重试。')
  }
}

export function getWorkOrder(rows, id) {
  if (typeof id !== 'string' || !/^WO-[0-9]{4}$/.test(id)) return failed('INVALID_ID', 'id', '工单编号格式无效。')
  try {
    const row = rows.find(record => record.id === id)
    return row ? success(row) : failed('NOT_FOUND', 'id', '该工单不存在。')
  } catch {
    return failed('QUERY_FAILED', 'id', '读取工单失败，请稍后重试。')
  }
}
