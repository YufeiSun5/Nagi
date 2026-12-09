import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ProductionTasks } from '../../src/mcp/production-tasks.ts'

const alice={user:'A',session:'one',name:'Alice'}
const bob={user:'B',session:'two',name:'Bob'}

test('handover fences the old task, duplicate operation IDs retain their original result',async()=>{
  const db=new ProductionTasks(':memory:')
  try {
    const task=db.claim(alice,'browser')
    assert.throws(()=>db.claim(bob,'browser'),{code:'resource_busy'})
    assert.throws(()=>db.local('browser'),{code:'resource_busy'})
    let finish!:()=>void
    const gate=new Promise<void>(resolve=>{finish=resolve})
    const pending=db.write(alice,'browser',task.id,'edit','save',async()=>{
      db.local('browser')
      await gate
      return {status:'saved'}
    })
    assert.throws(()=>db.handover(task.id,alice,bob),{code:'result_unknown'})
    finish()
    assert.deepEqual(await pending,{status:'saved'})
    assert.deepEqual(await db.write(alice,'browser',task.id,'edit','save',async()=>assert.fail()),{status:'saved'})
    const next=db.handover(task.id,alice,bob)
    assert.notEqual(next.id,task.id)
    await assert.rejects(db.write(alice,'browser',task.id,'again','save',async()=>assert.fail()),{code:'task_required'})
    assert.equal(db.receipt('edit',alice).state,'complete')
    assert.throws(()=>db.receipt('edit',bob),{code:'receipt_unavailable'})
    db.release(next.id,bob)
  } finally {db.close()}
})
test('an unresolved write survives restart until locally reconciled',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'nagi-receipt-'))
  try {
    const path=join(dir,'tasks.sqlite')
    const first=new ProductionTasks(path)
    const task=first.claim(alice,'browser')
    await assert.rejects(first.write(alice,'browser',task.id,'save','body',async()=>({status:'pending'})),{code:'result_unknown'})
    first.close()
    const restored=new ProductionTasks(path)
    try {
      assert.throws(()=>restored.release(task.id),{code:'result_unknown'})
      await assert.rejects(restored.write(alice,'browser',task.id,'save','body',async()=>assert.fail()),{code:'result_unknown'})
      restored.reconcile('save')
      assert.equal(restored.receipt('save').state,'reconciled')
      assert.equal(restored.release(task.id).released,true)
    } finally {restored.close()}
  } finally {rmSync(dir,{recursive:true,force:true})}
})
