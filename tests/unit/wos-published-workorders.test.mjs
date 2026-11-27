import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'
import { publishedWorkOrderMaterials } from '../fixtures/wos-native-pages/generate-published-workorders.mjs'

const guid = index => '11111111-1111-4111-8111-11111111111' + index
const publication = {
  status: 'verified', through: 'release', stages: [{ stage: 'release', status: 'verified', facts: {
    runtime: { name: 'test runtime', guid: guid(1), spacetimeGuid: guid(2), cloudId: 1, areaId: 2, modelVersion: '3' },
    methods: [{ name: 'IQueryWorkOrders' }, { name: 'IGetWorkOrder' }]
  } }]
}

async function render(operation, releaseEvidence) {
  const material = publishedWorkOrderMaterials({ name: '维修工单', namespace: 'isolated-test', releaseEvidence })
  const source = material.behavior.events.find(event => event.file === 'MaintenanceLoad').source
  const trace = []
  const summaries = []
  const rows = []
  const detail = []
  class StringMap {
    constructor(value) { Object.assign(this, value) }
    _insert(key, value) { this[key] = value }
  }
  class Variant {
    constructor(value) { this.value = value }
  }
  const sample = { recordId: '101', orderNo: 'T1', equipment: 'P1', status: 'OPEN', downtimeMinutes: 2 }
  let complete
  const finished = new Promise(resolve => { complete = resolve })
  vm.runInNewContext(source, {
    $Variable: { maintenanceTick: 1, maintenanceOperation: operation, maintenanceTarget: '101',
      maintenanceRequest: '{"page":1,"pagesize":20,"status":"OPEN"}',
      maintenanceRuntimeConfig: material.variables.variables.find(row => row.name === 'maintenanceRuntimeConfig').default },
    maintenance_summary: { setProperty(_, value) {
      summaries.push(value)
      if (value !== '正在读取工单…') complete()
    } },
    maintenance_orders: { SetCurrentRow() {}, SetData: value => rows.push(JSON.parse(JSON.stringify(value))) },
    maintenance_result: { setProperty: (_, value) => detail.push(value) },
    SetRunInfo(context, callback) { trace.push(context.spaceTime); callback({ ret: 0 }) },
    async Call(route, input) {
      const { value: dto } = input.params[0]
      trace.push(JSON.parse(JSON.stringify({ route, input, dto })))
      const result = operation === 'detail' ? { record: sample } : { rows: [sample], page: 1, pagesize: 20, total: 1 }
      return { ret: 0, errorcodes: [0], returndata: JSON.stringify({ ok: true, code: 'OK', requestid: dto.requestid, data: result }) }
    },
    StringMap, Variant, setTimeout, clearTimeout
  })
  await finished
  return { source, trace, summaries, rows, detail, sample }
}

test('unbound page displays the unavailable runtime and never calls or fabricates rows', async () => {
  const page = await render('query')
  assert.equal(page.summaries.at(-1), '等待已发布运行对象')
  assert.deepEqual(page.trace, [])
  assert.deepEqual(page.rows, [[]])
  assert.doesNotMatch(page.source, /generateWorkOrders|dispatchFixture|T1/)
})

test('query and detail use their frozen published methods, runtime and request schema', async () => {
  const list = await render('query', publication)
  const result = await render('detail', publication)
  assert.equal(list.source, (await render('query')).source)
  for (const view of [list, result]) {
    assert.equal(view.trace[0], guid(2))
    assert.equal(view.trace[1].input.name, 'test runtime')
    assert.equal(view.trace[1].dto.spacetimeguid, guid(2))
    assert.equal(view.trace[1].route.areaID, 2)
  }
  assert.equal(list.trace[1].input.funcname, 'IQueryWorkOrders')
  assert.equal(list.trace[1].dto.status, 'OPEN')
  assert.deepEqual(list.rows, [[], [list.sample]])
  assert.equal(result.trace[1].input.funcname, 'IGetWorkOrder')
  assert.equal(result.trace[1].dto.recordid, '101')
  assert.match(result.detail.at(-1), /T1.*2 分钟/)
})

test('native detail control accepts the current table row or a manually supplied ID', () => {
  const page = publishedWorkOrderMaterials({ name: '维修工单', namespace: 'isolated-test' })
  const event = file => page.behavior.events.find(row => row.file === file).source
  const variables = { maintenanceTick: 3, maintenanceOperation: 'query', maintenanceTarget: '' }
  const callbacks = []
  const notes = []
  let input = ''
  const env = { $Variable: variables, maintenance_id: { getProperty: () => input },
    maintenance_orders: { GetCurrentRow: callback => { callbacks.push(callback) } },
    maintenance_result: { setProperty: (_, value) => notes.push(value) },
    maintenance_status: { getProperty: () => 'OPEN' } }
  const click = file => vm.runInNewContext(event(file), { ...env })

  click('MaintenanceDetail')
  callbacks.pop()({ recordId: '18446744073709551615' })
  assert.deepEqual(variables, { maintenanceTick: 4, maintenanceOperation: 'detail', maintenanceTarget: '18446744073709551615' })

  click('MaintenanceDetail')
  callbacks.pop()(null)
  assert.equal(variables.maintenanceTick, 4)
  assert.match(notes.at(-1), /请先选择一条工单/)

  click('MaintenanceDetail')
  const oldSelection = callbacks.pop()
  click('MaintenanceQuery')
  oldSelection({ recordId: '101' })
  assert.equal(variables.maintenanceTick, 5)
  assert.equal(variables.maintenanceOperation, 'query')

  click('MaintenanceDetail')
  const superseded = callbacks.pop()
  input = ' 102 '
  click('MaintenanceDetail')
  superseded({ recordId: '103' })
  assert.equal(variables.maintenanceTick, 6)
  assert.equal(variables.maintenanceTarget, '102')
  assert.equal(callbacks.length, 0)
})
