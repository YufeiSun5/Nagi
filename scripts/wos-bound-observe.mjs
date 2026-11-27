const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const nonempty = value => typeof value === 'string' && value.trim().length > 0
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function fingerprint(status, queries) {
  if (status?.status !== 'ok' || status.adapter !== 'macos-v1' || status.exists !== true ||
      status.pendingTransaction !== false || !object(status.sessions) || !object(status.account_locks)) {
    throw new Error('wos_status_unavailable')
  }
  const rows = Object.entries(status.sessions).filter(([, row]) => row?.browser_provider === 'nagi')
  return queries.map(({ slot_id, page_id }) => {
    const matches = rows.filter(([, row]) => row.nagi_slot_id === slot_id || row.nagi_page_id === page_id)
    if (matches.length !== 1) return null
    const [session, row] = matches[0]
    const context = row.execution_context
    const lock = nonempty(row.account) && Object.hasOwn(status.account_locks, row.account) ? status.account_locks[row.account] : null
    if (row.nagi_slot_id !== slot_id || row.nagi_page_id !== page_id || lock?.state !== 'locked' || lock.session !== session ||
        ![lock.owner, lock.task, context?.owner, context?.context_id, context?.lease_id].every(nonempty) ||
        context.kind !== 'main' || context.state !== 'active' ||
        !Number.isSafeInteger(context.generation) || context.generation < 1) return null
    return [slot_id, page_id, session, row.account, lock.owner, lock.task, context.owner, context.context_id,
      context.lease_id, context.generation]
  })
}

function denied(code) {
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ code }) }] }
}

export async function observeWosBound(args, readStatus, observe) {
  const queries = args?.queries
  if (!Array.isArray(queries) || queries.length < 1 || queries.length > 12 ||
      queries.some(query => !object(query) || typeof query.slot_id !== 'string' || typeof query.page_id !== 'string' ||
        !uuid.test(query.slot_id) || !uuid.test(query.page_id) || Object.hasOwn(query, 'frame_id'))) {
    return denied('wos_bound_root_required')
  }
  let before
  try { before = fingerprint(await readStatus(), queries) }
  catch { return denied('wos_binding_status_unavailable') }
  if (before.some(binding => binding === null)) return denied('wos_page_not_bound')

  const result = await observe()
  try {
    const after = fingerprint(await readStatus(), queries)
    if (JSON.stringify(before) === JSON.stringify(after)) return result
  } catch {
    // Discard the result when the authority can no longer attest to the same binding.
  }
  return denied('wos_binding_changed')
}
