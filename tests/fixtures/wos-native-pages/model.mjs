export const devices = [
  { id: 'plant-north', label: '北区示范厂', children: [
    { id: 'area-water', label: '循环水站', children: [
      { id: 'NW-P02', label: '循环泵 02' }, { id: 'NW-G04', label: '格栅 04' }
    ] },
    { id: 'area-power', label: '配电室', children: [{ id: 'NP-C01', label: '变频柜 01' }] }
  ] },
  { id: 'plant-south', label: '南区示范厂', children: [
    { id: 'area-cooling', label: '冷却区', children: [{ id: 'SC-F03', label: '冷却风机 03' }] }
  ] }
]

export function inspectionDraft(devices, fields) {
  const find = (nodes, id) => {
    for (const node of nodes) {
      if (node.children) {
        const child = find(node.children, id)
        if (child) return child
      } else if (node.id === id) return node
    }
    return null
  }
  const selected = find(devices, fields.deviceId)
  if (!selected) return { ok: false, field: 'deviceId', message: '请选择设备节点' }
  const inspector = typeof fields.inspector === 'string' ? fields.inspector.trim() : ''
  const notes = typeof fields.notes === 'string' ? fields.notes.trim() : ''
  if (!inspector || inspector.length > 24) return { ok: false, field: 'inspector', message: '请填写巡检员（1–24 字）' }
  if (!['normal', 'attention'].includes(fields.outcome)) return { ok: false, field: 'outcome', message: '请选择巡检结论' }
  if (notes.length > 120) return { ok: false, field: 'notes', message: '备注不能超过 120 字' }
  if (fields.outcome === 'attention' && !notes) return { ok: false, field: 'notes', message: '需关注的设备必须记录异常' }
  return { ok: true, draft: { deviceId: selected.id, deviceLabel: selected.label, inspector, outcome: fields.outcome, notes } }
}

export function dispatchView(result) {
  const labels = { NEW: '待派工', ASSIGNED: '已派工', IN_PROGRESS: '检修中', COMPLETED: '已完工', CANCELLED: '已取消' }
  const data = result.ok ? result.data : { items: [], total: 0, page: 1, pageSize: 1, aggregates: { byStatus: [], byArea: [] } }
  const statusCounts = Object.entries(labels).map(([status, name]) => ({
    name, count: data.aggregates.byStatus.find(row => row.status === status)?.count ?? 0
  }))
  const byArea = data.aggregates.byArea
  const chart = (title, categories, values, unit, type, color) => ({
    animation: false,
    title: { text: title, left: 12, top: 8 },
    tooltip: { trigger: 'axis' },
    grid: { left: 55, right: 22, top: 50, bottom: 30 },
    xAxis: { type: 'category', data: categories },
    yAxis: { type: 'value', name: unit, minInterval: 1 },
    series: [{ type, data: values, itemStyle: { color }, lineStyle: { color, width: 3 } }]
  })
  const lastPage = Math.max(1, Math.ceil(data.total / data.pageSize))
  return {
    rows: data.items.map(row => ({ ...row, statusLabel: labels[row.status] })),
    summary: result.ok ? '第 ' + data.page + ' / ' + lastPage + ' 页 · ' + data.total + ' 条' :
      result.error.code + ' · ' + result.error.field + ' · ' + result.error.message,
    lastPage,
    statusChart: chart('各状态工单数（筛选全集）', statusCounts.map(row => row.name),
      statusCounts.map(row => row.count), '单', 'bar', '#2563eb'),
    downtimeChart: chart('各区域累计停机（筛选全集）', byArea.map(row => row.area), byArea.map(row => row.totalDowntimeMinutes),
      '分钟', 'line', '#087f78')
  }
}

export function dispatchDetail(result) {
  if (!result.ok) return result.error.message
  const row = result.data
  return [row.id + ' · ' + row.title, row.plantName + ' / ' + row.areaName,
    row.equipment + ' · ' + row.priority + ' · ' + row.downtimeMinutes + ' 分钟', row.createdAt,
    '处理人员：' + (row.technician ?? '未分配'),
    row.description].join('\n')
}
