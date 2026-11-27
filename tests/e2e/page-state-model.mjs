import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export async function compareModel({ where, userData, evidence, prepare, assertFinal }) {
  const bridge = 'mcp_servers={nagi={command=' + JSON.stringify(process.execPath) +
    ',args=' + JSON.stringify([resolve('scripts/nagi-mcp-stdio.mjs')]) +
    ',env={NAGI_DATA_DIR=' + JSON.stringify(userData) + '},startup_timeout_sec=10,tool_timeout_sec=30}}'
  const name = 'Record 02'
  const open = { record:name, role:'button', name:'Edit' }
  const cancel = { region:'Edit inventory record',role:'button',name:'Cancel edit' }
  const editing = { region:'Edit inventory record',role:'textbox',name:'Qty',include_value:true }
  const closed = { record:name,field:'Qty',include_value:true }
  const outcomes = (id, target, field, read) => [{ id, result:'success',
    all:[{query:target},{query:field,equals:'12'}],read }]
  const opened = outcomes('opened',cancel,editing,cancel)
  const ended = outcomes('closed',open,closed,closed)
  const fixed = { steps:[{target:open,outcomes:opened},{target:cancel,outcomes:ended}] }
  const paths = {
    full_step: { first:{role:'button',limit:120}, sequence:['query_page_state','act_on_page_state','query_page_state','query_page_state','act_on_page_state','query_page_state','query_page_state'] },
    target_step: { first:open, sequence:['query_page_state','act_on_page_state','query_page_state','query_page_state','act_on_page_state','query_page_state','query_page_state'] },
    target_merged: { first:open, sequence:['query_page_state','act_on_page_state','act_on_page_state'] },
    fixed_flow: { sequence:['run_page_flow'] }
  }
  const effort = process.env.NAGI_TEST_CODEX_EFFORT ?? 'medium'
  const config = ['exec','--json','--ephemeral','--ignore-user-config','--skip-git-repo-check','--sandbox','read-only','-c',bridge,
    '-c', 'model_reasoning_effort=' + JSON.stringify(effort)]
  if (process.env.NAGI_TEST_CODEX_MODEL) config.push('--model',process.env.NAGI_TEST_CODEX_MODEL)
  const samples = []
  for (const [mode,path] of Object.entries(paths)) {
    await prepare()
    const prompt = `This is a benchmark on an isolated local fixture. Use only Nagi MCP, no shell, no navigation, and exactly these tool names in order: ${JSON.stringify(path.sequence)}.
Add this exact slot/page to every call: ${JSON.stringify(where)}.
Goal: edit Record 02, verify Qty 12, cancel without saving, verify Edit is available again and Qty remains 12. Return only {"record":"Record 02","qty":"12","closed":true}.
Mode is ${mode}. ${mode==='fixed_flow' ? 'Use this run_page_flow input: '+JSON.stringify(fixed) :
  'First query: '+JSON.stringify(path.first)+'. Use the Edit reference for Record 02.'}
${mode==='target_merged' ? 'Open outcomes: '+JSON.stringify(opened)+'. Get the Cancel edit ref from read.items. Cancel outcomes: '+JSON.stringify(ended)+'.' :
  mode.endsWith('step') ? 'Click without outcomes. Read editing value using '+JSON.stringify(editing)+', find the Cancel edit ref using '+JSON.stringify(cancel)+', click it, then read closed value with '+JSON.stringify(closed)+' and Edit with '+JSON.stringify(open)+'.' : ''}`
    const started = performance.now()
    const task = run(process.env.NAGI_TEST_CODEX_BIN ?? 'codex',[...config,prompt],
      { cwd:userData,timeout:65_000,maxBuffer:2_000_000 })
    task.child.stdin.end()
    const result = await task.catch(error => error)
    const events = String(result.stdout ?? '').split('\n').flatMap(line => {
      try { return [JSON.parse(line)] } catch { return [] }
    })
    const actions = events.filter(event => event.type==='item.completed' && event.item?.type==='mcp_tool_call')
      .map(event => event.item.tool)
    const usage = events.findLast(event=>event.type==='turn.completed')?.usage
    const finalText = events.findLast(event=>event.type==='item.completed'&&event.item?.type==='agent_message')?.item.text ?? ''
    const providerMessage = events.findLast(event=>event.type==='turn.failed')?.error?.message ?? result.stderr ?? ''
    const failure = /401|unauthorized|login|authenticat/i.test(providerMessage) ? 'provider_authentication' :
      /model|supported/i.test(providerMessage) ? 'provider_model_unavailable' :
      /timeout|timed out/i.test(providerMessage) || result.killed ? 'timeout' : result.code ? 'execution_failed' : undefined
    const verified = await assertFinal().catch(()=>false)
    const success = Boolean(usage && verified && /"closed"\s*:\s*true/.test(finalText) &&
      /"qty"\s*:\s*"12"/.test(finalText) && JSON.stringify(actions)===JSON.stringify(path.sequence))
    samples.push({mode,success,elapsed_ms:performance.now()-started,calls:actions.length,usage:usage??null,
      ...(success?{}:{failure:failure??'tool_sequence_or_readback'})})
    if (failure === 'provider_model_unavailable' && !usage && actions.length === 0) {
      for (const remaining of Object.keys(paths).slice(samples.length)) {
        samples.push({mode:remaining,success:false,usage:null,failure:'not_run_provider_model_unavailable'})
      }
      break
    }
  }
  await writeFile(join(evidence,'page-state-model-usage.json'),JSON.stringify({
    model:process.env.NAGI_TEST_CODEX_MODEL??'authenticated default with user config ignored',effort,
    trials_per_mode:1,samples
  },null,2))
}
