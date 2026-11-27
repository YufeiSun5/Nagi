import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdir, readFile, unlink, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {runInNewContext} from 'node:vm'
import {fileURLToPath} from 'node:url'

const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const kinds = ['layout','static','variables','bindings','behavior']
const repo = fileURLToPath(new URL('../../../../WOS4.5VSY/', import.meta.url))
const directory = 'wos4-artifacts/tasks/S01孙宇飞-20261127-冷站交接双路线实站/assets/cold-b-assembly'
const gridName = 'cold_filters_grid'
const inputName = 'cold_filters_keyword'
const columnId = 'k' + 'f'.repeat(29) + '11'
const inputId = 'k' + 'f'.repeat(29) + '12'

export async function coldStationMaterials() {
  const dir = join(process.env.WOS4_TEST_REPO || repo, directory)
  const plan = JSON.parse(await readFile(join(dir,'assembly-plan.json'),'utf8'))
  const materials = {}
  for (const kind of kinds) {
    const file = kind + '.json', bytes = await readFile(join(dir,file))
    assert.equal(digest(bytes),plan.files[file])
    materials[kind] = JSON.parse(bytes)
  }
  return materials
}

function findNode(node, name) {
  if (node.UIName === name) return node
  const children = node.rowsManager ?? node.colsManager ?? node.object ?? []
  if (!Array.isArray(children)) return findNode(children, name)
  for (const child of children) {
    const found = findNode(child, name)
    if (found) return found
  }
}

export async function exerciseColdStructure({materials, manifest, root, task, page, call, invoke, saves,
                                            readPersisted, wait, checks}) {
  // [伪代码-1] 在回环编辑器装入并保存原冷站页面，冷开后固定未改区域。
  const initial = await invoke('snapshot-blank')
  manifest.baseline_sha256 = initial.baseline_sha256
  await writeFile(join(root,'assets.json'),JSON.stringify(manifest))
  let applied = await invoke('apply')
  const prefixes=new Set()
  while(applied.status==='apply-progress' && applied.resumable){
    assert.ok(!prefixes.has(applied.prefix_sha256),'原票续装必须推进事件前缀')
    prefixes.add(applied.prefix_sha256)
    await writeFile(join(root,'resume-apply.json'),JSON.stringify({frame_id:applied.frame_id,prefix_sha256:applied.prefix_sha256}))
    applied=await invoke('resume-apply')
  }
  assert.equal(applied.status,'applied')
  assert.equal((await invoke('save')).receipt_confirmed,true)
  const reopen = async () => {
    const frame = (await call('list_frames',page)).result.frames.find(f=>f.url.endsWith('/editor'))
    await call('click',{...page,frame_id:frame.id,selector:'#reload'})
    return wait(()=>invoke('cold-read').catch(()=>null),x=>x?.editor_new===true)
  }
  const cold = await reopen()
  assert.equal(saves(),1)
  const original = structuredClone(readPersisted())
  const next = structuredClone(materials)
  const control = structuredClone(findNode(next.static.objects[0],'cold_filters_zone'))
  Object.assign(control,{UIName:inputName,KSCGUID:inputId,parentGUID:columnId,placeholder:'请输入交接单编号',value:''})
  for (const [kind, doc] of [['layout',next.layout],['static',next.static]]) {
    const row = findNode(doc.objects[0],gridName)
    const col = structuredClone(row.colsManager.at(-1))
    Object.assign(col,{UIName:'cold_keyword_slot',KSCGUID:columnId,parentGUID:row.KSCGUID,index:row.colsManager.length,
      object:kind==='static'?[control]:[]})
    row.colsManager.push(col)
    if ('colsNumber' in row) row.colsNumber = row.colsManager.length
  }
  next.bindings.toolkits[inputName] = 'input'
  const nextDir = 'assets/structure-next', folder=join(root,task,nextDir), nextAssets = {directory:nextDir}
  await mkdir(folder,{recursive:true})
  for (const kind of kinds) {
    const bytes=JSON.stringify(next[kind])
    nextAssets[kind+'_sha256']=digest(bytes)
    await writeFile(join(folder,kind+'.json'),bytes)
  }
  const request=join(root,'structure-revision.json')
  const base={next_assets:nextAssets,before_sha256:cold.content_sha256,target_guid:columnId}
  await writeFile(request,JSON.stringify(base))
  const baseline=await invoke('structure-baseline')
  await writeFile(request,JSON.stringify({...base,frame_id:baseline.frame_id,invariant_sha256:baseline.invariant_sha256}))
  const revised=await invoke('revise-structure')
  assert.equal(revised.change_kind,'insert')
  assert.equal(revised.target_guid,columnId)
  assert.equal(revised.invariant_sha256,baseline.invariant_sha256)
  assert.equal(saves(),1)
  assert.equal((await invoke('save','5'.repeat(32))).receipt_confirmed,true)
  const final=await reopen()
  assert.equal(final.content_sha256,revised.content_sha256)
  assert.equal(final.target_sha256,revised.target_sha256)
  assert.equal(final.invariant_sha256,baseline.invariant_sha256)
  assert.equal(saves(),2)
  const actual=structuredClone(readPersisted()), grid=findNode(actual.objects[0],gridName)
  const col=grid.colsManager.pop(), [input]=col.object
  assert.equal(col.KSCGUID,columnId)
  assert.equal(input.KSCGUID,inputId)
  assert.equal(input.parentGUID,columnId)
  assert.equal(input.placeholder,control.placeholder)
  assert.equal(input.prototypeName,'ElementInput')
  assert.equal(input.elementuiType,'ElementInput')
  if ('colsNumber' in grid) grid.colsNumber=grid.colsManager.length
  assert.deepEqual(actual,original)
  checks.push('冷站B五件材料逐一核对冻结哈希，原生装配保存与重开',
              '原筛选网格新增一个RCol和一个工具箱ElementInput，保持原页身份',
              '修改只保存一次；冷开控件进注册表、目标指纹匹配；移除新增列后旧变量、连接、脚本与材料逐字段一致')

  // [伪代码-2] 将已冷验的新增控件纳入查询与重置，再用持久化脚本核对筛选结果。
  // 原理：结构票与事件票独立，先封存新结构，再通过原有变量事件修改筛选条件。
  await writeFile(join(root,'assets.json'),JSON.stringify({...nextAssets,baseline_sha256:manifest.baseline_sha256}))
  await unlink(request)
  const breaks=['xs','sm','md','lg','xl']
  const lastVisibility='cold_filters_unit7_slot.setResponseShow("xl", expanded);'
  const replacements={
    HandoffExpansion:[lastVisibility,[lastVisibility,...breaks.map(bp=>'cold_keyword_slot.setResponseShow("'+bp+'", expanded);')].join('\n')],
    HandoffRender:['const filters = {','const filters = {\n  id: String(cold_filters_keyword.getProperty("value") || "").trim().toLowerCase(),'],
    HandoffReset:['$Variable.cold_queryTick++;','cold_filters_keyword.setProperty("value", "");\n$Variable.cold_queryTick++;']
  }
  const changes=Object.entries(replacements).map(([file,[pattern,replacement]])=>{
    const old=next.behavior.events.find(event=>event.file===file)
    assert.equal(old.source.split(pattern).length,2)
    const source=old.source.replace(pattern,replacement)
    return {file,before_sha256:old.sourceSha256,source_sha256:digest(source),source}
  })
  const revision={before_sha256:final.content_sha256,changes}
  const behaviorFile=join(root,'behavior-revision.json')
  await writeFile(behaviorFile,JSON.stringify(revision))
  const proof=await invoke('revision-baseline')
  await writeFile(behaviorFile,JSON.stringify({...revision,frame_id:proof.frame_id,invariant_sha256:proof.invariant_sha256}))
  const result=await invoke('revise-behavior')
  assert.equal(saves(),2)
  assert.ok((await invoke('save','9'.repeat(32))).receipt_confirmed)
  assert.equal((await reopen()).content_sha256,result.content_sha256)
  assert.equal(saves(),3)
  const stored=readPersisted()
  const sourceOf=(file)=>{
    const event=materials.behavior.events.find(e=>e.file===file)
    const expected=changes.find(e=>e.file===file)?.source??event.source
    const owner=event.component?findNode(stored.objects[0],event.component).linkList:stored.linkMng.linkList
    const link=owner.find(item=>(item.name??item.linkName)===event.event&&item.script===expected)
    assert.ok(link?.enable,file)
    return link.script
  }
  const rows=[{id:'CS-017',zone:'西区'},{id:'CS-021',zone:'西区'},{id:'CS-018',zone:'东区'}]
  const state={$Variable:{cold_items:JSON.stringify(rows),cold_queryTick:0}}
  const values=new Map()
  for(const name of Object.keys(next.bindings.toolkits)){
    const node=findNode(stored.objects[0],name)
    if(['ElementInput','ElementSelect'].includes(node?.prototypeName))state[name]={
      getProperty(key){assert.equal(key,'value');return values.get(node.UIName)??''},
      setProperty(key,value){assert.equal(key,'value');values.set(node.UIName,value)}
    }
  }
  let visible
  state.cold_table={SetData(result){visible=Array.from(result,row=>row.id)}}
  const run=file=>runInNewContext('{\n'+sourceOf(file)+'\n}',state)
  const actualGrid=findNode(stored.objects[0],gridName)
  const visibility=new Map()
  for(const node of actualGrid.colsManager){
    for(const bp of breaks)visibility.set(node.UIName+'/'+bp,node[bp+'IsShow'])
    state[node.UIName]={
      setResponseShow(bp,visible){visibility.set(node.UIName+'/'+bp,visible)},
      setResponseColWidth(bp,width){assert.equal(width,node[bp+'AutoWidth'])}
    }
  }
  let icon
  state.cold_filters_expand={setProperty(key,value){assert.equal(key,'text');icon=value}}
  for(const bp of breaks)assert.equal(visibility.get('cold_keyword_slot/'+bp),false)
  const toggle=(expected)=>{
    run('HandoffExpand')
    run('HandoffExpansion')
    for(const bp of breaks)assert.equal(visibility.get('cold_keyword_slot/'+bp),expected)
    assert.equal(icon,expected?'⌃':'⌄')
  }
  toggle(true)
  const dispatch=(button)=>{
    const tick=state.$Variable.cold_queryTick
    run(button)
    assert.equal(state.$Variable.cold_queryTick,tick+1)
    run('HandoffRender')
  }
  state.cold_filters_keyword.setProperty('value','  cs-01  ')
  state.cold_filters_zone.setProperty('value','西区')
  toggle(false)
  assert.equal(values.get(inputName),'  cs-01  ')
  dispatch('HandoffQuery')
  assert.deepEqual(visible,['CS-017'])
  state.cold_filters_keyword.setProperty('value','无匹配')
  dispatch('HandoffQuery')
  assert.deepEqual(visible,[])
  dispatch('HandoffReset')
  assert.deepEqual(visible,rows.map(item=>item.id))
  assert.equal(values.get(inputName),'')
  assert.equal(values.get('cold_filters_zone'),'')
  checks.push('下一次编辑通过原生事件修订接入高级筛选、查询和重置，单次保存、冷开后核对事件源文',
              '新增条件在五档宽度随原图标展开与折叠，保留已输入值',
              '用冷开的按钮与变量脚本在模拟控件接口执行，原工区叠加新增编号可筛出一条，无匹配返回零条，重置恢复三条')
  return {
    mode:'isolated-electron-loopback',
    material:directory,
    original:{files:kinds,content_sha256:cold.content_sha256},
    structure:{target:col.UIName,input:input.UIName,
      before_sha256:cold.content_sha256,after_sha256:final.content_sha256,
      invariant_sha256:final.invariant_sha256,target_sha256:final.target_sha256},
    behavior:{files:changes.map(({file,before_sha256,source_sha256})=>({file,before_sha256,source_sha256})),
      after_sha256:result.content_sha256,breakpoints:breaks},
    assertions:{nativeSaveReceipts:saves(),compoundMatch:1,noMatch:0,afterReset:rows.length,
      runtime:'node-vm-with-simulated-getProperty-setProperty-setResponseShow-SetData'}
  }
}
