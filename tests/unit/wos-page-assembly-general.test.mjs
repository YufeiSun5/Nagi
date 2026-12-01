import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, server: { middlewareMode: true, watch: null, ws: false } })
after(() => vite.close())
const { assemblyAssets, assemblyAuthority, extraWidgetProperties, persistedWidgetProjection } = await vite.ssrLoadModule('/src/sites/wos-page-assembly-assets.ts')
const sha = data => createHash('sha256').update(data).digest('hex')
const guid = n => 'k' + n.toString(16).padStart(31, '0')

test('页面字符串修订支持结构化配置并按 UTF-8 字节限制', () => {
  const uuid = suffix => `10000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`
  const draft = value => ({page_name:'设备配置',parent_guid:uuid(1),page_model_id:'21',page_model_guid:uuid(2),
    platform_id:'22',page_guid:uuid(3),variable_revision:{before_sha256:'a'.repeat(64),
      patch:{name:'runtimeConfig',guid:guid(200),type:2,before:'',after:value}}})
  assert.equal(assemblyAuthority.safeParse(draft(JSON.stringify({zones:Array(60).fill('数据区')}))).success,true)
  assert.equal(assemblyAuthority.safeParse(draft('区'.repeat(1400))).success,false)
})
test('冷开的下拉占位翻译键可省略，默认值、选项和两侧文案仍逐项核对', () => {
  const native = { prototypeName: 'ElementSelect', objectType: 2, elementuiType: 'ElementSelect',
    placeholder: '请选择', selectValue: '', selectData: [{ label: '一班', value: '一班' }] }
  const expected = { ...native, langKeys: ['请选择'] }
  const { registered, stored } = persistedWidgetProjection(native, native, expected)
  assert.deepEqual({ registered, stored }, { registered: [], stored: [] })
  assert.deepEqual(persistedWidgetProjection(native, { ...native, selectData: [] }, expected).stored, ['selectData'])
  assert.deepEqual(persistedWidgetProjection({ ...native, selectValue: '一班' }, native, expected).registered, ['selectValue'])
  assert.deepEqual(persistedWidgetProjection({ ...native, placeholder: '已变更' }, native, expected).registered,
    ['langKeys', 'placeholder'])
  assert.deepEqual(persistedWidgetProjection(native, { ...native, langKeys: ['不一致'] }, expected).stored, ['langKeys'])
  assert.deepEqual(persistedWidgetProjection(native, native, { ...expected, langKeys: ['自定义文案'] }).stored, ['langKeys'])
})
const node = (prototypeName, UIName, n, parent) =>
  ({ prototypeName, UIName, KSCGUID: guid(n), ...(parent && { parentGUID: guid(parent) }) })

function materials(name, groups, renders, tools = {}) {
  const component = (type, name, extra = {}) => ({ type, name, extra })
  const controls = []
  const rows = groups.map((group, i) => {
    const rowId = 80 + i
    return { ...node('RRow', 'row' + i, rowId, 2), colsManager: group.map((item, j) => {
      const colId = 120 + i * 10 + j, spec = component(item.type, item.name, item.extra)
      const native = { ...node(spec.type, spec.name, controls.length + 10, colId), ...spec.extra }
      controls.push(native)
      return { ...node('RCol', 'col' + colId, colId, rowId), object: [native] }
    }) }
  })
  const content = { currentLayer: guid(1), pageProperty: { name, pageSize: { width: 1920, height: 1080 } }, dataLink: [],
    objects: [{ ...node('layer', '图层', 1), object: { ...node('RContainer', 'Root', 2, 1), isRoot: true, rowsManager: rows } }] }
  const layout = structuredClone(content)
  for(const row of layout.objects[0].object.rowsManager)for(const col of row.colsManager)col.object=[]
  const src = '// Frozen fixture output'
  const event = { file:'Capture',component:null,event:'result',source:src,sourceSha256:sha(src) }
  const config = 'this.table({"columns":[{"label":"单号","prop":"id"}]});'
  const componentConfigs = Object.fromEntries(controls.filter(item=>item.prototypeName==='ElementTable').map(item=>
    [item.UIName,{file:'TableConfig',source:config,sourceSha256:sha(config)}]))
  return {
    layout,static:content,variables:{variables:[{name:'result',guid:guid(200),type:1,default:null}],
      native:[{KSCGUID:guid(200),varName:'result',varType:1,varDefaultValue:null}]},
    behavior:{events:[event],componentConfigs},
    bindings:{connections:[{file:event.file,component:event.component,event:event.event,sourceSha256:event.sourceSha256}],
      nativeInputOutput:{},toolkits:tools,render:renders.map(([component,method])=>({component,method,input:'result',adapter:'Capture'}))}
  }
}

async function load(data) {
  const folder=await mkdtemp(join(tmpdir(),'nagi-assembly-general-'))
  try {
    const task='wos4-artifacts/tasks/fixture', directory='assets/materials'
    const assets={directory}
    await mkdir(join(folder,task,directory),{recursive:true})
    await Promise.all(Object.entries(data).map(async ([kind,material])=>{
      const text=JSON.stringify(material)
      assets[kind+'_sha256']=sha(text)
      await writeFile(join(folder,task,directory,kind+'.json'),text)
    }))
    return await assemblyAssets(folder,task,{assets,page_name:data.layout.pageProperty.name})
  } finally {
    await rm(folder,{recursive:true,force:true})
  }
}

const chart = { detailConfig:'option={"series":[{"type":"bar","data":[3,5]}]}' }
const mixed = () => materials('WorkOrderDispatch', [[{type:'ElementTable',name:'Orders'}],
  [{type:'ElementChart',name:'Status',extra:chart},{type:'ElementChart',name:'Time',extra:chart}]],
  [['Orders','SetData'],['Status','SetOption'],['Time','SetOption']])
const transfer = () => materials('DeviceTransfer', [[{type:'ElementTree',name:'Sites',extra:{
  showSearch:true,props:{label:'label'},data:[{id:'area',label:'区域'}] }},
  {type:'ElementInput',name:'Search',extra:{value:'',type:'text',placeholder:'关键字'}},
  {type:'ElementSelect',name:'Category',extra:{selectValue:'pending',selectData:[{label:'待处理',value:'pending'}]}}]],
  [],{Sites:'tree',Search:'input',Category:'select'})

test('mixed table and two charts plus a structurally different native tree form share the five-file contract', async ()=>{
  const orders=await load(mixed())
  assert.deepEqual(orders.controls.map(item=>item.prototypeName),['ElementTable','ElementChart','ElementChart'])
  assert.equal(orders.configurations.length,1)
  const form=await load(transfer())
  assert.deepEqual(form.catalog,[{id:'tree',type:'ElementTree'},{id:'input',type:'ElementInput'},{id:'select',type:'ElementSelect'}])
  assert.deepEqual(extraWidgetProperties(form.controls[0]),{data:[{id:'area',label:'区域'}],props:{label:'label'},showSearch:true})
  assert.equal(form.configurations.length,0)
})

test('the generalized registry rejects missing renders, incorrect adapter identity, unsafe extra properties and native bindings', async ()=>{
  for(const change of [
    data=>data.bindings.render.pop(),
    data=>{data.bindings.render[0].method='SetOption'},
    data=>{data.bindings.render[0].adapter='Unknown'},
    data=>{data.bindings.nativeInputOutput={active:[1]}}
  ]){
    const data=mixed();change(data)
    await assert.rejects(load(data),{code:'page_assembly_assets_invalid'})
  }
  const data=transfer()
  data.static.objects[0].object.rowsManager[0].colsManager[0].object[0].data[0].script='unused'
  await assert.rejects(load(data),{code:'page_assembly_layout_invalid'})
  const wrong=transfer()
  wrong.bindings.toolkits.Sites='button'
  await assert.rejects(load(wrong),{code:'page_assembly_layout_invalid'})
})

test('invalid native IDs identify all affected files and controls in one material check', async () => {
  const data = mixed()
  for (const page of [data.layout, data.static]) {
    page.objects[0].object.rowsManager[0].KSCGUID = 'k' + 'a'.repeat(30)
  }
  const chart = data.static.objects[0].object.rowsManager.flatMap(row =>
    row.colsManager.flatMap(col => col.object)).find(control => control.prototypeName === 'ElementChart')
  chart.KSCGUID = 'draft-chart'
  await assert.rejects(load(data), error => {
    assert.equal(error.code, 'page_assembly_layout_invalid')
    assert.equal(error.details.total, 3)
    assert.deepEqual(error.details.invalid.map(issue => issue.file), ['layout.json', 'static.json', 'static.json'])
    assert.equal(error.details.invalid.at(-1).component, chart.UIName)
    assert.equal(error.details.field, 'KSCGUID')
    return true
  })
})

test('a native control without an ID cannot silently drop out of the material inventory', async () => {
  const data = mixed()
  const column = data.static.objects[0].object.rowsManager[0].colsManager[0]
  column.object.push({ prototypeName: 'ElementButton', UIName: 'Dispatch', parentGUID: column.KSCGUID })
  await assert.rejects(load(data), error => {
    assert.equal(error.code, 'page_assembly_layout_invalid')
    assert.equal(error.details.invalid[0].component, 'Dispatch')
    return true
  })
})
