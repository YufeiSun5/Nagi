import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getEncoding } from 'js-tiktoken'
import { PNG } from 'pngjs'
import { compareModel } from './page-state-model.mjs'

export async function exercisePageState({ fixture, evidence, userData, call, readySlot, target, mark, front, click, type, key, manager, eventually, app }) {
  const components = ['jsgrid', 'tabulator']
  const initialFront = front()
  const url = kind => fixture.origin + '/state-component?kind=' + kind
  const seats = await Promise.all(components.map(async kind => {
    const { body } = await call('start_slot', { profile_id: 'Page state ' + kind, url: url(kind), ephemeral: true })
    return target(await readySlot(body.slot_id))
  }))
  const query = async (where, filter) => (await call('query_page_state', { ...where, query: filter })).body
  const noWrites = async () => app.evaluate(async ({ webContents }) => {
    return Promise.all(webContents.getAllWebContents().filter(wc => wc.getURL().includes('/state-component'))
      .map(wc => wc.executeJavaScript('window.fixtureActions')))
  })
  await eventually(noWrites, counts => counts.length === 2 && counts.every(count => count === 0), 'no unsolicited actions')
  const metrics = await Promise.all(seats.map(async where => (await call('page_state_metrics', where)).body))
  assert.ok(metrics.every(result => result.index_regions > 0 && result.refreshes > 0))
  assert.equal(fixture.stateWrites.size, 0)
  for (const where of seats) {
    const first = await query(where, { limit: 80 })
    assert.doesNotMatch(JSON.stringify(first), /PRIVATE_|Passcode|Sign-in name/)
    assert.equal((await query(where, { after: first.version })).status, 'unchanged')
    const disabled = (await query(where, { role: 'button', name: 'Unavailable' })).items[0]
    assert.equal(disabled.status, 'disabled')
    assert.equal(disabled.ref, undefined)
    assert.ok((await query(where,{region:'Inventory',record:'Record 01',name:'Edit',role:'button'})).items[0]?.ref)
  }
  mark('双后台席位自动索引，自动操作为零，密码和编辑器正文未进入清单')

  const record = number => 'Record ' + String(number).padStart(2, '0')
  const open = name => ({ record: name, role: 'button', name: 'Edit' })
  const cancel = (kind, name) => ({ ...(kind === 'jsgrid' ? { record: name } : { region: 'Edit inventory record' }),
    role: 'button', name: 'Cancel edit' })
  const value = (kind, name, editing) => kind === 'tabulator' && editing
    ? { region: 'Edit inventory record', role: 'textbox', name: 'Qty', include_value: true }
    : { record: name, field: 'Qty', include_value: true }
  const outcome = (id, all, read) => [{ id, result: 'success', all, ...(read ? { read } : {}) }]
  const one = async (where, filter) => {
    const result = await query(where, filter)
    assert.equal(result.items.length, 1, JSON.stringify({ filter, result }))
    return result.items[0]
  }
  const dispatch = async (where, ref, outcomes, timeout_ms) => (await call('act_on_page_state',
    { ...where, ref, outcomes, timeout_ms })).body
  const [a,b] = seats
  const [editA,editB] = await Promise.all(seats.map(where => one(where, open(record(1)))))
  await call('act_on_page_state', { ...b, ref: editA.ref }, 'reference_stale')
  const errors = [
    { id: 'validation', result:'business_rejected', all: [{ query: { region:'Edit inventory record', role:'alert' }, equals:'Qty must be positive' }] },
    { id: 'saved', result:'success', all: [{ query: open(record(1)) }, { query: value('tabulator',record(1),false), equals:'73' }] }
  ]
  await Promise.all(seats.map((where, index) => dispatch(where, [editA,editB][index].ref,
    outcome('edit', [{query:cancel(components[index], record(1))}])))).then(results =>
      results.forEach(result => assert.equal(result.status, 'success', JSON.stringify(result))))
  assert.equal((await one(a, value('jsgrid',record(1),true))).value, '11')
  assert.equal((await one(b, value('tabulator',record(1),true))).value, '11')
  const modalRead = await query(b, { role:'button' })
  const dialog = modalRead.regions.find(region => region.active)
  assert.ok(dialog)
  const crop = await call('screenshot',{...b,region_ref:dialog.ref})
  const png = PNG.sync.read(Buffer.from(crop.value.content[1].data,'base64'))
  assert.equal(png.width,crop.body.region.width)
  assert.equal(png.height,crop.body.region.height)
  assert.ok(png.width < crop.body.width)
  await click(b, '#qty')
  for (let index = 0; index < 2; index++) await key(b, 'Backspace')
  await type(b, '0')
  const save = await one(b,{ region:'Edit inventory record', role:'button', name:'Save' })
  const rejected = await dispatch(b, save.ref, errors)
  assert.equal(rejected.status, 'business_rejected', JSON.stringify(rejected))
  assert.equal(fixture.stateWrites.size, 0)
  await click(b, '#qty')
  await key(b, 'Backspace')
  await type(b, '73')
  const saved = await dispatch(b, save.ref, errors)
  assert.equal(saved.status, 'success', JSON.stringify(saved))
  assert.deepEqual(fixture.stateWrites.get(record(1)), { qty: 73, count: 1 })
  await dispatch(a, (await one(a, cancel('jsgrid',record(1)))).ref,
    outcome('closed',[{query:open(record(1))},{query:value('jsgrid',record(1),false),equals:'11'}]))
  await dispatch(b,(await one(b,open(record(1)))).ref,outcome('edit',[{query:cancel('tabulator',record(1))}]))
  assert.equal((await one(b,value('tabulator',record(1),true))).value,'73')
  await dispatch(b,(await one(b,cancel('tabulator',record(1)))).ref,outcome('closed',[{query:open(record(1))}]))
  mark('jsGrid 和 Tabulator 双席并行选行，Tabulator 校验失败、一次保存与同记录重开回读')

  const short = await one(a,{ role:'button',name:'Delayed acknowledgment' })
  const delayed = await dispatch(a,short.ref,outcome('ack',[{query:{role:'status',name:'Heartbeat'},equals:'Acknowledged'}]),100)
  assert.equal(delayed.status,'timeout',JSON.stringify(delayed))
  const readback = (await call('observe_page_action',{...a,action_id:delayed.action_id,timeout_ms:1200})).body
  assert.equal(readback.status,'success')
  const stale = await one(b,open(record(1)))
  await manager.locator('[data-slot="Page state tabulator"]').getByRole('button',{name:'接管',exact:true}).click()
  await manager.getByRole('button',{name:'交还给 Codex'}).waitFor()
  await dispatch(b,stale.ref,outcome('opened',[{query:cancel('tabulator',record(1))}]))
  await dispatch(b,(await one(b,cancel('tabulator',record(1)))).ref,outcome('closed',[{query:open(record(1))}]))
  await manager.getByRole('button',{name:'交还给 Codex'}).click()
  await manager.getByRole('heading',{name:'浏览器席位'}).waitFor()
  assert.equal((await query(b,open(record(1)))).items.length,1)
  mark('超时继续观察无重试，接管期间 AI 仍可协同操作，另一席数据保持独立')

  const encoding = getEncoding('o200k_base')
  const modes = ['full_step','target_step','target_merged','fixed_flow']
  const variants = ['initial','sort','page2']
  const samples = []
  for (let repetition = 0; repetition < 3; repetition++) {
    for (const [index,kind] of components.entries()) for (const variant of variants) {
      const where = seats[index]
      const n = variant === 'initial' ? 2 : variant === 'sort' ? 35 : 14
      const name = record(n), expected = String(n + 10)
      const expectedValue = value(kind,name,true), finalValue = value(kind,name,false)
      const opened = outcome('opened', [{query:cancel(kind,name)},{query:expectedValue,equals:expected}], cancel(kind,name))
      const closed = outcome('closed', [{query:open(name)},{query:finalValue,equals:expected}], finalValue)
      for (let offset=0;offset<modes.length;offset++) {
        const mode = modes[(offset+repetition)%modes.length]
        await call('navigate_page',{...where,url:url(kind)})
        await readySlot(where.slot_id)
        if(variant==='sort') await click(where,'#sort')
        if(variant==='page2') await click(where,'#page2')
        await eventually(() => query(where,open(name)).catch(()=>null), result=>result?.items[0]?.ref, 'benchmark starting record')
        const measured = {kind,variant,mode,calls:0,request_tokens:0,response_tokens:0,browser_action_ms:0,visual_fallbacks:0,wrong_target:0}
        const requestBodies = [], responseBodies = []
        const request = async (tool,args) => {
          const input = {...where,...args}
          const response = (await call(tool,input)).body
          measured.calls++
          requestBodies.push({name:tool,arguments:input})
          responseBodies.push(response)
          measured.browser_action_ms += (response.browser_action_ms ?? 0) +
            (response.steps ?? []).reduce((sum,step)=>sum+(step.browser_action_ms??0),0)
          return response
        }
        const started = performance.now()
        try {
          if(mode==='fixed_flow') {
            const result=await request('run_page_flow',{steps:[{target:open(name),outcomes:opened},{target:cancel(kind,name),outcomes:closed}]})
            assert.equal(result.status,'success',JSON.stringify(result))
            assert.equal(result.steps.at(-1).read.items[0].value,expected)
          } else {
            const selected=await request('query_page_state',{query: mode==='full_step' ? {role:'button',limit:120} : open(name)})
            const edit=selected.items.find(item=>item.name==='Edit'&&item.record===name)
            assert.ok(edit?.ref)
            if(mode==='target_merged') {
              const editing=await request('act_on_page_state',{ref:edit.ref,outcomes:opened})
              assert.equal(editing.status,'success')
              const finish=await request('act_on_page_state',{ref:editing.read.items[0].ref,outcomes:closed})
              assert.equal(finish.status,'success')
              assert.equal(finish.read.items[0].value,expected)
            } else {
              await request('act_on_page_state',{ref:edit.ref})
              assert.equal((await request('query_page_state',{query:expectedValue})).items[0].value,expected)
              const ending=await request('query_page_state',{query:cancel(kind,name)})
              await request('act_on_page_state',{ref:ending.items[0].ref})
              const final=await request('query_page_state',{query:finalValue})
              assert.equal(final.items[0].value,expected)
              assert.equal((await request('query_page_state',{query:open(name)})).items.length,1)
            }
          }
          measured.success=true
        } catch(error) {
          measured.success=false
          measured.failure=error.message
        }
        measured.elapsed_ms=performance.now()-started
        measured.request_tokens=requestBodies.reduce((sum,body)=>sum+encoding.encode(JSON.stringify(body)).length,0)
        measured.response_tokens=responseBodies.reduce((sum,body)=>sum+encoding.encode(JSON.stringify(body)).length,0)
        const audit = await app.evaluate(async ({webContents},url) => {
          const contents = webContents.getAllWebContents().find(page=>page.getURL()===url)
          return contents?.executeJavaScript('window.fixtureEditAudit')
        },url(kind))
        measured.wrong_target = audit?.filter(entry=>entry.name!==name).length ?? 0
        if (measured.success && (measured.wrong_target || JSON.stringify(audit?.map(entry=>entry.action))!==JSON.stringify(['Edit','Cancel edit']))) {
          measured.success=false
          measured.failure='Trusted action audit did not match the exact fixture record'
        }
        measured.index=(await call('page_state_metrics',where)).body
        samples.push(measured)
      }
    }
  }
  const by = key => Object.fromEntries([...new Set(samples.map(sample=>sample[key]))].map(group => {
    const entries = samples.filter(sample=>sample[key]===group)
    const percentile = (metric,p) => {
      const values=entries.filter(entry=>entry.success).map(metric).sort((a,b)=>a-b)
      return values.length ? values[Math.ceil(values.length*p)-1] : null
    }
    return [group,{trials:entries.length,passed:entries.filter(entry=>entry.success).length,
      median_ms:percentile(e=>e.elapsed_ms,.5),p95_ms:percentile(e=>e.elapsed_ms,.95),
      median_tool_tokens:percentile(e=>e.request_tokens+e.response_tokens,.5),
      wrong_targets: entries.reduce((sum,entry)=>sum+entry.wrong_target,0),
      visual_fallbacks: entries.reduce((sum,entry)=>sum+entry.visual_fallbacks,0),
      median_browser_action_ms:percentile(e=>e.browser_action_ms,.5),
      median_calls:percentile(e=>e.calls,.5),median_initial_index_ms:percentile(e=>e.index.initial_ms,.5),
      median_update_index_ms:percentile(e=>e.index.update_ms/Math.max(1,e.index.refreshes-1),.5)}]
  }))
  await writeFile(join(evidence,'page-state-benchmark.json'),JSON.stringify({components,variants,
    fixture_saved_count:fixture.stateWrites.size,tokenizer:'o200k_base',model_usage:null,
    measurement:'packaged Electron MCP client end-to-end (without model)',by_mode:by('mode'),
    by_component:by('kind'),by_scenario:by('variant'),samples},null,2))
  assert.equal(samples.filter(sample=>sample.success).length,samples.length,
    JSON.stringify(samples.filter(sample=>!sample.success).slice(0,3)))
  assert.equal(fixture.stateWrites.size,1)
  mark('四种等价路径交错对照，两种组件和三种起始状态', { samples:samples.length, by_mode:by('mode') })
  if (process.env.NAGI_TEST_PAGE_STATE_MODEL === '1') {
    await compareModel({where:b,userData,evidence,
      async prepare() { await call('navigate_page',{...b,url:url('tabulator')}); await readySlot(b.slot_id)
        await eventually(()=>query(b,open(record(2))).catch(()=>null),found=>found?.items[0]?.ref,'model benchmark target') },
      async assertFinal() { return (await one(b,value('tabulator',record(2),false))).value === '12' &&
        Boolean((await one(b,open(record(2)))).ref) }
    })
  }

  await call('navigate_page',{...b,url:url('tabulator')})
  await readySlot(b.slot_id)
  const current = await eventually(() => query(b,open(record(2))).catch(()=>null),
    found=>found?.items[0]?.ref, 'pre-navigation action reference')
  await call('navigate_page',{...b,url:url('tabulator')})
  await readySlot(b.slot_id)
  await call('act_on_page_state',{...b,ref:current.items[0].ref},'reference_stale')
  await call('navigate_page',{...b,url:fixture.origin+'/state-frame-host'})
  await readySlot(b.slot_id)
  const child = async previous => eventually(async () => {
    const result = (await call('list_frames',b)).body
    return result.frames.find(frame => frame.url.includes('/state-frame-child') && frame.id !== previous)
  }, Boolean, 'same-origin replacement frame')
  const before = await child()
  const firstChild = await eventually(() => query({...b,frame_id:before.id}, {name:'Frame control'}).catch(()=>null),
    found => found?.items[0]?.ref, 'first child state')
  await click(b,'#replace-frame')
  const next = await child(before.id)
  const secondChild = await eventually(() => query({...b,frame_id:next.id}, {name:'Frame control'}).catch(()=>null),
    found => found?.items[0]?.ref, 'replacement child state')
  assert.notEqual(firstChild.document,secondChild.document)
  await call('act_on_page_state',{...b,frame_id:next.id,ref:firstChild.items[0].ref},'reference_stale')
  const captured = await call('screenshot',b)
  const childPoint = await app.evaluate(async ({webContents},origin) => {
    const contents = webContents.getAllWebContents().find(page=>page.getURL()===origin+'/state-frame-host')
    return contents.executeJavaScript(`(()=>{
      const frame=document.querySelector('#dynamic')
      const r=frame.contentDocument.querySelector('button').getBoundingClientRect()
      const f=frame.getBoundingClientRect()
      return {x:f.left+frame.clientLeft+r.left+r.width/2,y:f.top+frame.clientTop+r.top+r.height/2}
    })()`)
  },fixture.origin)
  const hit = await call('hit_test_page',{...b,screenshot_id:captured.body.screenshot_id,...childPoint})
  assert.equal(hit.body.frame_id,next.id)
  assert.ok(hit.body.context.some(node=>node.role==='button'&&node.name==='Frame control'))
  mark('同源子框架动态重建可重新索引，旧文档引用不能复用')
  for(const where of seats) {
    await call('stop_slot',{slot_id:where.slot_id})
    await call('query_page_state',where,'slot_not_found')
  }
  assert.equal(front(),initialFront)
  mark('导航撤销旧文档引用，关席回收索引，后台焦点保持')
}
