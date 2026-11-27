import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import { rolldown } from 'rolldown'

const build = await rolldown({ input: fileURLToPath(new URL('../../src/sites/wos-backend-debug.ts', import.meta.url)),
  platform: 'node', external: /^node:/ })
const { output } = await build.generate({ format: 'es' })
await build.close()
const { correlateDebugValues, correlateNativeAlarmVariable, debugDeleteAccepted, nativeDebugProbe } =
  await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'))

// R11 回执的脱敏结构：line 141、Stop 和红断点可见，左侧方法目录与堆栈缺席。
const line = 141
const marker = 'pauseMarker=(int32)1;'
const gate = { document: 'f'.repeat(64), identity: 'monaco:fixture:inmemory://fixtures/onCreate', revision: 12, marker }
const origin = 'https://fixture.invalid'
const guid = 'bf000000-0000-4000-8000-000000000001'
const authority = { frame_id: 'fixture-frame', calculation_guid: guid, worker_version: '0',
  sandbox_project_repository_guid: 'synthetic-fixture', pause_line: line, method: 'onCreate',
  cases: { normal: { variable: 'resultText' } } }
const value = '{"ok":true,"code":"OK"}'
const numericModel = '1441151880758560000'
const query = { ...authority, revision: 'au-method-v1', method: 'QueryTestAlarms',
  cases: { normal: { variable: 'resultText', expected: { requestid: 'privatealarm-query-default', code: 'OK', ok: true } } } }

function node(text = '', { y = 60, hidden = false } = {}) {
  const rect = { left: 2, top: y, width: 18, height: 18, bottom: y + 18 }
  const result = { nodeType: 1, innerText: text, textContent: text, matches: () => false,
    classList: { contains: () => false }, checkVisibility: () => !hidden, getClientRects: () => hidden ? [] : [rect],
    getBoundingClientRect: () => rect, contains: target => target === result,
    querySelector: () => null, querySelectorAll: () => [], closest: () => null }
  return result
}

async function probe({ withStack = false, stackLine = line, foreignTop = false, hiddenDuplicate = false,
  stopped = false, twoTabs = false, tabText = 'onCreate', changedRevision = false, sourceMismatch = false,
  wrongDocument = false, maskedEditor = false, registered = true, prior = gate, candidateAuthority = authority,
  resultText = value, compileTab = false, visibleMethod, hiddenMethod, foreignStackModel = false, noTitle = false,
  continuesAfterStop = false } = {}) {
  const editor = node('', { hidden: maskedEditor }), owner = node(), tab = node(tabText), stop = node(), start = node()
  const margin = node(), row = node(String(line)), glyph = node(), red = node(), interrupt = node()
  const paint = [margin, glyph, row, red, interrupt]
  for (const item of paint) {
    item.closest = name => name === '.monaco-editor' ? editor : name === '[aria-hidden=true]' ? margin : null
  }
  red.closest = name => name === '.cgmr.codicon.breakpoint' ? red : name === '.monaco-editor' ? editor : null
  editor.closest = name => name === '.monaco-editor-view' ? owner : null
  editor.contains = item => item === editor || paint.includes(item)
  editor.querySelectorAll = name => name === '.overflow-guard > .margin[role=presentation]' ? [margin] :
    name === '.cgmr.codicon.breakpoint' ? [red] :
    name === '.debug-interrupt-line,.debug-interrupt-arrow' && !stopped ? [interrupt] : []
  margin.querySelectorAll = name => name === '.margin-view-overlays .line-numbers' ? [row] :
    name === ':scope > .glyph-margin' ? [glyph] : []
  const compiler = node('编译信息')
  const sourceTab = element => Object.assign(element, { closest: selector => selector === '.monaco-editor-view' ? owner : null })
  sourceTab(tab)
  compiler.closest = selector => selector === '.monaco-editor-view' ? owner : selector === '.editor-message-view' ? compiler : null
  owner.querySelectorAll = name => name === '[role=tab]:is(.is-active,[aria-selected=true])'
    ? [tab, ...(twoTabs ? [sourceTab(node('onCreate'))] : []), ...(compileTab ? [compiler] : [])] : []
  const panel = node(), vars = node(), stackHeader = node('堆栈'), variableHeader = node('变量')
  stackHeader.closest = name => name === '.el-collapse-item' ? panel : null
  variableHeader.closest = name => name === '.el-collapse-item' ? vars : null
  const formal = candidateAuthority.revision === 'au-method-v1'
  const stackRow = (name, number) => Object.assign(node(), { children: formal
    ? [node('0: ' + name), node((foreignStackModel ? '2841151880758560000' : numericModel) + '_0: ' + number)]
    : [node('函数: ' + name), node('行: ' + number)] })
  panel.querySelectorAll = name => name === '.stack-item-line' && withStack
    ? [...(foreignTop ? [stackRow('OtherMethod', line)] : []), stackRow('onCreate', stackLine)] : []
  let valuesRead = 0
  const variable = node('resultText: ' + resultText)
  variable.getAttribute = () => { valuesRead++; return noTitle ? null : resultText }
  vars.querySelectorAll = name => name === '.variable-tree .variable-value'
    ? [variable, ...(hiddenDuplicate ? [node('resultText: old', { hidden: true })] : [])] : []
  const registration = node(formal ? 'onCreate\n' + numericModel + '-0: ' + line : 'onCreate: ' + line)
  registration.querySelector = name => name === '.span_label' ? tab : node()
  const method = visibleMethod && node(visibleMethod)
  const hidden = hiddenMethod && Object.assign(node(hiddenMethod), { closest: name => name === '[aria-hidden=true]' ? owner : null })
  const document = { querySelectorAll(name) {
    if (name === 'script[src], link[href]') return [{ src: origin + '/worker-space/CodeEditor-fixture.js' }]
    if (name === '.code-editor-body .monaco-editor[role=code]' || name === '.code-editor-body .monaco-editor') return [editor]
    if (name === '.wos-editor-debug-stop') return stopped ? [] : [stop]
    if (name === '.wos-editor-debug-start') return stopped ? [start] : []
    if (name === '.debug-continue-run') return stopped && !continuesAfterStop ? [] : [stop]
    if (name === '.el-collapse-item__header') return [stackHeader, variableHeader]
    if (name === '.breakpoint-item-line') return registered ? [registration] : []
    if (name === '.model-function-list-item-text' || name === '.model-function-list-item:is(.active,.is-active) .model-function-list-item-text') {
      return [method, hidden].filter(Boolean)
    }
    return [] // R11：方法列表被调试面板替换。
  }, elementFromPoint: () => stopped ? start : stop }
  const model = { id: 'fixture', uri: 'inmemory://fixtures/onCreate', getVersionId: () => changedRevision ? 13 : 12,
    getLineContent: number => number === line && !sourceMismatch ? marker : 'other assignment' }
  const nativeEditor = { getDomNode: () => editor, getModel: () => model }
  const loadFixtureAsset = async url => {
    assert.equal(url, origin + '/worker-space/CodeEditor-fixture.js')
    return { e: { editorMap: new Map([[nativeEditor, true]]) } }
  }
  const window = { document }; window.top = window; window.parent = window
  const location = new URL(origin + '/worker-space/index.html?guid=' + guid + '&version=' + (wrongDocument ? 1 : 0))
  const expression = nativeDebugProbe(origin, candidateAuthority, 'fixture', true, undefined, false, prior)
  // 保留唯一同源 CodeEditor 的查找与真实 Probe，只在测试内替换资产加载。
  const observed = await new Function('window', 'document', 'location', 'performance', 'loadFixtureAsset',
    'return ' + expression.replace('await import(assets[0])', 'await loadFixtureAsset(assets[0])'))(
    window, document, location, { timeOrigin: 1 }, loadFixtureAsset)
  return { observed, valuesRead }
}

test('R11 暂停拓扑能找到同模型上的停止动作，堆栈仍缺席且不读取 resultText', async () => {
  const { observed, valuesRead } = await probe()
  assert.equal(observed.running, true)
  assert.equal(observed.interrupted, true)
  assert.equal(observed.breakpoint, true)
  assert.equal(observed.method, 'onCreate')
  assert.equal(observed.methodFromRuntime, true)
  assert.equal(observed.paused, true)
  assert.equal(observed.stackObserved, false)
  assert.ok(observed.points.stop)
  assert.deepEqual(observed.values, {})
  assert.equal(valuesRead, 0)
})

test('必须有同调用顶帧、注册断点和唯一当前真值，才读原生结果', async () => {
  const { observed, valuesRead } = await probe({ withStack: true })
  assert.deepEqual(observed.values, { normal: value })
  assert.equal(valuesRead, 1)
  for (const change of [{ foreignTop: true }, { stackLine: line + 1 }, { hiddenDuplicate: true }, { registered: false }]) {
    const result = await probe({ withStack: true, ...change })
    assert.deepEqual(result.observed.values, {})
    assert.equal(result.valuesRead, 0)
  }
})

test('非原启动模型、变更源码、歧义标签、遮挡或异 worker 不接管该方法', async () => {
  for (const change of [{ changedRevision: true }, { sourceMismatch: true }, { twoTabs: true },
    { tabText: 'OtherMethod' }, { maskedEditor: true }]) {
    const result = await probe({ withStack: true, ...change })
    assert.equal(result.observed.method, '')
    assert.equal(result.valuesRead, 0)
  }
  assert.equal((await probe({ wrongDocument: true })).observed, null)
  const idle = await probe({ stopped: true })
  assert.equal(idle.observed.ready, true)
  assert.equal(idle.observed.paused, false)
  assert.equal(idle.observed.points.stop, undefined)
  assert.equal(idle.valuesRead, 0)
})

test('只有正式 QueryTestAlarms 的唯一 resultText 可读取大于旧上限的 20 行结果', async () => {
  const rows = Array.from({ length: 20 }, (_, index) => ({
    id: String(index + 1), specificreason: '本地等量回归'.repeat(150)
  }))
  const response = { requestid: 'privatealarm-query-default', code: 'OK', ok: true, data: { rows, total: 24 } }
  const resultText = JSON.stringify(response)
  assert.ok(resultText.length > 17_732 && resultText.length < 65_536)
  const input = { withStack: true, resultText, candidateAuthority: query }
  const current = await probe(input)
  assert.equal(current.observed.resultTextLimitExceeded, false)
  assert.deepEqual(correlateDebugValues(query, current.observed.values), { normal: response })
  const atLimit = await probe({ ...input, resultText: resultText.padEnd(65_536) })
  assert.equal(atLimit.observed.values.normal.length, 65_536)
  const exceeded = await probe({ ...input, resultText: resultText.padEnd(65_537) })
  assert.equal(exceeded.observed.resultTextLimitExceeded, true)
  assert.deepEqual(exceeded.observed.values, {})
  for (const candidateAuthority of [{ ...query, method: 'ResolveTestAlarms' }, { ...query, revision: 'plan-seed-v1' }]) {
    const previousLimit = await probe({ ...input, candidateAuthority })
    assert.deepEqual(previousLimit.observed.values, {})
    assert.equal(previousLimit.observed.resultTextLimitExceeded, false)
  }
  const otherStack = await probe({ ...input, foreignTop: true, resultText: resultText.padEnd(65_537) })
  assert.equal(otherStack.valuesRead, 0)
  assert.equal(otherStack.observed.resultTextLimitExceeded, false)
})

test('R12 编译信息与源码双 active 时只认本 Monaco 的源码角色，验证栈顶原文和断点位置', async () => {
  const inputs = { withStack: true, compileTab: true, candidateAuthority: query }
  for (const visibleMethod of [undefined, 'onCreate']) {
    const { observed } = await probe({ ...inputs, visibleMethod, hiddenMethod: 'OldMethod' })
    assert.equal(observed.methodFromRuntime, true)
    assert.equal(observed.stackObserved, true)
    assert.deepEqual(observed.values, { normal: value })
  }
  for (const change of [{ visibleMethod: 'StaleMethod' }, { twoTabs: true }, { foreignStackModel: true }, { noTitle: true }]) {
    assert.deepEqual((await probe({ ...inputs, ...change })).observed.values, {})
  }
})

test('Stop 后仅同 Monaco、唯一 onCreate 标签及无调试控件可标记目录等待', async () => {
  const fixtures = { stopped: true, candidateAuthority: query }
  const { observed } = await probe(fixtures)
  assert.equal(observed.method, '')
  assert.equal(observed.stopIdle, true)
  assert.equal(observed.stopDirectoryPending, true)
  for (const change of [{ visibleMethod: 'other' }, { twoTabs: true }, { changedRevision: true },
    { sourceMismatch: true }, { continuesAfterStop: true }, { stopped: false }]) {
    assert.equal((await probe({ ...fixtures, ...change })).observed.stopDirectoryPending, false)
  }
  const settled = (await probe({ ...fixtures, visibleMethod: 'onCreate' })).observed
  assert.equal(settled.method, 'onCreate')
  assert.equal(settled.stopIdle, true)
  assert.equal(settled.stopDirectoryPending, false)
  assert.equal(settled.stopTransitioning, false)
  const midStop = (await probe({ ...fixtures, continuesAfterStop: true })).observed
  assert.equal(midStop.stopDirectoryPending, false)
  assert.equal(midStop.stopTransitioning, true)
  for (const unsafe of [{ visibleMethod: 'other' }, { twoTabs: true }, { changedRevision: true },
    { sourceMismatch: true }, { stopped: false }]) {
    assert.equal((await probe({ ...fixtures, ...unsafe })).observed.stopTransitioning, false)
  }
})

const kv = (key, value) => ({ key, value })
const dictionary = fields => ({ keyValueList: Object.entries(fields).map(([key, item]) => kv(key, item)) })
const text = stringValue => ({ stringValue })
const integer = int32Value => ({ int32Value })
const task = 'bf000000-0000-4000-8000-000000000002'
const request = (requestID = 19, mode = 5, taskGUID = task) => ({
  header: { commandID: 516, serviceType: 21, dataType: 21010, requestID },
  data: { input: dictionary({ mode: integer(mode), taskGUID: text(taskGUID) }) }
})
const reply = (record, requestID = 19, rows = [record]) => ({
  header: { commandID: 516, serviceType: 21, packetType: 2, requestID },
  data: { output: dictionary({ ret: integer(0), errorcodes: { int32ArrayValue: { int32Array: [0] } },
    variables: { stringDictionaryArrayValue: { keyValueList: rows.map(dictionary) } } }) }
})

test('原生变量只回收同原任务请求/ACK、原模型版本与栈顶的唯一 resultText', () => {
  const variable = { variablename: text('resultText'), modelguidversion: text(guid + '_0'),
    functionname: text('onCreate'), lineno: integer(line), dtname: text('string'), value: text(value) }
  assert.deepEqual(correlateNativeAlarmVariable(request(), reply(variable, 19, [variable,
    { ...variable, variablename: text('anotherVariable'), value: text('must not escape') }]), task, query), { value })
  for (const [sent, ack] of [
    [request(19, 6), reply(variable)], [request(19, 5, guid), reply(variable)], [request(), reply(variable, 20)],
    [request(), reply(variable, 19, [variable, variable])], [request(), reply({ ...variable, value: text('x'.repeat(65_537)) })],
    [request(), reply({ ...variable, lineno: integer(line + 1) })], [request(), reply({ ...variable, modelguidversion: text(guid + '_1') })]
  ]) {
    const result = correlateNativeAlarmVariable(sent, ack, task, query)
    assert.equal(result?.value, undefined)
  }
  assert.equal(correlateNativeAlarmVariable(request(), reply({ ...variable, value: text('x'.repeat(65_537)) }),
    task, query)?.limitExceeded, true)
})

test('报警数组只解真实双键类型，详情仅解实际 nil / JSON 数组形态', () => {
  const rows = Array.from({ length: 20 }, (_, index) => ({ id: String(index + 1) }))
  const native = { requestid: 'privatealarm-query-default', ok: 1, code: 'OK',
    data: { rows: { elementType: '@stringVarMap', elements: rows }, total: 24 } }
  assert.deepEqual(correlateDebugValues(query, { normal: JSON.stringify(JSON.stringify(native)) }).normal.data.rows, rows)
  for (const modified of [{ elementType: '@string' }, { other: 1 }]) {
    const payload = { ...native, data: { ...native.data, rows: { ...native.data.rows, ...modified } } }
    assert.equal(correlateDebugValues(query, { normal: JSON.stringify(payload) }), undefined)
  }
  const detail = { case: 'query-detail', requestid: 'privatealarm-query-detail', code: 'OK', ok: true,
    total: 1, page: 1, pagesize: 20, rowIds: ['90071992547409932'],
    detail: { measurementvalue: null, operatorcode: '', exceptioncount: 1 } }
  const detailQuery = { ...query, cases: { normal: { variable: 'resultText', expected: detail } } }
  const example = { requestid: detail.requestid, ok: 1, code: 'OK', data: { total: 1, page: 1, pagesize: 20,
    rows: { elementType: '@stringVarMap', elements: [{
      id: detail.rowIds[0], measurementvalue: 'void', exceptions: '[{"value":1}]', operatorcode: ''
    }] } } }
  const parsed = correlateDebugValues(detailQuery, { normal: JSON.stringify(example) })
  assert.equal(parsed.normal.data.rows[0].measurementvalue, null)
  assert.deepEqual(parsed.normal.data.rows[0].exceptions, [{ value: 1 }])
})

test('R12 原生归档的完整 resultText 解出 20/24，并关联其原变量栈', {
  skip: !process.env.WOS_R12_NATIVE_PROOF
}, () => {
  const proof = JSON.parse(readFileSync(process.env.WOS_R12_NATIVE_PROOF, 'utf8'))
  const ack = proof.entries.variables.response
  const name = ack.nativeRecord.modelguidversion.stringValue
  const original = { ...query, calculation_guid: name.split('_')[0], worker_version: name.split('_')[1], pause_line: proof.pauseLine }
  // 请求体未归档，只对匹配器提供合成请求；结果正文和响应头保留 B 的原生投影。
  const projected = correlateNativeAlarmVariable(request(ack.header.requestID),
    reply(ack.nativeRecord, ack.header.requestID), task, original)
  assert.equal(Buffer.byteLength(projected.value), 43_540)
  const { normal: observed } = correlateDebugValues(original, { normal: projected.value })
  assert.equal(observed.data.total, 24)
  assert.equal(observed.data.rows.length, 20)
  assert.ok(observed.data.rows.every(row => typeof row.id === 'string'))
})

test('R13 page2 原件复核冻结 4/24、同一 onCreate 19 栈以及原生 Stop 返回', {
  skip: !process.env.WOS_R13_PAGE2_PROOF
}, () => {
  const proofPath = process.env.WOS_R13_PAGE2_PROOF
  const proof = JSON.parse(readFileSync(proofPath, 'utf8'))
  const originalPath = new URL('../../' + proof.original.path, pathToFileURL(proofPath))
  const { authority, result } = JSON.parse(readFileSync(originalPath, 'utf8'))
  const variable = proof.entries.variables.response
  const stack = proof.entries.callframes.response.nativeRecord
  const stop = proof.entries.stop
  assert.equal(result.paused_line, 19)
  assert.equal(result.stop_dispatched, true)
  assert.equal(result.native_stop_confirmed, false)
  assert.equal(stack.lineno.int32Value, 19)
  assert.equal(stack.index.int32Value, 0)
  assert.equal(stack.modelguidversion.stringValue, variable.nativeRecord.modelguidversion.stringValue)
  // 真实 ACK 和变量保留原样；匹配请求从原生唯一启动 task 构成测试夹具，原票没有 HTTP 请求正文。
  const originalTask = proof.nativeStart.taskGuid
  const projected = correlateNativeAlarmVariable(request(variable.header.requestID, 5, originalTask),
    reply(variable.nativeRecord, variable.header.requestID), originalTask, authority)
  assert.equal(createHash('sha256').update(projected.value).digest('hex'), proof.resultText.rawSha256)
  const observed = correlateDebugValues(authority, { normal: projected.value })
  assert.deepEqual(observed.normal, proof.resultText.normal)
  assert.equal(observed.normal.data.rows.length, 4)
  assert.equal(observed.normal.data.total, 24)
  assert.equal(stop.transport, '40446.774')
  assert.equal(stop.response.header.commandID, 514)
  assert.equal(debugDeleteAccepted({ header: stop.response.header,
    data: { output: dictionary({ ret: stop.response.ret, errorcodes: stop.response.errorcodes }) } }), true)
})
