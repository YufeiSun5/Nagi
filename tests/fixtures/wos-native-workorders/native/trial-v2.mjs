import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { verifyRevision2 } from './revision2.mjs'

const directory = dirname(fileURLToPath(import.meta.url))
const taskPath = join(directory, 'TASK-v2.md')
const frozenV1 = '1b39970137a2689fc6125752f3b1c3a89c8dd02bc2da883d4b77a261c2245dee'
const frozenV2 = '37c4dc12778dc7f797935881521d3ed77dd5285a71c39755702c035bb4a9c03c'
const frozenSetup = '20038c379a1c3d5b7cedc27c92c69901c6d470eeb760d1bdeab0857633feb970'
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u
const readJson = async path => JSON.parse(await readFile(path, 'utf8'))

const approaches = {
  A: `后端使用原生宿主分步入口。调用 \`wos4 backend-business inspect\` 复核固定版本。用 \`wos4 backend-business persist\` 和保存操作号完成真实保存、关闭及重开。复核新的 worker 和冷读结果之后，用 \`wos4 backend-compile compile\` 和编译操作号完成原生编译。后端观察原票使用对应宿主的 \`observe\`。`,
  B: `后端使用静航组合工作流。先用 \`nagi_workflow_wos_backend_editor_inspect\` 复核固定版本，然后用 \`nagi_workflow_wos_backend_editor_run\` 的 \`persist\` 提交原文档、保存和编译两个操作号，以及候选摘要及字节数。后端观察原票使用同一工作流的 \`observe-persist\` 和 \`observe-compile\`。`
}

const commonTail = `保存及编译均传相同租约和 \`editor_target\`；业务工作流须传 \`business: true\`。宿主 \`backend-business\` 使用 \`--nagi-slot-id/--nagi-page-id\`，\`backend-compile\` 使用 \`--slot-id/--page-id\` 与 \`--business-target\`。原生运行两臂均用 \`wos4 backend-debug run\`，与当前租约、时空锁、编译操作号和冻结 setup 保持一致。前端及资源回收遵循准备人提供的共同验收入口。`

async function frozenMaterial(dir) {
  const manifest = await readJson(join(dir, 'manifest.json'))
  assert.equal(manifest.revision, 'native-v2')
  assert.equal(manifest.baseline, frozenV1)
  const parts = { candidate: ['IQueryWorkOrders.txt', frozenV2, 38_036], suite: ['onCreate.txt', frozenSetup, 2888] }
  await Promise.all(Object.entries(parts).map(async ([part, [path, hash, size]]) => {
    const spec = manifest[part]
    assert.deepEqual(spec, { path, sha256: hash, bytes: size })
    const bytes = await readFile(join(dir, path))
    assert.equal(digest(bytes), hash)
    assert.equal(bytes.length, size)
  }))
  return manifest
}

export async function trialPrompt(arm, contextPath) {
  assert.ok(Object.hasOwn(approaches, arm))
  const context = await readJson(contextPath)
  const { editor_target, task_path, session, owner, context_id, lease_id, generation, slot_id, page_id,
    save_operation_id, compile_operation_id, debug_operation_id, material_directory, frontend_acceptance } = context
  assert.ok(editor_target?.endsWith('_' + arm) && /^backend-function:[^/]+\/INagiWorkOrderAB_[a-zA-Z0-9]+_[AB]$/u.test(editor_target))
  assert.ok([task_path, session, owner, context_id, material_directory, frontend_acceptance].every(value => typeof value === 'string' && value.trim()))
  assert.ok(/^[a-f0-9]{32}$/u.test(lease_id))
  assert.ok([slot_id, page_id, save_operation_id, compile_operation_id, debug_operation_id].every(value => uuid.test(value)))
  assert.ok(Number.isSafeInteger(generation) && generation > 0)
  await frozenMaterial(material_directory)
  const active = { editor_target, task_path, session, owner, context_id, lease_id, generation, slot_id, page_id,
    save_operation_id, compile_operation_id, debug_operation_id, material_directory, frontend_acceptance }
  return `${await readFile(taskPath, 'utf8')}\n## 本臂授权参数\n\n\`\`\`json\n${JSON.stringify(active, null, 2)}\n\`\`\`\n\n## 后端工具路径\n\n${approaches[arm]}\n\n${commonTail}\n`
}

export async function acceptBackendTrial(receiptPath) {
  const inputs = await readJson(receiptPath)
  const local = path => resolve(dirname(receiptPath), path)
  await frozenMaterial(local(inputs.material_directory))
  const [save, compile, debug] = await Promise.all(['save_journal', 'compile_journal', 'debug_journal'].map(key => readJson(local(inputs[key]))))
  assert.equal(save.identity.object_id, 'IQueryWorkOrders')
  assert.equal(save.identity.worker_version, '0')
  assert.equal(save.identity.baseline_sha256, frozenV1)
  assert.equal(save.identity.candidate_sha256, frozenV2)
  assert.equal(save.identity.setup.candidate.sha256, frozenSetup)
  assert.equal(save.forward.stage, 'persisted')
  assert.equal(save.forward.cold_sha256, frozenV2)
  assert.equal(save.forward.cold_utf8_bytes, 38_036)
  assert.notEqual(save.forward.reopened_frame_id, save.forward.frame_id)
  assert.equal(compile.status, 'receipt-recorded')
  assert.equal(compile.operationId, save.identity.compileOperationId)
  assert.equal(compile.resource, save.identity.target)
  assert.equal(compile.calculationGuid, save.identity.calculation_guid)
  assert.equal(compile.frameId, save.forward.reopened_frame_id)
  assert.equal(compile.result.status, 'compile_passed')
  assert.equal(compile.result.source_sha256, frozenV2)
  assert.equal(compile.result.runtime_executed, false)
  assert.equal(compile.result.network_receipt, 'receipt_confirmed')
  assert.notEqual(compile.result.fingerprint, compile.result.before_fingerprint)
  assert.equal(compile.lease.lease_id, save.identity.lease_id)
  assert.deepEqual(debug.lease, compile.lease)
  assert.deepEqual(debug.seat, compile.seat)
  assert.equal(debug.state, 'recorded')
  assert.equal(debug.authority.compile_operation_id, compile.operationId)
  assert.equal(debug.authority.source_sha256, frozenSetup)
  assert.equal(debug.authority.method_sha256, frozenV2)
  const runtime = await verifyRevision2(local(inputs.debug_journal))
  return { status: 'passed', resource: save.identity.target, source_sha256: frozenV2, runtime }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , action, arg, context] = process.argv
  if (action === 'prompt' && context) console.log(await trialPrompt(arg, context))
  else if (action === 'accept-backend' && arg && !context) console.log(JSON.stringify(await acceptBackendTrial(arg), null, 2))
  else throw new Error('Usage: node trial-v2.mjs prompt A|B <arm-context.json> | accept-backend <arm-backend-evidence.json>')
}
