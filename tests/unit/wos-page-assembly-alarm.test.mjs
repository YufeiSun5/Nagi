// 修改人：S01孙宇飞
// 任务包：wos4-artifacts/tasks/S01孙宇飞-20261122-异常报警私人蓝端/
// 目的：用真实冻结材料验证最小原型与拒绝边界，复用原生调用路径的模拟接口。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { createServer } from 'vite'

const task = 'wos4-artifacts/tasks/S01孙宇飞-20261122-异常报警私人蓝端'
const repo = fileURLToPath(new URL('../../../WOS4.5VSY/', import.meta.url))
const storage = 'assets/alarm-native'
const freeze = await readFile(join(repo, task, storage, 'design-freeze.json'), 'utf8').then(JSON.parse).catch(error => {
  if (error.code !== 'ENOENT') throw error
})
const skip = !freeze && '本机无相邻 WOS4.5VSY 任务冻结材料'
const sections = ['layout', 'static', 'variables', 'behavior', 'bindings', 'bound-static']
const vite = await createServer({ configFile: false, server: { middlewareMode: true, watch: null, ws: false } })
after(() => vite.close())
const { assemblyAssets, componentIndex, extraWidgetProperties, parseAssemblyDocuments, persistedExtraWidgetProperties, tableConfiguration } =
  await vite.ssrLoadModule('/src/sites/wos-page-assembly-assets.ts')
const { assemblyLayoutFacts } = await vite.ssrLoadModule('/src/sites/wos-page-assembly.ts')
const { nativePageInputIds } = await vite.ssrLoadModule('/src/sites/wos-page-assembly-native.ts')
const { installTree } = await vite.ssrLoadModule('/src/sites/wos-page-assembly-dom.ts')

const readJson = path => readFile(path, 'utf8').then(JSON.parse)
const recorded = await readJson(join(repo, task, 'snapshots/P01-saved-native-date-components-20261122.json')).catch(error => {
  if (error.code !== 'ENOENT') throw error
})

test('原始报警候选的两处冷读均须保留日期属性或严格匹配已证翻译键派生', { skip: skip || !recorded }, async () => {
  const before = await assemblyAssets(repo, task, materialIdentity('ALARM-LIST'))
  const dates = before.controls.filter(node => node.prototypeName === 'ElementDateTimePicker')
  assert.equal(recorded.complete_components.length, 2)
  assert.equal(dates.length, 2)
  for (const expected of dates) {
    const saved = recorded.complete_components.find(node => node.KSCGUID === expected.KSCGUID)
    assert.ok(saved)
    assert.notDeepEqual(saved.langKeys, expected.langKeys)
    assert.deepEqual(persistedExtraWidgetProperties(saved, saved, expected), extraWidgetProperties(expected))
    assert.deepEqual(persistedExtraWidgetProperties(saved, expected, expected), extraWidgetProperties(expected))
    assert.equal(persistedExtraWidgetProperties({ ...saved, locationX: -42 }, { ...saved, locationX: -42 }, expected), undefined)
    const wrong = { ...saved, langKeys: ['审批时间'] }
    assert.equal(persistedExtraWidgetProperties(wrong, wrong, expected), undefined)
  }
})

test('输入标识只在解码缺失且同文件原生压缩内容保留确切值时接受', { skip }, async () => {
  const a=await assemblyAssets(repo,task,materialIdentity('ALARM-LIST'))
  const inputs=a.controls.filter(node=>node.prototypeName==='ElementInput')
  assert.equal(inputs.length,7)
  const compact=inputs.map(node=>({pn:node.prototypeName,d:node.KSCGUID,b:node.UIName,m1:node.id}))
  const packet=(objects)=>({
    header:{commandID:516},data:{output:{keyValueList:[
      {key:'errorcodes',value:{int32ArrayValue:{int32Array:[0]}}},
      {key:'ret',value:{int32Value:0}},
      {key:'returndata',value:{dataSet:{fieldNames:['$fileid','$name','$data','$parentid'],fieldValues:[
        {values:[{uint64Value:'721'},{stringValue:'page_data.json'},
          {binaryValue:Buffer.from(JSON.stringify({pageProperty:{name:a.layout.pageProperty.name},objects})).toString('base64')},{uint64Value:'0'}]}
      ]}}}
    ]}}
  })
  const ids=nativePageInputIds(packet(compact),a.layout.pageProperty.name)
  assert.equal(ids.size,7)
  assert.equal(nativePageInputIds(packet([...compact,compact[0]]),a.layout.pageProperty.name),undefined)
  assert.equal(nativePageInputIds(packet(compact),'不同画面'),undefined)
  // 二次及以上保存后，WOS 解码丢弃了内存中的 id，原生 page_data.json 同时省略 m1 与 id。
  const resaved=inputs.map(node=>({pn:node.prototypeName,d:node.KSCGUID,b:node.UIName}))
  const resavedIds=nativePageInputIds(packet(resaved),a.layout.pageProperty.name)
  assert.equal(resavedIds.size,7)
  for(const expected of inputs)assert.deepEqual(resavedIds.get(expected.KSCGUID),{name:expected.UIName,id:null})
  const tamperedM1=nativePageInputIds(packet([{...resaved[0],m1:'UI_tampered'}]),a.layout.pageProperty.name)
  assert.equal(tamperedM1.get(inputs[0].KSCGUID).id,'UI_tampered')
  const tamperedId=nativePageInputIds(packet([{...resaved[0],id:'UI_tampered'}]),a.layout.pageProperty.name)
  assert.equal(tamperedId.get(inputs[0].KSCGUID).id,'UI_tampered')
  const badType=nativePageInputIds(packet([{...resaved[0],m1:123}]),a.layout.pageProperty.name)
  assert.equal(badType.get(inputs[0].KSCGUID).id,'')
  const conflicting=nativePageInputIds(packet([{...resaved[0],m1:inputs[0].id,id:'UI_conflict'}]),a.layout.pageProperty.name)
  assert.equal(conflicting.get(inputs[0].KSCGUID).id,'')
  for(const expected of inputs){
    const {id,...decoded}=expected
    assert.deepEqual(ids.get(expected.KSCGUID),{name:expected.UIName,id})
    assert.deepEqual(persistedExtraWidgetProperties(decoded,decoded,expected,true),extraWidgetProperties(expected))
    assert.equal(persistedExtraWidgetProperties(decoded,decoded,expected,false),undefined)
    assert.equal(persistedExtraWidgetProperties({...decoded,id:'UI_changed'},decoded,expected,true),undefined)
    assert.equal(persistedExtraWidgetProperties({...decoded,placeholder:'被改动'},decoded,expected,true),undefined)
  }
})

test('原始报警与独立库存材料仅允许已知工具箱类目缺省，自定义和未知非空值继续拒绝', { skip }, async () => {
  const main=await assemblyAssets(repo,task,materialIdentity('ALARM-LIST'))
  const modal=await assemblyAssets(repo,task,materialIdentity('ALARM-RESOLVE'))
  const raw=await readJson(join(repo,'wos4-artifacts/tasks/S01孙宇飞-20260923-FE-B07-库内移位明细/assets/reuse/B07-static.json'))
  const independent=[]
  const collect=node=>{
    if(!node||typeof node!=='object')return
    if(['ElementSelect','ElementInput'].includes(node.prototypeName))independent.push(node)
    for(const value of Object.values(node))collect(value)
  }
  collect(raw.objects)
  assert.ok(independent.some(node=>node.prototypeName==='ElementSelect'))
  assert.ok(independent.some(node=>node.prototypeName==='ElementInput'))
  const claims=[...main.controls,...modal.controls,...independent].filter(node=>['ElementSelect','ElementInput'].includes(node.prototypeName))
  for(const expected of claims){
    const {groupName,...decoded}=expected
    assert.equal(groupName,expected.prototypeName==='ElementSelect'?'选择':'输入')
    const blank={...decoded,groupName:''}
    const nulled={...decoded,groupName:null}
    const sameGroup={...decoded,groupName}
    assert.deepEqual(persistedExtraWidgetProperties(blank,nulled,expected),extraWidgetProperties(expected))
    assert.deepEqual(persistedExtraWidgetProperties(decoded,sameGroup,expected),extraWidgetProperties(expected))
    assert.equal(persistedExtraWidgetProperties({...decoded,groupName:'自定义组'},nulled,expected),undefined)
    assert.equal(persistedExtraWidgetProperties(blank,nulled,{...expected,groupName:'自定义组'}),undefined)
    assert.equal(persistedExtraWidgetProperties({...blank,placeholder:'已改'},nulled,expected),undefined)
    const key=expected.prototypeName==='ElementSelect'?'PAGE.TOOLKIT.GroupName.select':'PAGE.TOOLKIT.GroupName.input'
    const native={...decoded,groupName:key}
    assert.deepEqual(persistedExtraWidgetProperties(native,native,expected,false,key),extraWidgetProperties(expected))
    assert.equal(persistedExtraWidgetProperties(native,native,expected),undefined)
    assert.equal(persistedExtraWidgetProperties(native,sameGroup,expected,false,key),undefined)
    assert.equal(persistedExtraWidgetProperties(native,native,expected,false,'PAGE.TOOLKIT.GroupName.other'),undefined)
    assert.equal(persistedExtraWidgetProperties({...native,placeholder:'真实更改'},native,expected,false,key),undefined)
  }
})

test('管理计器一览表真实原材料与历史冷读验证独立的原生月份翻译键', { skip }, async (t) => {
  const folder = join(repo, 'wos4-artifacts/tasks/S01孙宇飞-20260925-FE-B20-管理计器一览表-明细')
  const evidence = await Promise.all([
    readJson(join(folder, 'assets/reuse/B20-static.json')),
    readJson(join(folder, 'tests/B20-static-cold-raw.json'))
  ]).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!evidence) return t.skip('本机缺少独立候选和原生冷读材料')
  const [expected, recorded] = evidence
  const dates = (input, items = []) => {
    if (typeof input === 'string' && (input.startsWith('{') || input.startsWith('[')) && input.includes('ElementDateTimePicker')) {
      try { return dates(JSON.parse(input), items) } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
      }
    }
    if (input && typeof input === 'object') {
      if (input.prototypeName === 'ElementDateTimePicker' && input.KSCGUID) items.push(input)
      for (const child of Object.values(input)) dates(child, items)
    }
    return items
  }
  const cold = new Map(dates(recorded).map(item => [item.KSCGUID, item]))
  const nativeMonths = dates(expected)
  assert.equal(nativeMonths.length, 4)
  for (const original of nativeMonths) {
    const saved = cold.get(original.KSCGUID)
    assert.ok(saved)
    assert.equal(original.type, 'month')
    assert.notDeepEqual(saved.langKeys, original.langKeys)
    const translated = { ...original, langKeys: saved.langKeys }
    assert.deepEqual(persistedExtraWidgetProperties(translated, translated, original), extraWidgetProperties(original))
    assert.equal(persistedExtraWidgetProperties(saved, saved, original), undefined, '历史坐标差仍应拒绝')
  }
})

function materialIdentity(code) {
  const page = freeze.pages[code]
  const directory = join(storage, code)
  return { page_name: page.name, assets: { directory, ...Object.fromEntries(sections.map(section =>
    [section.replace('-', '_') + '_sha256', page.files[section + '.json']])) } }
}

async function documents(code) {
  return Promise.all(sections.map(async section =>
    JSON.parse(await readFile(join(repo, task, storage, code, section + '.json'), 'utf8'))))
}

test('明细弹窗保留冻结画布，复用原生尺寸接口并核对重读', { skip }, async () => {
  const authority = {
    ...materialIdentity('ALARM-DETAIL'), platform_id: '101', page_guid: 'page-guid',
    page_model_id: '201', page_model_guid: 'model-guid'
  }
  const parsed = await assemblyAssets(repo, task, authority)
  const size = { width: 1120, height: 720 }
  assert.deepEqual(parsed.layout.pageProperty.pageSize, size)
  assert.equal(parsed.controls.length, 4)
  assert.equal(parsed.variables.length, 16)
  assert.equal(parsed.events.length, 4)
  assert.equal(parsed.configurations[0].configuration.columns.length, 7)
  assert.equal(parsed.events.find(event => event.file === 'ClickPopupCancel')?.nativeGuid,
    parsed.controls.find(control => control.UIName === 'alarm_popup_cancel').linkList[0].KSCGUID)

  // [伪代码-6] 用真实明细材料模拟受管画布挂载，并拒绝尺寸漂移及超限列表。
  // 原理：执行实际的原生方法调用表达式，测试只替换编辑器接口。
  const calls = []
  const origin = 'http://fixture.local'
  const state = { view: { pageData: { objects: [], pageProperty: { name: authority.page_name } } },
    model: { achievements: { type: 1005, FUType: '21', runModelName: authority.page_name,
      guidVersion: { id: authority.platform_id, guid: authority.page_guid, version: 0 },
      modeldbrepository: { id: authority.page_model_id, guid: authority.page_model_guid } } } }
  const compMap = new Map()
  const children = {}
  const panel = {
    setPageSize_width: value => calls.push(['PageView.width', value]),
    setPageSize_height: value => calls.push(['PageView.height', value]),
    updateDevRenderComs() {
      for (const node of componentIndex(state.view.pageData.objects)) {
        const component = { data: node, $el: visible,
          setWidth: value => calls.push(['root.width', value]),
          setHeight: value => calls.push(['root.height', value]) }
        compMap.set(node.UIName, component)
        children[node.UIName] = component
      }
    }
  }
  const view = {
    _uid: 7, storeName: { dataStore: 'model', viewStore: 'view' },
    $store: { state, dispatch: async (_action, value) => { state.view.pageData = value } },
    $refs: { PageView: panel }, comMap: { compMap, $Children: children }, $nextTick: async () => {}
  }
  const visible = { isConnected: true, getClientRects: () => [{}], checkVisibility: () => true }
  const editor = { frame: 'fixture-frame', state: { document: [123, 7] } }
  const browser = {
    evaluateInFrame(frame, code) {
      assert.equal(frame, editor.frame)
      return runInNewContext(code, {
        location: { origin }, performance: { timeOrigin: 123 },
        document: { querySelectorAll: selector => selector === '#page_edit_view_area'
          ? [{ ...visible, __vue__: view }] : [] },
        requestAnimationFrame: callback => callback(), setTimeout
      })
    }
  }
  const mounted = await installTree(browser, editor, authority, origin, parsed.layout, true)
  assert.equal(mounted.registry_count, 11)
  assert.deepEqual(calls, [['PageView.width', 1120], ['PageView.height', 720], ['root.width', 1120], ['root.height', 720]])
  assert.deepEqual(JSON.parse(JSON.stringify(state.view.pageData.pageProperty.pageSize)), size)
  assert.equal(assemblyLayoutFacts(state.view.pageData, parsed.layout).layout_page_size, true)
  state.view.pageData.pageProperty.pageSize = { width: 1121, height: 720 }
  assert.equal(assemblyLayoutFacts(state.view.pageData, parsed.layout).layout_page_size, false)
  const [layout, content, ...rest] = await documents('ALARM-DETAIL')
  content.pageProperty.pageSize = { width: 1121, height: 720 }
  assert.throws(() => parseAssemblyDocuments(authority.page_name, layout, content, ...rest),
    { code: 'page_assembly_layout_invalid' })
})

test('原始异常报警列表保留全量活动绑定、脚本与原生动作列', { skip }, async () => {
  const identity = materialIdentity('ALARM-LIST')
  const parsed = await assemblyAssets(repo, task, identity)
  assert.deepEqual([parsed.controls.length, parsed.variables.length, parsed.events.length,
    parsed.configurations[0].configuration.columns.length, parsed.nativeBindings.size, parsed.inputs.length],
    [47, 45, 17, 28, 17, 1])
  assert.equal(parsed.native.filter(row => row.isPublic).length, 4)
  const slots = parsed.events.filter(event => event.component)
  assert.equal(new Set(slots.map(event=>event.nativeGuid)).size,12)
  assert.equal(slots.find(event=>event.event==='SelectionChange').nativeGuid.length,32)
  assert.equal(parsed.inputs[0].configuration.changeTrigger,'enter')
  const table = parsed.configurations[0]
  assert.deepEqual(tableConfiguration(table.source.replace(/function\(/g,'function (')), table.configuration)
  assert.notDeepEqual(tableConfiguration(table.source.replace("row.status === '报警'","row.status !== '报警'")),
    table.configuration)
  const docs = await documents('ALARM-LIST')
  const bound = docs.at(-1)
  const status = componentIndex(bound.objects).find(node=>node.UIName==='alarm_status')
  status.uiOutputLinkList[0].source[0].options.paramValue='$Variable.wrong_variable'
  assert.throws(()=>parseAssemblyDocuments(identity.page_name,...docs), {code:'page_assembly_bindings_unverified'})
  await assert.rejects(assemblyAssets(repo,task,{...identity,assets:{...identity.assets,bound_static_sha256:'a'.repeat(64)}}),
    {code:'page_assembly_assets_unverified'})
})
