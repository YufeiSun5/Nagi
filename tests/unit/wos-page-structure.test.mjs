import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createServer } from 'vite'

const vite = await createServer({configFile:false,server:{middlewareMode:true,watch:null,ws:false}})
after(() => vite.close())
const {structurePatch,protectedStructure,protectedStructureSnapshot,verifyStructureTarget} = await vite.ssrLoadModule('/src/sites/wos-page-structure.ts')
const {cacheInvariantSnapshot,explainInvariantMismatch} = await vite.ssrLoadModule('/src/sites/wos-page-assembly-assets.ts')
const ids = n => 'k' + String(n).padStart(31,'0')
const el = (type,id,parent,props = {}) => ({prototypeName:type,UIName:'n'+id,KSCGUID:ids(id),parentGUID:ids(parent),...props})
function asset() {
  const col = (id,index) => el('RCol',id,2,{index,object:[el('ElementInput',id+10,id,{styleConfig:'',value:''})]})
  const row = el('RRow',2,1,{index:0,colsNumber:2,colsManager:[col(3,0),col(4,1)]})
  const root = el('RContainer',1,0,{isRoot:true,rowsNumber:1,rowsManager:[row]})
  return {content:{objects:[el('layer',0,0,{object:root})],dataLink:[],variable:[],linkMng:{},pageProperty:{name:'原页'}},
    variables:[{name:'publicBridge'}],native:[{isPublic:true}],events:[],configurations:[],inputs:[],nativeBindings:new Map()}
}
const row = a => a.content.objects[0].object.rowsManager[0]
const add = a => {
  const r = row(a)
  r.colsManager.splice(1,0,el('RCol',5,2,{index:1,object:[el('ElementInput',15,5)]}))
  r.colsManager[2].index = 2
  r.colsNumber++
}
test('新增列及输入框、逆向移除、位置与非目标指纹', () => {
  const old = asset(), next = asset()
  add(next)
  for (const [a,b,kind] of [[old,next,'insert'],[next,old,'remove']]) {
    const patch = structurePatch(a,b)
    assert.equal(patch.kind,kind)
    assert.equal(patch.guid,ids(5))
    assert.notEqual(verifyStructureTarget(a.content,a,patch),verifyStructureTarget(b.content,b,patch))
    assert.equal(protectedStructure(a.content,patch),protectedStructure(b.content,patch))
    const manual = structuredClone(b.content)
    manual.objects[0].object.rowsManager[0].colsManager[0].object[0].styleConfig = 'color:red'
    assert.notEqual(protectedStructure(a.content,patch),protectedStructure(manual,patch))
  }
})
test('保留未修改父级的历史索引，并拒绝顺手规范化该行', () => {
  const old = asset(), next = asset()
  row(old).index = 7
  row(next).index = 7
  add(next)
  const patch = structurePatch(old, next)
  assert.equal(protectedStructure(old.content, patch), protectedStructure(next.content, patch))
  row(next).index = 0
  assert.throws(() => structurePatch(old, next))
})
test('真实位置的相邻换位需指定目标，样式只修改指定节点', () => {
  const before = asset(), next = asset()
  row(next).colsManager.reverse().forEach((node,i)=>{node.index=i})
  assert.throws(()=>structurePatch(before,next))
  const move = structurePatch(before,next,ids(3))
  assert.equal(move.kind,'move')
  assert.equal(protectedStructure(before.content,move),protectedStructure(next.content,move))
  const changed=asset()
  row(changed).colsManager[0].object[0].styleConfig='color:red'
  const patch=structurePatch(before,changed)
  assert.equal(patch.kind,'style')
  assert.equal(protectedStructure(before.content,patch),protectedStructure(changed.content,patch))
  assert.notEqual(verifyStructureTarget(before.content,before,patch),verifyStructureTarget(changed.content,changed,patch))
  // 模拟冷重开：WOS 重签按钮禁用出口时间戳、未启用事件槽 GUID、updateFlag 与 languageRes 时，结构不变量保持一致。
  const beforeCold = structuredClone(before.content)
  const afterCold = structuredClone(changed.content)
  beforeCold.updateFlag = false; beforeCold.languageRes = []
  afterCold.updateFlag = true; afterCold.languageRes = [{ key: '筛选缺陷' }]
  beforeCold.objects[0].object.rowsManager[0].colsManager[0].object[0].uiOutputLinkList = [{
    key: 'button.trigger.dataSetOutput', enable: false, method: 'setButtonOutputData',
    source: [{ id: 'id-1795858000001', name: 'dataSetLink', guid: '', belongedPage: '', options: { dataSetLinks: [] } }]
  }]
  afterCold.objects[0].object.rowsManager[0].colsManager[0].object[0].uiOutputLinkList = [{
    key: 'button.trigger.dataSetOutput', enable: false, method: 'setButtonOutputData',
    source: [{ id: 'id-1795858999999', name: 'dataSetLink', guid: '', belongedPage: '', options: { dataSetLinks: [] } }]
  }]
  beforeCold.objects[0].object.rowsManager[0].colsManager[0].object[0].linkList = [{ KSCGUID: 'k' + '1'.repeat(31), enable: false, script: '' }]
  afterCold.objects[0].object.rowsManager[0].colsManager[0].object[0].linkList = [{ KSCGUID: 'k' + '2'.repeat(31), enable: false, script: '' }]
  assert.equal(protectedStructure(beforeCold, patch), protectedStructure(afterCold, patch))
  // 反例：若非目标按钮出口被启用，不变量必须变化。
  afterCold.objects[0].object.rowsManager[0].colsManager[0].object[0].uiOutputLinkList[0].enable = true
  assert.notEqual(protectedStructure(beforeCold, patch), protectedStructure(afterCold, patch))
})
test('拒绝丢弃信息桥、更改其他节点、越权样式和错误计数', () => {
  for (const mutate of [
    a=>{a.native=[]}, a=>{row(a).colsManager[0].object[0].value='其他'},
    a=>{row(a).colsNumber=91}, a=>{row(a).colsManager[1].index=55},
  ]) { const a=asset();add(a);mutate(a);assert.throws(()=>structurePatch(asset(),a)) }
  const bad=asset();row(bad).colsManager[0].object[0].styleConfig='@import url(x)'
  assert.throws(()=>structurePatch(asset(),bad))
})

test('合并改版按原票保存，错误的冷帧或目标指纹不能通过',async()=>{
  const {operationHandler,operationTools}=await import('../../scripts/workflow-plugins/wos_frontend_editor.mjs')
  const sha = digit => digit.repeat(64), resource='page-sprite:fixture/Page'
  const expected={page_guid:'11111111-1111-4111-8111-111111111111',document:sha('a'),version:sha('b')}
  const change={kind:'structure',...Object.fromEntries(['layout','static','variables','behavior','bindings'].map(key=>[key+'_sha256',sha('e')]))}
  for(const mismatch of [null,'target','frame']){
    const called=[]
    const handler=operationHandler('',async ({arguments:args})=>{
      const mode=args.mode??'inspect';called.push(mode)
      const data={
        'structure-baseline':{phase:'structure-baseline',before_sha256:sha('1'),invariant_sha256:sha('2')},
        'revise-structure':{phase:'applied',content_sha256:sha('3')},
        inspect:{status:'ready',object:{page_guid:expected.page_guid},document:expected.document,version:sha('c')},
        save:{phase:'saved',native_receipt:{correlated:true,model_id:'123',ret:0,http_status:200}},
        reopen:{phase:'reopened',frame_id:'fresh'},
        'cold-read':{phase:'cold',native_cold:{components:4},structure_verified:{
          before_sha256:sha('1'),invariant_sha256:sha('2'),after_sha256:sha('3'),
          before_target_sha256:sha('4'),after_target_sha256:mismatch==='target'?sha('4'):sha('5'),
          cold_frame_id:mismatch==='frame'?'previous':'fresh'}}
      }[mode]
      const reply={status:'passed',resource,page_guid:expected.page_guid,platform_id:'123',...data}
      return {content:[{type:'text',text:JSON.stringify(reply)}]}
    })
    const result=await handler({name:operationTools[0].name,arguments:{action:'patch-structure',assembly_target:resource,expected,change}})
    assert.deepEqual(called,['structure-baseline','revise-structure','inspect','save','reopen','cold-read'])
    assert.equal(Boolean(result.isError),Boolean(mismatch))
  }
})

test('结构不变量冲突时可从缓存基线精准输出脱敏差异路径且不泄露业务值', () => {
  const before = asset(), after = asset()
  row(after).colsManager[0].object[0].styleConfig = '#domId .el-table th{background:#d1e2dc;}'
  const patch = structurePatch(before, after)
  const snapBefore = protectedStructureSnapshot(before.content, patch)
  cacheInvariantSnapshot(snapBefore.digest, snapBefore.normalized)
  const mutated = structuredClone(after.content)
  mutated.objects[0].object.rowsManager[0].colsManager[0].object[0].extraSecret = 'SENSITIVE-VALUE-999'
  const snapAfter = protectedStructureSnapshot(mutated, patch)
  assert.notEqual(snapAfter.digest, snapBefore.digest)
  const details = explainInvariantMismatch(snapBefore.digest, snapAfter.normalized, 'structure_revision')
  assert.equal(details.kind, 'structure_revision')
  assert.equal(details.baseline_cached, true)
  assert.equal(details.total_differences, 1)
  assert.equal(details.differences.length, 1)
  assert.equal(details.differences[0].kind, 'added')
  assert.ok(details.differences[0].path.includes('extraSecret'))
  assert.ok(!JSON.stringify(details).includes('SENSITIVE-VALUE-999'))
  const uncached = explainInvariantMismatch('0'.repeat(64), snapAfter.normalized, 'text_revision')
  assert.equal(uncached.baseline_cached, false)
  assert.deepEqual(uncached.differences, [])
  const fallback = explainInvariantMismatch('0'.repeat(64), snapAfter.normalized, 'structure_revision', snapBefore.normalized)
  assert.equal(fallback.baseline_cached, false)
  assert.equal(fallback.total_differences, 1)
  assert.ok(fallback.differences[0].path.includes('extraSecret'))
})
