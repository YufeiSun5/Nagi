import test from 'node:test'
import assert from 'node:assert/strict'
import { measuredUsage } from '../../scripts/wos-comparison-report.mjs'

test('Codex usage counts cached input once and refuses incomplete or duplicate streams', () => {
  const stream = [
    { type: 'thread.started', thread_id: 'first' }, { type: 'turn.started' },
    { type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20 } }
  ]
  assert.deepEqual(measuredUsage([stream]), { uncached_input: 60, cached_input: 40, output: 20, total: 120 })
  assert.equal(measuredUsage([stream, stream]), null)
  assert.equal(measuredUsage([stream.slice(0, 2)]), null)
  assert.equal(measuredUsage([]), null)
})

import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compare, deliveryTiming } from '../../scripts/wos-comparison-report.mjs'

test('compare requires equivalent inputs, independent copies and complete fresh evidence', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wos-comparison-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const time = n => new Date(Date.UTC(2026, 0, 1, 1, n)).toISOString()
  const put = (name, contents) => writeFile(join(dir, name), contents)
  const host = join(dir,'wos4-artifacts/scripts')
  await mkdir(host,{recursive:true})
  const command = join(host,'wos4')
  await writeFile(command,`#!/usr/bin/env node
const task = process.argv[5]
const arm = task.split('/').pop()
console.log(JSON.stringify({status:'verified',task,through:'frontend',highestVerifiedStage:'frontend',
  nativeWindow:{startedAt:${Date.parse(time(1))}},
  stages:['table','selftest','release','frontend'].map((stage,i)=>({stage,status:'verified',
    facts:[{table:{guid:arm+'-table'}},{backend:{guid:arm+'-backend'}},
      {instance:{guid:arm+'-instance'}},{endedAt:${Date.parse(time(2))}}][i]}))}))
`)
  await chmod(command,0o755)
  await put('input', 'same task')
  await put('manifest', 'same initial materials')
  await put('different', 'different materials')
  const stages = {}
  for (const stage of ['frontend', 'backend', 'integration']) {
    await put(stage, stage)
    stages[stage] = { instruction_received_at: time(1), verified_at: time(2),
      evidence: stage, status: 'passed', evidence_sha256: createHash('sha256').update(stage).digest('hex') }
  }
  const entry = { arm: 'legacy', copy: 'A', wos_task:'wos4-artifacts/tasks/A', stages, model: 'sol', effort: 'high', shared_manifest: 'manifest',
    task_instruction: 'input', instruction_received_at: time(0), verified_at: time(5) }
  await put('old', JSON.stringify(entry))
  const secondStages = {}
  for (const [stage, record] of Object.entries(stages)) {
    const name = stage + '-B'
    await put(name, name)
    secondStages[stage] = { ...record, evidence: name, evidence_sha256: createHash('sha256').update(name).digest('hex') }
  }
  const second = { ...entry, wos_task:'wos4-artifacts/tasks/B', stages: secondStages, arm: 'workflow', copy: 'B', verified_at: time(4) }
  async function audit(overrides) {
    await put('new', JSON.stringify({ ...second, ...overrides }))
    return compare(join(dir, 'old'), join(dir, 'new'), dir)
  }
  const both = await audit({})
  assert.equal(both.elapsed_ms_change, null)
  assert.equal(both.completed, false)
  assert.equal(both.full_delivery, null)
  assert.equal(both.native_chain_comparison.elapsed_ms_change.saved, 60000)
  assert.equal(both.token_change, null)
  assert.equal(both.native_chain_comparison.delivery.workflow.minutes,4)
  assert.equal(both.native_chain_comparison.delivery.workflow.within_25_minutes, true)
  assert.equal(both.target_max_minutes, 25)
  assert.equal(both.user_delivery.completed, false)
  assert.equal((await audit({wos_task:undefined})).native_chain_comparison.elapsed_ms_change,null)
  assert.equal((await audit({wos_task:'wos4-artifacts/tasks/A'})).native_chain_comparison.completed,false)
  assert.equal((await audit({instruction_received_at:time(2)})).native_chain_comparison.completed,false)
  assert.equal((await audit({ copy: 'A' })).native_chain_comparison.completed, false)
  assert.equal((await audit({ stages })).native_chain_comparison.completed, false)
  assert.equal((await audit({ shared_manifest: 'different' })).matched, false)
  assert.equal((await audit({ stages: { ...stages, integration: { ...stages.integration, status: 'unknown' } } })).elapsed_ms_change, null)
  assert.equal((await audit({ verified_at: time(1) })).completed, false)
  function desktopStream(id, input) {
    const events = [
      { type: 'session_meta', payload: { id } },
      { type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn' } },
      { type: 'turn_context', payload: { turn_id: 'turn', model: 'sol', effort: 'high' } },
      { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: {
        input_tokens: input, cached_input_tokens: 20, output_tokens: 15, total_tokens: input + 15
      } } } },
      { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn', completed_at: time(3) } }
    ]
    return events.map(event => JSON.stringify(event)).join('\n')
  }
  const sessions = id => ({ desktop_sessions: [{ file: id + '.jsonl', session_id: id }],
    all_codex_invocations_accounted: true })
  await put('sessionA.jsonl', desktopStream('sessionA', 140))
  await put('sessionB.jsonl', desktopStream('sessionB', 100))
  await put('old', JSON.stringify({ ...entry, ...sessions('sessionA') }))
  const accounted = await audit(sessions('sessionB'))
  assert.deepEqual(accounted.workflow.usage, { uncached_input: 80, cached_input: 20, output: 15, total: 115 })
  assert.equal(accounted.native_chain_comparison.token_change.saved, 40)
  assert.equal((await audit(sessions('sessionA'))).native_chain_comparison.token_change, null)

})

test('daily-change reaudits the archived native baseline and reports chain timing separately from delivery', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wos-daily-comparison-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const put = (name, value) => writeFile(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value))
  const sha = contents => createHash('sha256').update(contents).digest('hex')
  const at = minute => Date.UTC(2026, 10, 22, 1, minute)
  const iso = minute => new Date(at(minute)).toISOString()
  const archived = 'snapshots/previous-published-chain.json'
  const scripts = join(dir, 'wos4-artifacts/scripts')
  const task = arm => 'wos4-artifacts/tasks/' + arm
  await mkdir(scripts, { recursive: true })
  await writeFile(join(scripts, 'wos4'), `#!/usr/bin/env node
const args = process.argv.slice(2);
const {readFileSync} = require('node:fs');
const {createHash} = require('node:crypto');
const take = flag => args[args.indexOf(flag)+1];
const task = take('--task');
if (args.slice(0,2).join(' ') !== 'lint business-chain' || take('--through') !== 'frontend') process.exit(32);
const path = take('--manifest');
if (args.includes('--manifest')) {
  const bytes = readFileSync(task+'/'+path);
  const sha256 = take('--manifest-sha256');
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) {
    console.log(JSON.stringify({reason:'business_chain_archived_manifest_evidence_drift'}));
    process.exit(1);
  }
  console.log(JSON.stringify({...JSON.parse(bytes),manifest:{path,sha256}}));
} else console.log(readFileSync(task+'/current-audit.json', 'utf8'));
`, { mode: 0o755 })

  function audit(arm, prior = false) {
    const version = prior ? 7 : 9
    const ordinal = n => at(prior ? n - 20 : n)
    const method = { name: 'IQueryWorkOrders', sourceSha256: sha('query-' + (prior ? 'old' : 'new')) }
    const methods = [method, { name: 'IGetWorkOrder', sourceSha256: sha('unchanged') }]
    const backend = { id: arm + '-id', guid: arm + '-calculation' }
    const table = { definitionOrigin: 'existing-reopened-table', table: { guid: arm + '-table', id: null }, model: { guid: arm + '-model' },
      object: { guid: arm + '-object', id: arm + '-object-id' }, spacetime: { guid: arm + '-space', id: arm + '-space-id' },
      startedAt: at(-70), endedAt: ordinal(1) }
    const selftest = { backend, methods: methods.map(source => ({ ...source, startedAt: ordinal(2), endedAt: ordinal(4) })),
      startedAt: ordinal(2), endedAt: ordinal(4) }
    const release = { backend, runId: `${arm}-update-${version}`, project: { guid: arm + '-project', rootRepositoryGuid: arm + '-root' },
      instance: { guid: `${arm}-instance-${version}`, name: 'WorkOrderValidation_' + arm }, model: { versionGuid: `${arm}-parent-${version}` },
      runtime: { name: 'IWorkOrderService@WorkOrderValidation_' + arm, guid: `${arm}-app-${version}`, modelVersion: version + 1 },
      fuVersion: version, startedAt: ordinal(5), endedAt: ordinal(10), methods }
    // Mirroring native evidence, wire starts can use Unix seconds or milliseconds and renders use ISO offsets with microseconds.
    const isoNative = (minute) => new Date(ordinal(minute)).toISOString().replace('000Z', '000527+00:00')
    const frontend = { page: { fileId: arm + '-file-id', fileGuid: arm + '-file' },
      endedAt: isoNative(17), calls: [{ method: 'IGetWorkOrder', startedAt: ordinal(16), endedAt: isoNative(17) },
        { method: 'IQueryWorkOrders', startedAt: (ordinal(11) + 53) / 1000, endedAt: isoNative(14) }] }
    return { status: 'verified', task: task(arm), through: 'frontend', highestVerifiedStage: 'frontend',
      nativeWindow: { startedAt: at(-70), endedAt: frontend.endedAt },
      stages: Object.entries({ table, selftest, release, frontend }).map(([stage, facts]) => ({ stage, facts, status: 'verified' })) }
  }
  async function fixture(arm, current = audit(arm), baseline = audit(arm, true)) {
    await mkdir(join(dir, task(arm), 'snapshots'), { recursive: true })
    const frozen = JSON.stringify(baseline)
    await put(`${task(arm)}/${archived}`, frozen)
    await put(`${task(arm)}/current-audit.json`, current)
    await put('shared', 'both arms receive the same fixtures')
    await put('instructions', 'same daily change request')
    const stages = {}
    for (const stage of ['frontend', 'backend', 'integration']) {
      const evidence = `${arm}-${stage}`
      await put(evidence, evidence)
      stages[stage] = { instruction_received_at: iso(0), verified_at: iso(17), evidence,
        status: 'passed', evidence_sha256: sha(evidence) }
    }
    return { arm: arm === 'A' ? 'legacy' : 'workflow', copy: arm, wos_task: task(arm), trial_kind: 'daily-change',
      baseline_manifest: { path: archived, sha256: sha(frozen) }, model: 'gpt-6.2-sol', effort: 'high',
      instruction_received_at: iso(0), verified_at: iso(arm === 'A' ? 21 : 19), task_instruction: 'instructions', shared_manifest: 'shared', stages }
  }
  const facts = (gate, stage) => gate.stages.find(entry => entry.stage === stage).facts
  function withEdits(gate, prior) {
    const before = facts(prior, 'release').methods[0], after = facts(gate, 'release').methods[0]
    after.edit = { startedAt: at(0) + 17, endedAt: at(1), beforeSha256: before.sourceSha256, afterSha256: after.sourceSha256 }
    const page = facts(gate, 'frontend')
    page.edit = { action: 'revise-behavior', startedAt: iso(2), endedAt: at(9),
      beforeSha256: sha('previous page bytes'), afterSha256: sha('new page bytes') }
    return { backend: after.edit, frontend: page.edit }
  }
  const show = async entry => {
    await put('timing', entry)
    return deliveryTiming(join(dir, 'timing'), dir, at(24))
  }
  const a = await fixture('A'), b = await fixture('B')
  const timing = await show(b)
  assert.equal(timing.business.verified, true)
  assert.deepEqual(timing.business.baseline_manifest, b.baseline_manifest)
  assert.deepEqual(timing.business.release_versions, { before: { fu: 7, runtime: 8 }, after: { fu: 9, runtime: 10 } })
  assert.deepEqual(timing.business.changed_methods, ['IQueryWorkOrders'])
  assert.equal(timing.business.first_native_action_at, at(2))
  assert.equal(timing.business.last_native_action_at, at(17))
  assert.equal(timing.business.baseline_verified_at, at(-3))
  assert.deepEqual(timing.business.native_windows.frontend_calls, { started_at: at(11) + 53, ended_at: at(17) })
  assert.deepEqual(timing.native_chain, { scope: 'published-backend-and-native-page-call', completed: true,
    elapsed_minutes: 19, verified_minutes: 19, over_target: false })
  assert.equal(timing.completed, false)
  assert.equal(timing.verified_minutes, null)
  assert.equal(timing.target_max_minutes, 20)
  assert.deepEqual(timing.user_delivery.missing_evidence, ['backend_source_edit_during_trial', 'frontend_page_edit_during_trial', 'blue_client_release_and_live_call'])

  await put('old', a)
  await put('new', b)
  const comparison = await compare(join(dir, 'old'), join(dir, 'new'), dir)
  assert.equal(comparison.matched, true)
  assert.equal(comparison.completed, false)
  assert.equal(comparison.full_delivery, null)
  assert.equal(comparison.elapsed_ms_change, null)
  assert.equal(comparison.native_chain_comparison.completed, true)
  assert.equal(comparison.native_chain_comparison.elapsed_ms_change.saved, 120000)
  assert.equal(comparison.native_chain_comparison.stage_changes.selftest.saved, 0)
  assert.equal(comparison.native_chain_comparison.delivery.legacy.within_20_minutes, false)
  assert.equal(comparison.native_chain_comparison.delivery.workflow.within_20_minutes, true)
  for (const arm of ['B', 'A']) {
    const cross = audit(arm)
    facts(cross, 'release').runtime.spacetimeGuid = arm + '-app-space'
    facts(cross, 'frontend').crossSpacetime = { appSpacetimeGuid: arm + '-app-space',
      dataSpacetimeGuid: 'shared-data-space', objectGuid: arm + '-data-object' }
    await fixture(arm, cross)
    const unmatched = await compare(join(dir, 'old'), join(dir, 'new'), dir)
    assert.equal(unmatched.legacy.business.verified && unmatched.workflow.business.verified, true)
    assert.equal(unmatched.native_chain_comparison.completed, false)
  }
  await fixture('A')
  await fixture('B')
  await put('new', { ...b, trial_kind: 'from-scratch' })
  const mixed = await compare(join(dir, 'old'), join(dir, 'new'), dir)
  assert.equal(mixed.matched, false)
  assert.equal(mixed.reason, 'trial_kind_mismatch')
  assert.equal(mixed.native_chain_comparison, undefined)

  const reused = await show({ ...b, trial_kind: 'from-scratch' })
  assert.equal(reused.business.reason, 'from_scratch_table_creation_unverified')
  const missing = await show({ ...b, baseline_manifest: undefined })
  assert.equal(missing.business.reason, 'daily_baseline_manifest_required')
  const tampered = await show({ ...b, baseline_manifest: { ...b.baseline_manifest, sha256: sha('wrong') } })
  assert.equal(tampered.business.reason, 'daily_baseline_chain_unverified')
  assert.equal(tampered.business.chain_reason, 'business_chain_archived_manifest_evidence_drift')

  const edited = audit('B'), baseline = audit('B', true)
  const proofs = withEdits(edited, baseline)
  const noBaselineContent = await show(await fixture('B', edited, baseline))
  assert.equal(noBaselineContent.business.edit_evidence.frontend.baseline_content_matched, null)
  facts(baseline, 'frontend').edit = { action: 'revise-text', startedAt: at(-14), endedAt: at(-12),
    beforeSha256: sha('original page bytes'), afterSha256: proofs.frontend.beforeSha256 }
  const evidence = await show(await fixture('B', edited, baseline))
  assert.equal(evidence.completed, false)
  assert.equal(evidence.native_chain.completed, true)
  assert.deepEqual(evidence.user_delivery.missing_evidence, ['blue_client_release_and_live_call'])
  assert.equal(evidence.business.first_native_action_at, at(0) + 17)
  assert.equal(evidence.business.edit_evidence.frontend.baseline_content_matched, true)
  assert.equal(evidence.business.edit_evidence.backend[0].before_sha256, proofs.backend.beforeSha256)

  function addBlueProof(gate, version, deployedAt) {
    const page = facts(gate, 'frontend')
    const captureIds = page.calls.map((call, index) => (call.captureId = 'capture-' + version + '-' + index))
    page.blueClientDelivery = { status: 'verified-deployed-calls', clientGuid: 'B-client',
      leafGuid: 'B-client-leaf', fileGuid: page.page.fileGuid, releaseSha256: sha('release-' + version),
      clientPackageVersion: version, sourceVersion: version + 4, captureIds, openedForEveryCall: true,
      deploymentStartedAt: deployedAt - 1000, deployedAt, verifiedAt: page.endedAt }
    return page.blueClientDelivery
  }
  // 桌面冷开、部署版本及调用票一起决定整轮是否完成。
  const priorBlue = addBlueProof(baseline, 3, at(-10))
  const currentBlue = addBlueProof(edited, 4, at(10))
  assert.equal((await show(await fixture('B', edited, baseline))).completed, true)
  currentBlue.openedForEveryCall = false
  assert.deepEqual((await show(await fixture('B', edited, baseline))).user_delivery.missing_evidence,
    ['blue_client_desktop_open'])
  currentBlue.openedForEveryCall = true
  currentBlue.clientPackageVersion = priorBlue.clientPackageVersion
  assert.deepEqual((await show(await fixture('B', edited, baseline))).user_delivery.missing_evidence,
    ['blue_client_daily_deployment_from_verified_baseline'])
  currentBlue.clientPackageVersion = 4
  currentBlue.captureIds = ['wrong-capture', currentBlue.captureIds[1]]
  assert.equal((await show(await fixture('B', edited, baseline))).business.reason,
    'blue_client_delivery_inconsistent')

  for (const [reason, change] of [
    ['daily_table_identity_changed', gate => { facts(gate, 'table').object.guid = 'other-object' }],
    ['daily_spacetime_identity_changed', gate => { facts(gate, 'table').spacetime.guid = 'other-space' }],
    ['daily_calculation_identity_changed', gate => { facts(gate, 'selftest').backend.guid = 'other-backend' }],
    ['daily_project_identity_changed', gate => { facts(gate, 'release').project.guid = 'other-project' }],
    ['daily_page_identity_changed', gate => { facts(gate, 'frontend').page.fileGuid = 'other-page' }],
    ['daily_method_source_unchanged', (gate, prior) => { facts(gate, 'release').methods = facts(prior, 'release').methods }],
    ['daily_release_version_not_advanced', gate => { facts(gate, 'release').runtime.modelVersion = 8 }],
    ['daily_selftest_outside_trial', gate => { facts(gate, 'selftest').startedAt = at(-2) }],
    ['daily_released_method_selftest_unverified', gate => { facts(gate, 'selftest').methods[0].startedAt = at(-2) }],
    ['daily_release_outside_trial', gate => { facts(gate, 'release').startedAt = at(3) }],
    ['daily_frontend_call_timing_unverified', gate => { delete facts(gate, 'frontend').calls[0].startedAt }],
    ['daily_frontend_calls_outside_trial', gate => { facts(gate, 'frontend').calls[0].startedAt = at(8) }],
    ['daily_changed_method_call_missing', gate => { facts(gate, 'frontend').calls = facts(gate, 'frontend').calls.slice(0, 1) }],
    ['daily_baseline_not_before_trial', (_, prior) => { facts(prior, 'table').endedAt = at(1) }],
    ['daily_backend_edit_hash_mismatch', (gate, prior) => { withEdits(gate, prior).backend.beforeSha256 = sha('other baseline') }],
    ['daily_backend_edit_hash_mismatch', (gate, prior) => { withEdits(gate, prior).backend.afterSha256 = sha('not the released bytes') }],
    ['daily_backend_edit_outside_trial', (gate, prior) => { withEdits(gate, prior).backend.startedAt = at(-1) }],
    ['daily_backend_edit_outside_trial', (gate, prior) => { withEdits(gate, prior).backend.endedAt = at(3) }],
    ['daily_frontend_edit_hash_mismatch', (gate, prior) => {
      withEdits(gate, prior)
      facts(prior, 'frontend').edit = { afterSha256: sha('different cold page') }
    }],
    ['daily_frontend_edit_outside_trial', (gate, prior) => { withEdits(gate, prior).frontend.endedAt = at(15) }]
  ]) {
    const current = audit('B'), prior = audit('B', true)
    change(current, prior)
    const bad = await show(await fixture('B', current, prior))
    assert.equal(bad.business.reason, reason)
    assert.equal(bad.native_chain.completed, false)
  }
})
