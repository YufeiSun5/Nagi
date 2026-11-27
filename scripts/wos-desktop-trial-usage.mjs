import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

// Read only accounting and tool names from the dedicated trial's fresh, completed desktop thread.
export async function trialUsage(lines, sessionId) {
  let session, turn, finished, usage, model, effort
  const calls = new Set()
  for await (const line of lines) {
    if (!line.trim()) continue
    const event = JSON.parse(line), p = event.payload ?? {}
    if (event.type === 'session_meta') {
      if (session || p.id !== sessionId) throw Error('expected_one_matching_session')
      session = p.id
    }
    if (event.type === 'event_msg' && p.type === 'task_started') {
      if (turn || !p.turn_id) throw Error('expected_one_fresh_turn')
      turn = p.turn_id
    }
    if (event.type === 'turn_context' && p.turn_id === turn) {
      model = p.model
      effort = p.effort
    }
    if (event.type === 'response_item' && ['function_call','custom_tool_call'].includes(p.type) && p.call_id) calls.add(p.call_id)
    if (event.type === 'event_msg' && p.type === 'token_count' && turn && !finished && p.info?.total_token_usage) {
      usage = p.info.total_token_usage
    }
    if (event.type === 'event_msg' && p.type === 'task_complete') {
      if (p.turn_id !== turn || finished) throw Error('ambiguous_completion')
      finished = p.completed_at
    }
  }
  if (!session || !finished || !usage || !model || !effort) throw Error('incomplete_usage_evidence')
  const { input_tokens, cached_input_tokens, output_tokens, total_tokens } = usage
  if (![input_tokens,cached_input_tokens,output_tokens,total_tokens].every(x => Number.isSafeInteger(x) && x >= 0) ||
      input_tokens + output_tokens !== total_tokens || cached_input_tokens > input_tokens) throw Error('invalid_usage_evidence')
  return { session_id: session, model, effort, recorded_function_tool_dispatches: calls.size,
    usage: { uncached_input: input_tokens - cached_input_tokens, cached_input: cached_input_tokens,
      output: output_tokens, total: total_tokens } }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 4) throw Error('Usage: node scripts/wos-desktop-trial-usage.mjs TRIAL.jsonl SESSION_ID')
  console.log(JSON.stringify(await trialUsage(createInterface({ input: createReadStream(process.argv[2]), crlfDelay: Infinity }), process.argv[3])))
}
