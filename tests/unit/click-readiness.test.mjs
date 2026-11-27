import assert from 'node:assert/strict'
import {after,test} from 'node:test'
import {createServer} from 'vite'
const vite=await createServer({configFile:false,plugins:[{
  name:'readiness-page-double', enforce:'pre',
  resolveId(id,owner){if(id==='../browser/page' && owner?.endsWith('/sites/action.ts')) return '\0readiness-page'},
  load(id){if(id==='\0readiness-page')return 'export const visibleTargetQuery=()=>{throw Error("unexpected target query")}'}
}],server:{middlewareMode:true,watch:null,ws:false}})
after(()=>vite.close())
const {observeClick}=await vite.ssrLoadModule('/src/sites/action.ts')
const {SlotError}=await vite.ssrLoadModule('/src/slots/write-gate.ts')
function run(attempt, changeStamp=false){
  let clicked=false, calls=0, stamps=0
  const page={state:()=>({}),dialog:()=>null,observationStamp:()=>({url:'local',navigation:changeStamp&&++stamps>2?2:1}),
    evaluateInFrame:async()=>clicked?'已就绪':'等待',
    click:async(_sel,_frame,arm)=>{calls++;await attempt(calls,()=>{arm();clicked=true})}}
  return {promise:observeClick(page,{cursor:71},'#btn','frame',undefined,{selector:'#done',text:'已就绪'},undefined,undefined,undefined,650),
    calls:()=>calls}
}
test('短暂遮罩解除后仅派发一次',async()=>{
  const r=run((i,arm)=>{if(i===1)throw new SlotError('target_not_interactable','loading');arm()})
  const result=await r.promise
  assert.equal(result.status,'ui_changed');assert.equal(result.cursor,71);assert.equal(r.calls(),2)
})
test('派发边界后出错或输入前置条件失配均不重复点击',async()=>{
  for (const [code,dispatch] of [['target_not_interactable',true],['input_precondition_failed',false]]) {
    const r=run((_i,arm)=>{if(dispatch)arm();throw new SlotError(code,code)})
    if(dispatch) {
      const report=await r.promise
      assert.equal(report.status,'timeout_unknown');assert.equal(report.dispatched,true);assert.equal(report.cursor,71)
    } else await assert.rejects(r.promise)
    assert.equal(r.calls(),1)
  }
})
test('等待时发生导航立即停止',async()=>{
  const r=run(()=>{throw new SlotError('target_not_interactable','loading')},true)
  await assert.rejects(r.promise,e=>e.code==='document_changed');assert.equal(r.calls(),1)
})
