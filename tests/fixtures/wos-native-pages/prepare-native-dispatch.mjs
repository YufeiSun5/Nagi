import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { dispatchMaterials } from './generate.mjs'
import { validateBinding } from '../wos-native-workorders/native/transport.mjs'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')

export async function prepareNativeDispatch({ output, deploymentRecord, compiledSource }) {
  const evidence = await readFile(deploymentRecord)
  const proof = JSON.parse(evidence)
  const sourceSha256 = hash(await readFile(compiledSource))
  const manifest = JSON.parse(await readFile(new URL('../wos-native-workorders/native/manifest.json', import.meta.url)))
  const loadAttested = async reference => {
    if (typeof reference?.path !== 'string' || isAbsolute(reference.path) || !/^[a-f0-9]{64}$/.test(reference.sha256)) {
      throw new Error('DEPLOYMENT_PROOF_UNVERIFIED')
    }
    const parent = dirname(resolve(deploymentRecord))
    const path = resolve(parent, reference.path)
    const scoped = relative(parent, path)
    if (!scoped || scoped === '..' || scoped.startsWith('..' + sep)) throw new Error('DEPLOYMENT_PROOF_UNVERIFIED')
    const bytes = await readFile(path)
    if (hash(bytes) !== reference.sha256) throw new Error('DEPLOYMENT_PROOF_UNVERIFIED')
    return JSON.parse(bytes)
  }
  if (proof.status !== 'verified-running-nonproduction' || proof.source_sha256 !== sourceSha256 ||
      typeof proof.model_version !== 'string' || !proof.model_version) throw new Error('DEPLOYMENT_PROOF_UNVERIFIED')
  let binding = validateBinding({ ...proof.binding, sourceSha256, releaseProofSha256: hash(evidence) }, manifest.dataset_sha256)
  const [compile, runtime] = await Promise.all([loadAttested(proof.compile_receipt), loadAttested(proof.runtime_observation)])
  if (compile.status !== 'compile_passed' || compile.compilation_status !== 'success' ||
      compile.source_sha256 !== sourceSha256 || compile.network_receipt !== 'receipt_confirmed' ||
      compile.dispatched !== true || compile.runtime_executed !== false ||
      runtime.status !== 'verified-running-nonproduction' || runtime.source_sha256 !== sourceSha256 ||
      runtime.model_version !== proof.model_version || runtime.calculation_guid !== binding.calculationGuid ||
      runtime.app_object !== binding.objectName || runtime.space_time_guid !== binding.spaceTime ||
      runtime.method !== binding.method) throw new Error('DEPLOYMENT_PROOF_UNVERIFIED')
  let temporaryRuntime
  if (runtime.mode === 'ephemeral-debug') {
    const expiresAt = Math.floor(runtime.expires_at * 1000)
    const page = runtime.page
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() || expiresAt - Date.now() > 180_000 ||
        !Number.isFinite(runtime.observed_at) || runtime.observed_at > Date.now() / 1000 ||
        runtime.run_id !== binding.runId || runtime.run_id !== binding.objectName ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(runtime.runtime_guid) ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(runtime.debug_operation_id) ||
        typeof runtime.backend_task !== 'string' || !runtime.backend_task.startsWith('wos4-artifacts/tasks/') ||
        !page || Object.keys(page).length !== 5 ||
        !['resource', 'platform_id', 'page_guid', 'page_model_id', 'page_model_guid'].every(key => typeof page[key] === 'string')) {
      throw new Error('TEMPORARY_RUNTIME_SCOPE_UNVERIFIED')
    }
    temporaryRuntime = { mode: runtime.mode, run_id: runtime.run_id, page,
      expires_at: runtime.expires_at, runtime_guid: runtime.runtime_guid,
      backend_task: runtime.backend_task, debug_operation_id: runtime.debug_operation_id }
    binding = validateBinding({ ...binding, expiresAt }, manifest.dataset_sha256)
  } else if (binding.expiresAt !== undefined) {
    throw new Error('TEMPORARY_RUNTIME_SCOPE_UNVERIFIED')
  }
  const materials = await dispatchMaterials({ binding })
  await mkdir(output, { mode: 0o700 })
  const registered = {
    status: 'candidate-prepared', method: binding.method, dataset_sha256: binding.dataset,
    source_sha256: sourceSha256, deployment_proof_sha256: hash(evidence), assets: {}, events: {},
    receipt: { component: 'dispatch_runtime_receipt', runtime_verified: false }
  }
  if (temporaryRuntime) registered.temporary_runtime = temporaryRuntime
  await mkdir(join(output, 'frontend-sources'), { mode: 0o700 })
  for (const [kind, value] of Object.entries(materials)) {
    const bytes = JSON.stringify(value, null, 2) + '\n'
    await writeFile(join(output, kind + '.json'), bytes, { flag: 'wx', mode: 0o600 })
    registered.assets[kind + '_sha256'] = hash(bytes)
  }
  for (const artifact of [...materials.behavior.events, ...Object.values(materials.behavior.componentConfigs)]) {
    const path = 'frontend-sources/' + artifact.file + '.js'
    await writeFile(join(output, path), artifact.source, { flag: 'wx', mode: 0o600 })
    registered.events[artifact.file] = { path, sha256: artifact.sourceSha256 }
  }
  await writeFile(join(output, 'native-binding-manifest.json'), JSON.stringify(registered, null, 2) + '\n',
    { flag: 'wx', mode: 0o600 })
  return registered
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , output, deploymentRecord, compiledSource, ...extras] = process.argv
  if (!output || !deploymentRecord || !compiledSource || extras.length) {
    throw new Error('Usage: node prepare-native-dispatch.mjs <new-output-dir> <deployment-record.json> <actual-compiled-source>')
  }
  console.log(JSON.stringify(await prepareNativeDispatch({ output, deploymentRecord, compiledSource }), null, 2))
}
