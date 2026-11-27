import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'
import { defaultQuery, generateWorkOrders, plants, priorities, statusNames, taskChange } from '../wos-native-workorders/workorders.mjs'
import { devices, dispatchDetail, dispatchView, inspectionDraft } from './model.mjs'
import { createNativeTransport, validateBinding } from '../wos-native-workorders/native/transport.mjs'

const directory = fileURLToPath(new URL('./', import.meta.url))
const hash = value => createHash('sha256').update(value).digest('hex')
const json = value => JSON.stringify(value, null, 2) + '\n'
const allToolkits = { ElementInput: 'input', ElementSelect: 'select', ElementTree: 'tree', ElementDateTimePicker: 'datepicker' }
const materialNames = ['layout', 'static', 'variables', 'behavior', 'bindings']

export function nativePage(namespace, name) {
  const identifiers = new Map()
  const nativeId = name => {
    if (!identifiers.has(name)) {
      const hex = hash(namespace + '/' + name)
      const guid = name === 'mainLayer'
        ? [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('_')
        : 'k' + hex.slice(0, 31)
      identifiers.set(name, guid)
    }
    return identifiers.get(name)
  }
  const node = (prototypeName, UIName, props) => ({ prototypeName, UIName, KSCGUID: nativeId(UIName), ...props })
  const base = { visible: true, runVisible: true, lock: false, linkList: [], uiInputLinkList: [], uiOutputLinkList: [] }
  const element = (prototypeName, name, props) => node(prototypeName, name, allToolkits[prototypeName] ? {
    linkList: [], uiInputLinkList: [], uiOutputLinkList: [], ...props
  } : { ...base, elementuiType: prototypeName, objectType: 2, leftTopPt: { x: 0, y: 0 }, ...props })
  const text = (name, value, props = {}) => element('ElementText', name, {
    value, fontFamily: 'sans-serif', color: '#223653', fontSize: 16, lineFeed: true, ...props
  })
  const input = (name, placeholder, type = 'text') => element('ElementInput', name, { type, placeholder, clearable: true, value: '' })
  const select = (name, placeholder, options, multiple = false) => element('ElementSelect', name, {
    placeholder, selectData: options, selectValue: multiple ? [] : '', clearable: true, multiple
  })
  const date = (name, placeholder) => element('ElementDateTimePicker', name, {
    type: 'date', value: '', placeholder, clearable: true, format: 'yyyy-MM-dd', valueFormat: 'yyyy-MM-dd'
  })
  const button = (name, label) => element('ElementButton', name, {
    text: label, langKeys: [label],
    linkList: [{ KSCGUID: nativeId(name + '/OnClick'), linkId: 200001, name: 'OnClick', linkName: 'OnClick', script: '', enable: false }]
  })
  const column = (name, weight, items) => ({ name, weight, items })
  const row = (name, height, columns, width = 1920) => {
    const gap = 16, horizontalMargin = 24
    const available = width - 2 * horizontalMargin - gap * (columns.length - 1)
    const widths = Object.fromEntries(['xs', 'sm', 'md', 'lg', 'xl'].map(size => [size + 'AutoWidth', 100]))
    const colsManager = columns.map(({ name: columnName, weight, items }, index) => {
      const last = index === columns.length - 1
      const columnWidth = last ? 100 : Math.round(available * weight / 100)
      const fixed = Object.fromEntries(['xs', 'sm', 'md', 'lg', 'xl'].map(size => [size + 'Width', columnWidth]))
      return node('RCol', columnName, {
        ...base, objectType: 6, index, parentGUID: nativeId(name), widthStrategy: last ? 'autosize' : 'fixedsize',
        heightStrategy: 'percentage', colHeight: 58, autoHeight: 100, horinzontal: 'left', vertical: 'center',
        offsetStrategy: 'fixedsize', offset: index ? gap : 0, offsetRight: 0, ...widths, ...fixed,
        object: items.map(child => ({ ...child, parentGUID: nativeId(columnName) }))
      })
    })
    return node('RRow', name, {
      ...base, objectType: 5, height, origHeight: height, heightStrategy: 'fixedsize', colStrategy: 'fixedsize',
      autoHeight: height / 10.8, origAutoHeight: height / 10.8, colsGap: 0, colsAutoGap: 0, colsNumber: columns.length,
      rowGap: { top: 0, right: horizontalMargin, bottom: 0, left: horizontalMargin,
        autotop: 0, autoright: 0, autobottom: 0, autoleft: 0 },
      colsManager
    })
  }
  const container = (name, rows, isRoot = false, width = 1920) => node('RContainer', name, {
    ...base, objectType: 1, isRoot, width, height: isRoot ? 1080 : rows.reduce((sum, row) => sum + row.height, 0),
    layoutType: 1, displayType: 'xl', ResponseLayoutId: isRoot ? 'response_layout_root' : name,
    rowsNumber: rows.length, backgroundColor: isRoot ? '#f4f7fc' : '#ffffff',
    rowsManager: rows.map((child, index) => ({ ...child, parentGUID: nativeId(name), index }))
  })
  const page = root => {
    const layer = node('layer', 'mainLayer', { layerType: 0, index: 0, visible: true, runVisible: true, lock: false,
      object: { ...root, parentGUID: nativeId('mainLayer') } })
    return { objects: [layer], currentLayer: layer.KSCGUID, variable: [], dataLink: [], linkMng: { linkList: [] },
      pageProperty: { name, pageSize: { width: 1920, height: 1080 }, windowStyle: 'ratating', pageAdaptiveFlag: 'close' } }
  }
  const event = (file, component, trigger, source) => ({ file, component, event: trigger, source, sourceSha256: hash(source) })
  const press = (file, component, source) => event(file, component, 'OnClick', source)
  const variables = defaults => Object.entries(defaults).map(([name, value]) => ({
    name, guid: nativeId('variable/' + name), type: typeof value === 'number' ? 1 : 2, default: value
  }))
  return { page, container, row, column, element, text, input, select, date, button, event, press, variables }
}

function shape(page) {
  const nodes = []
  const walk = value => {
    if (!value || typeof value !== 'object') return
    if (value.prototypeName && value.KSCGUID) nodes.push(value)
    for (const child of Object.values(value)) walk(child)
  }
  walk(page.objects)
  return nodes
}

export function bundle(page, root, defaults, events, componentConfigs, render) {
  const content = page.page(root)
  const layout = structuredClone(content)
  for (const node of shape(layout)) {
    if (node.prototypeName === 'RCol') node.object = node.object.filter(item => !item.prototypeName.startsWith('Element'))
  }
  const variables = page.variables(defaults)
  return { layout, static: content,
    variables: { variables, native: variables.map(({ name, guid, type, default: value }) =>
      ({ KSCGUID: guid, varName: name, varType: type, varDefaultValue: value, varValue: value })) },
    behavior: { events, componentConfigs },
    bindings: {
      connections: events.map(({ file, component, event, sourceSha256 }) => ({ file, component, event, sourceSha256 })),
      render, nativeInputOutput: {},
      toolkits: Object.fromEntries(shape(content).filter(node => allToolkits[node.prototypeName])
        .map(node => [node.UIName, allToolkits[node.prototypeName]]))
    }
  }
}

async function backendProgram() {
  const input = fileURLToPath(new URL('../wos-native-workorders/workorders.mjs', import.meta.url))
  const build = await rolldown({ input, platform: 'neutral' })
  try {
    const { output } = await build.generate({ format: 'iife', name: 'dispatchFixture', minify: false })
    const source = output[0].code
    if (!/^var dispatchFixture =/.test(source)) throw new Error('Unexpected synthetic adapter bundle declaration')
    return source.replace(/^var dispatchFixture =/, 'const dispatchFixture =')
  } finally {
    await build.close()
  }
}

const tick = '$Variable.dispatchActionTick++;'
const request = '$Variable.dispatchRequest ='
const action = '$Variable.dispatchAction ='
const cacheInput = (mode, extra = '') => action + ' ' + JSON.stringify(mode) + ';\n' + extra + tick

export async function dispatchMaterials({ reference = true, binding } = {}) {
  const native = binding ? validateBinding(binding, hash(JSON.stringify(generateWorkOrders()))) : null
  const page = nativePage('dispatch-v1', '检修派工看板')
  const { row, column, text, button, input, select, date, element } = page
  const options = entries => entries.map(([value, label]) => ({ label, value }))
  const empty = dispatchView({ ok: false, error: { code: '', field: '', message: '' } })
  const chart = (name, option) => element('ElementChart', name, {
    id: 'UI_' + hash(name).slice(0, 32), chartName: '折线图', groupName: '折线图', height: 230,
    option, detailConfig: 'option=' + JSON.stringify(option)
  })
  const l = (name, size, control) => column(name, size, [control])
  const root = page.container('dispatch_root', [
    row('dispatch_heading', 60, [l('dispatch_heading_col', 100, text('dispatch_title', '检修派工看板 · 合成数据', { fontSize: 27, fontWeight: 700 }))]),
    row('dispatch_filters', 63, [
      l('dispatch_plant_col', 18, select('dispatch_plant', '工厂', options(plants.map(plant => [plant.id, plant.name])))),
      l('dispatch_area_col', 18, select('dispatch_area', '区域', options(plants.flatMap(plant =>
        plant.areas.map(area => [area.id, plant.name + ' · ' + area.name]))))),
      l('dispatch_status_col', 25, select('dispatch_status', '状态（多选）', options(Object.entries(statusNames)), true)),
      l('dispatch_priority_col', 22, select('dispatch_priority', '优先级（多选）', options(priorities.map(id => [id, id])), true)),
      l('dispatch_keyword_col', 17, input('dispatch_keyword', '关键字、工单号或设备'))
    ]),
    row('dispatch_dates_sort_actions', 63, [
      l('dispatch_from_col', 17, date('dispatch_from', '报修起日')),
      l('dispatch_to_col', 17, date('dispatch_to', '报修止日')),
      l('dispatch_sort_col', 18, select('dispatch_sort', '默认按报修时间降序',
        options([['createdAt:desc', '报修日期 ↓'], ['createdAt:asc', '报修日期 ↑'], ['downtimeMinutes:desc', '停机分钟 ↓'],
          ['downtimeMinutes:asc', '停机分钟 ↑'], ['priority:asc', '优先级 ↑']]))),
      l('dispatch_page_size_col', 12, select('dispatch_page_size', '每页 20 条', options([3, 10, 20, 50].map(n => [String(n), String(n) + ' 条'])))),
      l('dispatch_apply_col', 10, button('dispatch_apply', '查询')),
      l('dispatch_preset_col', 15, button('dispatch_preset', '载入复合条件')),
      l('dispatch_reset_col', 11, button('dispatch_reset', '重置'))
    ]),
    row('dispatch_charts', 250, [
      l('dispatch_status_chart_col', 50, chart('dispatch_status_chart', empty.statusChart)),
      l('dispatch_downtime_chart_col', 50, chart('dispatch_downtime_chart', empty.downtimeChart))
    ]),
    row('dispatch_main', 540, [
      l('dispatch_orders_col', 70, element('ElementTable', 'dispatch_orders', {
        height: 520, highlightCurrentRow: true, singleSelect: true, pagination: false, detailConfig: '', columns: []
      })),
      l('dispatch_detail_col', 30, text('dispatch_detail', '选中工单后查看详情'))
    ]),
    row('dispatch_navigation', 65, [
      l('dispatch_status_text_col', 52, text('dispatch_summary', native ? '读取测试运行服务' : '加载本地合成工单')),
      l('dispatch_previous_col', 14, button('dispatch_previous', '上一页')),
      l('dispatch_next_col', 14, button('dispatch_next', '下一页')),
      l('dispatch_show_col', 20, button('dispatch_show', '查看选中工单'))
    ]),
    ...(native ? [row('dispatch_runtime_proof', 34, [l('dispatch_runtime_proof_col', 100, text(
      'dispatch_runtime_receipt', '', { id: 'UI_' + hash('dispatch_runtime_receipt').slice(0, 32), fontSize: 13 }))])] : [])
  ], true)
  const defaults = { dispatchRequest: JSON.stringify(defaultQuery), dispatchLastPage: 1, dispatchActionTick: 0,
    dispatchAction: 'query', dispatchSelectedId: '' }
  const filterAction = `const draft = { ...${JSON.stringify(defaultQuery)} };
const selections = [
  ['plant', dispatch_plant.getProperty('selectValue')], ['area', dispatch_area.getProperty('selectValue')],
  ['from', dispatch_from.getProperty('value')], ['to', dispatch_to.getProperty('value')],
  ['keyword', dispatch_keyword.getProperty('value')]
];
for (const [field, selected] of selections) if (typeof selected === 'string' && selected.trim()) draft[field] = selected;
const statuses = dispatch_status.getProperty('selectValue'), priorities = dispatch_priority.getProperty('selectValue');
if (Array.isArray(statuses) && statuses.length) draft.statuses = statuses.slice();
if (Array.isArray(priorities) && priorities.length) draft.priorities = priorities.slice();
const sort = dispatch_sort.getProperty('selectValue');
if (typeof sort === 'string' && sort.includes(':')) [draft.sortBy, draft.sortDirection] = sort.split(':');
const pageSize = dispatch_page_size.getProperty('selectValue');
if (pageSize) draft.pageSize = Number(pageSize);
${request} JSON.stringify(draft);
`
  const preset = { ...taskChange.request, page: 1 }
  const applyVisibleQuery = query => `
const query = ${JSON.stringify(query)};
dispatch_plant.setSelectValue(query.plant ?? '');
dispatch_area.setSelectValue(query.area ?? '');
dispatch_status.setSelectValue(query.statuses ?? []);
dispatch_priority.setSelectValue(query.priorities ?? []);
dispatch_from.setProperty('value', query.from ?? '');
dispatch_to.setProperty('value', query.to ?? '');
dispatch_keyword.setProperty('value', query.keyword ?? '');
dispatch_sort.setSelectValue(query.sortBy + ':' + query.sortDirection);
dispatch_page_size.setSelectValue(String(query.pageSize));
${request} JSON.stringify(query);
`
  const nativeSetup = native ? `
const transport = (${createNativeTransport.toString()})({ SetRunInfo: typeof SetRunInfo === 'function' ? SetRunInfo : undefined,
  Call: typeof Call === 'function' ? Call : undefined, StringMap: typeof StringMap === 'function' ? StringMap : undefined,
  Variant: typeof Variant === 'function' ? Variant : undefined, isCurrent: current },
  ${JSON.stringify(native)}, requestSequence);
const recordReceipt = result => dispatch_runtime_receipt.setProperty('value', JSON.stringify(result.receipt));
` : null
  const localSetup = nativeSetup ?? `
${await backendProgram()}
// 合成数据适配器。实站业务适配需绑定经宿主确认的原生接口。
const rows = dispatchFixture.generateWorkOrders();
const transport = {
  query: request => dispatchFixture.queryWorkOrders(rows, request),
  detail: id => dispatchFixture.getWorkOrder(rows, id)
};
const recordReceipt = () => {};
`
  const adapter = reference ? `
const requestSequence = $Variable.dispatchActionTick;
const current = () => $Variable.dispatchActionTick === requestSequence;
${localSetup}
const showFailure = error => {
  if (!current()) return;
  const code = typeof error?.message === 'string' && /^[A-Z][A-Z_]+$/.test(error.message) ? error.message : 'CALL_PLATFORM_FAILED';
  const message = '工单读取失败 · ' + code;
  dispatch_detail.setProperty('value', message);
  ${native ? "dispatch_runtime_receipt.setProperty('value', '');" : ''}
  if ($Variable.dispatchAction === 'detail') return;
  const cleared = (${dispatchView.toString()})({ ok: false, error: { code, field: 'runtime', message } });
  $Variable.dispatchLastPage = 1;
  dispatch_orders.SetData([]);
  dispatch_status_chart.SetOption(cleared.statusChart, true);
  dispatch_downtime_chart.SetOption(cleared.downtimeChart, true);
  dispatch_summary.setProperty('value', message);
};
if ($Variable.dispatchAction === 'detail') {
  Promise.resolve(transport.detail($Variable.dispatchSelectedId)).then(result => {
    if (current()) {
      recordReceipt(result);
      dispatch_detail.setProperty('value', (${dispatchDetail.toString()})(result));
    }
  }).catch(showFailure);
} else {
  const query = JSON.parse($Variable.dispatchRequest);
  Promise.resolve(transport.query(query)).then(result => {
    if (!current()) return;
    recordReceipt(result);
    const view = (${dispatchView.toString()})(result);
    $Variable.dispatchLastPage = view.lastPage;
    dispatch_orders.SetData(view.rows);
    dispatch_summary.setProperty('value', view.summary);
    dispatch_detail.setProperty('value', '选中工单后查看详情');
    dispatch_status_chart.SetOption(view.statusChart, true);
    dispatch_downtime_chart.SetOption(view.downtimeChart, true);
  }).catch(showFailure);
}`.trim() : "dispatch_summary.setProperty('value', '等待接入本轮查询和工单详情');"
  const events = [
    page.event('DispatchOpen', null, '创建时', tick),
    page.event('DispatchUpdate', null, 'dispatchActionTick', adapter),
    page.press('DispatchApply', 'dispatch_apply', cacheInput('query', filterAction)),
    page.press('DispatchPreset', 'dispatch_preset', cacheInput('query', applyVisibleQuery(preset))),
    page.press('DispatchReset', 'dispatch_reset', cacheInput('query', applyVisibleQuery(defaultQuery))),
    page.press('DispatchPrevious', 'dispatch_previous', cacheInput('query',
      'const query = JSON.parse($Variable.dispatchRequest);\nquery.page = Math.max(1, query.page - 1);\n' + request + ' JSON.stringify(query);\n')),
    page.press('DispatchNext', 'dispatch_next', cacheInput('query',
      'const query = JSON.parse($Variable.dispatchRequest);\nquery.page = Math.min($Variable.dispatchLastPage, query.page + 1);\n' +
      request + ' JSON.stringify(query);\n')),
    page.press('DispatchShow', 'dispatch_show', cacheInput('detail',
      "const row = dispatch_orders.getProperty('currentRow');\n$Variable.dispatchSelectedId = row && typeof row.id === 'string' ? row.id : '';\n"))
  ]
  const columns = [
    ['工单号', 'id', 125], ['工单', 'title', 240], ['设备', 'equipment', 170], ['状态', 'statusLabel', 105],
    ['优先级', 'priority', 100], ['报修日', 'createdAt', 135], ['停机（分钟）', 'downtimeMinutes', 130]
  ].map(([label, prop, width]) => ({ label, prop, width }))
  const source = 'this.table(' + JSON.stringify({ columns, totalData: [], singleSelect: true, highlightCurrentRow: true,
    pagination: false, emptyText: '暂无匹配工单', border: true, fit: true, showHeader: true }) + ');'
  return bundle(page, root, defaults, events, { dispatch_orders: { file: 'DispatchTable', source, sourceSha256: hash(source) } }, [
    { component: 'dispatch_orders', method: 'SetData', input: 'dispatchActionTick', adapter: 'DispatchUpdate' },
    { component: 'dispatch_status_chart', method: 'SetOption', input: 'dispatchActionTick', adapter: 'DispatchUpdate' },
    { component: 'dispatch_downtime_chart', method: 'SetOption', input: 'dispatchActionTick', adapter: 'DispatchUpdate' }
  ])
}

export function inspectionMaterials() {
  const page = nativePage('inspection-v1', '设备树与巡检草稿')
  const { row, column, text, element, button, select, input } = page
  const formRow = (name, height, columns) => row(name, height, columns, 1250)
  const form = page.container('inspection_form', [
    formRow('inspection_form_heading', 56, [column('inspection_form_heading_col', 100,
      [text('inspection_form_title', '生成巡检草稿', { fontSize: 22 })])]),
    formRow('inspection_fields', 70, [
      column('inspection_operator_col', 53, [input('inspection_operator', '巡检员')]),
      column('inspection_outcome_col', 47, [select('inspection_outcome', '巡检结论',
        [{ label: '正常', value: 'normal' }, { label: '需关注', value: 'attention' }])])
    ]),
    formRow('inspection_notes_row', 120, [column('inspection_notes_col', 100, [input('inspection_notes', '异常说明或备注', 'textarea')])]),
    formRow('inspection_actions', 63, [
      column('inspection_confirm_col', 45, [button('inspection_confirm', '生成草稿')]),
      column('inspection_clear_col', 30, [button('inspection_clear', '清除表单')])
    ]),
    formRow('inspection_results', 210, [column('inspection_results_col', 100, [text('inspection_receipt', '从设备树选择一个设备节点')])])
  ], false, 1250)
  const tree = element('ElementTree', 'inspection_tree', {
    data: devices, props: { label: 'label', children: 'children' }, nodeKey: 'id', defaultExpandAll: true,
    showSearch: true, value: '', placeholder: '搜索设备'
  })
  const root = page.container('inspection_root', [
    row('inspection_heading', 70, [column('inspection_heading_col', 100, [text('inspection_title', '设备树与巡检草稿', { fontSize: 27 })])]),
    row('inspection_body', 780, [
      column('inspection_tree_col', 32, [tree]), column('inspection_form_col', 68, [form])
    ])
  ], true)
  const defaults = { inspectionRequestTick: 0, inspectionRequest: '', inspectionDraft: '' }
  const events = [
    page.event('InspectionOpen', null, '创建时', "inspection_receipt.setProperty('value', '从设备树选择一个设备节点');"),
    page.press('InspectionConfirm', 'inspection_confirm', `
const selected = inspection_tree.getProperty('value');
$Variable.inspectionRequest = JSON.stringify({
  deviceId: typeof selected === 'string' ? selected : selected?.id,
  inspector: inspection_operator.getProperty('value'),
  outcome: inspection_outcome.getProperty('selectValue'),
  notes: inspection_notes.getProperty('value')
});
$Variable.inspectionRequestTick++;`.trim()),
    page.press('InspectionClear', 'inspection_clear', `
inspection_operator.setProperty('value', '');
inspection_outcome.setSelectValue('');
inspection_notes.setProperty('value', '');
$Variable.inspectionRequest = '';
$Variable.inspectionDraft = '';
inspection_receipt.setProperty('value', '表单已清空');`.trim()),
    page.event('InspectionValidate', null, 'inspectionRequestTick', `
const result = (${inspectionDraft.toString()})(${JSON.stringify(devices)}, JSON.parse($Variable.inspectionRequest));
if (result.ok) {
  $Variable.inspectionDraft = JSON.stringify(result.draft);
  inspection_receipt.setProperty('value', '草稿 · ' + result.draft.deviceLabel + ' · ' + result.draft.inspector + ' · ' + result.draft.notes);
} else {
  $Variable.inspectionDraft = '';
  inspection_receipt.setProperty('value', result.message);
}`.trim())
  ]
  return bundle(page, root, defaults, events, {}, [])
}

async function writeBundle(output, scenario, materials, briefName, dataHash) {
  const dest = join(output, scenario)
  await mkdir(dest, { recursive: true })
  const assets = {}
  for (const kind of materialNames) {
    const bytes = json(materials[kind])
    await writeFile(join(dest, kind + '.json'), bytes)
    assets[kind + '_sha256'] = hash(bytes)
  }
  const brief = await readFile(join(directory, briefName))
  const pageName = materials.static.pageProperty.name
  const start = { schema: 1, state: 'empty-native-page', viewport: { width: 1920, height: 1080, dpr: 1 },
    page_name: pageName, template: 'frozen-reference-assets', data_sha256: dataHash, brief_sha256: hash(brief), ...assets }
  await writeFile(join(dest, 'start.json'), json(start))
  const startHash = hash(json(start))
  await writeFile(join(dest, 'pair.json'), json({
    schema: 1, scenario, brief: '../' + briefName, inputs: { old: startHash, new: startHash }, assets
  }))
}

export async function generate(output = directory) {
  await writeBundle(output, 'dispatch', await dispatchMaterials(), 'dispatch-brief.md', hash(JSON.stringify(generateWorkOrders())))
  await writeBundle(output, 'inspection', inspectionMaterials(), 'inspection-brief.md', hash(JSON.stringify(devices)))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await generate(process.argv[2] ? resolve(process.argv[2]) : directory)
}
