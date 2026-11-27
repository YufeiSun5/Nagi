import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { trialUsage } from './wos-desktop-trial-usage.mjs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const stages = ['frontend', 'backend', 'integration']
const natural = value => Number.isSafeInteger(value) && value >= 0

// Each Codex exec stream covers one fresh, single-turn invocation. Include separate streams for every retry and subagent.
export function measuredUsage(streams) {
  if (!streams.length) return null
  const threads = new Set()
  const totals = { uncached_input: 0, cached_input: 0, output: 0 }
  for (const events of streams) {
    const started = events.filter(event => event.type === 'thread.started')
    const turns = events.filter(event => event.type === 'turn.completed')
    if (started.length !== 1 || !started[0].thread_id || threads.has(started[0].thread_id) ||
        turns.length !== 1 || events.filter(e => e.type === 'turn.started').length !== 1 ||
        events.some(e => e.type === 'turn.failed')) return null
    threads.add(started[0].thread_id)
    const u = turns[0].usage
    if (!u || ![u.input_tokens, u.cached_input_tokens, u.output_tokens].every(natural) ||
        u.cached_input_tokens > u.input_tokens) return null
    totals.uncached_input += u.input_tokens - u.cached_input_tokens
    totals.cached_input += u.cached_input_tokens
    totals.output += u.output_tokens
  }
  return { ...totals, total: totals.uncached_input + totals.cached_input + totals.output }
}

const runHost = promisify(execFile)
const defaultWos = fileURLToPath(new URL('../../WOS4.5VSY/', import.meta.url))
const phases = ['table', 'selftest', 'release', 'frontend']
const trialKind = run => run.trial_kind === undefined ? 'from-scratch' : run.trial_kind
const validTrialKind = kind => kind === 'from-scratch' || kind === 'daily-change'
const targetMinutes = kind => kind === 'daily-change' ? 20 : 25
const nativeChainScope = 'published-backend-and-native-page-call'
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const text = value => typeof value === 'string' && value.length > 0

function userDelivery(kind, businesses) {
  const missing_evidence = []
  if (kind === 'daily-change') {
    if (!businesses.every(business => business.verified && business.edit_evidence.backend.length === business.changed_methods.length)) {
      missing_evidence.push('backend_source_edit_during_trial')
    }
    if (!businesses.every(business => business.verified && business.edit_evidence.frontend)) {
      missing_evidence.push('frontend_page_edit_during_trial')
    }
  }
  if (!businesses.every(business => business.verified && business.blue_client)) {
    missing_evidence.push('blue_client_release_and_live_call')
  } else {
    if (!businesses.every(business => business.blue_client.opened)) missing_evidence.push('blue_client_desktop_open')
    if (kind === 'daily-change' && !businesses.every(business => business.blue_client.upgraded_baseline)) {
      missing_evidence.push('blue_client_daily_deployment_from_verified_baseline')
    }
    if (kind === 'from-scratch' && !businesses.every(business => business.frontend_created_during_trial)) {
      missing_evidence.push('frontend_page_creation_during_trial')
    }
  }
  return { completed: missing_evidence.length === 0, missing_evidence }
}

function blueDelivery(frontend, baseline, start, end) {
  const proof = frontend?.blueClientDelivery
  if (proof === undefined) return null
  const calls = frontendWindow(frontend)
  const captures = Array.isArray(frontend.calls) ? frontend.calls.map(call => call.captureId) : []
  const from = nativeMillis(proof.deploymentStartedAt), deployed = nativeMillis(proof.deployedAt)
  if (!calls || proof.status !== 'verified-deployed-calls' || !text(proof.clientGuid) || !text(proof.leafGuid) ||
      proof.fileGuid !== frontend.page?.fileGuid || !digest(proof.releaseSha256) ||
      ![proof.clientPackageVersion, proof.sourceVersion].every(value => natural(value) && value > 0) ||
      !Array.isArray(proof.captureIds) || proof.captureIds.length !== captures.length ||
      !captures.every((id, i) => text(id) && id === proof.captureIds[i]) || new Set(captures).size !== captures.length ||
      !(from <= deployed && deployed <= calls.first && calls.last === nativeMillis(proof.verifiedAt) && calls.last <= end)) {
    return { reason: 'blue_client_delivery_inconsistent' }
  }
  const before = baseline?.blueClientDelivery
  const upgraded = before?.status === 'verified-deployed-calls' && nativeMillis(before.verifiedAt) < start &&
    before.clientGuid === proof.clientGuid && before.leafGuid === proof.leafGuid && before.fileGuid === proof.fileGuid &&
    before.clientPackageVersion < proof.clientPackageVersion && before.sourceVersion < proof.sourceVersion &&
    start <= from && nativeMillis(frontend.edit?.endedAt) <= from
  return { client_guid: proof.clientGuid, leaf_guid: proof.leafGuid, package_version: proof.clientPackageVersion,
    source_version: proof.sourceVersion, opened: proof.openedForEveryCall === true,
    upgraded_baseline: Boolean(upgraded), deployment_started_at: from, deployed_at: deployed }
}

function nativeMillis(value) {
  if (typeof value === 'number' && value >= 1e9 && value < 1e13) {
    return Math.trunc(value < 1e10 ? value * 1000 : value)
  }
  return typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN
}

async function verifyBusinessChain(task, wosRoot, manifest) {
  const args = ['lint', 'business-chain', '--task', task, '--through', 'frontend']
  if (manifest) args.push('--manifest', manifest.path, '--manifest-sha256', manifest.sha256)
  let gate
  try {
    const reply = await runHost(resolve(wosRoot, 'wos4-artifacts/scripts/wos4'), args,
      { cwd: wosRoot, timeout: 30000, maxBuffer: 2 * 1024 * 1024 })
    try { gate = JSON.parse(reply.stdout) } catch { return { reason: 'business_chain_invalid_reply' } }
  } catch (error) {
    let reason = 'business_chain_unavailable'
    try { reason = JSON.parse(error.stdout).reason || reason } catch {}
    return { reason }
  }
  if (gate?.task !== task || gate.status !== 'verified' || gate.through !== 'frontend' ||
      gate.highestVerifiedStage !== 'frontend' || !Array.isArray(gate.stages) || gate.stages.length !== phases.length ||
      !phases.every((name, i) => gate.stages[i]?.stage === name && gate.stages[i]?.status === 'verified')) {
    return { reason: gate?.reason || 'business_chain_incomplete' }
  }
  if (manifest && (gate.manifest?.path !== manifest.path || gate.manifest?.sha256 !== manifest.sha256)) {
    return { reason: 'business_chain_archived_manifest_receipt_mismatch' }
  }
  const [table, selftest, release, frontend] = gate.stages.map(stage => stage.facts)
  return { table, selftest, release, frontend, first: nativeMillis(gate.nativeWindow?.startedAt) }
}

function methodSources(methods) {
  if (!Array.isArray(methods) || !methods.length || !methods.every(method => text(method?.name) && digest(method.sourceSha256))) {
    return undefined
  }
  const byName = new Map(methods.map(method => [method.name, method]))
  return byName.size === methods.length ? byName : undefined
}

function frontendWindow(stage) {
  if (!Array.isArray(stage?.calls) || !stage.calls.length) return undefined
  const events = stage.calls.map(call => [nativeMillis(call?.startedAt), nativeMillis(call?.endedAt)])
  if (!events.every(([start, end]) => Number.isFinite(start) && start <= end)) return undefined
  const first = Math.min(...events.map(([start]) => start))
  const last = Math.max(...events.map(([, end]) => end))
  return last === nativeMillis(stage.endedAt) ? { first, last } : undefined
}

function timedEdit(edit, kind, from, to, before, after) {
  const expected = [edit?.beforeSha256, edit?.afterSha256]
  if (!expected.every(digest) || expected[0] === expected[1] ||
      (before !== undefined && expected[0] !== before) || (after !== undefined && expected[1] !== after)) {
    return { reason: `daily_${kind}_edit_hash_mismatch` }
  }
  const start = nativeMillis(edit.startedAt), end = nativeMillis(edit.endedAt)
  if (!(from <= start && start <= end && end <= to)) return { reason: `daily_${kind}_edit_outside_trial` }
  return { started_at: start, ended_at: end, before_sha256: expected[0], after_sha256: expected[1] }
}

function dailyChange(baseline, current, start, end) {
  // The deployment and App may get new GUIDs. Compare their logical placement and the persistent targets.
  const identities = ({ table, selftest, release, frontend }) => ({
    table: [table?.model?.guid, table?.table?.guid, table?.object?.id, table?.object?.guid],
    spacetime: [table?.spacetime?.id, table?.spacetime?.guid],
    calculation: [selftest?.backend?.id, selftest?.backend?.guid],
    project: [release?.project?.guid, release?.project?.rootRepositoryGuid, release?.instance?.name, release?.runtime?.name],
    page: [frontend?.page?.fileId, frontend?.page?.fileGuid]
  })
  const before = identities(baseline), after = identities(current)
  for (const [target, fields] of Object.entries(before)) {
    if (!fields.every(text) || !after[target].every(text)) return { reason: `daily_${target}_identity_unverified` }
    if (!fields.every((value, i) => value === after[target][i])) return { reason: `daily_${target}_identity_changed` }
  }

  const baselineCalls = frontendWindow(baseline.frontend)
  const baselineTableEnd = nativeMillis(baseline.table?.endedAt)
  const baselineTestEnd = nativeMillis(baseline.selftest?.endedAt)
  const baselineReleaseStart = nativeMillis(baseline.release?.startedAt)
  const baselineReleased = nativeMillis(baseline.release?.endedAt)
  if (!baselineCalls || !Number.isFinite(baseline.first) || !(baseline.first <= baselineTableEnd &&
      baseline.first <= baselineTestEnd && baselineTestEnd <= baselineReleaseStart && baselineReleaseStart <= baselineReleased &&
      baselineReleased <= baselineCalls.first)) {
    return { reason: 'daily_baseline_timing_unverified' }
  }
  if (!(Math.max(baselineTableEnd, baselineCalls.last) < start)) return { reason: 'daily_baseline_not_before_trial' }

  const releasedBefore = methodSources(baseline.release?.methods), released = methodSources(current.release?.methods)
  const tested = methodSources(current.selftest?.methods)
  if (!releasedBefore || !released || !tested) return { reason: 'daily_method_sources_unverified' }
  const changed = [...released].filter(([name, method]) => releasedBefore.has(name) &&
    releasedBefore.get(name).sourceSha256 !== method.sourceSha256).map(([name]) => name).sort()
  if (!changed.length) return { reason: 'daily_method_source_unchanged' }

  const oldRelease = baseline.release, release = current.release
  const versions = [oldRelease.fuVersion, release.fuVersion, oldRelease.runtime?.modelVersion, release.runtime?.modelVersion]
  if (!versions.every(value => natural(value) && value > 0) ||
      ![oldRelease.model?.versionGuid, release.model?.versionGuid, oldRelease.runId, release.runId].every(text)) {
    return { reason: 'daily_release_version_unverified' }
  }
  if (release.fuVersion <= oldRelease.fuVersion || release.runtime.modelVersion <= oldRelease.runtime.modelVersion ||
      release.model.versionGuid === oldRelease.model.versionGuid || release.runId === oldRelease.runId) {
    return { reason: 'daily_release_version_not_advanced' }
  }

  const testedFrom = nativeMillis(current.selftest.startedAt), testedTo = nativeMillis(current.selftest.endedAt)
  if (!(start <= testedFrom && testedFrom <= testedTo && testedTo <= end)) return { reason: 'daily_selftest_outside_trial' }
  for (const [name, method] of released) {
    const test = tested.get(name)
    const from = nativeMillis(test?.startedAt), to = nativeMillis(test?.endedAt)
    if (test?.sourceSha256 !== method.sourceSha256 || !(testedFrom <= from && from <= to && to <= testedTo)) {
      return { reason: 'daily_released_method_selftest_unverified', method: name }
    }
  }
  const releasedFrom = nativeMillis(release.startedAt), releasedTo = nativeMillis(release.endedAt)
  if (!(testedTo <= releasedFrom && releasedFrom <= releasedTo && releasedTo <= end)) return { reason: 'daily_release_outside_trial' }
  const calls = frontendWindow(current.frontend)
  if (!calls) return { reason: 'daily_frontend_call_timing_unverified' }
  if (!(releasedTo <= calls.first && calls.last <= end)) return { reason: 'daily_frontend_calls_outside_trial' }
  if (!changed.every(name => current.frontend.calls.some(call => call.method === name))) {
    return { reason: 'daily_changed_method_call_missing' }
  }
  const backend = []
  for (const name of changed) {
    const method = released.get(name)
    if (method.edit === undefined) continue
    const proof = timedEdit(method.edit, 'backend', start, nativeMillis(tested.get(name).startedAt),
      releasedBefore.get(name).sourceSha256, method.sourceSha256)
    if (proof.reason) return { reason: proof.reason, method: name }
    backend.push({ method: name, ...proof })
  }
  let frontend = null
  if (current.frontend.edit !== undefined) {
    const priorContent = baseline.frontend.edit?.afterSha256
    const proof = timedEdit(current.frontend.edit, 'frontend', start, calls.first, priorContent)
    if (proof.reason) return proof
    if (!text(current.frontend.edit.action)) return { reason: 'daily_frontend_edit_action_unverified' }
    frontend = { action: current.frontend.edit.action, ...proof, baseline_content_matched: priorContent === undefined ? null : true }
  }
  const first = Math.min(testedFrom, frontend?.started_at ?? testedFrom, ...backend.map(edit => edit.started_at))
  return { first_native_action_at: first, last_native_action_at: calls.last,
    baseline_verified_at: baselineCalls.last, changed_methods: changed,
    edit_evidence: { backend, frontend },
    native_windows: { selftest: { started_at: testedFrom, ended_at: testedTo },
      release: { started_at: releasedFrom, ended_at: releasedTo },
      frontend_calls: { started_at: calls.first, ended_at: calls.last } },
    release_versions: { before: { fu: oldRelease.fuVersion, runtime: oldRelease.runtime.modelVersion },
      after: { fu: release.fuVersion, runtime: release.runtime.modelVersion } } }
}

async function verifyBusinessRun(run, wosRoot) {
  const task = run.wos_task
  if (typeof task !== 'string' || !/^wos4-artifacts\/tasks\/[^./\\][^/\\]*$/u.test(task)) {
    return { verified: false, reason: 'business_task_required' }
  }
  const fail = (reason, details) => ({ verified: false, task, reason, ...details })
  const kind = trialKind(run)
  if (!validTrialKind(kind)) return fail('trial_kind_invalid')
  const manifest = run.baseline_manifest
  let baseline
  if (kind === 'daily-change') {
    if (typeof manifest?.path !== 'string' || !/^snapshots\/(?:[^/\\]+\/)*[^/\\]+\.json$/u.test(manifest.path) ||
        manifest.path.split('/').some(segment => segment === '.' || segment === '..') || !digest(manifest.sha256)) {
      return fail('daily_baseline_manifest_required')
    }
    baseline = await verifyBusinessChain(task, wosRoot, manifest)
    if (baseline.reason) return fail('daily_baseline_chain_unverified', { chain_reason: baseline.reason })
  }
  const current = await verifyBusinessChain(task, wosRoot)
  if (current.reason) return fail(current.reason)
  const { table, selftest, release, frontend } = current
  const ids = [table?.table?.guid, selftest?.backend?.guid, release?.instance?.guid]
  if (frontend?.crossSpacetime) {
    const { appSpacetimeGuid, dataSpacetimeGuid, objectGuid } = frontend.crossSpacetime
    if (appSpacetimeGuid !== release.runtime?.spacetimeGuid || appSpacetimeGuid === dataSpacetimeGuid ||
        ![appSpacetimeGuid, dataSpacetimeGuid, objectGuid].every(text)) return fail('cross_spacetime_identity_unverified')
    ids.push(dataSpacetimeGuid, objectGuid)
  }
  if (!ids.every(text)) return fail('business_objects_unverified')
  const start = Date.parse(run.instruction_received_at), end = Date.parse(run.verified_at)
  const blue_client = blueDelivery(frontend, baseline?.frontend, start, end)
  if (blue_client?.reason) return fail(blue_client.reason)
  if (blue_client) ids.push(blue_client.client_guid, blue_client.leaf_guid)
  if (baseline) {
    const check = dailyChange(baseline, current, start, end)
    if (check.reason) return fail(check.reason, check.method ? { method: check.method } : undefined)
    ids.push(table.spacetime.guid, release.project.guid, frontend.page.fileGuid)
    return { verified: true, task, ids, blue_client, baseline_manifest: { path: manifest.path, sha256: manifest.sha256 }, ...check }
  }
  if (table.definitionOrigin === 'existing-reopened-table') return fail('from_scratch_table_creation_unverified')
  const first = current.first, last = nativeMillis(frontend?.endedAt)
  if (!(start <= first && first <= last && last <= end)) return fail('business_actions_outside_trial')
  const creation = frontend?.creation
  const frontend_created_during_trial = Boolean(creation && blue_client &&
    creation.page?.fileGuid === frontend.page.fileGuid && start <= nativeMillis(creation.startedAt) &&
    nativeMillis(creation.reopenedAt) <= blue_client.deployment_started_at)
  return { verified: true, task, ids, blue_client, frontend_created_during_trial,
    first_native_action_at: first, last_native_action_at: last }
}

export async function deliveryTiming(file, wosRoot = defaultWos, now = Date.now()) {
  const run = JSON.parse(await readFile(file, 'utf8'))
  const start = Date.parse(run.instruction_received_at)
  if (!Number.isFinite(start) || !Number.isFinite(now) || start > now) throw Error('invalid_instruction_time')
  const business = await verifyBusinessRun(run, wosRoot)
  const end = Date.parse(run.verified_at)
  const complete = business.verified && Number.isFinite(end) && start <= end && end <= now
  const kind = trialKind(run)
  const target = targetMinutes(kind)
  const timing = (completed) => {
    const minutes = ((completed ? end : now) - start) / 60000
    return { completed, elapsed_minutes: minutes, verified_minutes: completed ? minutes : null, over_target: minutes > target }
  }
  const native_chain = { scope: nativeChainScope, ...timing(complete) }
  const user_delivery = userDelivery(kind, [business])
  return { ...timing(complete && user_delivery.completed), target_max_minutes: target, business, native_chain, user_delivery }
}

async function summarize(file, wosRoot) {
  const path = resolve(file)
  const run = JSON.parse(await readFile(path, 'utf8'))
  const business = await verifyBusinessRun(run, wosRoot)
  const bytes = key => readFile(resolve(dirname(path), key))
  const streams = await Promise.all((run.codex_streams ?? []).map(async name => {
    const raw = await bytes(name)
    return raw.toString().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
  }))
  const elapsed = (a, b) => {
    const start = Date.parse(a), end = Date.parse(b)
    return Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : null
  }
  const measurements = {}
  const proofs = new Set()
  let verified = true
  for (const stage of stages) {
    const record = run.stages?.[stage]
    const t = elapsed(record?.instruction_received_at, record?.verified_at)
    const proof = record?.evidence ? await bytes(record.evidence) : null
    const passed = Boolean(record?.status === 'passed' && t !== null && proof?.length &&
      hash(proof) === record.evidence_sha256 && !proofs.has(record.evidence_sha256))
    if (passed) proofs.add(record.evidence_sha256)
    verified &&= passed
    measurements[stage] = { status: passed ? 'passed' : 'unverified', ms: passed ? t : null }
  }
  const wall = elapsed(run.instruction_received_at, run.verified_at)
  const inside = stages.every(stage => {
    const entry = run.stages?.[stage]
    return elapsed(run.instruction_received_at, entry?.instruction_received_at) !== null &&
      elapsed(entry?.verified_at, run.verified_at) !== null
  })
  let usage = run.all_codex_invocations_accounted === true ? measuredUsage(streams) : null
  const sessionIds = streams.flat().filter(event => event.type === 'thread.started').map(event => event.thread_id)
  let countBasis = 'MCP tool calls'
  let calls = streams.flat().filter(e => e.type === 'item.completed' && e.item?.type === 'mcp_tool_call').length
  if (run.desktop_sessions?.length && run.all_codex_invocations_accounted === true) {
    if (streams.length) throw Error('mixed_accounting_sources_for_one_arm')
    calls = 0
    countBasis = 'desktop function tool dispatches'
    const totals = { uncached_input: 0, cached_input: 0, output: 0, total: 0 }
    const recorded = await Promise.all(run.desktop_sessions.map(async ({ file, session_id }) => {
      const source = createReadStream(resolve(dirname(path), file))
      try {
        return await trialUsage(createInterface({ input: source, crlfDelay: Infinity }), session_id)
      } finally {
        source.destroy()
      }
    }))
    for (const entry of recorded) {
      if (sessionIds.includes(entry.session_id) || entry.model !== run.model || entry.effort !== run.effort) {
        throw Error('desktop_trial_session_mismatch')
      }
      sessionIds.push(entry.session_id)
      for (const key of Object.keys(totals)) totals[key] += entry.usage[key]
      calls += entry.recorded_function_tool_dispatches
    }
    usage = totals
  }
  return { arm: run.arm, copy: run.copy, model: run.model, effort: run.effort, trial_kind: trialKind(run),
    timing_scope: nativeChainScope,
    shared_sha256: hash(await bytes(run.shared_manifest)), task_sha256: hash(await bytes(run.task_instruction)),
    stages: measurements, business, evidence_hashes: [...proofs], ms: verified && inside && business.verified ? wall : null,
    usage, session_ids: sessionIds, tool_count_basis: countBasis, tool_calls: usage ? calls : null,
    rework: natural(run.rework) ? run.rework : null }
}

export async function compare(oldFile, newFile, wosRoot = defaultWos) {
  const [legacy, workflow] = await Promise.all([summarize(oldFile, wosRoot), summarize(newFile, wosRoot)])
  const sameStart = legacy.trial_kind === workflow.trial_kind
  const validStart = sameStart && validTrialKind(legacy.trial_kind)
  const matched = validStart && legacy.arm === 'legacy' && workflow.arm === 'workflow' &&
    typeof legacy.copy === 'string' && legacy.copy.length > 0 && typeof workflow.copy === 'string' &&
    workflow.copy.length > 0 && legacy.copy !== workflow.copy &&
    ['model', 'effort', 'shared_sha256', 'task_sha256'].every(key => legacy[key] && legacy[key] === workflow[key])
  const distinctEvidence = !legacy.evidence_hashes.some(digest => workflow.evidence_hashes.includes(digest))
  const independentSessions = !legacy.session_ids.some(id => workflow.session_ids.includes(id))
  const independentCopies = legacy.business.verified && workflow.business.verified &&
    legacy.business.task !== workflow.business.task && legacy.business.ids.length === workflow.business.ids.length &&
    legacy.business.ids.every(id => !workflow.business.ids.includes(id))
  const chainCompleted = Boolean(matched && independentCopies && distinctEvidence && legacy.ms > 0 && workflow.ms > 0)
  const delta = (before, after) => ({ saved: before - after, percent: before ? 100 * (before - after) / before : null })
  const stage_changes = Object.fromEntries(stages.map(stage => {
    const a = legacy.stages[stage].ms, b = workflow.stages[stage].ms
    return [stage, chainCompleted && a > 0 && b !== null ? delta(a, b) : null]
  }))
  const maxMinutes = validStart ? targetMinutes(legacy.trial_kind) : null
  const target = ms => ms === null ? null : { minutes: ms / 60000, [`within_${maxMinutes}_minutes`]: ms <= maxMinutes * 60000 }
  const delivery = chainCompleted ? { legacy: target(legacy.ms), workflow: target(workflow.ms) } : null
  const metrics = { stage_changes,
    elapsed_ms_change: chainCompleted ? delta(legacy.ms, workflow.ms) : null,
    token_change: chainCompleted && independentSessions && legacy.usage && workflow.usage ? delta(legacy.usage.total, workflow.usage.total) : null,
    tool_call_change: chainCompleted && independentSessions && legacy.tool_count_basis === workflow.tool_count_basis && legacy.tool_calls !== null && workflow.tool_calls !== null ?
      delta(legacy.tool_calls, workflow.tool_calls) : null }
  const daily = sameStart && legacy.trial_kind === 'daily-change'
  const nativeStageChanges = chainCompleted && daily ? Object.fromEntries(Object.entries(legacy.business.native_windows).map(([stage, before]) => {
    const after = workflow.business.native_windows[stage]
    return [stage, delta(before.ended_at - before.started_at, after.ended_at - after.started_at)]
  })) : null
  const user_delivery = userDelivery(sameStart ? legacy.trial_kind : undefined, [legacy.business, workflow.business])
  const completed = chainCompleted && user_delivery.completed
  return { matched, completed, legacy, workflow, target_max_minutes: maxMinutes,
    ...(sameStart ? {} : { reason: 'trial_kind_mismatch' }),
    ...(completed ? metrics : { stage_changes: Object.fromEntries(stages.map(stage => [stage, null])),
      elapsed_ms_change: null, token_change: null, tool_call_change: null }),
    full_delivery: completed ? delivery : null,
    ...(validStart && { native_chain_comparison: { scope: nativeChainScope, completed: chainCompleted, delivery, ...metrics,
      ...(daily && { stage_changes: nativeStageChanges }) } }),
    user_delivery }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 4) throw new Error('Usage: node scripts/wos-comparison-report.mjs legacy.json workflow.json | --run timing.json')
  const report = process.argv[2] === '--run' ? await deliveryTiming(process.argv[3]) :
    await compare(process.argv[2], process.argv[3])
  console.log(JSON.stringify(report, null, 2))
}
