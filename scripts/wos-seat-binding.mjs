const runtimeKeys = ['instance_id', 'pid', 'storage_id', 'slot_id', 'page_id']
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

function completeRuntime(target) {
  return target && Number.isSafeInteger(target.pid) && target.pid > 0 &&
    runtimeKeys.filter(key => key !== 'pid').every(key => typeof target[key] === 'string' && uuid.test(target[key]))
}

function ownsLease(status, binding) {
  const row = status.sessions?.[binding.session]
  const context = row?.execution_context
  if (typeof row?.account !== 'string' || !row.account) return false
  const account = status.account_locks?.[row.account]
  return status.status === 'ok' && status.adapter === 'macos-v1' && status.exists === true &&
    status.pendingTransaction === false && account?.state === 'locked' && account.session === binding.session &&
    account.task === binding.taskPath && account.owner === binding.operator && context?.state === 'active' &&
    context.kind === 'main' && context.owner === binding.owner && context.context_id === binding.contextId &&
    context.lease_id === binding.leaseId && context.generation === binding.generation
}

export async function verifyWosSeatBinding({ session, bindings, expectedOrigin, selector, groupSelector },
  { readLockStatus, inspectSeat }) {
  // The authority supplies its complete active binding set for this Nagi instance.
  if (!Array.isArray(bindings) || !bindings.length || typeof session !== 'string' || !session ||
      ![expectedOrigin, selector, groupSelector].every(value => typeof value === 'string' && value.trim())) {
    return { status: 'rejected', reason: 'binding_input' }
  }
  const sessions = new Set()
  const partitions = new Set()
  const slots = new Set()
  const leases = new Set()
  for (const binding of bindings) {
    if (!completeRuntime(binding?.runtime) || !Number.isSafeInteger(binding.generation) || binding.generation < 1 ||
        !['session', 'taskPath', 'operator', 'owner', 'contextId', 'leaseId']
          .every(key => typeof binding[key] === 'string' && binding[key].trim())) {
      return { status: 'rejected', reason: 'binding_input' }
    }
    const partition = `${binding.runtime.instance_id}:${binding.runtime.storage_id}`
    if (sessions.has(binding.session) || partitions.has(partition) || slots.has(binding.runtime.slot_id) ||
        leases.has(binding.leaseId)) return { status: 'rejected', reason: 'binding_conflict' }
    sessions.add(binding.session)
    partitions.add(partition)
    slots.add(binding.runtime.slot_id)
    leases.add(binding.leaseId)
  }
  const binding = bindings.find(row => row.session === session)
  if (!binding) return { status: 'rejected', reason: 'binding_missing' }
  if (!ownsLease(await readLockStatus(), binding)) return { status: 'rejected', reason: 'lease_changed' }
  const observed = await inspectSeat({ slot_id: binding.runtime.slot_id, page_id: binding.runtime.page_id,
    expected_origin: expectedOrigin, selector, group_selector: groupSelector })
  if (runtimeKeys.some(key => observed[key] !== binding.runtime[key]) || observed.controller !== 'codex' ||
      observed.viewport?.width !== 1920 || observed.viewport.height !== 1080 ||
      observed.viewport.dpr !== 1 || observed.viewport.scale !== 1 || observed.hit !== true) {
    return { status: 'rejected', reason: 'seat_mismatch' }
  }
  if (observed.group_observed !== true) return { status: 'rejected', reason: 'group_not_observed' }
  if (!ownsLease(await readLockStatus(), binding)) return { status: 'rejected', reason: 'lease_changed' }
  return { status: 'verified' }
}
