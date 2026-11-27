import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import vm from 'node:vm'
import { createServer } from 'vite'
import { operationHandler, operationTools } from '../../scripts/workflow-plugins/wos_frontend_editor.mjs'

const vite = await createServer({ configFile: false, server: { middlewareMode: true, watch: null, ws: false } })
after(() => vite.close())
const { frontendEditorQuery, inspectFrontendEditor, assertFrontendEditorExpected, assertFrontendEditorChange, frontendSaveVersion, confirmedFrontendSaveVersion, frontendSaveFileWitness } =
  await vite.ssrLoadModule('/src/sites/wos-frontend-editor.ts')
const { assertFrontendEditorSaved, previousAssemblyClosed } = await vite.ssrLoadModule('/src/sites/wos-page-assembly.ts')
const guid = digit => digit.repeat(8) + '-' + digit.repeat(4) + '-4' + digit.repeat(3) + '-8' + digit.repeat(3) + '-' + digit.repeat(12)
const nativeGuid = digit => 'k' + digit.repeat(31)
const origin = 'https://fixture.test'
const authority = {
  page_name: '画面甲', page_guid: guid('a'), page_model_guid: guid('b'), parent_guid: guid('c'),
  platform_id: '1740', page_model_id: '301'
}
const eventGuid = nativeGuid('1')
const buttonGuid = nativeGuid('2')
const chartGuid = nativeGuid('3')

function fixture(permitted = authority, frameId = 'editor-frame') {
  const event = { KSCGUID: eventGuid, linkName: 'OnClick', enable: true, script: 'let key = "fixture-private-value"' }
  const button = { prototypeName: 'ElementButton', UIName: 'btn', KSCGUID: buttonGuid, text: '确定',
    linkList: [event], uiInputLinkList: [{ key: 'title', link: 'sample' }], uiOutputLinkList: [] }
  const chart = { prototypeName: 'ElementChart', UIName: 'chart', KSCGUID: chartGuid, detailConfig: 'option={"series":[{}]}' }
  const chartInstance = { propData: chart }
  const buttonInstance = { propData: structuredClone(button) }
  const panel = { linkMng: { objectToJson: () => ({ linkList: [] }) }, variableMng: { objectToJson: () => [] } }
  const state = {
    obj: { achievements: { type: 1005, FUType: '21', runModelName: permitted.page_name,
      guidVersion: { id: permitted.platform_id, guid: permitted.page_guid, version: 0 },
      modeldbrepository: { id: permitted.page_model_id, guid: permitted.page_model_guid } } },
    view: { pageData: { objects: [button, chart], dataLink: [], currentLayer: nativeGuid('9'),
      pageProperty: { name: permitted.page_name, pageSize: { width: 1920, height: 1080 } } } }
  }
  const map = new Map([['btn', buttonInstance], ['chart', chartInstance], ['currentSelectItem', buttonInstance]])
  const children = { PageView: panel, currentSelectItem: buttonInstance }
  const editor = { _uid: 1, $store: { state }, storeName: { dataStore: 'obj', viewStore: 'view' },
    comMap: { compMap: map, $Children: children } }
  const element = options => ({
    isConnected: true, getClientRects: () => [1], checkVisibility: () => true, matches: () => false,
    contains: node => node === hitTarget, getBoundingClientRect: () => ({ x: 0, y: 0, width: 200, height: 100 }), ...options
  })
  const root = element({ __vue__: editor })
  const save = element({ innerText: '保存' })
  const preview = element({ innerText: '预览' })
  const palette = ['Text', 'Button', 'Table', 'Chart'].map(kind =>
    element({ id: kind.toLowerCase(), __vue__: { $props: { toolkit: { prototypeName: 'Element' + kind, UIName: kind } } } }))
  // Shared toolkits appear in multiple native groups, including collapsed groups.
  palette.push({ ...palette[0], getClientRects: () => [] })
  let hitTarget = root
  let covered = false
  const modal = element({ closest: () => true, querySelector: () => true })
  const data = new Map([
    ['#page_edit_view_area', [root]], ['button:has(i.custom-icon-save)', [save]], ['button', [save, preview]],
    ['.toolkit_group_item', palette]
  ])
  const document = { querySelectorAll: selector => data.get(selector) ?? [], elementFromPoint: () => hitTarget }
  const stamp = { navigation: 1, privacy: 0, url: origin, ready: true }
  let visits = 0
  const page = {
    id: 'page', dialog: () => null, state: () => ({}), observationStamp: () => ({ ...stamp }),
    frameList: async () => [{ id: 'root', url: origin }, { id: frameId, url: origin + '/editor', parentId: 'root' }],
    frameOwnerHit: async () => covered ? { code: 'editor_frame_obscured' } : {},
    sanitizeStateText: text => text.replaceAll('fixture-private-value', '[已隐藏]'),
    evaluateInFrame: async (frame, source) => {
      visits++
      return vm.runInNewContext(source, {
        document: frame === frameId ? document : { querySelectorAll: () => [] }, location: { origin },
        performance: { timeOrigin: 42 }
      })
    }
  }
  return { page, visits: () => visits, button: buttonInstance.propData, editor, switchTo: item => {
    const instance = item === 'chart' ? chartInstance : panel
    children.currentSelectItem = instance
    map.set('currentSelectItem', instance)
  }, duplicate: () => buttonInstance.propData.linkList.push({ ...event }), obscure: () => { covered = true },
  openEditor: () => { data.set('.el-dialog', [modal]); hitTarget = modal },
  conflictToolkit: () => palette.push(element({ id: 'text', __vue__: { $props: {
    toolkit: { prototypeName: 'OtherText', UIName: 'Other' }
  } } })),
  collapseToolkit: () => palette.forEach(node => { node.getClientRects = () => [] }) }
}
const inspect = (page, query, permit = authority, recheck = async () => {}) => inspectFrontendEditor(page, origin, permit, query, recheck)
const expected = result => ({ page_guid: result.object.page_guid, document: result.document, version: result.version })

test('native save may update the derived render count while preserving the complete document and live controls', async () => {
  const f = fixture()
  const state = f.editor.$store.state.view.pageData
  const panel = f.editor.comMap.$Children.PageView
  const read = () => frontendSaveVersion(f.page, origin, authority)
  const before = await read()
  panel.renderComs = ['KSCGUID', 'UIName', 'KSCGUID']
  state.renderComponents = 2
  const saved = await read()
  assert.notEqual(saved.expected.version, before.expected.version)
  assert.deepEqual(confirmedFrontendSaveVersion(before, saved), saved.expected)
  state.renderComponents = 3
  assert.equal(confirmedFrontendSaveVersion(before, await read()), undefined)
  state.renderComponents = 2
  state.pageProperty.note = 'concurrent edit during save'
  assert.equal(confirmedFrontendSaveVersion(before, await read()), undefined)
  delete state.pageProperty.note
  f.button.text = 'independent live edit'
  assert.equal(confirmedFrontendSaveVersion(before, await read()), undefined)
  assert.equal(confirmedFrontendSaveVersion(before, {...saved, expected:{...saved.expected,document:'f'.repeat(64)}}), undefined)
})

test('exact confirmed file bytes allow native reserialization without admitting a second editor change', async () => {
  const f = fixture()
  const data = f.editor.$store.state.view.pageData
  const read = () => frontendSaveVersion(f.page, origin, authority)
  const before = await read()

  data.renderComponents = 7
  data.nativeSerializationMarker = { saved: true }
  const file = JSON.stringify(data)
  const witness = frontendSaveFileWitness(file, authority.page_name)
  const saved = await read()

  assert.equal(confirmedFrontendSaveVersion(before, saved), undefined)
  assert.equal(confirmedFrontendSaveVersion(before, saved, { ...witness, exact: 'a'.repeat(64), without_render_count: 'b'.repeat(64) }), undefined)
  assert.deepEqual(confirmedFrontendSaveVersion(before, saved, witness), saved.expected)
  assert.equal(frontendSaveFileWitness(file, '其他画面'), undefined)
  assert.equal(frontendSaveFileWitness('{"data":"unrelated"}', authority.page_name), undefined)

  data.pageProperty.note = 'unsaved serialized change'
  assert.equal(confirmedFrontendSaveVersion(before, await read(), witness), undefined)
  delete data.pageProperty.note
  f.button.text = 'unsaved live change'
  assert.equal(confirmedFrontendSaveVersion(before, await read(), witness), undefined)
  assert.equal(confirmedFrontendSaveVersion(before, {...saved, expected: {...saved.expected, document: 'c'.repeat(64)}}, witness), undefined)
})

test('save-normalized mounted properties are accepted only when every changed control matches its saved file object', async () => {
  const f = fixture()
  const data = f.editor.$store.state.view.pageData
  const read = () => frontendSaveVersion(f.page, origin, authority)
  const before = await read()
  f.editor.comMap.$Children.PageView.renderComs = ['KSCGUID']
  data.renderComponents = 1
  const target = data.objects.find(node => node.KSCGUID === f.button.KSCGUID)
  assert.ok(target)
  target.text = f.button.text = '保存后的值'
  const witness = frontendSaveFileWitness(JSON.stringify(data), authority.page_name)
  const after = await read()
  assert.equal(after.native_count_matches, true)
  assert.deepEqual(confirmedFrontendSaveVersion(before, after, witness), after.expected)
  assert.equal(confirmedFrontendSaveVersion(before, after), undefined)
  f.button.text = '未写入文件的值'
  assert.equal(confirmedFrontendSaveVersion(before, await read(), witness), undefined)
})

test('渲染计数单独漂移时允许精确见证重开，其余字段漂移仍被拒绝', async () => {
  const f = fixture()
  const data = f.editor.$store.state.view.pageData
  const button = data.objects[0]
  const read = () => frontendSaveVersion(f.page, origin, authority)
  const before = await read()
  button.text = f.button.text = '保存后文案'
  const witness = frontendSaveFileWitness(JSON.stringify({ ...data, renderComponents: 0 }), authority.page_name)
  f.editor.comMap.$Children.PageView.renderComs = ['KSCGUID']
  data.renderComponents = 1
  const after = await read()
  assert.notEqual(after.saved_projection.exact, witness.exact)
  assert.deepEqual(Object.keys(witness.sections).filter(key => after.saved_projection.sections[key] !== witness.sections[key]),
    ['renderComponents'])
  assert.deepEqual(confirmedFrontendSaveVersion(before, after, witness), after.expected)

  data.renderComponents = 2
  assert.equal(confirmedFrontendSaveVersion(before, await read(), witness), undefined)
  data.renderComponents = 1
  data.pageProperty.note = '存后编辑'
  assert.equal(confirmedFrontendSaveVersion(before, await read(), witness), undefined)
  delete data.pageProperty.note
  f.button.text = '存后修改了控件'
  assert.equal(confirmedFrontendSaveVersion(before, await read(), witness), undefined)
})

test('the native save witness keeps unmounted layout slots without disregarding live or file changes', async () => {
  const f = fixture()
  const data = f.editor.$store.state.view.pageData
  const [button, chart] = data.objects
  const column = { prototypeName: 'RCol', UIName: 'layout-column', KSCGUID: nativeGuid('6'), parentGUID: nativeGuid('5'),
    object: [button, chart] }
  const row = { prototypeName: 'RRow', UIName: 'layout-row', KSCGUID: nativeGuid('5'), parentGUID: nativeGuid('4'),
    colsManager: [column] }
  const layout = { prototypeName: 'RContainer', UIName: 'layout-root', KSCGUID: nativeGuid('4'), parentGUID: data.currentLayer,
    rowsManager: [row] }
  data.objects = [{ prototypeName: 'layer', UIName: 'mainLayer', KSCGUID: data.currentLayer, object: layout }]
  f.button.parentGUID = button.parentGUID = chart.parentGUID = column.KSCGUID
  data.variable = [{ varName: 'maintenanceRequest', varType: 2, varDefaultValue: '{"page":1,"pagesize":20}' }]
  const read = () => frontendSaveVersion(f.page, origin, authority)
  const before = await read()
  assert.deepEqual(before.controls.map(control => control.mounted === null), [true, true, true, false, false])

  const panel = f.editor.comMap.$Children.PageView
  panel.renderComs = Array(6).fill('KSCGUID')
  data.renderComponents = 6
  button.text = f.button.text = '保存时原生同步的值'
  const witness = frontendSaveFileWitness(JSON.stringify(data), authority.page_name)
  const saved = await read()
  assert.notEqual(saved.sections.live, before.sections.live)
  assert.notEqual(saved.sections.serialized, before.sections.serialized)
  assert.deepEqual(confirmedFrontendSaveVersion(before, saved, witness), saved.expected)

  f.button.text = '存后独立修改'
  const liveChanged = await read()
  assert.equal(liveChanged.saved_projection.exact, witness.exact)
  assert.equal(liveChanged.native_count_matches, true)
  assert.equal(confirmedFrontendSaveVersion(before, liveChanged, witness), undefined)
  f.button.text = button.text

  column.width = 240
  const fileChanged = await read()
  assert.equal(fileChanged.native_count_matches, true)
  assert.equal(fileChanged.sections.live, saved.sections.live)
  assert.equal(confirmedFrontendSaveVersion(before, fileChanged, witness), undefined)
  delete column.width

  f.editor.comMap.compMap.set(column.UIName, { propData: structuredClone(column) })
  assert.equal(confirmedFrontendSaveVersion(before, await read(), witness), undefined)
  f.editor.comMap.compMap.delete(column.UIName)
  f.editor.comMap.compMap.delete(chart.UIName)
  const missingBusinessControl = await read()
  assert.equal(missingBusinessControl.controls, undefined)
  assert.equal(confirmedFrontendSaveVersion(before, missingBusinessControl, witness), undefined)
})

test('the Update witness decodes one native binary page cell and rejects ambiguous payloads', async () => {
  const { nativeUpdateFileContent } = await vite.ssrLoadModule('/src/sites/wos-layout.ts')
  const source = JSON.stringify({ objectType: 1005, pageProperty: { name: '备件调拨' } })
  const binary = Buffer.from(source).toString('base64')
  const make = () => ({ data: { input: { keyValueList: [
    { key: 'fileids', value: { uint64ArrayValue: { uint64Array: ['1059'] } } },
    { key: 'datafields', value: { stringArrayValue: { stringArray: ['$data'] } } },
    { key: 'datavalues', value: { valueArray2DValue: { arrays: [{ values: [{ binaryValue: binary }] }] } } }
  ] } } })
  assert.equal(nativeUpdateFileContent(make()), source)
  for (const change of [
    fields => fields.push(fields[1]),
    fields => fields[0].value.uint64ArrayValue.uint64Array.push('1060'),
    fields => { fields[1].value.stringArrayValue.stringArray[0] = '$description' },
    fields => fields[2].value.valueArray2DValue.arrays.push({ values: [] }),
    fields => { fields[2].value.valueArray2DValue.arrays[0].values[0].binaryValue += '?' },
    fields => { fields[2].value.valueArray2DValue.arrays[0].values[0].binaryValue = '/w==' }
  ]) {
    const request = make()
    change(request.data.input.keyValueList)
    assert.equal(nativeUpdateFileContent(request), undefined)
  }
})

test('canvas overview recognizes registered WOS controls outside the Element family', async () => {
  const f = fixture()
  const custom = { KSCGUID: nativeGuid('7'), UIName: 'history_table', prototypeName: 'HistoryTable' }
  f.editor.$store.state.view.pageData.objects.push(custom, { ...custom, KSCGUID: nativeGuid('8'), UIName: 'unrelated_record' })
  f.editor.comMap.compMap.set(custom.UIName, { propData: structuredClone(custom) })
  const state = await inspect(f.page)
  assert.ok(state.components.some(item => item.type === 'HistoryTable' && item.guid === custom.KSCGUID && item.registered))
  assert.ok(!state.components.some(item => item.name === 'unrelated_record'))
})

test('grouped native read returns live selection, scoped links and short evidence from one editor evaluation', async () => {
  const f = fixture()
  let checks = 0
  const read = await inspect(f.page, { limit: 1, event: { link_guid: eventGuid, component_guid: buttonGuid } },
    authority, async () => { checks++ })
  assert.equal(checks, 2)
  assert.equal(f.visits(), 2) // One root candidate and one scoped child.
  assert.equal(read.object.page_guid, authority.page_guid)
  assert.equal(read.component.properties.text, '确定')
  assert.equal(read.component.bindings.input.items[0].linked, true)
  assert.equal(read.selection.component.guid, buttonGuid)
  assert.equal(read.event.state, 'verified')
  assert.equal(read.event.source_bytes > 0, true)
  assert.equal(Object.hasOwn(read.event, 'source'), false)
  assert.equal(read.components_truncated, true)
  assert.equal(read.available_types.truncated, true)
  assert.equal(read.canvas.page_size.width, 1920)

  f.switchTo('chart')
  const changed = await inspect(f.page, { event: { link_guid: eventGuid, component_guid: buttonGuid, include_source: true } })
  assert.equal(changed.selection.component.guid, chartGuid)
  assert.equal(changed.component.detail_config.chart_series, 1)
  assert.equal(changed.event.source_status, 'redacted')
  assert.equal(changed.event.source, null)
  assert.equal(changed.version, read.version)
  assert.equal(changed.document, read.document)
  assert.equal(changed.available_types.items.filter(item => item.id === 'text').length, 1)
  assert.equal(changed.available_types.items.find(item => item.id === 'text').available, true)
  f.collapseToolkit()
  const collapsed = await inspect(f.page)
  assert.equal(collapsed.available_types.state, 'mounted')
  assert.deepEqual([...collapsed.available_types.types], ['ElementText', 'ElementButton', 'ElementTable', 'ElementChart'])
  assert.equal(collapsed.available_types.items.every(item => !item.available && !item.visible), true)
  assert.equal(collapsed.available_types.items.find(item => item.id === 'text').name, 'Text')
  assert.equal(collapsed.version, changed.version)
  f.duplicate()
  assert.deepEqual((await inspect(f.page, { event: { link_guid: eventGuid, component_guid: buttonGuid } })).event, { state: 'unknown' })
})

test('同页只读检查按 GUID 返回未挂载布局的序列化几何', async () => {
  const f=fixture()
  const state=f.editor.$store.state.view.pageData
  const row={prototypeName:'RRow',UIName:'measureRow',KSCGUID:nativeGuid('5'),heightStrategy:'fixedsize',height:88}
  const slot={prototypeName:'RCol',UIName:'measureSlot',KSCGUID:nativeGuid('6'),
    widthStrategy:'fixedsize',xlWidth:'354',offset:16,object:[{prototypeName:'ElementTable',UIName:'notLayout',KSCGUID:nativeGuid('7')}]}
  row.colsManager=[slot]
  const root={prototypeName:'RContainer',UIName:'measureRoot',KSCGUID:nativeGuid('4'),isRoot:true,rowsManager:[row]}
  const layer={prototypeName:'layer',KSCGUID:nativeGuid('9'),object:root}
  state.objects=[layer]
  const baseline=await inspect(f.page,{component_guid:slot.KSCGUID})
  const query=frontendEditorQuery.parse({layout_geometry:true,component_guid:slot.KSCGUID,limit:1})
  assert.equal(frontendEditorQuery.safeParse({layout_geometry:'true'}).success,false)
  const targeted=await inspect(f.page,query)
  assert.equal(Object.hasOwn(baseline,'layout_geometry'),false)
  assert.equal(targeted.component_state,'unknown')
  assert.equal(targeted.component,null)
  assert.equal(targeted.components[0].registered,false)
  assert.equal(targeted.version,baseline.version)
  assert.equal(targeted.document,baseline.document)
  assert.deepEqual(targeted.layout_geometry,{state:'verified',total:1,truncated:false,items:[{
    index:3,guid:slot.KSCGUID,component:'measureSlot',
    fields:{prototypeName:'RCol',isRoot:null,widthStrategy:'fixedsize',heightStrategy:null,offset:16,height:null,
      xsWidth:null,smWidth:null,mdWidth:null,lgWidth:null,xlWidth:354}
  }]})

  const overview=(await inspect(f.page,{layout_geometry:true,limit:2})).layout_geometry
  assert.equal(overview.total,4)
  assert.equal(overview.items.length,2)
  assert.equal(overview.truncated,true)
  assert.equal((await inspect(f.page,{layout_geometry:true,component_guid:nativeGuid('7')})).layout_geometry.state,'unknown')
  root.rowsManager.push({...row,UIName:'duplicateRow',colsManager:[]})
  assert.equal((await inspect(f.page,{layout_geometry:true,component_guid:row.KSCGUID})).layout_geometry.state,'unknown')
})

test('序列化几何列表限制数量，只返回原生结构边和脱敏后的固定字段', async () => {
  const f=fixture()
  const state=f.editor.$store.state.view.pageData
  const rows=Array.from({length:70},(_,index)=>({prototypeName:'RRow',
    UIName:'row'+index,KSCGUID:'k'+index.toString(16).padStart(31,'0'),heightStrategy:'fixedsize',height:36}))
  rows[0].UIName='privateName'
  rows[0].offset='fixture-private-value'
  rows[0].height=9988
  rows[0].note={prototypeName:'RRow',UIName:'unrelatedNestedProperty',KSCGUID:nativeGuid('7'),height:99}
  f.page.sanitizeStateText=text=>text.replaceAll('privateName','[已隐藏]').replaceAll('9988','[已隐藏]')
  state.objects=[{prototypeName:'RContainer',UIName:'nativeRoot',KSCGUID:nativeGuid('4'),rowsManager:rows}]
  const view=(await inspect(f.page,{layout_geometry:true,limit:120})).layout_geometry
  assert.equal(view.total,71)
  assert.equal(view.items.length,64)
  assert.equal(view.truncated,true)
  assert.equal(view.items[1].component,null)
  assert.equal(view.items[1].fields.height,'redacted')
  assert.equal(view.items[1].fields.offset,'unsupported')
  assert.doesNotMatch(JSON.stringify(view),/privateName|9988|fixture-private-value|unrelatedNestedProperty/)
})

test('a targeted toolkit read describes mounted native fields and rejects conflicting IDs', async () => {
  const f = fixture()
  f.collapseToolkit()
  assert.equal((await inspect(f.page)).toolkit, undefined)
  const found = (await inspect(f.page, { toolkit_id: 'text' })).toolkit
  assert.equal(found.state, 'verified')
  assert.equal(found.type, 'ElementText')
  assert.deepEqual([...found.fields], ['UIName', 'prototypeName'])
  assert.equal((await inspect(f.page, { toolkit_id: 'absent' })).toolkit.state, 'unavailable')
  f.conflictToolkit()
  assert.equal((await inspect(f.page, { toolkit_id: 'text' })).toolkit.state, 'ambiguous')
})

test('version distinguishes live drafts and mounted documents, and wrong or covered objects fail closed', async () => {
  const f = fixture()
  const read = await inspect(f.page)
  await assertFrontendEditorExpected(f.page, origin, authority, expected(read))
  await assert.rejects(assertFrontendEditorSaved(f.page, origin, authority, expected(read)),
    { code: 'page_assembly_saved_editor_unverified' })
  f.button.text = '改动'
  await assert.rejects(assertFrontendEditorExpected(f.page, origin, authority, expected(read)), { code: 'wos_frontend_editor_version_changed' })
  const changed = await inspect(f.page)
  f.editor._uid++
  await assert.rejects(assertFrontendEditorExpected(f.page, origin, authority, expected(changed)), { code: 'wos_frontend_editor_document_changed' })
  const wrong = { ...authority, page_guid: guid('d') }
  await assert.rejects(assertFrontendEditorExpected(f.page, origin, wrong, expected(changed)), { code: 'wos_frontend_editor_target_mismatch' })
  await assert.rejects(inspect(f.page, undefined, wrong), { code: 'page_assembly_editor_unverified' })
  assert.equal((await inspect(fixture(wrong).page, undefined, wrong)).object.page_guid, wrong.page_guid)
  const editing = fixture()
  const beforeModal = await inspect(editing.page)
  editing.openEditor()
  assert.equal((await inspect(editing.page)).status, 'ready')
  await assert.rejects(assertFrontendEditorExpected(editing.page, origin, authority, expected(beforeModal)),
    { code: 'page_assembly_editor_unverified' })
  f.obscure()
  await assert.rejects(inspect(f.page), { code: 'page_assembly_editor_unverified' })
})

test('write parameters must match the host’s frozen materials or precise approved button patch', () => {
  const a = 'a'.repeat(64)
  const assets = { layout_sha256: a, static_sha256: a, variables_sha256: a, behavior_sha256: a, bindings_sha256: a, directory: 'assets' }
  assert.doesNotThrow(() => assertFrontendEditorChange({ ...authority, assets }, 'apply', { ...assets, kind: 'assembly' }))
  assert.throws(() => assertFrontendEditorChange({ ...authority, assets }, 'apply',
    { ...assets, kind: 'assembly', behavior_sha256: 'b'.repeat(64) }), { code: 'wos_frontend_editor_change_unverified' })
  const text_revision = { patch: { component: { guid: buttonGuid }, before: { text: '原文' }, after: { text: '变更' } } }
  const change = { kind: 'button-text', component_guid: buttonGuid, before: '原文', after: '变更' }
  assert.doesNotThrow(() => assertFrontendEditorChange({ ...authority, text_revision }, 'revise-text', change))
  assert.throws(() => assertFrontendEditorChange({ ...authority, text_revision }, 'revise-text',
    { ...change, component_guid: chartGuid }), { code: 'wos_frontend_editor_change_unverified' })
})

test('an existing-page revision binds each requested file and requires matching cold evidence', async () => {
  const old = '1'.repeat(64), next = '2'.repeat(64), invariant = '3'.repeat(64)
  const file = { file: 'queryButton', before_sha256: old, source_sha256: next }
  const change = { kind: 'behavior', files: [file] }
  const committed = { ...authority, behavior_revision: { changes: [file] } }
  assert.doesNotThrow(() => assertFrontendEditorChange(committed, 'revise-behavior', change))
  for (const altered of [{ ...file, source_sha256: old }, { ...file, file: 'wrongButton' }]) {
    assert.throws(() => assertFrontendEditorChange(committed, 'revise-behavior', { ...change, files: [altered] }),
      { code: 'wos_frontend_editor_change_unverified' })
  }
  const target = 'page-sprite:group/project/page'
  const expected = { page_guid: authority.page_guid, document: 'a'.repeat(64), version: old }
  for (const stale of [false, true]) {
    const invoked = []
    const handler = operationHandler('', async ({ arguments: params }) => {
      const mode = params.mode ?? 'inspect'
      invoked.push(mode)
      if (mode === 'revise-behavior') assert.deepEqual(params.change, change)
      const details = {
        'revision-baseline': { phase: 'revision-baseline', before_sha256: old, invariant_sha256: invariant },
        'revise-behavior': { phase: 'applied', content_sha256: next },
        inspect: { status: 'ready', document: expected.document, version: next, object: { page_guid: authority.page_guid } },
        save: { phase: 'saved', native_receipt: { correlated: true, model_id: authority.platform_id, ret: 0, http_status: 200 } },
        reopen: { phase: 'reopened', frame_id: 'new-document' },
        'cold-read': { phase: 'cold', native_cold: { components: [] }, revision_verified: {
          changes: [file], before_sha256: old, after_sha256: next, invariant_sha256: invariant,
          frame_id: stale ? 'old-document' : 'new-document'
        } }
      }[mode]
      const reply = { status: 'passed', resource: target, page_guid: authority.page_guid, platform_id: authority.platform_id, ...details }
      return { content: [{ type: 'text', text: JSON.stringify(reply) }] }
    })
    const result = await handler({ name: operationTools[0].name,
      arguments: { action: 'revise-and-save', expected, change, assembly_target: target } })
    assert.equal(Boolean(result.isError), stale)
    assert.deepEqual(invoked, ['revision-baseline', 'revise-behavior', 'inspect', 'save', 'reopen', 'cold-read'])
    if (stale) assert.equal(JSON.parse(result.content[0].text).stopped_at, 'cold-read')
  }
})

test('workflow stops after an unconfirmed save and only previews the verified cold editor', async () => {
  const args = { action: 'persist', page_id: guid('f'), preview: true, assembly_target: 'page-sprite:group/project/page', expected: {
    page_guid: authority.page_guid, document: 'a'.repeat(64), version: '1'.repeat(64)
  } }
  const receipts = []
  let blocked = true
  let changeAfterSave = false
  const respond = (data, isError) => ({ isError, content: [{ type: 'text', text: JSON.stringify(data) }] })
  const handler = operationHandler('', async request => {
    const { mode, expected } = request.arguments
    receipts.push(mode ?? 'inspect')
    if (!mode) {
      return respond({ status: 'ready', frame_id: 'cold-frame', object: { page_guid: authority.page_guid },
        document: 'b'.repeat(64), version: '2'.repeat(64) })
    }
    if (mode === 'save' && blocked) return respond({ code: 'page_assembly_save_outcome_unknown' }, true)
    if (mode === 'reopen' && changeAfterSave) return respond({ code: 'wos_frontend_editor_version_changed' }, true)
    if (mode === 'save' || mode === 'reopen') assert.deepEqual(expected, args.expected)
    if (mode === 'preview') assert.equal(expected.document, 'b'.repeat(64))
    return respond({ status: 'passed', resource: args.assembly_target, page_guid: authority.page_guid, frame_id: 'cold-frame',
      platform_id: authority.platform_id, native_receipt: { model_id: authority.platform_id, correlated: true, ret: 0, http_status: 200 },
      preview_page_id: guid('e'), opener_page_id: args.page_id, native_cold: { components: [] },
      phase: { save: 'saved', reopen: 'reopened', 'cold-read': 'cold', preview: 'previewed' }[mode] })
  })
  const run = async () => JSON.parse((await handler({ name: operationTools[0].name, arguments: args })).content[0].text)
  const held = await run()
  assert.deepEqual(receipts, ['save'])
  assert.equal(held.status, 'unconfirmed')
  assert.equal(held.next, 'observe-save')
  blocked = false
  receipts.length = 0
  assert.equal((await run()).status, 'verified')
  assert.deepEqual(receipts, ['save', 'reopen', 'cold-read', 'inspect', 'preview'])
  receipts.length = 0
  changeAfterSave = true
  const changed = await run()
  assert.equal(changed.stopped_at, 'reopen')
  assert.equal(changed.receipts[0].phase, 'saved')
  assert.deepEqual(receipts, ['save', 'reopen'])
})

test('核验摘要保留文档与指定回执，默认读取仍返回完整概览', async () => {
  const source = {
    status: 'ready', frame_id: 'editor-frame', object: { page_guid: authority.page_guid },
    document: 'a'.repeat(64), version: 'b'.repeat(64),
    component_count: 3, components: [{ guid: buttonGuid }],
    available_types: { items: [{ id: 'button' }] },
    component: { guid: buttonGuid, properties: { text: '确定' }, events: [{ link_guid: eventGuid }],
      property_keys: ['text'] }, component_state: 'verified',
    event: { state: 'verified', link_guid: eventGuid }
  }
  const calls = []
  const handler = operationHandler('/unused', async ({ arguments: args }) => {
    calls.push(args.query)
    return { content: [{ type: 'text', text: JSON.stringify(source) }] }
  })
  const run = async args => {
    const result = await handler({ name: operationTools[0].name, arguments: args })
    return JSON.parse(result.content[0].text)
  }
  const query = { component_guid: buttonGuid, event: { link_guid: eventGuid } }
  const full = await run({ action: 'inspect', query })
  const compact = await run({ action: 'inspect', query, output: 'verification' })
  assert.deepEqual(calls, [query, { ...query, limit: 1 }])
  for (const key of ['object', 'document', 'version', 'component_count', 'event']) {
    assert.deepEqual(compact[key], full[key])
  }
  assert.deepEqual(compact.component, { guid: buttonGuid, properties: { text: '确定' } })
  assert.equal(full.component.events.length, 1)
  assert.equal(compact.nagi_requests, 1)
  assert.equal('components' in compact, false)
  assert.equal('available_types' in compact, false)
  assert.equal((await run({ action: 'snapshot-blank', output: 'verification' })).status, 'rejected')
  assert.equal(calls.length, 2)
})

test('几何核验摘要保留调用方的读取上限和当前画面证据', async () => {
  const inputSchema=operationTools[0].inputSchema.properties.query.properties
  assert.deepEqual(inputSchema.layout_geometry,{type:'boolean'})
  const verified={state:'verified',total:62,items:[{component:'rowOne'}],truncated:false}
  const handler=operationHandler('/unused',async ({arguments:args})=>{
    assert.deepEqual(args.query,{layout_geometry:true,limit:64})
    return {content:[{type:'text',text:JSON.stringify({status:'ready',object:{page_guid:authority.page_guid},
      document:'a'.repeat(64),version:'b'.repeat(64),layout_geometry:verified,components:[{guid:buttonGuid}]})}]}
  })
  const result=await handler({name:operationTools[0].name,arguments:{
    action:'inspect',output:'verification',query:{layout_geometry:true,limit:64}
  }})
  const read=JSON.parse(result.content[0].text)
  assert.equal(read.object.page_guid,authority.page_guid)
  assert.deepEqual(read.layout_geometry,verified)
  assert.equal('components' in read,false)
})

test('combined assembly requires the same changed document and retains the original save guard on timeout', async () => {
  const expected = { page_guid: authority.page_guid, document: 'a'.repeat(64), version: '1'.repeat(64) }
  const target = 'page-sprite:group/project/page'
  const args = { action: 'assemble-and-save', expected, assembly_target: target, change: { kind: 'assembly' } }
  for (const [document, version, stop] of [
    ['b'.repeat(64), '2'.repeat(64), 'inspect'], [expected.document, expected.version, 'inspect'],
    [expected.document, '2'.repeat(64), 'save']
  ]) {
    const modes = []
    const handler = operationHandler('', async ({ arguments: params }) => {
      const mode = params.mode ?? 'inspect'
      modes.push(mode)
      let value
      if (mode === 'apply') value = { status: 'passed', phase: 'applied', resource: target,
        page_guid: expected.page_guid, content_sha256: 'c'.repeat(64) }
      if (mode === 'inspect') value = { status: 'ready', object: { page_guid: expected.page_guid }, document, version }
      if (mode === 'save') {
        assert.deepEqual(params.expected, { ...expected, version })
        value = { code: 'page_assembly_save_outcome_unknown' }
      }
      return { isError: mode === 'save', content: [{ type: 'text', text: JSON.stringify(value) }] }
    })
    const reply = await handler({ name: operationTools[0].name, arguments: args })
    assert.equal(reply.isError, true)
    const result = JSON.parse(reply.content[0].text)
    assert.equal(result.stopped_at, stop)
    assert.deepEqual(modes, stop === 'save' ? ['apply', 'inspect', 'save'] : ['apply', 'inspect'])
    if (stop === 'save') {
      assert.equal(result.next, 'observe-save')
      assert.deepEqual(result.save_expected, { ...expected, version })
    }
  }
})

test('assembly continues from a registered native prefix at most once, never repeating apply', async () => {
  const target = 'page-sprite:group/project/page'
  const expected = { page_guid: authority.page_guid, document: 'a'.repeat(64), version: '1'.repeat(64) }
  for (const resumable of [true, false]) {
    const modes = []
    const handler = operationHandler('', async ({ arguments: params }) => {
      const mode = params.mode ?? 'inspect'
      modes.push(mode)
      let error, value = { status: 'passed', resource: target, page_guid: expected.page_guid }
      if (mode === 'apply') error = 'page_assembly_components_registration_pending'
      if (mode === 'observe-apply') Object.assign(value, { phase: 'apply-progress', resumable, prefix_sha256: 'f'.repeat(64) })
      if (mode === 'inspect') value = { status: 'ready', document: expected.document, version: '2'.repeat(64),
        object: { page_guid: expected.page_guid } }
      if (mode === 'resume-apply') {
        assert.deepEqual(params.expected, { ...expected, version: '2'.repeat(64) })
        Object.assign(value, { phase: 'applied', content_sha256: 'e'.repeat(64) })
      }
      if (mode === 'save') error = 'page_assembly_save_outcome_unknown'
      return { isError: Boolean(error), content: [{ type: 'text', text: JSON.stringify(error ? { code: error } : value) }] }
    })
    const args = { action: 'assemble-and-save', assembly_target: target, expected, change: { kind: 'assembly' } }
    const response = await handler({ name: operationTools[0].name, arguments: args })
    assert.equal(response.isError, true)
    assert.deepEqual(modes, resumable ? ['apply', 'observe-apply', 'inspect', 'resume-apply', 'inspect', 'save'] :
      ['apply', 'observe-apply'])
  }
})

test('a shared root tab can assemble the next file only after the verified previous editors are gone', async () => {
  const completed = { identity: 'A', stage: 'saved', coldVerified: true,
    original: { frame: 'first-editor' }, latest: { frame: 'independent-cold-editor' } }
  const frames = ['root', 'new-blank-editor']
  const page = { frameList: async () => frames.map(id => ({ id })) }
  assert.equal(await previousAssemblyClosed(page, completed, 'B'), true)
  assert.equal(await previousAssemblyClosed(page, completed, 'A'), false)
  assert.equal(await previousAssemblyClosed(page, { ...completed, coldVerified: false }, 'B'), false)
  assert.equal(await previousAssemblyClosed(page, { ...completed, stage: 'saving' }, 'B'), false)
  for (const frame of [completed.original.frame, completed.latest.frame]) {
    frames.push(frame)
    assert.equal(await previousAssemblyClosed(page, completed, 'B'), false)
    frames.pop()
  }
  frames.length = 0
  assert.equal(await previousAssemblyClosed(page, completed, 'B'), false)
})

test('分段装配在工作流中保留原票，进度回执不会触发保存', async () => {
  const expected = { page_guid: authority.page_guid, document: 'a'.repeat(64), version: '1'.repeat(64) }
  const assembly_target = 'page-sprite:group/project/page'
  const modes = []
  const handler = operationHandler('', async ({ arguments: params }) => {
    modes.push(params.mode)
    return { content: [{ type: 'text', text: JSON.stringify({
      status: 'passed', phase: 'apply-progress', resource: assembly_target,
      page_guid: expected.page_guid, prefix_sha256: '0'.repeat(64), resumable: true, resume_from: 'configuration'
    }) }] }
  })
  for (const action of ['assemble-and-save', 'resume-apply']) {
    const args = { action, expected, assembly_target,
      ...(action === 'assemble-and-save' ? { change: { kind: 'assembly', bound_static_sha256: '9'.repeat(64) } } : {}) }
    const reply = await handler({ name: operationTools[0].name, arguments: args })
    const result = JSON.parse(reply.content[0].text)
    assert.equal(result.status, 'apply-progress')
    assert.equal(result.next, 'observe-apply')
    assert.equal(result.receipts[0].resume_from, 'configuration')
  }
  assert.deepEqual(modes, ['apply','resume-apply'])
})


test('合并装配只续办已核实且继续前进的原票', async () => {
  const assembly_target = 'page-sprite:group/project/page'
  const expected = { page_guid: authority.page_guid, document: 'a'.repeat(64), version: '1'.repeat(64) }
  for (const scenario of ['complete', 'unchanged', 'different-document', 'not-resumable', 'limit']) {
    const modes = []
    let resumes = 0
    const handler = operationHandler('', async ({ arguments: params }) => {
      const mode = params.mode ?? 'inspect'
      modes.push(mode)
      const observedPrefix = scenario === 'limit' ? String(resumes).repeat(64) : 'c'.repeat(64)
      const progress = { phase: 'apply-progress', resumable: scenario !== 'not-resumable', prefix_sha256: observedPrefix }
      let result = { status: 'passed', resource: assembly_target, page_guid: expected.page_guid, platform_id: '1740' }
      if (mode === 'apply') Object.assign(result, progress, { resumable: true })
      if (mode === 'observe-apply') Object.assign(result, progress)
      if (mode === 'inspect') result = { status: 'ready', object: { page_guid: expected.page_guid },
        document: scenario === 'different-document' ? 'b'.repeat(64) : expected.document, version: '2'.repeat(64) }
      if (mode === 'resume-apply') {
        assert.deepEqual(params.expected, { ...expected, version: '2'.repeat(64) })
        resumes++
        Object.assign(result, scenario === 'complete' ? { phase: 'applied', content_sha256: 'd'.repeat(64) } : progress)
      }
      if (mode === 'save') result = { code: 'page_assembly_save_outcome_unknown' }
      return { isError: mode === 'save', content: [{ type: 'text', text: JSON.stringify(result) }] }
    })
    const reply = await handler({ name: operationTools[0].name, arguments: { action: 'assemble-and-save', expected,
      assembly_target, change: { kind: 'assembly' }, continue_batches: true } })
    const result = JSON.parse(reply.content[0].text)
    assert.equal(modes.filter(mode => mode === 'apply').length, 1, scenario)
    assert.equal(modes.filter(mode => mode === 'save').length, scenario === 'complete' ? 1 : 0, scenario)
    assert.equal(resumes, { complete: 1, unchanged: 1, 'different-document': 0, 'not-resumable': 0, limit: 4 }[scenario])
    if (scenario === 'complete') assert.equal(result.next, 'observe-save')
    else if (scenario === 'different-document') assert.equal(result.stopped_at, 'inspect')
    else assert.equal(result.status, 'apply-progress')
  }
})

test('静态冷读门禁通过后才用新编辑器版本装配事件，最后只预览最终冷帧', async () => {
  const assembly_target = 'page-sprite:group/project/page'
  const initial = { page_guid: authority.page_guid, document: 'a'.repeat(64), version: '1'.repeat(64) }
  for (const scenario of ['complete', 'static-drift', 'static-attached-event']) {
    const modes = []
    let part = 0
    let open = 0
    const handler = operationHandler('', async ({ arguments: args }) => {
      const mode = args.mode ?? 'inspect'
      modes.push(mode)
      const frames = ['initial-frame', 'static-frame', 'event-frame']
      const documents = [initial.document, 'b'.repeat(64), 'c'.repeat(64)]
      const frame_id = frames[open]
      let result = { status: 'passed', resource: assembly_target, frame_id, page_guid: initial.page_guid, platform_id: '55' }
      if (mode === 'apply') {
        assert.equal(args.static_first, true)
        assert.equal(args.expected.document, documents[open])
        part++
        Object.assign(result, { phase: 'applied', content_sha256: 'd'.repeat(64), assembly_part: part === 1 ? 'static' : 'events' })
      }
      if (mode === 'inspect') result = { status: 'ready', object: { page_guid: initial.page_guid }, frame_id,
        document: scenario === 'static-drift' && open === 1 ? initial.document : documents[open],
        version: String(1+part+open).repeat(64) }
      if (mode === 'save') Object.assign(result, { phase: 'saved',
        native_receipt: { correlated: true, model_id: '55', ret: 0, http_status: 200 } })
      if (mode === 'reopen') Object.assign(result, { phase: 'reopened', frame_id: frames[++open] })
      if (mode === 'cold-read') Object.assign(result, { phase: open === 1 ? 'static-cold' : 'cold',
        assembly_part: open === 1 ? 'static' : 'events',
        native_cold: { connections: open === 1 && scenario !== 'static-attached-event' ? 0 : 3 } })
      if (mode === 'preview') {
        assert.equal(args.expected.document, documents[2])
        Object.assign(result, { phase: 'previewed', preview_page_id: authority.page_guid, opener_page_id: 'root' })
      }
      return { content: [{ type: 'text', text: JSON.stringify(result) }] }
    })
    const reply = await handler({ name: operationTools[0].name, arguments: { action: 'assemble-and-save',
      expected: initial, assembly_target, page_id: 'root', change: { kind: 'assembly' }, preview: true } })
    const result = JSON.parse(reply.content[0].text)
    if (scenario === 'complete') {
      assert.equal(result.status, 'verified')
      assert.deepEqual(result.receipts.map(item => item.phase),
        ['applied','saved','reopened','static-cold','applied','saved','reopened','cold','previewed'])
    } else {
      assert.equal(result.status, 'unconfirmed')
      assert.equal(result.stopped_at, scenario === 'static-drift' ? 'inspect' : 'cold-read')
      assert.equal(modes.filter(mode => mode === 'save').length, 1)
      assert.equal(part, 1)
    }
  }
})
