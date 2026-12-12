import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'

const bundle = await rolldown({ input: fileURLToPath(new URL('../../src/sites/wos-calculation-submit.ts', import.meta.url)),
  platform: 'node', external: /^node:/, plugins: [{
    name: 'unit-electron-stub',
    resolveId: id => id === 'electron' ? '\0fixture-electron' : null,
    load: id => id === '\0fixture-electron'
      ? 'export class BaseWindow {}; export class View {}; export class WebContentsView {}; export const nativeImage = {};'
      : null
  }] })
const { output } = await bundle.generate({ format: 'es' })
await bundle.close()
const { dispatchCalculationSubmit, observeCalculationSubmit, projectCalculationSubmit, readCalculationSources } =
  await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'))

const sha = value => createHash('sha256').update(value).digest('hex')
const source = { onCreate: 'onCreate synthetic source', Query: 'Query synthetic source' }
const authority = { calculation: { id: '1152921504606846989', guid: 'ad000000-0000-4000-8000-000000000001' },
  sources: Object.fromEntries(Object.entries(source).map(([name, text]) => [name, sha(text)])),
  note: '测试说明', workerVersion: '0' }
const typed = (key, value) => ({ key, value })
const array = (name, values) => ({ [name + 'Value']: { [name]: values } })
const int = n => ({ int32Value: n })

function packets() {
  // 厂商归档证实本结构的业务键；标识和说明使用本地合成数据。
  return [{ header: { commandID: 513, requestID: 719 },
    data: { param: { keyValueList: [typed('type', int(1005)), typed('areaId', int(0))] },
      input: { keyValueList: [typed('ids', array('uint64Array', [authority.calculation.id])),
        typed('identifiertype', int(1)), typed('createMode', int(4)),
        typed('versionNames', array('stringArray', [authority.note]))] } } },
  { header: { commandID: 513, packetType: 2, requestID: 719 }, data: { output: { keyValueList: [
    typed('ret', int(0)), typed('errorcodes', array('int32Array', [0])), typed('versions', array('int32Array', [7]))
  ] } } }]
}

test('只投影原生 513 Create 单计算请求及同 requestID 正版本 ACK', () => {
  const [raw, result] = packets()
  const proof = projectCalculationSubmit(raw, result, authority)
  assert.deepEqual(proof, { headerRequestId: 719, version: 7, requestSha256: sha(JSON.stringify(raw)),
    responseSha256: sha(JSON.stringify(result)), noteSha256: sha(authority.note) })
  assert.ok(!JSON.stringify(proof).includes(authority.note))
  assert.ok(!JSON.stringify(proof).includes(authority.calculation.id))
})

test('拒绝错误键、长 ID 精度损失、说明漂移、非原请求 ACK 和非正版本', () => {
  for (const change of [
    (raw, _, rows) => { rows[2].value.int32Value = 3 },
    (raw, _, rows) => { rows.push(typed('IDENTIFIERTYPE', int(1))) },
    (raw, _, rows) => { rows[0].value.uint64ArrayValue.uint64Array = [Number(authority.calculation.id)] },
    (raw, _, rows) => { rows[3].value.stringArrayValue.stringArray = ['另一份说明'] },
    (_, ack) => { delete ack.header.requestID },
    raw => { raw.data.param.keyValueList[0].value.int32Value = 1004 },
    (raw, ack) => { ack.header.requestID++ },
    (raw, ack) => { ack.data.output.keyValueList[1].value.int32ArrayValue.int32Array = [8] },
    (raw, ack) => { ack.data.output.keyValueList[2].value.int32ArrayValue.int32Array = [0] }
  ]) {
    const [raw, ack] = packets()
    change(raw, ack, raw.data.input.keyValueList)
    assert.equal(projectCalculationSubmit(raw, ack, authority), undefined)
  }
})

const frame = 'worker-7', origin = 'https://fixture.invalid', url = origin + '/api/v1/Create'
const time = 1795363001350, at = '2026-11-22T18:37:00.000Z', pageId = 'fixture-page', requestId = '0:abc.74'
const ticket = { frameId: frame, document: sha(JSON.stringify([pageId, frame, time])), cursor: 14 }

function fixture({ unexpectedCreate = false, sourceDrift = false, duplicateWorker = false } = {}) {
  const [raw, ack] = packets()
  const events = [], actions = [], bodyReads = []
  let active = 'onCreate', dialog = false, docTime = time
  const add = (kind, extra) => events.push({ kind, at, frame_id: frame, url, request_id: requestId,
    seq: ticket.cursor + events.length + 1, ...extra })
  const emit = () => {
    add('request', { method: 'POST' })
    add('response', { status: 200 })
    add('finished')
  }
  const journal = {
    get cursor() { return events.at(-1)?.seq ?? ticket.cursor },
    query(cursor, limit, id, kind) {
      assert.equal(id, pageId)
      return { truncated: false, events: events.filter(row => row.seq > cursor && (!kind || row.kind === kind)).slice(0, limit) }
    }
  }
  const page = {
    id: pageId, state: () => ({}),
    frameList: async () => [frame, ...(duplicateWorker ? ['duplicate-worker'] : [])].map(id =>
      ({ id, parentId: 'root', url: origin + '/worker-space/index.html' })),
    evaluateInFrame: async (id, text) => {
      if (id === 'duplicate-worker') return true
      assert.equal(id, frame)
      if (text.includes('getValueLength')) return { text: sourceDrift ? 'changed' : source[active], revision: 9, identity: active }
      if (text.includes('const expected =')) return { time: docTime, method: active, dirty: false,
        dialog, fieldReady: dialog, confirmReady: dialog }
      return dialog
    },
    async originalRequestJson(id, requestedFrame) {
      assert.equal(id, requestId)
      assert.equal(requestedFrame, frame)
      bodyReads.push('request')
      return raw
    },
    async responseBody(id, limit) {
      assert.equal(id, requestId)
      assert.equal(limit, 16_384)
      bodyReads.push('response')
      return { status: 'available', encoding: 'utf8', truncated: false, body: JSON.stringify(ack) }
    },
    async click(target, id, before, _input, guard) {
      assert.equal(id, frame)
      before?.()
      actions.push(target.text)
      if (target.text === '提交') {
        dialog = true
        if (unexpectedCreate) emit()
      } else if (target.text === '确认') {
        assert.equal(target.within.anchor.text, '版本提交')
        assert.ok(guard.includes(String(time)))
        assert.ok(guard.includes(authority.note))
        dialog = false
        emit()
      } else {
        assert.ok(Object.hasOwn(source, target.text))
        active = target.text
      }
    }
  }
  return { actions, add, bodyReads, emit, journal, page, move: () => { docTime++ } }
}

test('整份源码先核验，打开与确认原票按顺序烧录，只原生确认一次', async () => {
  const testPage = fixture()
  const ids = []
  const result = await dispatchCalculationSubmit(testPage.page, testPage.journal, frame, origin, authority,
    async () => {}, async (stage, value) => {
      assert.equal(value.document, ticket.document)
      ids.push(value.dispatchId)
      testPage.actions.push(stage)
    })
  assert.deepEqual(testPage.actions, ['Query', 'onCreate', 'arm-open', '提交', 'claim', '确认'])
  assert.equal(ids[0], ids[1])
  assert.equal(result.status, 'original-receipt-observed')
  assert.equal(result.version, 7)
  assert.equal(result.requestId, requestId)
})

test('源码漂移拒绝任何提交动作；工具栏已产生 Create 不发第二次确认', async () => {
  const stale = fixture({ sourceDrift: true })
  await assert.rejects(dispatchCalculationSubmit(stale.page, stale.journal, frame, origin, authority,
    async () => {}, async () => { assert.fail('源码漂移后不能认领') }), { code: 'calculation_submit_source_mismatch' })
  assert.deepEqual(stale.actions, ['Query'])
  const early = fixture({ unexpectedCreate: true })
  const result = await dispatchCalculationSubmit(early.page, early.journal, frame, origin, authority,
    async () => {}, async stage => { early.actions.push(stage) })
  assert.equal(result.status, 'outcome_unknown')
  assert.deepEqual(early.actions, ['Query', 'onCreate', 'arm-open', '提交'])
})

test('同计算同版的重复 worker 在源码或按钮操作之前被拒绝', async () => {
  const duplicate = fixture({ duplicateWorker: true })
  await assert.rejects(dispatchCalculationSubmit(duplicate.page, duplicate.journal, frame, origin, authority,
    async () => {}, async () => { assert.fail('重复 worker 不能认领') }), { code: 'calculation_submit_worker_unverified' })
  assert.deepEqual(duplicate.actions, [])
})

test('被动观察仅在原帧原文档读取，重复 Create 和过期文档不读取原文', async () => {
  const testPage = fixture()
  testPage.emit()
  testPage.add('request', { frame_id: 'another-frame', method: 'POST', request_id: 'other' })
  assert.equal((await observeCalculationSubmit(testPage.page, testPage.journal, origin, authority, ticket)).status,
    'original-receipt-observed')
  assert.deepEqual(testPage.bodyReads, ['request', 'response'])
  testPage.add('request', { method: 'POST', request_id: 'second' })
  assert.equal((await observeCalculationSubmit(testPage.page, testPage.journal, origin, authority, ticket)).status,
    'outcome_unknown')
  testPage.move()
  assert.equal((await observeCalculationSubmit(testPage.page, testPage.journal, origin, authority, ticket)).status,
    'outcome_unknown')
  assert.deepEqual(testPage.bodyReads, ['request', 'response'])
  assert.deepEqual(testPage.actions, [])
})

test('实站嵌套 .code-editor-body .monaco-editor > .monaco-editor 唯一根叶通过核验，并列双编辑器仍拒绝', async () => {
  const makeNode = (children = []) => {
    const node = {
      getClientRects: () => [{ width: 100, height: 100 }],
      closest: () => null,
      checkVisibility: () => true,
      contains: target => target === node || children.some(child => child.contains(target))
    }
    return node
  }
  const runDomCheck = async ({ nested, deepBranch, split }) => {
    const inner = makeNode()
    const subWidget = makeNode()
    const mid = makeNode(deepBranch ? [inner, subWidget] : [])
    const outer = makeNode(deepBranch ? [mid] : nested ? [inner] : [])
    const second = makeNode()
    const monacoNodes = split ? [outer, second] : deepBranch ? [outer, mid, inner, subWidget] : nested ? [outer, inner] : [outer]
    const activeNode = { ...makeNode(), innerText: 'onCreate' }
    const fakeDoc = {
      querySelectorAll: selector => {
        if (selector.includes('.model-function-list-item')) return [activeNode]
        if (selector === '.code-editor-body .monaco-editor') return monacoNodes
        return []
      }
    }
    const model = {
      id: 'm1', uri: { toString: () => 'inmemory://1' },
      isDisposed: () => false, getValueLength: () => source.onCreate.length,
      getValue: () => source.onCreate, getVersionId: () => 3
    }
    const fakeEditor = { getDomNode: () => nested ? inner : outer, getModel: () => model }
    const fakeWin = { top: null, frameElement: null }
    fakeWin.top = fakeWin
    const fakeLoc = { href: `${origin}/worker-space/index.html?guid=${authority.calculation.guid}&version=0` }
    const oneMethodAuth = { ...authority, sources: { onCreate: sha(source.onCreate) } }
    const page = {
      id: pageId,
      frameList: async () => [{ id: frame, parentId: 'root', url: `${origin}/worker-space/index.html?guid=${authority.calculation.guid}&version=0` }],
      evaluateInFrame: async (_id, expr) => {
        const patched = expr.replace(/await \([\s\S]*?\)\(true\)/, '({ map: new Map([[fakeEditor, true]]) })')
        return new Function('window', 'document', 'location', 'performance', 'fakeEditor', 'return ' + patched)(
          fakeWin, fakeDoc, fakeLoc, { timeOrigin: time }, fakeEditor)
      }
    }
    return readCalculationSources(page, frame, origin, oneMethodAuth, '0', async () => {})
  }

  const nestedResult = await runDomCheck({ nested: true, deepBranch: false, split: false })
  assert.equal(nestedResult.sources.onCreate.sha256, sha(source.onCreate))
  const deepBranchResult = await runDomCheck({ nested: true, deepBranch: true, split: false })
  assert.equal(deepBranchResult.sources.onCreate.sha256, sha(source.onCreate))
  await assert.rejects(runDomCheck({ nested: false, deepBranch: false, split: true }), { code: 'calculation_submit_worker_unverified' })
})

test('实站 HTTP Create 请求头不含 requestID 时以响应头 requestID 关联；支持 GUID 标识与附加键且失配返回分项诊断', async () => {
  const [httpRaw, ack] = packets()
  delete httpRaw.header.requestID
  const httpProof = projectCalculationSubmit(httpRaw, ack, authority)
  assert.equal(httpProof?.version, 7)
  assert.equal(httpProof?.headerRequestId, 719)
  const guidRaw = {
    header: { commandID: 513, dataType: 1005 },
    data: {
      param: { keyValueList: [typed('areaId', int(0))] },
      input: {
        keyValueList: [
          typed('guids', array('stringArray', [authority.calculation.guid])),
          typed('identifierType', int(5)),
          typed('createMode', int(4)),
          typed('versionNames', array('stringArray', [authority.note])),
          typed('extraFlag', int(0))
        ]
      }
    }
  }
  const proof = projectCalculationSubmit(guidRaw, ack, authority)
  assert.equal(proof?.version, 7)
  assert.equal(proof?.headerRequestId, 719)
  const testPage = fixture()
  testPage.emit()
  const failed = await observeCalculationSubmit(testPage.page, testPage.journal, origin, { ...authority, note: '另一份说明' }, ticket)
  assert.equal(failed.status, 'outcome_unknown')
  assert.equal(failed.reason, 'request_proof_mismatch')
  assert.ok(Array.isArray(failed.inputKeys) && failed.inputKeys.includes('versionnames'))
  assert.equal(failed.checks.noteExactMatch, false)
  assert.equal(failed.checks.idExactMatch, true)
})
