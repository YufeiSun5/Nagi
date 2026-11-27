import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes, createHash } from 'node:crypto'
import { readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'
import { rolldown } from 'rolldown'
import { getEncoding } from 'js-tiktoken'
import { workflowLoader } from '../../../scripts/nagi-workflow-loader.mjs'
import { workflowVersion } from '../../../scripts/workflow-plugins/wos_frontend_editor.mjs'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
export const hostCallback = fileURLToPath(new URL('./frontend-host-callback.mjs', import.meta.url))

export async function launchFrontendFixture(directory, origin) {
  const source = join(directory, 'bootstrap.mjs'), binary = join(directory, 'fixture.cjs')
  const token = randomBytes(32).toString('hex')
  await symlink(join(repo, 'node_modules'), join(directory, 'node_modules'), 'dir')
  await writeFile(join(directory, 'mcp.token'), token, { mode: 0o600 })
  await writeFile(source, `
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, BaseWindow } from 'electron'
import { Slots } from ${JSON.stringify(join(repo, 'src/slots/service.ts'))}
import { Profiles } from ${JSON.stringify(join(repo, 'src/slots/profiles.ts'))}
import { Harness } from ${JSON.stringify(join(repo, 'src/browser/harness.ts'))}
import { listenMcp } from ${JSON.stringify(join(repo, 'src/mcp/server.ts'))}
import { trustedWosLoginPath } from ${JSON.stringify(join(repo, 'src/sites/wos-login.ts'))}
const [directory, origin] = process.argv.slice(-2)
app.setName('NagiFrontendWorkflowFixture')
app.setPath('userData', directory)
app.setPath('sessionData', directory)
app.dock?.hide()
async function launch() {
  await app.whenReady()
  const host = new BaseWindow({ show: false, focusable: false, skipTaskbar: true })
  const profiles = new Profiles(join(directory,'profiles.json'))
  await profiles.load()
  const harness = new Harness()
  await harness.listen()
  const slots = new Slots(profiles, host, () => {}, harness, origin)
  const config = await trustedWosLoginPath(directory)
  if (!config) throw new Error('Isolated WOS fixture login configuration unavailable')
  const token = await readFile(join(directory, 'mcp.token'), 'utf8')
  const mcp = await listenMcp(slots, harness, 0, token, {}, config)
  process.once('SIGTERM', async () => {
    mcp.close()
    await slots.shutdown()
    await harness.close()
    app.exit(0)
  })
  await writeFile(join(directory,'nagi-ready.json'), JSON.stringify({ url: mcp.url }), { mode: 0o600 })
}
launch().catch(error => { console.error(error); app.exit(1) })
`)
  const bundle = await rolldown({ input: source, platform: 'node',
    external: id => /^(?:electron$|node:|zod(?:\/|$)|ws$|@modelcontextprotocol\/)/.test(id) })
  try {
    await bundle.write({ file: binary, format: 'cjs' })
  } finally {
    await bundle.close()
  }
  const bundleHash = createHash('sha256').update(await readFile(binary)).digest('hex')
  return { child: spawn(electron, [binary, '--background', directory, origin], { stdio: ['ignore', 'ignore', 'inherit'] }), bundleHash }
}

export async function exerciseFrontendWorkflow({ mcp, call, directory, root, page, lease, target, authority, manifest, tokens, saves, checks,
  readPersisted, readEffectiveEditor, eventWrites, testMixed, selectedMaterials, testDelayedSave, testFileWitness, testBehaviorRevision, assemblyFlow }) {
  const loaded = workflowLoader(join(repo, 'scripts/nagi-operations.mjs'), directory, params => mcp.callTool(params))
  const bridge = await loaded.load()
  const tool = 'nagi_workflow_wos_frontend_editor_run'
  assert.ok(bridge.tools.some(item => item.name === tool))
  const catalog = JSON.parse((await bridge.handle({ name: 'list_nagi_workflow_plugins', arguments: {} })).content[0].text)
  assert.equal(catalog.plugins.find(item => item.id === 'wos_frontend_editor')?.number, 'NAGI-003')
  assert.ok((await mcp.listTools()).tools.some(item => item.name === 'wos_frontend_editor_stage'))
  const claim = { ...page, ...lease, assembly_target: target }
  await writeFile(join(root, 'workflow.json'), JSON.stringify({ claim, identity: authority, tokens }))
  const run = async (action, params = {}, success = true) => {
    const response = await bridge.handle({ name: tool, arguments: { ...claim, action, ...params } })
    const result = JSON.parse(response.content[0].text)
    const diagnostic = !success || !response.isError || result.stopped_at !== 'cold-read'
      ? null : await readFile(join(root, 'workflow-cold-diagnostic.json'), 'utf8').then(JSON.parse).catch(() => null)
    assert.equal(!response.isError, success, JSON.stringify(diagnostic ? { result, diagnostic } : result))
    return result
  }
  const readExpected = value => ({ page_guid: value.object.page_guid, document: value.document, version: value.version })
  const initial = await run('inspect')
  assert.equal(initial.object.page_guid, authority.page_guid)
  assert.equal(initial.available_types.state, 'mounted')
  const paletteTypes=['ElementText','ElementButton','ElementTable','ElementChart',...(selectedMaterials?
    ['ElementTree','ElementInput','ElementSelect','ElementDateTimePicker']:[])]
  assert.deepEqual(initial.available_types.types,paletteTypes)
  assert.equal(initial.available_types.items.length,paletteTypes.length)
  assert.equal(initial.available_types.items.every(item => !item.visible && !item.available), true)
  assert.equal((await run('snapshot-blank')).receipts[0].phase, 'blank')
  const { directory: _assetDir, ...hashes } = manifest
  const change = { kind: 'assembly', ...hashes }
  const baseline = readExpected(initial)
  if (testBehaviorRevision) {
    const version = catalog.plugins.find(item => item.id === 'wos_frontend_editor')?.version
    assert.equal(version, workflowVersion)
    const first = await run('assemble-and-save', { expected: baseline, change })
    const firstCold = first.receipts.findLast(item => item.mode === 'cold-read')
    assert.ok(firstCold)
    assert.equal(firstCold.frame_id, first.receipts.findLast(item => item.mode === 'reopen').frame_id)
    assert.equal(saves(), 2)
    assert.ok(first.receipts.some(item => item.phase === 'static-cold' && item.native_cold.connections === 0))
    // 原生冷开后的布局可能重新签发根标识。
    const effectiveBefore = readEffectiveEditor()
    const initialEventWrites = eventWrites.length
    assert.equal(initialEventWrites, selectedMaterials.behavior.events.length)

    const event = selectedMaterials.behavior.events.find(item => item.file === 'InspectionClear')
    const original = await run('inspect', { query: { limit: 120 } })
    assert.equal(original.frame_id, firstCold.frame_id)
    const component = original.components.find(item => item.name === event.component)
    assert.equal(component.type, 'ElementButton')
    const readTarget = await run('inspect', { query: { component_guid: component.guid } })
    const slot = readTarget.component.events.find(link => link.name === event.event)
    assert.equal(slot.enabled, true)
    const query = { event: { component_guid: component.guid, link_guid: slot.link_guid, include_source: true } }
    const before = await run('inspect', { query })
    assert.equal(before.event.source, event.source)
    assert.equal(before.event.source_sha256, event.sourceSha256)
    assert.match(event.source, /表单已清空/)
    const source = event.source.replace('表单已清空', '表单已清空，请重新选择巡检设备')
    const sourceSha = createHash('sha256').update(source).digest('hex')
    const approved = [{ file: event.file, before_sha256: event.sourceSha256, source_sha256: sourceSha }]
    await writeFile(join(root, 'behavior-revision.json'), JSON.stringify({
      before_sha256: firstCold.content_sha256, changes: [{ ...approved[0], source }]
    }))

    const updated = await run('revise-and-save', { expected: readExpected(before),
      change: { kind: 'behavior', files: approved }, preview: true })
    assert.deepEqual(updated.receipts.map(item => item.phase), ['revision-baseline', 'applied', 'saved', 'reopened', 'cold', 'previewed'])
    const [revisionBaseline, applied, saved, reopened, cold, preview] = updated.receipts
    assert.equal(revisionBaseline.before_sha256, firstCold.content_sha256)
    assert.equal(revisionBaseline.frame_id, before.frame_id)
    assert.equal(applied.frame_id, before.frame_id)
    assert.equal(saved.native_receipt.model_id, authority.platform_id)
    assert.equal(saved.native_receipt.version, 0)
    assert.equal(saved.native_receipt.correlated, true)
    assert.notEqual(cold.frame_id, before.frame_id)
    assert.equal(cold.frame_id, reopened.frame_id)
    assert.deepEqual(cold.native_cold, firstCold.native_cold)
    assert.deepEqual(cold.revision_verified, { frame_id: cold.frame_id, changes: approved, before_sha256: firstCold.content_sha256,
      after_sha256: applied.content_sha256, invariant_sha256: revisionBaseline.invariant_sha256 })
    assert.equal(preview.opener_page_id, page.page_id)

    const final = await run('inspect', { query })
    assert.equal(final.frame_id, cold.frame_id)
    assert.notEqual(final.document, before.document)
    assert.deepEqual(final.object, before.object)
    assert.equal(final.event.source, source)
    assert.equal(final.event.source_sha256, sourceSha)
    assert.equal(final.event.enabled, true)
    assert.equal(final.event.link_guid, before.event.link_guid)
    assert.equal(saves(), 3)
    assert.deepEqual(eventWrites.slice(initialEventWrites), [{ guid: slot.link_guid, sourceSha256: sourceSha }])
    const revisionTickets = (await readdir(root)).filter(file => /^(?:revise-behavior|save|preview)-v2\.used$/.test(file)).sort()
    assert.deepEqual(revisionTickets, ['preview-v2.used', 'revise-behavior-v2.used', 'save-v2.used'])

    const findEvent = value => {
      if (!value || typeof value !== 'object') return
      if (value.KSCGUID === slot.link_guid) return value
      return Object.values(value).map(findEvent).find(Boolean)
    }
    const savedEvent = findEvent(effectiveBefore)
    assert.equal(savedEvent.script, event.source)
    savedEvent.script = source
    assert.deepEqual(readPersisted(), effectiveBefore)
    checks.push({ test: 'revise-and-save', workflowVersion, fixture: 'equipment-inspection', first_cold_frame: firstCold.frame_id,
      revised_cold_frame: cold.frame_id, original_save_count: 2, revision_save_count: 1, revision_write_tickets: 1,
      event_confirmations: 1, source_before_sha256: event.sourceSha256, source_after_sha256: sourceSha,
      unchanged_persisted_fields_verified: true, revised_native_cold: cold.native_cold, preview_verified: true })
    return
  }
  if (assemblyFlow) {
    const encoding = getEncoding('o200k_base')
    const calls = []
    let tokenCountMs = 0
    const started = performance.now()
    async function step(action, params = {}) {
      const request = { name: tool, arguments: { ...claim, action, ...params } }
      const result = await run(action, params)
      const countStarted = performance.now()
      const payload = JSON.stringify(result)
      calls.push({ action, requests: result.nagi_requests, bytes: Buffer.byteLength(payload),
        request_tokens: encoding.encode(JSON.stringify(request)).length, response_tokens: encoding.encode(payload).length })
      tokenCountMs += performance.now() - countStarted
      return result
    }
    const continuous = assemblyFlow === '--assembly-continuous'
    let finished
    if (assemblyFlow === '--assembly-steps') {
      finished = await step('apply', { expected: baseline, change })
    } else {
      finished = await step('assemble-and-save', { expected: baseline, change, preview: true,
        ...(continuous && { continue_batches: true }) })
    }
    const didYield = finished.status === 'apply-progress'
    for (let batch = 0; finished.status === 'apply-progress' && batch < 8; batch++) {
      const observed = await step('observe-apply')
      assert.equal(observed.receipts.at(-1).resumable, true)
      const updated = await step('inspect', { query: { limit: 1 } })
      finished = await step('resume-apply', { expected: readExpected(updated) })
    }
    assert.equal(finished.status, 'verified')
    if (assemblyFlow === '--assembly-steps' || didYield) {
      const updated = await step('inspect', { query: { limit: 1 } })
      finished = await step('persist', { expected: readExpected(updated), preview: true })
      if (finished.status === 'static-cold') {
        const staticCold = await step('inspect', { query: { limit: 1 } })
        finished = await step('assemble-and-save', { expected: readExpected(staticCold), change, preview: true, continue_batches: true })
      }
    }
    if (continuous && (selectedMaterials?.behavior.events.length ?? 0) > 5) {
      assert.equal(calls.length, 1)
      assert.ok(finished.receipts.some(receipt => receipt.mode === 'resume-apply'))
    }
    const receipt = mode => finished.receipts.findLast(item => item.mode === mode)
    assert.equal(receipt('save').native_receipt.correlated, true)
    assert.equal(receipt('preview').opener_page_id, page.page_id)
    assert.equal(receipt('cold-read').frame_id, receipt('reopen').frame_id)
    assert.equal(saves(), assemblyFlow === '--assembly-steps' ? 1 : 2)
    assert.equal(receipt('cold-read').native_cold.connections, selectedMaterials?.behavior.events.length ?? 3)
    assert.equal(eventWrites.length, selectedMaterials?.behavior.events.length ?? 3)
    assert.equal(new Set(eventWrites.map(event => event.guid)).size, eventWrites.length)
    checks.push({ flow: assemblyFlow, elapsed_ms: Math.round(performance.now() - started - tokenCountMs), calls,
      cold: receipt('cold-read').native_cold })
    return
  }
  const stale = await run('apply', { expected: { ...baseline, version: '0'.repeat(64) }, change }, false)
  assert.equal(stale.code, 'wos_frontend_editor_version_changed')
  await assert.rejects(readFile(join(root, 'apply.used')), { code: 'ENOENT' })
  assert.equal((await run('apply', { expected: baseline, change })).receipts[0].phase, 'applied')
  if (testFileWitness) await call('click', { ...page, frame_id: initial.frame_id, selector: '#fixture-layout-sparse' })
  const read = await run('inspect')
  if (testFileWitness) {
    const skeleton = read.components.filter(component => ['RContainer', 'RRow', 'RCol'].includes(component.type))
    assert.ok(skeleton.length > 0 && skeleton.every(component => !component.registered))
    assert.ok(read.components.some(component => component.type === 'ElementButton' && component.registered))
  }
  const nodes=value=>{
    if(!value||typeof value!=='object')return []
    return [...(value.prototypeName?.startsWith('Element')?[value]:[]),...Object.values(value).flatMap(nodes)]
  }
  const fixed=selectedMaterials?nodes(selectedMaterials.static.objects):[]
  const kinds=(selectedMaterials?await run('inspect',{query:{limit:120}}):read).components
    .filter(item => item.type.startsWith('Element')).map(item => item.type)
  assert.deepEqual(kinds,selectedMaterials?fixed.map(item=>item.prototypeName):
    ['ElementText','ElementButton','ElementTable',...(testMixed?['ElementChart','ElementChart']:[])])
  const expected = readExpected(read)
  const injectionFile = join(root, 'workflow-injection.json')
  const inject = value => writeFile(injectionFile, JSON.stringify(value))

  let saved
  if(testDelayedSave){
    const unknown=await run('persist',{expected},false)
    assert.equal(unknown.stopped_at,'save')
    assert.equal(unknown.code,'page_assembly_save_outcome_unknown')
    assert.equal(saves(),1)
    saved=(await run('observe-save')).receipts[0]
    assert.equal(saved.phase,'saved')
    checks.push('延迟回包保留原保存票，补证后同席位可安全重开')
  }
  await inject('changed')
  const changed = await run(testDelayedSave?'verify-saved':'persist', { expected, preview: true }, false)
  assert.equal(changed.stopped_at, 'reopen')
  assert.equal(changed.code, 'wos_frontend_editor_version_changed')
  assert.equal(saves(), 1)
  const nativeReceipt = JSON.parse(await readFile(join(root, 'workflow-phase.json'), 'utf8')).saved.receipt
  assert.deepEqual((saved??changed.receipts[0]).native_receipt, nativeReceipt)
  assert.deepEqual(nativeReceipt, { method: 'POST', path: '/api/v1/Update', data_type: 1103, model_type: 1005,
    model_id: authority.platform_id, version: 0, ret: 0, errorcodes: [0], http_status: 200, correlated: true })
  const updated = await run('inspect')
  assert.equal(updated.document, expected.document)
  assert.notEqual(updated.version, expected.version)
  const latestReopen = await run('verify-saved', { expected: readExpected(updated) }, false)
  assert.equal(latestReopen.code, 'page_assembly_saved_editor_unverified')
  assert.equal((await run('inspect')).version, updated.version)

  const oldFrame = updated.frame_id
  await call('click', { ...page, frame_id: oldFrame, selector: '#fixture-restore' })
  if (testFileWitness) {
    assert.equal((await run('inspect')).version, expected.version)
    await call('click', { ...page, frame_id: oldFrame, selector: '#fixture-settle-save' })
  }
  // Restoring the independent edit leaves WOS's saved render counter in place.
  const restored = await run('inspect')
  assert.notEqual(restored.version, expected.version)
  const duplicate = await run('persist', { expected: readExpected(restored) }, false)
  assert.equal(duplicate.stopped_at, 'save')
  assert.equal(duplicate.code, 'page_assembly_save_already_started')
  assert.equal(saves(), 1)
  await inject('discard')
  const discard = await run('verify-saved', { expected }, false)
  assert.equal(discard.stopped_at, 'reopen')
  assert.equal(discard.code, 'page_assembly_discard_refused')
  const discardProof = (await call('inspect_page', { ...page, selector: '#fixture-discard-proof' })).result
  assert.equal(discardProof.document.text, 'preserved')
  await call('click', { ...page, selector: '#fixture-cancel-discard' })
  await rm(injectionFile)

  const reopenStarted = performance.now()
  const complete = await run('verify-saved', { expected, preview: true })
  if (testFileWitness) {
    assert.deepEqual(readPersisted().nativeSerializationMarker, { fromSave: true })
    checks.push({ test: 'confirmed-file-same-seat-reopen', elapsed_ms: Math.round(performance.now()-reopenStarted),
      saves: saves(), same_seat: true, original_frame: oldFrame, cold_frame: complete.receipts[1]?.frame_id })
  }
  assert.deepEqual(complete.receipts.map(step => step.phase), ['reopened', 'cold', 'previewed'])
  const [reopened, cold, preview] = complete.receipts
  assert.notEqual(reopened.frame_id, oldFrame)
  assert.equal(cold.frame_id, reopened.frame_id)
  const summary={components:kinds.length,variables:selectedMaterials?.variables.variables.length??2,
    connections:selectedMaterials?.behavior.events.length??3,table_columns:selectedMaterials?
      Object.values(selectedMaterials.behavior.componentConfigs).reduce((count,item)=>
        count+JSON.parse(item.source.slice(11,-2)).columns.length,0):2}
  assert.deepEqual(cold.native_cold, summary)
  assert.equal(preview.opener_page_id, page.page_id)
  assert.equal(saves(), 1)
  const observed = (await call('inspect_page', { ...page, page_id: preview.preview_page_id, selector: '#rows' })).result
  assert.equal(observed.document.text, selectedMaterials?'原生素材预览归属':'已完成\n未完成')
  if(selectedMaterials){
    const persisted=readPersisted(), actual=nodes(persisted.objects)
    for(const event of selectedMaterials.behavior.events){
      const record=event.component?actual.find(item=>item.UIName===event.component).linkList:persisted.linkMng.linkList
      const matches=record.filter(link=>(link.linkName||link.name||'创建时')===event.event)
      assert.equal(matches.length,1)
      assert.equal(matches[0].enable,true)
      assert.equal(matches[0].script,event.source)
    }
    for(const chart of fixed.filter(item=>item.prototypeName==='ElementChart'))
      assert.equal(actual.find(item=>item.KSCGUID===chart.KSCGUID).detailConfig,chart.detailConfig)
    checks.push('直接读取生成的五份文件原始字节，冷读确认 '+JSON.stringify(summary)+' 和逐字事件源码')
  }
  if(testMixed){
    const savedCharts=readPersisted().objects[0].object.rowsManager[1].colsManager.map(col=>col.object[0])
    assert.deepEqual(savedCharts.map(item=>[item.UIName,JSON.parse(item.detailConfig.slice(7)).series[0].type]),
      [['chart_status','bar'],['chart_open','line']])
    checks.push('同一事务冷读并核对表格和两种不同的原生图表配置')
  }
  checks.push('公开前端工具经真实 MCP 及隔离宿主进程往返，过期基线零派发',
    '原生 Update 精确回包原样返回，保存后独立编辑保留且重开停止',
    '拒绝宿主放弃未保存确认；原保存票复用冷读及归属预览，无重复保存')
}
