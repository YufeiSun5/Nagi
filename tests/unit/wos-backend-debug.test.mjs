import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'

const input = fileURLToPath(new URL('../../src/sites/wos-backend-debug.ts', import.meta.url))
const bundle = await rolldown({ input, platform: 'node', external: /^node:/ })
const { output } = await bundle.generate({ format: 'es' })
await bundle.close()
const { correlateDebugValues, debugCreateTask, debugDeleteMatches, debugDeleteAccepted, namedDebugStart, nativeDebugProbe, runWorkOrderDebug, sanitizeGenericPreview, withNativeAccessPrivacy, workOrderDebugAuthority } =
  await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'))

const manifest = JSON.parse(await readFile(new URL('../fixtures/wos-native-workorders/native/manifest.json', import.meta.url)))
const authority = {
  calculation_guid: 'bf000000-0000-4000-8000-000000000001', worker_version: '0', frame_id: 'worker',
  sandbox_guid: 'bf000000-0000-4000-8000-000000000002', sandbox_name: 'Sandbox', sandbox_id: '72',
  sandbox_project: 'Project', sandbox_project_id: '71', app_instance: 'TestApp',
  dataset: manifest.dataset_sha256, revision: 'native-v1', pause_line: manifest.suite.pause_line,
  cases: Object.fromEntries(Object.entries(manifest.suite.cases).map(([key, request]) =>
    [key, { variable: 'resultText' + key[0].toUpperCase() + key.slice(1), request }]))
}

const entries = fields => ({ keyValueList: Object.entries(fields).map(([key, value]) => ({ key, value })) })
const str = stringValue => ({ stringValue })
const int = int32Value => ({ int32Value })
const strings = (...stringArray) => ({ stringArrayValue: { stringArray } })
const ints = (...int32Array) => ({ int32ArrayValue: { int32Array } })
const control = (fields, dataType = 21010) => ({ header: { dataType, serviceType: 21 }, data: { input: entries(fields) } })
const task = 'bf000000-0000-4000-8000-000000000003'

test('业务访问在尚无凭据时预热原生输入面，并在私密观察内完成整个访问操作', async () => {
  const order = []
  let prepared = false
  let isPrivate = false
  const page = {
    async ensureInputSurface() {
      assert.equal(isPrivate, false)
      prepared = true
      order.push('surface')
    },
    async privateObservation(origin, sdkOrigins, run) {
      assert.equal(prepared, true)
      assert.equal(origin, 'https://fixture.invalid')
      assert.deepEqual(sdkOrigins, [])
      isPrivate = true
      order.push('private')
      try { return await run() }
      finally { isPrivate = false }
    }
  }
  assert.equal(await withNativeAccessPrivacy(page, 'https://fixture.invalid', async () => {
    assert.equal(isPrivate, true)
    order.push('access')
    return 'closed'
  }), 'closed')
  assert.deepEqual(order, ['surface', 'private', 'access'])
  assert.equal(isPrivate, false)
})

test('原生输入面失效时不打开访问子窗，也不进入凭据操作', async () => {
  const page = {
    async ensureInputSurface() { throw new Error('input surface unavailable') },
    async privateObservation() { assert.fail('must not begin private observation') }
  }
  await assert.rejects(
    withNativeAccessPrivacy(page, 'https://fixture.invalid', async () => assert.fail('must not mutate credentials')),
    { message: 'input surface unavailable' })
})

test('私密节点摘要只对当前实际私密日志开放，公开观察与失效日志仍被拒绝', async () => {
  const path = fileURLToPath(new URL('../../src/browser/page.ts', import.meta.url))
  const pageBundle = await rolldown({ input: path, platform: 'node', external: /^node:/, plugins: [{
    name: 'unit-electron-stub',
    resolveId: id => id === 'electron' ? '\0fixture-electron' : null,
    load: id => id === '\0fixture-electron'
      ? 'export class BaseWindow {}; export class View {}; export class WebContentsView {}; export const nativeImage = {};'
      : null
  }] })
  const pageOutput = await pageBundle.generate({ format: 'es' })
  await pageBundle.close()
  const { Page } = await import('data:text/javascript;base64,' + Buffer.from(pageOutput.output[0].code).toString('base64'))
  const journal = {}
  const page = Object.assign(Object.create(Page.prototype), {
    id: 'private-frame-test', ready: true, navigationRevision: 1, privateRevision: 2, privateJournal: journal,
    contexts: new Map([['worker', { id: 7 }]]),
    contents: { getURL: () => 'https://fixture.invalid/' },
    frameList: async () => [{ id: 'worker' }]
  })
  const commands = []
  page.command = async name => {
    commands.push(name)
    if (name === 'Runtime.evaluate') return { result: { objectId: 'dom-handle', subtype: 'node' } }
    if (name === 'DOM.describeNode') return { node: { backendNodeId: 51 } }
    return {}
  }
  const selector = ':root > :nth-child(2) > :nth-child(4)'
  await assert.rejects(page.visibleFrameNodeIdentity('worker', selector), { code: 'private_login_in_progress' })
  assert.equal(await page.visibleFrameNodeIdentity('worker', selector, {}), null)
  assert.equal(await page.visibleFrameNodeIdentity('worker', 'input[type=password]', journal), null)
  assert.deepEqual(commands, [])
  const identity = await page.visibleFrameNodeIdentity('worker', selector, journal)
  assert.match(identity, /^[a-f0-9]{64}$/)
  assert.deepEqual(commands, ['Runtime.evaluate', 'DOM.describeNode', 'Runtime.releaseObject'])
  page.privateJournal = undefined
  assert.equal(await page.visibleFrameNodeIdentity('worker', selector, journal), null)
  assert.equal(await page.visibleFrameNodeIdentity('worker', selector), identity)
})

test('the one-shot seed result requires the native object, exact requested rows and returned record identifiers', () => {
  const seedRows = Array.from({ length: 13 }, (_, i) => ({
    orderNo: 'MX-' + String(i + 1).padStart(3, '0'), equipment: 'Pump ' + (i + 1), status: 'OPEN', downtimeMinutes: i
  }))
  const scoped = { ...authority, revision: 'record-seed-v1', seed_rows: seedRows,
    cases: { normal: { variable: 'seedObservation' } }, record_object: { guid: task, id: '722' } }
  const ids = Array.from({ length: 13 }, (_, i) => String(9007199254740998n + BigInt(i)))
  const rows = seedRows.map((row, i) => ({ ...row, recordId: ids[i] })).reverse()
  const response = { code: 'SEED_VERIFIED', spacetimeGuid: authority.sandbox_guid, objectGuid: task, objectId: '722',
    beforeTotal: 0, createRet: 0, queryRet: 0, ids, rows }
  const observe = value => correlateDebugValues(scoped, { normal: JSON.stringify(value) })
  assert.deepEqual(observe(response), { normal: response })
  assert.equal(observe({ ...response, objectGuid: authority.calculation_guid }), undefined)
  assert.equal(observe({ ...response, beforeTotal: 1 }), undefined)
  assert.equal(observe({ ...response, ids: [...ids.slice(1), ids[1]] }), undefined)
  assert.equal(observe({ ...response, rows: rows.map(row => ({ ...row, downtimeMinutes: 0 })) }), undefined)
})

test('debug stop is correlated to the same native Create job, sandbox, calculation and version', () => {
  const create = {
    taskGUID: str(task), mode: int(1), spaceTimeGUID: str(authority.sandbox_guid),
    modelGUIDs: strings(authority.calculation_guid), versions: ints(0)
  }
  assert.equal(debugCreateTask(control(create), authority), task)
  assert.equal(debugCreateTask(control({ ...create, versions: ints(1) }), authority), undefined)
  assert.equal(debugCreateTask(control({ ...create, modelGUIDs: strings(authority.calculation_guid, task) }), authority), undefined)
  assert.equal(debugCreateTask(control({ ...create, spaceTimeGUID: str(task) }), authority), undefined)
  assert.equal(debugCreateTask(control(create, 1005), authority), undefined)
  assert.equal(debugDeleteMatches(control({ taskGUID: str(task), mode: int(1) }), task), true)
  assert.equal(debugDeleteMatches(control({ taskGUID: str(task), mode: int(2) }), task), false)
  assert.equal(debugDeleteMatches(control({ taskGUID: str(task), mode: int(1) }), authority.calculation_guid), false)
  assert.equal(debugDeleteAccepted({ data: { output: entries({ ret: int(0), errorcodes: ints(0) }) } }), true)
  assert.equal(debugDeleteAccepted({ data: { output: entries({ ret: int(0), errorcodes: ints(-1) }) } }), false)
  assert.equal(debugDeleteAccepted({ data: { output: entries({ ret: int(-1), errorcodes: ints(0) }) } }), false)
})

test('a joint window needs the native launch from the original named debug job', () => {
  const headers = { commandID: 769, serviceType: 21, dataType: 21010 }
  const input = { Modelguid: str(authority.calculation_guid), Version: int(0), spaceTimeGUID: str(authority.sandbox_guid),
    taskGUID: str(task), name: str(authority.app_instance), mode: int(1) }
  const socket = (fields, sent = true) => ({ connection: 'fixture', sent, opcode: 1,
    payload: JSON.stringify({ header: headers, data: { input: entries(fields) } }) })
  assert.equal(namedDebugStart(socket(input), authority), task)
  assert.equal(namedDebugStart(socket(input, false), authority), undefined)
  assert.equal(namedDebugStart(socket({ ...input, name: str('already-deployed') }), authority), undefined)
  assert.equal(namedDebugStart(socket({ ...input, Version: int(1) }), authority), undefined)
})

test('isolated worker expression ignores other origins and versions, and requires every correlated variable', () => {
  const expression = nativeDebugProbe('https://fixture.invalid', authority, 'test-user', true)
  const evaluate = href => new Function('location', 'URL', 'return ' + expression)({ href }, URL)
  assert.equal(evaluate('https://other.invalid/worker-space/index.html'), null)
  assert.equal(evaluate('https://fixture.invalid/worker-space/index.html?version=1&guid=' + authority.calculation_guid), null)
  const values = Object.fromEntries(Object.entries(authority.cases).map(([name, { request }]) =>
    [name, JSON.stringify({ map: { requestid: request.requestid, operation: request.operation, dataset: authority.dataset,
      revision: authority.revision, ok: 1, data: { map: {} } } })]))
  assert.deepEqual(Object.keys(correlateDebugValues(authority, values)), ['normal', 'empty', 'invalid', 'detail'])
  assert.equal(correlateDebugValues(authority, { ...values, normal: values.empty }), undefined)
  assert.equal(correlateDebugValues(authority, { ...values, normal: 'truncated' }), undefined)
})

test('real detail uses native map results and distinguishes absent data from invalid input', () => {
  const prefix = 'workorder-detail-'
  const record = { recordId: '216172782100000011', orderNo: 'MX-011', equipment: '传送机-03',
    status: 'OPEN', downtimeMinutes: 42 }
  const expected = {
    normal: { requestid: prefix + 'normal', ok: true, code: 'OK', data: { record } },
    empty: { requestid: prefix + 'not-found', ok: false, code: 'NOT_FOUND' },
    invalid: { requestid: prefix + 'invalid', ok: false, code: 'INVALID_INPUT' }
  }
  const cases = Object.fromEntries(Object.entries(expected).map(([key, value]) => [
    key, { variable: key, request: { requestid: value.requestid }, expected: value }
  ]))
  const formal = { ...authority, revision: 'record-v1', method: 'IGetWorkOrder', cases }
  const values = {
    normal: JSON.stringify({ map: { ...expected.normal, ok: 1, data: { map: { record: { map: record } } } } }),
    empty: JSON.stringify({ map: expected.empty }),
    invalid: JSON.stringify({ map: expected.invalid })
  }
  assert.deepEqual(correlateDebugValues(formal, values), expected)
  assert.equal(correlateDebugValues(formal, { ...values, empty: JSON.stringify({ map: { ...expected.empty,
    code: 'INVALID_INPUT' } }) }), undefined)
  assert.equal(correlateDebugValues(formal, { ...values, normal: JSON.stringify({ map: { ...expected.normal,
    data: { record: { ...record, recordId: '216172782100000001' } } } }) }), undefined)
  assert.match(nativeDebugProbe('https://fixture', formal, 'fixture'), /"businessMethod":"IGetWorkOrder"/)
})

test('real queries require the frozen page, totals and independently observed rows', () => {
  const record = { recordId: '216172782100000011', orderNo: 'MX-011', equipment: '传送机-03',
    status: 'OPEN', downtimeMinutes: 42 }
  const response = (name, rows, total, page) => ({ requestid: 'workorder-query-' + name, ok: true, code: 'OK',
    data: { rows, total, page, pagesize: 10 } })
  const expected = {
    normal: response('normal', [{ ...record, orderNo: 'MX-001', recordId: '216172782100000001' }], 11, 1),
    secondPage: response('page2', [record], 11, 2),
    empty: response('empty', [], 0, 1),
    invalid: { requestid: 'workorder-query-invalid', ok: false, code: 'INVALID_INPUT' }
  }
  const formal = { ...authority, revision: 'record-v1', method: 'IQueryWorkOrders',
    cases: Object.fromEntries(Object.entries(expected).map(([key, item]) => [
      key, { variable: key, request: { requestid: item.requestid }, expected: item }
    ])) }
  const values = Object.fromEntries(Object.entries(expected).map(([key, item]) => // Exercise WOS typed JSON envelopes.
    [key, JSON.stringify({ map: item.data ? { ...item, data: { map: {
      ...item.data, rows: { elements: item.data.rows.map(row => ({ map: row })) }
    } } } : item })]))
  assert.deepEqual(correlateDebugValues(formal, values), expected)
  assert.equal(correlateDebugValues(formal, { ...values, secondPage: values.normal }), undefined)
  const wrong = response('page2', [record], 10, 2)
  assert.equal(correlateDebugValues(formal, { ...values, secondPage: JSON.stringify({ map: wrong }) }), undefined)
})

test('formal AU one-shot seeds report 24 distinct native IDs pending independent storage readback', () => {
  const scoped = { ...authority, revision: 'plan-seed-v1', method: 'onCreate',
    cases: { normal: { variable: 'resultText' } } }
  const ids = Array.from({ length: 24 }, (_, index) => String(9007199254740998n + BigInt(index)))
  const response = { code: 'SEED_CREATED_NEEDS_4106', ret: 0, ids }
  const observe = value => correlateDebugValues(scoped, { normal: JSON.stringify(value) })
  assert.deepEqual(observe(response), { normal: response })
  assert.equal(observe({ ...response, ids: ids.slice(1) }), undefined)
  assert.equal(observe({ ...response, ids: [...ids.slice(1), ids[1]] }), undefined)
  assert.equal(observe({ ...response, code: 'SEED_VERIFIED' }), undefined)
})

test('formal AU method reply depends on the exact request and approved method test', () => {
  const expected = { requestid: 'privatealarm-resolve-reason', code: 'REASON_REQUIRED', ok: false }
  const scoped = { ...authority, revision: 'au-method-v1', method: 'ResolveTestAlarms',
    cases: { normal: { variable: 'resultText', expected } } }
  const observe = value => correlateDebugValues(scoped, { normal: JSON.stringify({ map: value }) })
  assert.deepEqual(observe(expected), { normal: expected })
  assert.equal(observe({ ...expected, code: 'OK', ok: true }), undefined)
  assert.equal(observe({ ...expected, requestid: 'other-case' }), undefined)
})

test('formal resolve success correlates its one authorized record ID and update count', () => {
  const id = '9007199254740998'
  const expected = { requestid: 'privatealarm-resolve-one', code: 'OK', ok: true, ids: [id], resolved: 1 }
  const scoped = { ...authority, revision: 'au-method-v1', method: 'ResolveTestAlarms',
    cases: { normal: { variable: 'resultText', expected } } }
  const payload = { requestid: expected.requestid, ok: true, code: 'OK', data: { ids: [id], resolved: 1 } }
  const observe = value => correlateDebugValues(scoped, { normal: JSON.stringify(value) })
  assert.deepEqual(observe(payload), { normal: payload })
  assert.equal(observe({ ...payload, data: { ids: ['1'], resolved: 1 } }), undefined)
  assert.equal(observe({ ...payload, data: { ids: [id], resolved: 0 } }), undefined)
})

test('formal AU binds native project expansion to its cold root repository GUID', () => {
  const { revision: _revision, cases: _cases, ...base } = authority
  const scope = { ...base, revision: 'plan-seed-v1', method: 'onCreate',
    resource: 'backend-function:Test/Calculation', compile_operation_id: task, source_sha256: 'a'.repeat(64),
    method_sha256: 'a'.repeat(64), debug_account_sha256: 'b'.repeat(64), source_bytes: 28392,
    record_object: { id: '9007199254740998', guid: task }, record_query: '602.3', sandbox_repository_id: '73',
    sandbox_project_repository_guid: 'bf000000-0000-4000-8000-000000000024',
    restore: { sha256: 'c'.repeat(64), bytes: 0, operation_id: 'bf000000-0000-4000-8000-000000000025' },
    cases: { normal: { variable: 'resultText' } } }
  assert.equal(workOrderDebugAuthority.safeParse(scope).success, true)
  assert.equal(workOrderDebugAuthority.safeParse({ ...scope, sandbox_project_repository_guid: '73' }).success, false)
  const probe = nativeDebugProbe('https://fixture.invalid', scope, 'test-user')
  assert.ok(probe.includes('"projectRepository":"' + scope.sandbox_project_repository_guid + '"'))
  assert.ok(probe.includes('.el-tree-node__expand-icon:not(.is-leaf)'))
})

test('formal picker uses only the authorized native child transition and exact inner leaf label', () => {
  const origin = 'https://fixture.invalid'
  const rootGuid = 'bf000000-0000-4000-8000-000000000024'
  const formal = { ...authority, revision: 'plan-seed-v1', method: 'onCreate',
    sandbox_project_repository_guid: rootGuid }
  const rect = x => ({ left: x - 2, top: 8, width: 4, height: 4 })
  const hits = new Map()
  const node = (text = '', x = 0, classes = []) => {
    const element = {
      nodeType: 1, innerText: text, dataset: {}, classList: { contains: key => classes.includes(key) },
      querySelector: () => null, querySelectorAll: () => [], getClientRects: () => [rect(x)],
      getBoundingClientRect: () => rect(x), checkVisibility: () => true, closest: () => null,
      matches: () => false, contains: value => value === element
    }
    if (x) hits.set(x, element)
    return element
  }
  const makePicker = ({ expanded = false, wrongRoot = false, blockedLayer = false } = {}) => {
    const title = node('时空选择'), configTitle = node('调试配置')
    const tree = node()
    const picker = node(), config = node(), unexpected = node()
    const project = node('', 0, expanded ? ['is-expanded'] : [])
    project.dataset.key = wrongRoot ? task : rootGuid
    const leaf = node(), group = {parentElement: project}
    leaf.dataset.key = authority.sandbox_guid
    leaf.closest = key => key === '.el-tree-node__children' ? group : null
    const arrow = node('', 20), innerLabel = node(authority.sandbox_name, 40)
    const projectRow = node(), leafRow = node()
    project.querySelector = () => projectRow
    projectRow.querySelector = key => key === '.tree-node' ? node(authority.sandbox_project) : arrow
    leaf.querySelector = () => leafRow
    leafRow.querySelector = key => key === '.tree-node' ? node(authority.sandbox_name) : null
    leafRow.querySelectorAll = key => key === '.tree-node > span' ? [innerLabel] : []
    picker.querySelector = key => key === '.el-dialog__title' ? title : key === '.space-select-container .el-tree' ? tree : null
    picker.querySelectorAll = key => key === '.space-select-container .el-tree' ? [tree] :
      key === '.space-select-container .el-tree-node' ? (expanded ? [project, leaf] : [project]) : []
    config.querySelector = key => key === '.el-dialog__title' ? configTitle :
      ['button#dialog-cancel','button#dialog-confirm'].includes(key) ? node() : null
    const document = {
      querySelectorAll: key => key === '.el-dialog' ? [config, picker] :
        key === 'dialog[open],[role=alertdialog],[aria-modal=true],.el-message-box,.el-dialog'
          ? [config, picker, ...(blockedLayer ? [unexpected] : [])] : [],
      elementFromPoint: x => hits.get(x)
    }
    const window = { document }; window.parent = window; window.top = window
    return (approved, scoped = formal) => {
      const source = nativeDebugProbe(origin, scoped, 'test-user', false, undefined, approved)
      const location = {href: origin + '/worker-space/index.html?guid=' + authority.calculation_guid + '&version=0'}
      return new Function('window', 'document', 'location', 'performance', 'return ' + source)(
        window, document, location, {timeOrigin: 1})
    }
  }
  const collapsed = makePicker()
  assert.equal(collapsed(false).points.project, undefined)
  assert.deepEqual(collapsed(true).points.project, {x: 20, y: 10})
  assert.equal(collapsed(true).configuration, false)
  assert.equal(collapsed(true, authority).points.project, undefined)
  const expanded = makePicker({expanded: true})
  assert.deepEqual(expanded(true).points.space, {x: 40, y: 10})
  assert.equal(expanded(false).points.space, undefined)
  assert.equal(makePicker({wrongRoot: true})(true).points.project, undefined)
  const blocked = makePicker({blockedLayer: true})(true)
  assert.equal(blocked.blocked, true)
  assert.equal(blocked.points.project, undefined)
})

test('正式访问链接只在同一调试配置已核准应用名和唯一控件时展开', () => {
  const origin = 'https://fixture.invalid'
  const scope = { ...authority, method: 'onCreate', sandbox_project_repository_guid: task }
  const check = ({ app, accessCopies = 1, obstructed = false, legacy = false }) => {
    let visibleAccess = false
    let scrolls = 0
    const make = (x, innerText = '') => {
      const bounds = { left: x - 2, top: 8, width: 4, height: 4 }
      const result = {
        nodeType: 1, innerText, matches: () => false, closest: () => null, checkVisibility: () => true,
        querySelector: () => null, querySelectorAll: () => [], getClientRects: () => [bounds],
        getBoundingClientRect: () => bounds, contains: target => target === result
      }
      return result
    }
    const title = make(0, '调试配置')
    const input = { ...make(20), type: 'text', value: app }
    input.contains = target => target === input
    const access = make(40)
    access.scrollIntoView = () => { scrolls++; visibleAccess = true }
    const dialog = make(0)
    dialog.querySelector = selector => selector === '.el-dialog__title' ? title : make(0)
    dialog.querySelectorAll = selector => selector === 'input[placeholder="不填默认为模型名称"]' ? [input] :
      selector === '.el-input--suffix input' ? [{ ...make(0), value: '' }] :
      selector === '#fu-access-info' ? Array(accessCopies).fill(access) : []
    const root = { children: [dialog] }
    dialog.parentElement = root
    dialog.children = [input, access]
    input.parentElement = dialog
    access.parentElement = dialog
    const view = { props: { model: { appName: '', accessConfig: {}, userList: [] } } }
    const vm = { type: { __name: 'CloudSelectWin' }, props: { appName: '', userList: [], spaceTimeList: [] },
      subTree: { component: view } }
    const document = {
      documentElement: root,
      activeElement: input,
      elementFromPoint: x => x === 20 ? input : x === 40 && visibleAccess ? access : null,
      querySelectorAll: selector => selector === '*' ? [{ __vue_app__: true, _vnode: { component: vm } }] :
        selector === '.el-dialog' ? [dialog] : selector.startsWith('dialog[open]')
          ? obstructed ? [dialog, make(0)] : [dialog] : []
    }
    const window = { document }; window.top = window; window.parent = window
    const source = nativeDebugProbe(origin, legacy ? authority : scope, 'test-user', false, { field: 'reveal-access' })
    const location = { href: origin + '/worker-space/index.html?guid=' + authority.calculation_guid + '&version=0' }
    const state = new Function('window', 'document', 'location', 'performance', 'return ' + source)(
      window, document, location, { timeOrigin: 1 })
    return { state, scrolls }
  }
  const ready = check({ app: authority.app_instance })
  assert.equal(ready.state.appFocused, true)
  assert.equal(ready.state.nameReady, true)
  assert.deepEqual(ready.state.points.openAccess, { x: 40, y: 10 })
  assert.equal(ready.state.locators.openAccess, ':root > :nth-child(1) > :nth-child(2)')
  assert.equal(ready.scrolls, 1)
  for (const candidate of [{ app: '' }, { app: 'other' }, { app: authority.app_instance, accessCopies: 2 },
    { app: authority.app_instance, obstructed: true }, { app: authority.app_instance, legacy: true }]) {
    const result = check(candidate)
    assert.equal(result.scrolls, 0)
    assert.equal(result.state.points.openAccess, undefined)
  }
})

test('Monaco 渲染侧栏的 aria-hidden 不会挡住已证行，编辑器外遮挡及重复编辑器仍拒绝', () => {
  const origin = 'https://fixture.invalid'
  const scoped = { ...authority, method: 'onCreate', pause_line: 141, sandbox_project_repository_guid: task }
  const fixture = ({ paused = false, maskedEditor = false, foreignHit = false, duplicate = false, legacy = false } = {}) => {
    const bounds = (left, top, width, height) => ({ left, top, width, height, bottom: top + height })
    const make = (rect = bounds(0, 0, 200, 200), innerText = '') => {
      const node = { nodeType: 1, innerText, textContent: innerText,
        querySelector: () => null, querySelectorAll: () => [], closest: () => null, matches: () => false,
        classList: { contains: () => false }, checkVisibility: () => true,
        getClientRects: () => [rect], getBoundingClientRect: () => rect, contains: other => other === node }
      return node
    }
    const editor = make(), foreign = make(), margin = make(), method = make(undefined, 'onCreate'), row = make()
    const glyph = make(bounds(2, 0, 18, 200)), number = make(bounds(20, 60, 30, 18), '141')
    const redMark = make(bounds(4, 60, 14, 18)), pausedLine = make(bounds(54, 60, 140, 18))
    const painted = [margin, row, glyph, number, redMark, pausedLine]
    editor.contains = target => target === editor || painted.includes(target)
    editor.closest = selector => selector === '[aria-hidden=true]' && maskedEditor ? editor : null
    for (const node of painted) {
      node.closest = selector => selector === '.monaco-editor' ? editor : selector === '[aria-hidden=true]' ? margin : null
    }
    redMark.closest = selector => selector === '.cgmr.codicon.breakpoint' ? redMark :
      selector === '.monaco-editor' ? editor : selector === '[aria-hidden=true]' ? margin : null
    margin.contains = target => target === margin || [glyph, row, number].includes(target)
    row.contains = target => target === row || target === number
    number.parentElement = row
    margin.querySelectorAll = selector => selector === '.margin-view-overlays .line-numbers' ? [number] :
      selector === ':scope > .glyph-margin' ? [glyph] : []
    editor.querySelectorAll = selector => selector === '.overflow-guard > .margin[role=presentation]' ? [margin] :
      selector === '.cgmr.codicon.breakpoint' && paused ? [redMark] :
      selector.includes('.debug-interrupt-line') && paused ? [pausedLine] : []
    const registration = make(undefined, 'onCreate: 141')
    registration.querySelector = selector => selector === '.span_label' ? method : make()
    const document = {
      querySelectorAll: selector => selector === '.code-editor-body .monaco-editor[role=code]' ?
        [editor, ...(duplicate ? [foreign] : [])] :
        selector === '.code-editor-body .monaco-editor' ? [editor] :
        selector === '.code-editor-body .monaco-editor .line-numbers' ? [number] :
        selector === '.model-function-list-item:is(.active,.is-active) .model-function-list-item-text' ? [method] :
        selector === '.wos-editor-debug-stop' && paused ? [make()] :
        selector === '.breakpoint-item-line' && paused ? [registration] : [],
      elementFromPoint: () => foreignHit ? foreign : paused ? redMark : row
    }
    const window = { document }; window.top = window; window.parent = window
    const expected = legacy ? { ...authority, pause_line: 141 } : scoped
    const expression = nativeDebugProbe(origin, expected, 'fixture-user')
    const location = { href: origin + '/worker-space/index.html?guid=' + authority.calculation_guid + '&version=0' }
    return new Function('window', 'document', 'location', 'performance', 'return ' + expression)(
      window, document, location, { timeOrigin: 1 })
  }
  assert.deepEqual(fixture().points.gutter, { x: 11, y: 69 })
  const paused = fixture({ paused: true })
  assert.deepEqual(paused.points.gutter, { x: 11, y: 69 })
  assert.equal(paused.breakpoint, true)
  assert.equal(paused.breakpointRegistered, true)
  assert.equal(paused.paused, true)
  for (const request of [{ maskedEditor: true }, { foreignHit: true }, { duplicate: true }, { legacy: true }]) {
    assert.equal(fixture(request).points.gutter, undefined)
  }
})

function formalConfigurationFixture({ ready = false, moving = false, movingAccess = false, replacedAccess = false } = {}) {
  const origin = 'https://fixture.invalid'
  const source = '// 冻结种数源码'
  const scoped = { ...authority, revision: 'plan-seed-v1', method: 'onCreate',
    sandbox_project_repository_guid: task, source_bytes: Buffer.byteLength(source),
    source_sha256: createHash('sha256').update(source).digest('hex') }
  const url = origin + '/worker-space/index.html?guid=' + scoped.calculation_guid + '&version=0'
  const clicks = []
  let open = false, named = ready, saved = ready, focused = false, geometryReads = 0
  let access = false, privateForm = false, credentials = false, accessReads = 0
  let identityReads = 0
  let userReady = !(movingAccess || replacedAccess)
  const privateJournal = {}
  let claims = 0
  const point = x => ({ x, y: 10 })
  const accessConfirm = ':root > :nth-child(1)'
  const page = {
    id: 'page', rootNavigationRevision: 1, state: () => ({}), dialog: () => null,
    observationStamp: () => ({ navigation: 1, url, ready: true }),
    frameList: async () => [{ id: scoped.frame_id, url }],
    frameOwnerHit: async (_frame, _origin, current) => ({ point: current }),
    async visibleFrameNodeIdentity(frame, locator, journal) {
      assert.equal(frame, scoped.frame_id)
      assert.equal(journal, privateForm ? privateJournal : undefined)
      if (locator === accessConfirm && replacedAccess) {
        assert.equal(privateForm, true)
        return identityReads++ < 3 ? 'changing-' + identityReads : 'replacement-stable'
      }
      return locator
    },
    async evaluateInFrame(_frame, expression) {
      if (expression.includes('revealLineInCenterIfOutsideViewport')) return false
      if (!expression.includes('const expected =')) {
        return { model: { text: source, engine: 'monaco', revision: 1, time_origin: 1, model_identity: 'fixed-worker' },
          point: point(200), facts: {} }
      }
      if (access) {
        if (expression.includes('"write":{"field":"credentials"')) {
          assert.equal(privateForm, true)
          credentials = true
        }
        const readyPoint = credentials ? point(movingAccess && accessReads++ < 4 ? 50 + accessReads : 28) : undefined
        return { document: 1, ready: true, dirty: 0, method: 'onCreate', blocked: false, dialog: 'access',
          configSafe: true, cloudBusiness: true, fieldSet: credentials,
          points: { confirm: readyPoint, cancel: point(21) },
          locators: { confirm: accessConfirm, cancel: 'access-cancel' } }
      }
      let appX = 30
      if (open && !named && moving) appX = geometryReads++ < 4 ? 40 + geometryReads : appX
      return { document: 1, ready: true, dirty: 0, stale: false, method: 'onCreate', blocked: false,
        dialog: open ? 'config' : null, configSafe: open, configuration: open && saved,
        nameReady: named, appFocused: focused, userMissing: !userReady, userReady, spaceReady: true,
        points: open ? { cancel: point(20), confirm: point(25), appName: point(appX), openAccess: point(35) }
          : { config: point(10), start: point(90) },
        locators: open ? { cancel: 'config-cancel', confirm: 'config-confirm', appName: 'app-name', openAccess: 'open-access' }
          : { config: 'open-config' } }
    },
    async point(x) {
      clicks.push(x)
      if (x === 10) open = true
      else if (x === 20) open = false
      else if (x === 25) { saved = true; open = false }
      else if (x === 30) focused = true
      else if (x === 35) { assert.equal(privateForm, true); access = true }
      else if (x === 28) { assert.equal(privateForm && credentials, true); access = false; userReady = true }
      else assert.fail('未经稳定命中触发了原生指针 ' + x)
    },
    async type(value) { assert.equal(focused, true); assert.equal(value, scoped.app_instance); named = true },
    async key(key) { assert.equal(key, 'Tab'); focused = false },
    async ensureInputSurface() { assert.equal(privateForm, false) },
    async privateObservation(_origin, _origins, run) {
      privateForm = true
      try { return await run(privateJournal) }
      finally { privateForm = false }
    }
  }
  return { clicks, get claims() {return claims}, get identityReads() {return identityReads}, async run(mode, claimFails = false) {
    return runWorkOrderDebug(page, {}, origin, scoped, ['fixture-user', 'fixture-password'], async () => {
      claims++
      if (claimFails) throw new Error('transport lost after claim attempt')
      return scoped
    }, undefined, mode)
  } }
}

test('配置独立处理布局过渡，应用名只原生点击一次且种数票仍未消费', async () => {
  const fixture = formalConfigurationFixture({ moving: true })
  const result = await fixture.run('prepare')
  assert.equal(result.status, 'configuration_ready')
  assert.equal(result.start_dispatched, false)
  assert.equal(fixture.claims, 0)
  assert.deepEqual(fixture.clicks, [10, 30, 25, 10, 20])
})

test('私密访问确认按钮移动时只等待同一弹窗命中稳定，确认最多派发一次', async () => {
  const fixture = formalConfigurationFixture({ movingAccess: true })
  const result = await fixture.run('prepare')
  assert.equal(result.status, 'configuration_ready')
  assert.equal(fixture.claims, 0)
  assert.deepEqual(fixture.clicks, [10, 30, 35, 28, 25, 10, 20])
})

test('坐标相同但访问确认 DOM 被替换时重验身份，稳定后只派发新节点一次', async () => {
  const fixture = formalConfigurationFixture({ replacedAccess: true })
  const result = await fixture.run('prepare')
  assert.equal(result.status, 'configuration_ready')
  assert.equal(fixture.claims, 0)
  assert.ok(fixture.identityReads >= 4)
  assert.deepEqual(fixture.clicks, [10, 30, 35, 28, 25, 10, 20])
})

test('正式种数只在冷验已准备配置后消费一次；消费答复未知则保留原票', async () => {
  const missing = formalConfigurationFixture()
  assert.equal((await missing.run('run-prepared')).status, 'configuration_not_ready')
  assert.equal(missing.claims, 0)
  assert.deepEqual(missing.clicks, [10, 20])
  const known = formalConfigurationFixture({ ready: true })
  assert.equal((await known.run('run-prepared')).status, 'blocked_before_start')
  assert.equal(known.claims, 1)
  assert.equal(known.clicks.includes(90), false)
  const uncertain = formalConfigurationFixture({ ready: true })
  await assert.rejects(uncertain.run('run-prepared', true), { code: 'backend_debug_ticket_claim_outcome_unknown' })
  assert.equal(uncertain.claims, 1)
  assert.equal(uncertain.clicks.includes(90), false)
})

test('正式新增用例按请求身份、原生记录 ID 和冻结结果关联', () => {
  const id1 = '90071992547409991'
  const id2 = '90071992547409992'
  const scoped = (method, expected) => ({
    ...authority, revision: 'au-method-v1', method,
    cases: { normal: { variable: 'resultText', expected } }
  })
  const auth = (method, expected) => workOrderDebugAuthority.parse({
    ...scoped(method, expected),
    resource: 'backend-function:Alarm/ITest', source_sha256: 'a'.repeat(64), method_sha256: 'b'.repeat(64),
    compile_operation_id: task, source_bytes: 100,
    sandbox_repository_id: '72', sandbox_project_repository_guid: authority.sandbox_guid,
    record_object: { id: '99', guid: authority.calculation_guid }, record_query: 'native.2',
    restore: { sha256: 'c'.repeat(64), bytes: 0, operation_id: authority.sandbox_guid },
    debug_account_sha256: 'd'.repeat(64)
  })
  const check = (method, expected, payload) => correlateDebugValues(auth(method, expected), { normal: JSON.stringify(payload) })
  const query = { case: 'query-detail', requestid: 'privatealarm-query-detail', ok: true, code: 'OK',
    total: 1, page: 1, pagesize: 20, rowIds: [id1], detail: { measurementvalue: null, operatorcode: '', exceptioncount: 7 } }
  const detail = { requestid: query.requestid, ok: true, code: 'OK',
    data: { total: 1, page: 1, pagesize: 20, rows: [{ id: id1, measurementvalue: null, operatorcode: '', exceptions: Array(7).fill(0) }] } }
  assert.deepEqual(check('QueryTestAlarms', query, detail), { normal: detail })
  const wrongDetail = structuredClone(detail)
  wrongDetail.data.rows[0].id = id2
  assert.equal(check('QueryTestAlarms', query, wrongDetail), undefined)
  assert.throws(() => auth('ResolveTestAlarms', query))
  const write = { case: 'retest', requestid: 'privatealarm-retest', ok: true, code: 'OK', ids: [id1], resolved: 0 }
  const retest = { requestid: write.requestid, ok: true, code: 'OK', data: { ids: [id1], resolved: 0 } }
  assert.deepEqual(check('ResolveTestAlarms', write, retest), { normal: retest })
  assert.equal(check('ResolveTestAlarms', write, { ...retest, data: { ids: [id1], resolved: 1 } }), undefined)
  const rejected = { case: 'reject-mixed', requestid: 'privatealarm-reject-mixed', ok: false, code: 'ALREADY_RESOLVED', ids: [id1, id2] }
  const response = { requestid: rejected.requestid, ok: false, code: 'ALREADY_RESOLVED' }
  assert.deepEqual(check('ResolveTestAlarms', rejected, response), { normal: response })
  assert.equal(check('ResolveTestAlarms', rejected, { ...response, data: { ids: [id1] } }), undefined)
})

function pageTwoStopFixture({ stopDelay = 0, changedRevision = false, wrongReplyFrame = false,
  pausePanelsMissing = false, archive, wrongWitness, advanceAfterPause } = {}) {
  const origin = 'https://fixture.invalid'
  const source = '// 已编译的本轮 onCreate\npauseMarker=(int32)1;'
  const querySource = '// 现有 QueryTestAlarms'
  const archivedResult = archive?.resultText.normal
  const ids = archivedResult?.data.rows.map(row => row.id) ??
    ['90071992547409991', '90071992547409992', '90071992547409993', '90071992547409994']
  const expected = { case: 'query-page2', requestid: 'privatealarm-query-page2', code: 'OK', ok: true,
    total: 24, page: 2, pagesize: 20, rowIds: ids }
  const result = archivedResult ?? { requestid: expected.requestid, code: 'OK', ok: true,
    data: { total: 24, page: 2, pagesize: 20, rows: ids.map(id => ({ id })) } }
  const nativeTask = archive?.nativeStart.taskGuid ?? task
  const workerGuid = archive?.entries.variables.response.nativeRecord.modelguidversion.stringValue.split('_')[0] ??
    authority.calculation_guid
  const sha = value => createHash('sha256').update(value).digest('hex')
  const scoped = { ...authority, revision: 'au-method-v1', method: 'QueryTestAlarms', pause_line: 19, calculation_guid: workerGuid,
    sandbox_project_repository_guid: task, source_sha256: sha(source), source_bytes: Buffer.byteLength(source),
    method_sha256: sha(querySource), cases: { normal: { variable: 'resultText', expected } } }
  const frame = scoped.frame_id
  const url = origin + '/worker-space/index.html?guid=' + scoped.calculation_guid + '&version=0'
  const clicks = [], events = [], requests = new Map(), responses = new Map()
  const point = x => ({ x, y: 10 })
  let active = 'onCreate', config = false, running = false, stopped = false, directoryReads = 0, pauseReads = 0
  const diagnostics = {
    get cursor() { return events.length },
    query(after, limit, page) {
      assert.equal(page, 'page')
      return { truncated: false, events: events.filter(event => event.seq > after).slice(0, limit) }
    }
  }
  function exchange(id, verb, request, reply, finishDelay = 0) {
    const base = { request_id: id, frame_id: frame, url: origin + '/api/v1/' + verb }
    const event = fields => events.push({ ...base, ...fields, seq: events.length + 1 })
    requests.set(id, request)
    event({ kind: 'request', method: 'POST' })
    const finish = () => {
      responses.set(id, reply)
      event({ kind: 'response', status: 200, ...(verb === 'Delete' && wrongReplyFrame ? { frame_id: 'another-frame' } : {}) })
      event({ kind: 'finished', frame_id: undefined })
    }
    if (finishDelay) setTimeout(finish, finishDelay)
    else finish()
  }
  function pauseQuery(kind, mode, fields) {
    const original = archive?.entries[kind]
    const requestId = original?.response.header.requestID ?? 100 + mode
    const input = control({ taskGUID: str(wrongWitness === 'task' && kind === 'variables' ? workerGuid : nativeTask),
      mode: int(mode), ...(kind === 'breakpoints' ? { queryMode: int(1) } : {}) })
    input.header = { commandID: 516, serviceType: 21, requestID: requestId }
    input.data.param = entries({ type: int(21010) })
    const row = { ...(original?.response.nativeRecord ?? fields) }
    if (kind === 'callframes' && wrongWitness === 'line') row.lineno = int(18)
    exchange(original?.transport ?? kind, 'Query', input, {
      header: original?.response.header ?? { commandID: 516, serviceType: 21, requestID: requestId, packetType: 2 },
      data: { output: entries({ ret: original?.response.ret ?? int(0), errorcodes: original?.response.errorcodes ?? ints(0),
        [kind]: { stringDictionaryArrayValue: { keyValueList: [entries(row)] } } }) }
    })
  }
  const page = {
    id: 'page', rootNavigationRevision: 1, state: () => ({}), dialog: () => null,
    observationStamp: () => ({ ready: true, navigation: 1, url }),
    frameList: async () => [{ id: frame, url }],
    frameOwnerHit: async (_frame, _origin, target) => ({ point: target }),
    visibleFrameNodeIdentity: async (_, locator) => locator,
    requestJson: id => requests.get(id),
    originalRequestJson: async (id, target) => { assert.equal(target, frame); return requests.get(id) },
    requestBelongsToDocument: (id, target) => target === frame && requests.has(id),
    responseBody: async id => ({ status: 'available', encoding: 'utf8', truncated: false,
      body: JSON.stringify(responses.get(id)) }),
    async evaluateInFrame(target, expression) {
      assert.equal(target, frame)
      if (expression.includes('revealLineInCenterIfOutsideViewport')) return true
      if (!expression.includes('const expected =')) return {
        model: { text: active === 'onCreate' ? source : querySource, engine: 'monaco', revision: 1,
          time_origin: 1, model_identity: 'original-' + active }, point: point(200), facts: {}
      }
      if (running && ++pauseReads === 3) advanceAfterPause?.()
      const settling = stopped && directoryReads++ < 2
      return { document: 1, ready: !running, running, dirty: 0, stale: false, method: settling ? '' : active,
        runtimeVerified: !stopped || !changedRevision, methodFromRuntime: running, stopped,
        stopIdle: stopped, stopDirectoryPending: settling, blocked: false, dialog: config ? 'config' : null,
        configSafe: config, configuration: config, breakpoint: true, breakpointCount: 1,
        paused: running, stackObserved: running && !pausePanelsMissing, breakpointRegistered: running && !pausePanelsMissing,
        points: config ? { cancel: point(20) } : { config: point(10), query: point(30), create: point(40),
          start: point(90), stop: point(95), gutter: point(100) },
        locators: { config: 'configuration', cancel: 'cancel' } }
    },
    async point(x) {
      clicks.push(x)
      if (x === 10) config = true
      else if (x === 20) config = false
      else if (x === 30) active = 'QueryTestAlarms'
      else if (x === 40) active = 'onCreate'
      else if (x === 90) {
        running = true
        const create = control({ taskGUID: str(nativeTask), mode: int(1), spaceTimeGUID: str(scoped.sandbox_guid),
          modelGUIDs: strings(scoped.calculation_guid), versions: ints(0) })
        if (!archive) delete create.header.dataType
        create.data.param = entries({ type: int(21010) })
        exchange('create', 'Create', create, {})
        const pause = { functionname: str('onCreate'), lineno: int(19), modelguidversion: str(workerGuid + '_0') }
        pauseQuery('breakpoints', 1, { ...pause, breakpointid: int(1), isenable: { boolValue: true } })
        const variableMode = archive ? 4 : 5
        pauseQuery('variables', variableMode, { ...pause, variablename: str('resultText'), dtname: str('string'),
          value: str(JSON.stringify({ ...result, data: { ...result.data,
            rows: { elementType: '@stringVarMap', elements: result.data.rows } } })) })
        pauseQuery('callframes', variableMode + 2, { ...pause, index: int(0) })
      } else if (x === 95) {
        running = false
        stopped = true
        exchange('40446.774', 'Delete', control({ taskGUID: str(nativeTask), mode: int(1) }), {
          header: { commandID: 514, serviceType: 21, requestID: 270131723, packetType: 2 },
          data: { output: entries({ ret: int(0), errorcodes: ints(0) }) }
        }, stopDelay)
      } else assert.fail('未获准原生操作 ' + x)
    }
  }
  return { result, clicks, get directoryReads() { return directoryReads },
    run: () => runWorkOrderDebug(page, diagnostics, origin, scoped, ['fixture', 'fixture'], async () => scoped) }
}

test('R13 page2 方法目录延迟两帧，同任务 6.055 秒后 ACK 和已捕获 4/24 均保留', async () => {
  const fixture = pageTwoStopFixture({ stopDelay: 6_055 })
  const result = await fixture.run()
  assert.equal(result.status, 'runtime_observed')
  assert.equal(result.native_stop_confirmed, true)
  assert.equal(result.restored, true)
  assert.equal(result.paused_line, 19)
  assert.deepEqual(result.observations, { normal: fixture.result })
  assert.deepEqual(result.failures, [])
  assert.ok(fixture.directoryReads >= 3)
  assert.equal(fixture.clicks.filter(x => x === 95).length, 1)
})

test('源修订变化仍拒绝空闲恢复，原生 Stop 和已捕获变量独立保留', async () => {
  const fixture = pageTwoStopFixture({ changedRevision: true })
  const result = await fixture.run()
  assert.equal(result.status, 'restoration_unverified')
  assert.equal(result.native_stop_confirmed, true)
  assert.equal(result.restored, false)
  assert.deepEqual(result.observations, { normal: fixture.result })
  assert.deepEqual(result.failures, [{ step: 'restore-editor', code: 'backend_debug_runtime_sample_source_changed' }])
  assert.equal(fixture.clicks.filter(x => x === 95).length, 1)
})

test('其他帧的 Delete 响应不能确认原生 Stop，也不重发或丢掉已捕获变量', async () => {
  const fixture = pageTwoStopFixture({ wrongReplyFrame: true })
  const result = await fixture.run()
  assert.equal(result.status, 'restoration_unverified')
  assert.equal(result.native_stop_confirmed, false)
  assert.equal(result.restored, false)
  assert.deepEqual(result.observations, { normal: fixture.result })
  assert.deepEqual(result.failures, [{ step: 'stop-debug', code: 'backend_debug_native_stop_receipt_missing' }])
  assert.equal(fixture.clicks.filter(x => x === 95).length, 1)
})

test('R13 三份真实 typed 回包在 UI 栈和断点列表缺席时走完原任务自动读取', {
  skip: !process.env.WOS_R13_PAGE2_PROOF
}, async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const archive = JSON.parse(await readFile(process.env.WOS_R13_PAGE2_PROOF, 'utf8'))
  // 原 HTTP 请求体未归档；夹具使用厂商 mode 1/queryMode1、4、6 与真实回包 requestID。
  const fixture = pageTwoStopFixture({ pausePanelsMissing: true, archive,
    advanceAfterPause: () => t.mock.timers.tick(56_000) })
  const result = await fixture.run()
  assert.equal(result.status, 'runtime_observed')
  assert.deepEqual(result.observations, { normal: archive.resultText.normal })
  assert.equal(result.paused_line, 19)
  assert.equal(result.native_stop_confirmed, true)
  assert.equal(fixture.clicks.filter(x => x === 95).length, 1)
})

test('缺 UI 面板时，同帧的不同任务或错误栈行都不能代替一次真实结果', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  for (const wrongWitness of ['task', 'line']) {
    const fixture = pageTwoStopFixture({ pausePanelsMissing: true, wrongWitness,
      advanceAfterPause: () => t.mock.timers.tick(56_000) })
    const result = await fixture.run()
    assert.equal(result.status, 'runtime_inconclusive')
    assert.deepEqual(result.observations, {})
    assert.equal(result.native_stop_confirmed, true)
    assert.equal(fixture.clicks.filter(x => x === 95).length, 1)
  }
})

test('同席位连续调试允许覆盖同计算前缀的旧 _Debug_<8hex> 实例名并拒绝无关名称', () => {
  const origin = 'https://fixture.invalid'
  const genericScope = { ...authority, app_instance: 'GenericCalc_Debug_11223344', sandbox_project_repository_guid: task }
  const probeWith = (storedApp, inputApp = storedApp) => {
    const make = (left, text = '') => {
      const bounds = { left, top: 0, width: 20, height: 20, right: left + 20, bottom: 20 }
      const node = {
        nodeType: 1, innerText: text, textContent: text, style: {},
        querySelector: () => null, querySelectorAll: () => [], closest: () => null, matches: () => false,
        checkVisibility: () => true, getClientRects: () => [bounds], getBoundingClientRect: () => bounds,
        contains: target => target === node
      }
      return node
    }
    const title = make(0, '调试配置')
    const input = { ...make(20), type: 'text', value: inputApp }
    input.contains = target => target === input
    const dialog = make(0)
    dialog.querySelector = selector => selector === '.el-dialog__title' ? title : make(0)
    dialog.querySelectorAll = selector => selector === 'input[placeholder="不填默认为模型名称"]' ? [input] :
      selector === '.el-input--suffix input' ? [{ ...make(0), value: '' }] : []
    const root = { children: [dialog] }
    dialog.parentElement = root
    dialog.children = [input]
    input.parentElement = dialog
    const view = { props: { model: { appName: storedApp, accessConfig: {}, userList: [] } } }
    const vm = { type: { __name: 'CloudSelectWin' }, props: { appName: storedApp, userList: [], spaceTimeList: [] },
      subTree: { component: view } }
    const document = {
      documentElement: root, activeElement: input, elementFromPoint: x => x === 20 ? input : null,
      querySelectorAll: selector => selector === '*' ? [{ __vue_app__: true, _vnode: { component: vm } }] :
        selector === '.el-dialog' ? [dialog] : selector.startsWith('dialog[open]') ? [dialog] : []
    }
    const window = { document }; window.top = window; window.parent = window
    const source = nativeDebugProbe(origin, genericScope, 'test-user', false)
    const location = { href: origin + '/worker-space/index.html?guid=' + genericScope.calculation_guid + '&version=0' }
    return new Function('window', 'document', 'location', 'performance', 'return ' + source)(
      window, document, location, { timeOrigin: 1 })
  }
  const prior = probeWith('GenericCalc_Debug_aabbccdd')
  assert.equal(prior.configSafe, true)
  assert.equal(prior.appNeedsClear, true)
  assert.equal(prior.nameReady, false)
  for (const foreign of ['OtherCalc_Debug_aabbccdd', 'GenericCalc_Prod', 'GenericCalc_Debug_nothex99']) {
    const blocked = probeWith(foreign)
    assert.equal(blocked.configSafe, false, foreign)
  }
})

test('generic-method-v1 通用契约允许任意非生产方法名并严格按冻结预期 JSON 关联回执', () => {
  const expected = {
    ok: true,
    code: 'OK',
    data: { shift: 'DAY', planned: 10, completed: 8, pending: 2, abnormal: 1, completionRate: 80, healthLevel: 'ATTENTION' }
  }
  const authority = workOrderDebugAuthority.parse({
    resource: 'backend-function:AnyModel/IAnyService',
    calculation_guid: 'bb8d6b98-a16a-4f6d-b0b9-7d05eaae47ae',
    worker_version: '0',
    frame_id: 'FRAME-GENERIC-1',
    compile_operation_id: '11111111-1111-4111-8111-111111111111',
    method: 'ComputePatrolSummary',
    method_sha256: 'a'.repeat(64),
    source_sha256: 'b'.repeat(64),
    source_bytes: 512,
    pause_line: 14,
    sandbox_guid: 'e27a5ee8-a787-44bc-8156-b73eab1b8e85',
    sandbox_name: 'IsolatedSandbox',
    sandbox_id: '288230376151730755',
    sandbox_project: 'IsolatedProject',
    sandbox_project_id: '288230376151730753',
    app_instance: 'IAnyService_Debug_12345678',
    dataset: 'c'.repeat(64),
    revision: 'generic-method-v1',
    restore: { sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', bytes: 0, operation_id: '22222222-2222-4222-8222-222222222222' },
    cases: { normal: { variable: 'resultText', expected } }
  })
  const wireJson = JSON.stringify({
    map: {
      ok: 1,
      code: 'OK',
      data: { map: expected.data }
    }
  })
  assert.deepEqual(correlateDebugValues(authority, { normal: wireJson }), { normal: expected })
  const mismatch = JSON.stringify({ map: { ok: 0, code: 'INVALID_INPUT' } })
  assert.equal(correlateDebugValues(authority, { normal: mismatch }), undefined)
})

test('generic-method-v1 通用拆解任意字段的 @stringVarMap 包装并对预览摘要脱敏截断', () => {
  const expected = {
    ok: true,
    code: 'OK',
    data: {
      dispatchQueue: [{ rank: 1, taskId: 'PT-002', riskScore: 100 }],
      zoneBreakdown: [{ zone: 'WEST', active: 2 }]
    }
  }
  const authority = workOrderDebugAuthority.parse({
    resource: 'backend-function:AnyModel/IAnyService',
    calculation_guid: 'bb8d6b98-a16a-4f6d-b0b9-7d05eaae47ae',
    worker_version: '0',
    frame_id: 'FRAME-GENERIC-2',
    compile_operation_id: '11111111-1111-4111-8111-111111111111',
    method: 'EvaluatePatrolDispatchPlan',
    method_sha256: 'a'.repeat(64),
    source_sha256: 'b'.repeat(64),
    source_bytes: 512,
    pause_line: 24,
    sandbox_guid: 'e27a5ee8-a787-44bc-8156-b73eab1b8e85',
    sandbox_name: 'IsolatedSandbox',
    sandbox_id: '1152921504606847442',
    sandbox_repository_id: '288230376151730755',
    sandbox_project: 'IsolatedProject',
    sandbox_project_id: '288230376151730753',
    app_instance: 'IAnyService_Debug_87654321',
    dataset: 'c'.repeat(64),
    revision: 'generic-method-v1',
    restore: { sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', bytes: 0, operation_id: '22222222-2222-4222-8222-222222222222' },
    cases: { normal: { variable: 'resultText', expected } }
  })
  const wireJson = JSON.stringify({
    map: {
      ok: 1,
      code: 'OK',
      data: {
        map: {
          dispatchQueue: { elementType: '@stringVarMap', elements: [{ map: { rank: 1, taskId: 'PT-002', riskScore: 100 } }] },
          zoneBreakdown: { elementType: '@stringVarMap', elements: [{ map: { zone: 'WEST', active: 2 } }] }
        }
      }
    }
  })
  assert.deepEqual(correlateDebugValues(authority, { normal: wireJson }), { normal: expected })
  const preview = sanitizeGenericPreview(JSON.stringify({ map: { ok: 0, code: 'INVALID_ARRAY_taskIds', token: 'secret-val', password: 'pw' } }))
  assert.ok(preview && preview.includes('INVALID_ARRAY_taskIds'))
  assert.ok(!preview.includes('secret-val') && !preview.includes('"pw"'))
  assert.ok(preview.includes('[redacted]'))
})

test('generic-method-v1 按 expected 中的布尔声明归一 WOS 整数 0/1，非布尔或越界整数仍拒绝', () => {
  const expected = {
    ok: true,
    code: 'PLAN_CRUD_OK',
    stage: 3,
    nativeRet: 0,
    emptyBeforeCount: 0,
    createdIdObserved: true,
    afterCreateStatus: '待处理',
    sameRecord: true,
    afterUpdateStatus: '已修复',
    afterDeleteCount: 0
  }
  const authority = workOrderDebugAuthority.parse({
    resource: 'backend-function:ELI_20261127/LightingDefectService',
    calculation_guid: 'bb8d6b98-a16a-4f6d-b0b9-7d05eaae47ae',
    worker_version: '0',
    frame_id: 'FRAME-GENERIC-BOOL',
    compile_operation_id: '11111111-1111-4111-8111-111111111111',
    method: 'onCreate',
    method_sha256: 'a'.repeat(64),
    source_sha256: 'b'.repeat(64),
    source_bytes: 512,
    pause_line: 193,
    sandbox_guid: 'e27a5ee8-a787-44bc-8156-b73eab1b8e85',
    sandbox_name: 'ELI_Space_20261127',
    sandbox_id: '1152921504606847442',
    sandbox_repository_id: '288230376151730755',
    sandbox_project: 'ELI_Project_20261127',
    sandbox_project_id: '288230376151730753',
    app_instance: 'ELI_Instance_20261127',
    dataset: 'c'.repeat(64),
    revision: 'generic-method-v1',
    restore: { sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', bytes: 0, operation_id: '22222222-2222-4222-8222-222222222222' },
    cases: { normal: { variable: 'resultText', expected } }
  })
  const wire = (patch = {}) => JSON.stringify({
    map: {
      ok: 1, code: 'PLAN_CRUD_OK', stage: 3, nativeRet: 0, emptyBeforeCount: 0,
      createdIdObserved: 1, afterCreateStatus: '待处理', sameRecord: 1,
      afterUpdateStatus: '已修复', afterDeleteCount: 0, ...patch
    }
  })
  assert.deepEqual(correlateDebugValues(authority, { normal: wire() }), { normal: expected })
  assert.equal(correlateDebugValues(authority, { normal: wire({ createdIdObserved: 2 }) }), undefined)
  assert.equal(correlateDebugValues(authority, { normal: wire({ sameRecord: 0 }) }), undefined)
  assert.equal(correlateDebugValues(authority, { normal: wire({ nativeRet: false }) }), undefined)
})

test('generic-method-v1 折叠变量树节点自动展开读回结果，超时无观测时输出安全暂停诊断', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const origin = 'https://fixture.invalid'
  const frame = 'FRAME-GENERIC-DIAG'
  const url = origin + '/ide/backend/worker.html'
  const source = 'resultText = "";\npauseMarker=(int32)1;\n'
  const expected = { ok: true, code: 'SEED_OK', count: 3 }
  const genericAuth = workOrderDebugAuthority.parse({
    resource: 'backend-function:ELI_20261127/LightingDefectService',
    calculation_guid: 'bb8d6b98-a16a-4f6d-b0b9-7d05eaae47ae',
    worker_version: '0',
    frame_id: frame,
    compile_operation_id: '11111111-1111-4111-8111-111111111111',
    method: 'onCreate',
    method_sha256: createHash('sha256').update(source).digest('hex'),
    source_sha256: createHash('sha256').update(source).digest('hex'),
    source_bytes: Buffer.byteLength(source),
    pause_line: 2,
    sandbox_guid: 'e27a5ee8-a787-44bc-8156-b73eab1b8e85',
    sandbox_name: 'ELI_Space_20261127',
    sandbox_id: '1152921504606847442',
    sandbox_repository_id: '288230376151730755',
    sandbox_project: 'ELI_Project_20261127',
    sandbox_project_id: '288230376151730753',
    app_instance: 'ELI_Instance_20261127',
    dataset: 'c'.repeat(64),
    revision: 'generic-method-v1',
    restore: { sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', bytes: 0, operation_id: '22222222-2222-4222-8222-222222222222' },
    cases: { normal: { variable: 'resultText', expected } }
  })

  const runCase = async ({ revealOnExpand }) => {
    const events = [], requests = new Map(), responses = new Map(), clicks = []
    const diagnostics = {
      get cursor() { return events.length },
      query(after, limit, targetPage) {
        assert.equal(targetPage, 'page')
        return { truncated: false, events: events.filter(event => event.seq > after).slice(0, limit) }
      }
    }
    const nativeTask = '99999999-9999-4999-8999-999999999999'
    const entries = map => ({ keyValueList: Object.entries(map).map(([key, value]) => ({ key, value })) })
    const str = stringValue => ({ stringValue }), int = int32Value => ({ int32Value })
    const strings = (...stringArray) => ({ stringArrayValue: { stringArray } })
    const ints = (...int32Array) => ({ int32ArrayValue: { int32Array } })
    const control = input => ({ header: { commandID: 514, serviceType: 21, dataType: 21010 }, data: { input: entries(input) } })
    const exchange = (id, action, request, response) => {
      const target = origin + '/api/v1/' + action
      requests.set(id, request); responses.set(id, response)
      events.push({ seq: events.length + 1, page_id: 'page', kind: 'request', request_id: id, frame_id: frame, method: 'POST', url: target })
      events.push({ seq: events.length + 1, page_id: 'page', kind: 'response', request_id: id, frame_id: frame, url: target, status: 200 })
      events.push({ seq: events.length + 1, page_id: 'page', kind: 'finished', request_id: id, frame_id: frame, url: target })
    }
    let config = false, running = false, stopped = false, expanded = false, pauseTicks = 0
    const pt = x => ({ x, y: 10 })
    const page = {
      id: 'page', rootNavigationRevision: 1, state: () => ({}), dialog: () => null,
      observationStamp: () => ({ ready: true, navigation: 1, url }),
      frameList: async () => [{ id: frame, url }],
      frameOwnerHit: async (_frame, _origin, target) => ({ point: target }),
      visibleFrameNodeIdentity: async (_, locator) => locator,
      requestJson: id => requests.get(id),
      originalRequestJson: async id => requests.get(id),
      requestBelongsToDocument: (id, target) => target === frame && requests.has(id),
      responseBody: async id => ({ status: 'available', encoding: 'utf8', truncated: false, body: JSON.stringify(responses.get(id)) }),
      async evaluateInFrame(_target, expression) {
        if (expression.includes('revealLineInCenterIfOutsideViewport')) return true
        if (!expression.includes('const expected =')) {
          return { model: { text: source, engine: 'monaco', revision: 1, time_origin: 1, model_identity: 'original-onCreate' }, point: pt(200), facts: {} }
        }
        if (running) {
          pauseTicks++
          if (pauseTicks === 2) t.mock.timers.tick(2_500)
          if (!revealOnExpand && pauseTicks >= 6) t.mock.timers.tick(60_000)
        }
        const canRead = running && expanded && revealOnExpand
        return {
          document: 1, ready: !running, running, dirty: 0, stale: false, method: 'onCreate',
          runtimeVerified: true, methodFromRuntime: running, stopped, stopIdle: stopped, blocked: false,
          dialog: config ? 'config' : null, configSafe: config, configuration: config,
          breakpoint: true, breakpointCount: 1, paused: running,
          stackObserved: running, breakpointRegistered: running,
          points: config ? { cancel: pt(20) } : {
            config: pt(10), start: pt(90), stop: pt(95), gutter: pt(100),
            ...(running && !expanded ? { expandVariableNode: pt(77) } : {})
          },
          locators: { config: 'configuration', cancel: 'cancel' },
          values: canRead ? { normal: JSON.stringify({ map: { ok: 1, code: 'SEED_OK', count: 3 } }) } : {},
          pauseDiag: {
            panelsOpen: { variables: true, stack: true, breakpointPanel: true },
            breakpointRowsCount: 1, stackRowsCount: 1, variableRowsCount: canRead ? 1 : 0,
            collapsedVariableNodes: expanded ? 0 : 1,
            targetMatches: canRead ? 1 : 0, targetVisible: canRead ? 1 : 0, targetHasTitle: canRead
          }
        }
      },
      async point(x) {
        clicks.push(x)
        if (x === 10) config = true
        else if (x === 20) config = false
        else if (x === 77) expanded = true
        else if (x === 90) {
          running = true
          exchange('create', 'Create', control({
            taskGUID: str(nativeTask), mode: int(1), spaceTimeGUID: str(genericAuth.sandbox_guid),
            modelGUIDs: strings(genericAuth.calculation_guid), versions: ints(0)
          }), {})
        } else if (x === 95) {
          running = false; stopped = true
          exchange('del', 'Delete', control({ taskGUID: str(nativeTask), mode: int(1) }), {
            header: { commandID: 514, serviceType: 21, requestID: 1, packetType: 2 },
            data: { output: entries({ ret: int(0), errorcodes: ints(0) }) }
          })
        } else assert.fail('unexpected click ' + x)
      }
    }
    const result = await runWorkOrderDebug(page, diagnostics, origin, genericAuth, ['fixture', 'fixture'], async () => genericAuth)
    return { result, clicks }
  }

  const expandedRun = await runCase({ revealOnExpand: true })
  assert.equal(expandedRun.result.status, 'runtime_observed')
  assert.deepEqual(expandedRun.result.observations, { normal: expected })
  assert.ok(expandedRun.clicks.includes(77))

  const timedOutRun = await runCase({ revealOnExpand: false })
  assert.equal(timedOutRun.result.status, 'runtime_inconclusive')
  assert.equal(timedOutRun.result.failures.length, 1)
  assert.equal(timedOutRun.result.failures[0].step, 'observe-pause')
  assert.equal(timedOutRun.result.failures[0].code, 'backend_debug_pause_observation_timeout')
  const preview = JSON.parse(timedOutRun.result.failures[0].actual_preview)
  assert.equal(preview.reason, 'pause_observation_timeout')
  assert.equal(preview.variable_expansions, 1)
  assert.equal(preview.dom.panelsOpen.variables, true)
  assert.equal(preview.native_query.stage, 'starts')
  assert.equal(preview.native_query.queryCount, 0)
})
