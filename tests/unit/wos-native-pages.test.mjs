import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { createServer } from 'vite'
import { generate } from '../fixtures/wos-native-pages/generate.mjs'
import { preparePageComparison } from '../fixtures/wos-native-pages/prepare-comparison.mjs'
import { generateWorkOrders, getWorkOrder, taskChange } from '../fixtures/wos-native-workorders/workorders.mjs'

const directory = fileURLToPath(new URL('../fixtures/wos-native-pages/', import.meta.url))
const readJson = file => readFile(file, 'utf8').then(JSON.parse)
const golden = await readJson(new URL('../fixtures/wos-native-workorders/acceptance.json', import.meta.url))
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const vite = await createServer({ configFile: false, server: { middlewareMode: true, watch: null, ws: false } })
after(() => vite.close())
const { assemblyAssets, componentIndex } = await vite.ssrLoadModule('/src/sites/wos-page-assembly-assets.ts')

const kinds = ['layout', 'static', 'variables', 'behavior', 'bindings']
const scenarios = ['dispatch', 'inspection']

test('两种页面共用旧、新输入及说明，冻结文件可逐字节重建', async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'nagi-native-materials-'))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  await generate(temporary)
  for (const scenario of scenarios) {
    for (const name of [...kinds, 'start', 'pair']) {
      const file = scenario + '/' + name + '.json'
      assert.deepEqual(await readFile(join(temporary, file)), await readFile(join(directory, file)), file)
    }
    const path = join(directory, scenario)
    const start = await readJson(join(path, 'start.json'))
    const pair = await readJson(join(path, 'pair.json'))
    const startHash = hash(await readFile(join(path, 'start.json')))
    assert.equal(pair.inputs.old, startHash)
    assert.equal(pair.inputs.new, startHash)
    assert.equal(hash(await readFile(join(path, pair.brief))), start.brief_sha256)
    for (const kind of kinds) {
      assert.equal(hash(await readFile(join(path, kind + '.json'))), pair.assets[kind + '_sha256'])
      assert.equal(start[kind + '_sha256'], pair.assets[kind + '_sha256'])
    }
    if (scenario === 'dispatch') assert.equal(start.data_sha256, golden.fixtureSha256)
  }
})

test('实际对照的两份起始包逐字节相同，均未发放参考实现', async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'nagi-native-comparison-'))
  t.after(() => rm(temporary, { recursive: true, force: true }))
  const { directory, frontend, native_baseline_sha256, shared_manifest_sha256 } = await preparePageComparison(join(temporary, 'pair'))
  const legacy = join(directory, 'legacy')
  const workflow = join(directory, 'workflow')
  const readBoth = async (...names) => {
    const content = await readFile(join(legacy, ...names))
    assert.deepEqual(content, await readFile(join(workflow, ...names)))
    return content
  }
  assert.equal(hash(await readBoth('comparison-input.json')), shared_manifest_sha256)
  for (const [name, proof] of Object.entries(frontend)) assert.equal(hash(await readBoth('frontend', name)), proof.sha256)
  assert.equal(hash(await readBoth('workorders.json')), golden.fixtureSha256)
  const native = await readBoth('native-baseline', 'IQueryWorkOrders.txt')
  assert.equal(hash(native), native_baseline_sha256)
  assert.doesNotMatch(native.toString(), /INVALID_DATE_RANGE|aggregates\["byarea"\]/)
  const started = await readBoth('frontend', 'behavior.json')
  assert.doesNotMatch(started.toString(), /generateWorkOrders|dispatchFixture|transport\.query/)
  await assert.rejects(readFile(join(legacy, 'acceptance.json')), { code: 'ENOENT' })
})

test('生产五文件解析器读取混合看板与独立树表单，篡改的冻结输入被拒绝', async t => {
  const root = await mkdtemp(join(tmpdir(), 'nagi-native-asset-read-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const task = 'wos4-artifacts/tasks/fixture'
  await mkdir(join(root, task, 'assets'), { recursive: true })
  for (const scenario of scenarios) {
    const doc = await readJson(join(directory, scenario, 'static.json'))
    const pair = await readJson(join(directory, scenario, 'pair.json'))
    const storage = 'assets/' + scenario
    await cp(join(directory, scenario), join(root, task, storage), { recursive: true })
    const authority = { page_name: doc.pageProperty.name, assets: { ...pair.assets, directory: storage } }
    const material = await assemblyAssets(root, task, authority)
    const controls = material.controls.map(node => node.prototypeName)
    const layout = componentIndex(material.layout.objects)
    if (scenario === 'dispatch') {
      assert.equal(controls.filter(type => type === 'ElementTable').length, 1)
      assert.equal(controls.filter(type => type === 'ElementChart').length, 2)
      assert.equal(controls.filter(type => type === 'ElementDateTimePicker').length, 2)
      assert.equal(material.configurations[0].configuration.columns.length, 7)
      assert.equal(material.events.length, 8)
    } else {
      assert.equal(controls.includes('ElementTree'), true)
      assert.equal(controls.includes('ElementTable') || controls.includes('ElementChart'), false)
      assert.equal(layout.filter(node => node.prototypeName === 'RContainer').length, 2)
      assert.equal(material.configurations.length, 0)
    }
    const altered = join(root, task, storage, 'bindings.json')
    await writeFile(altered, (await readFile(altered, 'utf8')) + '\n')
    await assert.rejects(assemblyAssets(root, task, authority), { code: 'page_assembly_assets_unverified' })
  }
})

async function scriptHarness(scenario) {
  const folder = join(directory, scenario)
  const state = Object.fromEntries((await readJson(join(folder, 'variables.json'))).variables.map(item => [item.name, item.default]))
  const events = (await readJson(join(folder, 'behavior.json'))).events
  const rendered = {}
  const controls = Object.fromEntries(componentIndex((await readJson(join(folder, 'static.json'))).objects)
    .filter(node => node.prototypeName.startsWith('Element')).map(node => {
      const data = { ...node }
      return [node.UIName, {
        getProperty: property => data[property],
        setProperty: (property, value) => { data[property] = value },
        setSelectValue: value => { data.selectValue = value },
        SetData: value => { rendered[node.UIName] = structuredClone(value) },
        SetOption: (value, redraw) => { assert.equal(redraw, true); rendered[node.UIName] = structuredClone(value) }
      }]
    }))
  const fire = async file => {
    const event = events.find(event => event.file === file)
    assert.ok(event && event.sourceSha256 === hash(event.source))
    // Evaluate emitted scripts against component method stubs. Native setters and clicks need live preview evidence.
    runInNewContext('(() => {\n' + event.source + '\n})()', { ...controls, $Variable: state }, { timeout: 1000 })
    await new Promise(resolve => setImmediate(resolve))
  }
  return { controls, state, rendered, fire }
}

test('看板按冻结复合条件翻页，渲染全集图表并按选中工单回读处理人', async () => {
  const { controls, state, rendered, fire } = await scriptHarness('dispatch')
  await fire('DispatchOpen')
  await fire('DispatchUpdate')
  assert.deepEqual(rendered.dispatch_orders.map(row => row.id), golden.initial.pageIds)
  await fire('DispatchPreset')
  assert.equal(controls.dispatch_plant.getProperty('selectValue'), taskChange.request.plant)
  assert.equal(controls.dispatch_area.getProperty('selectValue'), taskChange.request.area)
  assert.deepEqual([...controls.dispatch_status.getProperty('selectValue')], taskChange.request.statuses)
  assert.deepEqual([...controls.dispatch_priority.getProperty('selectValue')], taskChange.request.priorities)
  assert.equal(controls.dispatch_from.getProperty('value'), taskChange.request.from)
  assert.equal(controls.dispatch_to.getProperty('value'), taskChange.request.to)
  assert.equal(controls.dispatch_keyword.getProperty('value'), taskChange.request.keyword)
  assert.equal(controls.dispatch_sort.getProperty('selectValue'), 'downtimeMinutes:desc')
  assert.equal(controls.dispatch_page_size.getProperty('selectValue'), '3')
  await fire('DispatchApply')
  assert.deepEqual(JSON.parse(state.dispatchRequest), { ...taskChange.request, page: 1 })
  await fire('DispatchUpdate')
  const pageOne = rendered.dispatch_orders
  const downtime = rendered.dispatch_downtime_chart
  await fire('DispatchNext')
  assert.deepEqual(JSON.parse(state.dispatchRequest), taskChange.request)
  await fire('DispatchUpdate')
  assert.deepEqual(rendered.dispatch_orders.map(row => row.id), golden.mixed.pageIds)
  assert.deepEqual(rendered.dispatch_status_chart.series[0].data, golden.mixed.statusCounts)
  assert.deepEqual(rendered.dispatch_downtime_chart.xAxis.data, ['A05'])
  assert.deepEqual(rendered.dispatch_downtime_chart.series[0].data, [796])
  assert.deepEqual(rendered.dispatch_downtime_chart, downtime)
  controls.dispatch_orders.setProperty('currentRow', rendered.dispatch_orders[0])
  await fire('DispatchShow')
  await fire('DispatchUpdate')
  const detail = controls.dispatch_detail.getProperty('value')
  assert.match(detail, /WO-0329.*换热泵检修后复测/)
  assert.match(detail, /98 分钟/)
  assert.ok(detail.includes('处理人员：' + getWorkOrder(generateWorkOrders(), 'WO-0329').data.technician))
  controls.dispatch_orders.setProperty('currentRow', rendered.dispatch_orders[1])
  await fire('DispatchShow')
  await fire('DispatchUpdate')
  assert.match(controls.dispatch_detail.getProperty('value'), /WO-0266/)
  await fire('DispatchPrevious')
  await fire('DispatchUpdate')
  assert.deepEqual(rendered.dispatch_orders, pageOne)

  const crossArea = golden.crossArea.request
  controls.dispatch_area.setSelectValue('')
  controls.dispatch_status.setSelectValue(crossArea.statuses)
  controls.dispatch_priority.setSelectValue(crossArea.priorities)
  controls.dispatch_from.setProperty('value', crossArea.from)
  controls.dispatch_to.setProperty('value', crossArea.to)
  controls.dispatch_keyword.setProperty('value', crossArea.keyword)
  controls.dispatch_sort.setSelectValue('priority:asc')
  controls.dispatch_page_size.setSelectValue('8')
  await fire('DispatchApply')
  assert.deepEqual(JSON.parse(state.dispatchRequest), crossArea)
  await fire('DispatchUpdate')
  assert.deepEqual(rendered.dispatch_orders.map(row => row.id), golden.crossArea.pageIds)
  assert.deepEqual(rendered.dispatch_downtime_chart.xAxis.data, ['A04', 'A05', 'A06'])
  assert.deepEqual(rendered.dispatch_downtime_chart.series[0].data, [326, 98, 50])

  await fire('DispatchReset')
  await fire('DispatchUpdate')
  const unassigned = rendered.dispatch_orders.find(row => row.id === 'WO-0007')
  controls.dispatch_orders.setProperty('currentRow', unassigned)
  await fire('DispatchShow')
  await fire('DispatchUpdate')
  assert.match(controls.dispatch_detail.getProperty('value'), /WO-0007[^]*处理人员：未分配/)
  controls.dispatch_keyword.setProperty('value', golden.emptyRequest.keyword)
  await fire('DispatchApply')
  await fire('DispatchUpdate')
  assert.deepEqual(rendered.dispatch_orders, [])
  assert.deepEqual(rendered.dispatch_downtime_chart.series[0].data, [])
  controls.dispatch_keyword.setProperty('value', '泵'.repeat(81))
  await fire('DispatchApply')
  await fire('DispatchUpdate')
  assert.match(controls.dispatch_summary.getProperty('value'), /INVALID_FILTER · keyword/)
})

test('树表单按设备 id 保存本地草稿，空异常与分组节点拒绝生成', async () => {
  const { controls, state, fire } = await scriptHarness('inspection')
  controls.inspection_tree.setProperty('value', { id: 'NW-P02' })
  controls.inspection_operator.setProperty('value', '模拟员甲')
  controls.inspection_outcome.setSelectValue('attention')
  await fire('InspectionConfirm')
  await fire('InspectionValidate')
  assert.equal(state.inspectionDraft, '')
  assert.match(controls.inspection_receipt.getProperty('value'), /必须记录异常/)
  controls.inspection_notes.setProperty('value', '轴承温度偏高')
  await fire('InspectionConfirm')
  await fire('InspectionValidate')
  assert.deepEqual(JSON.parse(state.inspectionDraft), {
    deviceId: 'NW-P02', deviceLabel: '循环泵 02', inspector: '模拟员甲', outcome: 'attention', notes: '轴承温度偏高'
  })
  await fire('InspectionClear')
  controls.inspection_tree.setProperty('value', 'SC-F03')
  controls.inspection_operator.setProperty('value', '模拟员乙')
  controls.inspection_outcome.setSelectValue('normal')
  await fire('InspectionConfirm')
  await fire('InspectionValidate')
  assert.deepEqual(JSON.parse(state.inspectionDraft), {
    deviceId: 'SC-F03', deviceLabel: '冷却风机 03', inspector: '模拟员乙', outcome: 'normal', notes: ''
  })
  controls.inspection_tree.setProperty('value', 'plant-south')
  await fire('InspectionConfirm')
  await fire('InspectionValidate')
  assert.equal(state.inspectionDraft, '')
  assert.match(controls.inspection_receipt.getProperty('value'), /请选择设备节点/)
})
