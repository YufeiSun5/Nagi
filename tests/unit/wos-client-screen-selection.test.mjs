import assert from 'node:assert/strict'
import { test } from 'node:test'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'

const input = fileURLToPath(new URL('../../src/sites/wos-client-screen-selection.ts', import.meta.url))
const bundle = await rolldown({ input, platform: 'node', external: /^node:/ })
const { output } = await bundle.generate({ format: 'es' })
await bundle.close()
const { clientScreenSelectionAuthority, confirmClientScreenSelection, readClientScreenSelection } =
  await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'))

const guid = value => '01aa7200-0000-4000-8000-0000000000' + value
const origin = 'https://fixture.invalid'
const authority = clientScreenSelectionAuthority.parse({
  operation_id: guid('10'), frame_id: 'native-form-frame', client_guid: guid('11'), source_group_guid: guid('12'),
  source_model_id: '1152921504606847476', source_model_guid: guid('13'), page_name: '测试画面',
  source_file_guid: guid('14'), source_file_version: 3
})

function fixture() {
  const row = { $id: authority.source_model_id, $guid: authority.source_model_guid, $name: authority.page_name, $type: 1001,
    $label1: JSON.stringify({ FUType: '21', type: 1005, appGUID: authority.source_file_guid, appVersion: 3 }) }
  const expectedSelection = { $id: row.$id, $guid: row.$guid, $name: row.$name }
  const foreign = { ...row, $id: '17', $guid: guid('15'), $name: '无关项' }
  const variables = new Map([
    ['客户端仓库GUID', authority.client_guid], ['currentGroup', JSON.stringify({ $guid: authority.source_group_guid })]
  ])
  const state = {
    rows: [foreign, row], chosen: [expectedSelection], checked: [false, true], foreignChosen: [],
    forms: 1, buttonAvailable: true, obscured: false, version: 1, hitFrame: true, block: false
  }
  const base = {
    isConnected: true, closest: () => null,
    getBoundingClientRect: () => ({ x: 5, y: 10, width: 90, height: 20 })
  }
  const managers = {
    exampleTable: { get multipleSelectionRow() { return state.foreignChosen } },
    modelTable: { get multipleSelectionRow() { return state.chosen } }
  }
  const table = {
    ...base, __vue__: { get data() { return state.rows } },
    querySelectorAll: selector => {
      assert.equal(selector, '.el-table__body-wrapper tbody > tr')
      return state.rows.map((row, index) => ({ ...base, querySelectorAll: selector => {
        if (selector === 'label.el-checkbox input[type="checkbox"]') return [{ checked: state.checked[index] }]
        if (selector === '.cell') return [{ textContent: row.$name }]
        throw new Error('unexpected row selector')
      } }))
    }
  }
  const confirm = {
    ...base, textContent: ' 确定 ', matches: () => false,
    get disabled() { return !state.buttonAvailable },
    contains: node => node === confirm
  }
  const form = {
    ...base,
    __vue__: {
      variableMng: { getAll: () => [...variables].map(([name, value]) => ({
        objectToJson: () => ({ varName: name }), getValue: () => value
      })) },
      KMComponentsMng: { get: name => managers[name] }
    },
    querySelectorAll: selector => {
      if (selector === '*') return [table, confirm]
      if (selector === '.el-table') return [table]
      if (selector === 'button') return [confirm]
      throw new Error('unexpected form selector')
    }
  }
  const runSnapshot = (script, scope = {}) => vm.runInNewContext(script, {
    document: {
      querySelectorAll: selector => {
        assert.equal(selector, '[page-name="画面_添加"]')
        return Array(state.forms).fill(form)
      },
      elementFromPoint: () => state.obscured ? null : confirm
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    location: { origin },
    performance: { timeOrigin: state.version },
    ...scope
  })
  const page = {
    id: 'selected-page',
    observationStamp: () => ({ ready: true, url: origin + '/root', navigation: state.version, privacy: 0 }),
    state: () => ({ site_notice: { blocking: state.block } }),
    frameList: async () => [{ id: authority.frame_id, url: origin + '/editor' }],
    frameOwnerHit: async (frame, expectedOrigin, point) => {
      assert.equal(frame, authority.frame_id)
      assert.equal(expectedOrigin, origin)
      assert.deepEqual(JSON.parse(JSON.stringify(point)), { x: 50, y: 20 })
      return state.hitFrame ? { point } : { code: 'editor_frame_obscured' }
    },
    evaluateInFrame: async (frame, script) => {
      assert.equal(frame, authority.frame_id)
      return runSnapshot(script)
    }
  }
  return { row, foreign, state, variables, page, confirm, runSnapshot }
}

test('同一当前画面添加窗只返回唯一勾选项、原生文件版本和确定可用状态', async () => {
  const { page } = fixture()
  assert.deepEqual(await readClientScreenSelection(page, origin, authority), {
    status: 'verified', frameId: authority.frame_id, operationId: authority.operation_id,
    clientGuid: authority.client_guid, sourceGroupGuid: authority.source_group_guid, nativeSelected: true,
    sourceRow: { id: authority.source_model_id, guid: authority.source_model_guid, name: authority.page_name, type: 1001 },
    sourceFile: { guid: authority.source_file_guid, type: 1005, version: 3 },
    versionEvidence: 'native-table-label1', confirmAvailable: true
  })
})

test('错源、双勾、缺少原生版本和被遮挡的确定均拒绝', async () => {
  for (const perturb of [
    ({ row }) => { delete row.$label1 },
    ({ row }) => { row.$label1 = row.$label1.replace('"appVersion":3', '"appVersion":5') },
    ({ state, foreign }) => { state.foreignChosen = [foreign] },
    ({ state }) => { state.checked = [true, false] },
    ({ state }) => { state.forms = 2 },
    ({ state }) => { state.buttonAvailable = false },
    ({ state }) => { state.obscured = true },
    ({ state }) => { state.hitFrame = false },
    ({ state }) => { state.block = true },
    ({ variables }) => { variables.set('currentGroup', { guid: authority.client_guid }) },
    ({ variables }) => { variables.set('客户端仓库GUID', authority.source_group_guid) }
  ]) {
    const sample = fixture()
    perturb(sample)
    await assert.rejects(readClientScreenSelection(sample.page, origin, authority),
      { code: 'wos_client_screen_selection_unverified' })
  }
})

test('父框架命中期间更换文档也拒绝本次只读证明', async () => {
  const { page, state } = fixture()
  const original = page.frameOwnerHit
  page.frameOwnerHit = async (...args) => {
    const hit = await original(...args)
    state.version += 1
    return hit
  }
  await assert.rejects(readClientScreenSelection(page, origin, authority),
    { code: 'wos_client_screen_selection_unverified' })
})

function confirmationFixture() {
  const sample = fixture()
  const { page, confirm, runSnapshot } = sample
  const parent = { location: { origin } }
  parent.top = parent
  const window = { top: parent, parent, frameElement: {
    isConnected: true, closest: () => null, checkVisibility: () => true,
    offsetWidth: 130, offsetHeight: 100, clientLeft: 0, clientTop: 0,
    getBoundingClientRect: () => ({ left: 60, top: 11, width: 130, height: 100 }),
    ownerDocument: { elementFromPoint: () => window.frameElement }
  } }
  const state = { claims: 0, clicks: 0, events: [], beforeGuard: () => {}, beforeReceipt: () => {} }
  const journal = {
    cursor: 17,
    query: (after, limit, pageId, kind) => {
      assert.deepEqual([after, limit, pageId, kind], [17, 1200, page.id, 'request'])
      return { truncated: false, events: state.events }
    }
  }
  const claim = async after => {
    if (++state.claims !== 1) return { status: 'blocked' }
    return { status: 'pass', client_screen_selection: authority,
      client_screen_confirmation: { operation_id: authority.operation_id, after } }
  }
  page.click = async (target, frameId, beforeDispatch, required, guard) => {
    assert.deepEqual(target, { selector: '[page-name="画面_添加"] button', role: 'button', text: '确定' })
    assert.equal(frameId, authority.frame_id)
    assert.equal(required, undefined)
    state.beforeGuard()
    if (!runSnapshot(guard, { element: confirm, window })) throw new Error('selection_guard_denied')
    beforeDispatch()
    state.clicks++
    state.beforeReceipt()
  }
  const run = (authorize = claim, checkIdentity = async () => {}) =>
    confirmClientScreenSelection(page, journal, origin, authority, page.observationStamp(), authorize, checkIdentity)
  return { ...sample, claim, run, window, confirmation: state }
}

test('原生确定只派发一次并返回领取时游标，重复领取无法再次点击', async () => {
  const sample = confirmationFixture()
  const outcome = { operationId: authority.operation_id, frameId: authority.frame_id, afterSeq: 17 }
  assert.deepEqual(await sample.run(), { ...outcome, status: 'dispatched', dispatched: true })
  assert.deepEqual(await sample.run(), { ...outcome, status: 'claim-unconfirmed', dispatched: null })
  assert.equal(sample.confirmation.clicks, 1)
})

test('领取回执错误、身份变化、重挂载和点击前勾选或 1005 版次变化均无法派发', async () => {
  const mismatch = confirmationFixture()
  assert.equal((await mismatch.run(async after => {
    const claim = await mismatch.claim(after)
    claim.client_screen_confirmation.after++
    return claim
  })).status, 'claim-unconfirmed')
  assert.equal(mismatch.confirmation.clicks, 0)

  const identity = confirmationFixture()
  assert.equal((await identity.run(identity.claim, async () => { throw new Error('identity_changed') })).status,
    'blocked-before-dispatch')
  assert.equal(identity.confirmation.clicks, 0)

  for (const change of [
    ({ state }) => { state.version++ },
    ({ state }) => { state.checked[1] = false },
    ({ row }) => { row.$label1 = row.$label1.replace('"appVersion":3', '"appVersion":5') },
    ({ window }) => { window.frameElement.ownerDocument.elementFromPoint = () => null },
    ({ confirmation }) => { confirmation.events.push({ frame_id: authority.frame_id, method: 'POST', url: `${origin}/api/v1/Create` }) }
  ]) {
    const sample = confirmationFixture()
    sample.confirmation.beforeGuard = () => change(sample)
    assert.equal((await sample.run()).status, 'blocked-before-dispatch')
    assert.equal(sample.confirmation.clicks, 0)
  }
})

test('派发后的错误保留游标并返回未知，无法再次点击', async () => {
  const sample = confirmationFixture()
  sample.confirmation.beforeReceipt = () => { throw new Error('dispatch_result_lost') }
  assert.deepEqual(await sample.run(), { operationId: authority.operation_id, frameId: authority.frame_id,
    afterSeq: 17, status: 'dispatch-unconfirmed', dispatched: null })
  assert.equal((await sample.run()).status, 'claim-unconfirmed')
  assert.equal(sample.confirmation.clicks, 1)
})
