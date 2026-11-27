import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { rolldown } from 'rolldown'
import { prepareComparison } from '../fixtures/wos-native-workorders/prepare-comparison.mjs'

const exec = promisify(execFile)
const reference = new URL('../fixtures/wos-native-workorders/workorders.mjs', import.meta.url)
const acceptance = fileURLToPath(new URL('../fixtures/wos-native-workorders/acceptance.test.mjs', import.meta.url))
const digest = text => ({ sha256: createHash('sha256').update(text).digest('hex'), utf8_bytes: Buffer.byteLength(text) })
const elapsed = start => Math.round((performance.now() - start) * 1000) / 1000

export async function prepareWorkorderVariant(directory) {
  const packet = await prepareComparison(join(directory, 'workorders-pair'))
  const arm = join(packet.directory, 'legacy')
  const baseText = await readFile(join(arm, 'workorders.mjs'), 'utf8')
  const syntax = join(directory, 'workorders-entry.mjs')
  await writeFile(syntax, `export { getWorkOrder, queryWorkOrders } from ${JSON.stringify(fileURLToPath(reference))};`)
  const bundle = await rolldown({ input: syntax, platform: 'node' })
  try {
    const { output } = await bundle.generate({ format: 'es' })
    const candidateText = output[0].code
    assert.ok(candidateText.includes('function queryWorkOrders'))
    assert.ok(digest(candidateText).utf8_bytes <= 8192)
    assert.notEqual(digest(candidateText).sha256, digest(baseText).sha256)
    return { arm, baseText, candidateText, inputSha256: packet.dataset_sha256 }
  } finally { await bundle.close() }
}

export async function recordWorkorderVariant({ directory, variant, document, readSource, inspect, original, originalText,
  workflow, request, observeCompile, counts, reopen, evidence, fixtureReadyMs }) {
  assert.equal(originalText, variant.baseText)
  assert.equal(original.source.sha256, digest(variant.baseText).sha256)
  const beforeCounts = counts()
  assert.deepEqual(beforeCounts, { save: 0, compile: 0, close: 0 })

  const attemptedAt = performance.now()
  const attempt = await workflow(request)
  const attemptMs = elapsed(attemptedAt)
  assert.equal(attempt.status, 'save_outcome_unknown', JSON.stringify(attempt))
  assert.equal(attempt.code, 'worker_candidate_unverified', JSON.stringify(attempt))
  assert.equal(attempt.next_action, 'observe-persist')
  assert.equal(attempt.expected.candidate_sha256, digest(variant.candidateText).sha256)
  assert.equal(attempt.compilation, undefined)
  assert.deepEqual(counts(), beforeCounts)

  const observedAt = performance.now()
  const originReceipt = await workflow({ action: 'observe-persist', expected: attempt.expected })
  assert.equal(originReceipt.status, 'observed')
  assert.equal(originReceipt.direction, 'forward')
  assert.equal(originReceipt.journal_stage, 'armed')
  assert.equal(originReceipt.close_permitted_by_dispatch, false)
  const continued = await workflow({ action: 'continue-persist', expected: attempt.expected, candidate_text: variant.candidateText })
  const observeAndContinueMs = elapsed(observedAt)
  assert.equal(continued.journal_stage, 'armed')
  assert.equal(continued.close_permitted_by_dispatch, false)
  const compileObservedAt = performance.now()
  const compileTicket = await observeCompile()
  const compileObserveMs = elapsed(compileObservedAt)
  assert.equal(compileTicket.status, 'unclaimed')
  assert.equal(compileTicket.operation_id, request.compile_operation_id)
  assert.deepEqual(counts(), beforeCounts)
  const attempts = await readdir(join(directory, 'worker-save-attempts'))
  assert.equal(attempts.length, 0)

  const retained = await inspect()
  assert.equal(retained.document, document)
  assert.equal(retained.dirty, 'clean')
  assert.equal(await readSource(retained), originalText)
  const coldAt = performance.now()
  const cold = await reopen()
  const coldText = await readSource(cold)
  const independentColdReopenMs = elapsed(coldAt)
  assert.notEqual(cold.frame_id, original.frame_id)
  assert.notEqual(cold.document, document)
  assert.equal(coldText, originalText)
  assert.deepEqual(counts(), { save: 0, compile: 0, close: 1 })

  const local = join(directory, 'private-workorders-candidate')
  await mkdir(local, { mode: 0o700 })
  const module = join(local, 'workorders.mjs')
  await Promise.all([
    writeFile(module, variant.candidateText, { mode: 0o600, flag: 'wx' }),
    copyFile(join(variant.arm, 'workorders.json'), join(local, 'workorders.json'))
  ])
  const localCheckAt = performance.now()
  await exec(process.execPath, ['--check', module])
  const nodeSyntaxCheckMs = elapsed(localCheckAt)
  const localCasesAt = performance.now()
  const { stdout } = await exec(process.execPath, ['--test', acceptance], { env: { ...process.env, NAGI_WORKORDERS_ARM_DIR: local } })
  const nodeBusinessCasesMs = elapsed(localCasesAt)
  assert.match(stdout, /\bpass 5\b/)

  await mkdir(evidence, { recursive: true })
  await writeFile(join(evidence, 'workorders-integration.json'), JSON.stringify({
    status: 'passed', measured_at: new Date().toISOString(), live_site: 'not_exercised',
    boundary: 'Isolated Electron with production Nagi handlers and workflow module; loopback simulated WOS host.',
    native_workflow: { status: 'blocked_before_mutation', code: attempt.code, original_ticket_stage: originReceipt.journal_stage,
      compile_ticket: compileTicket.status,
      native_attempts_recorded: attempts.length, save_requests: 0, compile_requests: 0, close_requests: 0,
      compiler: 'simulated_in_fixture_not_invoked', baseline: digest(originalText), changed_candidate: digest(variant.candidateText),
      retained_source: digest(coldText), independent_cold_frame_verified: true, independent_cold_close_requests: 1 },
    local_node: { status: 'passed', source: digest(variant.candidateText), nonproduction_input_sha256: variant.inputSha256,
      syntax_check: 'passed', acceptance_cases: 5, checked: ['combined normal query and page', 'aggregate across areas',
        'inclusive date and case-insensitive search', 'empty', 'structured invalid request and exception', 'details by ID'] },
    local_elapsed_ms: { fixture_and_editor_ready: fixtureReadyMs, guarded_workflow_attempt: attemptMs,
      original_ticket_observe_and_continue: observeAndContinueMs, compile_ticket_observe: compileObserveMs,
      independent_cold_reopen: independentColdReopenMs,
      node_syntax_check: nodeSyntaxCheckMs, node_business_cases: nodeBusinessCasesMs },
    timing_boundary: 'Local wall time includes fixture transport, polling, and process startup in each interval.'
  }, null, 2) + '\n')
}
