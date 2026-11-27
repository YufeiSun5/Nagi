import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { dirname, join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const [root, ...flags] = process.argv.slice(2)
const args = Object.fromEntries(flags.flatMap((name, index) => index % 2 ? [] : [[name, flags[index + 1]]]))
const mode = args['--mode']
const read = async (file, at = root) => JSON.parse(await readFile(join(at, file), 'utf8'))
const config = await read('workflow.json')
const access = await read('nagi-ready.json', dirname(root))
const secret = await readFile(join(dirname(root), 'mcp.token'), 'utf8')
const phasePath = join(root, 'workflow-phase.json')
const phase = await read('workflow-phase.json').catch(() => ({}))
const injection = await read('workflow-injection.json').catch(() => null)

const client = new Client({ name: 'Isolated WOS host callback', version: '1' })
try {
  await client.connect(new StreamableHTTPClientTransport(new URL(access.url),
    { requestInit: { headers: { Authorization: 'Bearer ' + secret } } }))
  const claim = Object.fromEntries(Object.entries(config.claim).map(([name, value]) => {
    const flag = (name === 'assembly_target' ? 'page_assembly_target' : ['slot_id', 'page_id'].includes(name) ? 'nagi_' + name : name)
      .replaceAll('_', '-')
    assert.equal(args['--' + flag], String(value))
    return [name, value]
  }))
  const { slot_id, page_id, assembly_target } = claim
  const target = { slot_id, page_id }
  async function call(name, arguments_) {
    const result = await client.callTool({ name, arguments: arguments_ })
    const data = JSON.parse(result.content[0].text)
    if (result.isError) throw Object.assign(new Error('Native operation rejected'), { code: data.code })
    return data
  }
  const native = async action => {
    const kind = action === 'observe-save' ? 'save' :
      ['observe-apply', 'resume-apply'].includes(action) ? 'apply' : action
    const ticket = phase.part === 'events' && ['apply', 'save'].includes(kind)
      ? (kind === 'apply' ? '7' : '8').repeat(32) : phase.revision && ['save', 'preview'].includes(kind)
      ? (kind === 'save' ? '5' : '6').repeat(32) : config.tokens[kind]
    return call('wos_page_assemble', { ...claim, action, ...(ticket && { ticket }) })
  }
  let result
  if (mode === 'reopen') {
    assert.ok(phase.saved)
    const frames = () => call('list_frames', target).then(result => result.frames)
    async function waitForFrameList(predicate) {
      const deadline = performance.now() + 4000
      do {
        const result = await frames()
        if (predicate(result)) return result
        await delay(40)
      } while (performance.now() < deadline)
      throw new Error('Fixture editor frame transition timed out')
    }
    const parent = (await frames()).find(frame => !frame.parentId)
    const old = (await frames()).find(frame => frame.url.endsWith('/editor'))
    if (injection === 'changed') {
      await call('click', { ...target, frame_id: old.id, selector: '#fixture-edit' })
    } else if (injection === 'discard') {
      await call('click', { ...target, frame_id: parent.id, selector: '#fixture-open-discard' })
      await call('click_and_observe', { ...target, frame_id: parent.id,
        target: { selector: '.el-message-box button', role: 'button', text: '否' },
        ui: { selector: '#fixture-discard-proof', text: 'discarded' } })
      assert.fail('Discard should have been refused by the native tool')
    }
    await call('click', { ...target, frame_id: parent.id, selector: '#fixture-close.el-icon-close' })
    await waitForFrameList(list => list.every(frame => frame.id !== old.id))
    await call('click', { ...target, frame_id: parent.id, selector: '#fixture-open' })
    const isFresh = frame => frame.url.endsWith('/editor') && frame.id !== old.id
    const fresh = (await waitForFrameList(list => list.some(isFresh))).find(isFresh)
    assert.notEqual(fresh?.id, undefined)
    assert.notEqual(fresh.id, old.id)
    phase.reopened = fresh.id
    result = { phase: 'reopened', frame_id: fresh.id }
  } else if (mode === 'snapshot-blank') {
    const blank = await native('snapshot-blank')
    assert.equal(blank.status, 'snapshot-blank')
    const material = await read('assets.json')
    material.baseline_sha256 = blank.baseline_sha256
    await writeFile(join(root, 'assets.json'), JSON.stringify(material))
    result = { phase: 'blank', baseline_sha256: blank.baseline_sha256 }
  } else if (['apply', 'observe-apply', 'resume-apply'].includes(mode)) {
    if (mode === 'apply' && flags.includes('--static-first')) {
      phase.part = phase.part === 'static' && phase.cold ? 'events' : 'static'
      await writeFile(phasePath, JSON.stringify(phase))
    }
    // 原理：夹具沿同一原生票验证前缀，模拟宿主为原票重新绑定当前帧的流程。
    if (mode === 'observe-apply') {
      await writeFile(join(root, 'observe-apply.json'), JSON.stringify({ frame_id: phase.applyFrame }))
    }
    if (mode === 'resume-apply') {
      assert.ok(phase.observedPrefix)
      await writeFile(join(root, 'resume-apply.json'), JSON.stringify({ frame_id: phase.applyFrame, prefix_sha256: phase.observedPrefix }))
    }
    const applied = await native(mode)
    if (applied.status === 'apply-progress') {
      phase.applyFrame = applied.frame_id
      if (mode === 'observe-apply') phase.observedPrefix = applied.prefix_sha256
      result = { phase: 'apply-progress', frame_id: applied.frame_id, resumable: applied.resumable,
        resume_from: applied.resume_from, prefix_sha256: applied.prefix_sha256 }
    } else {
      assert.equal(applied.status, 'applied')
      phase.applied = applied.content_sha256
      result = { phase: 'applied', content_sha256: phase.applied, ...(phase.part && { assembly_part: phase.part }) }
    }
  } else if (mode === 'revision-baseline') {
    assert.ok(phase.cold)
    const authority = await read('behavior-revision.json')
    assert.equal(authority.before_sha256, phase.cold)
    const baseline = await native('revision-baseline')
    assert.equal(baseline.status, 'revision-baseline')
    assert.equal(baseline.frame_id, phase.reopened)
    assert.equal(baseline.prior_sha256, phase.cold)
    const { frame_id, invariant_sha256 } = baseline
    await writeFile(join(root, 'behavior-revision.json'), JSON.stringify({ ...authority, frame_id, invariant_sha256 }))
    phase.revision = { baseline: { frame_id, invariant_sha256, before_sha256: baseline.prior_sha256 } }
    result = { phase: 'revision-baseline', ...phase.revision.baseline }
  } else if (mode === 'revise-behavior') {
    assert.ok(phase.revision?.baseline)
    const changed = await native('revise-behavior')
    assert.equal(changed.status, 'revised-behavior')
    assert.equal(changed.frame_id, phase.revision.baseline.frame_id)
    assert.equal(changed.invariant_sha256, phase.revision.baseline.invariant_sha256)
    phase.applied = changed.content_sha256
    phase.revision.changes = changed.changes
    result = { phase: 'applied', frame_id: changed.frame_id, content_sha256: phase.applied }
  } else if (mode === 'save' || mode === 'observe-save') {
    assert.ok(phase.applied)
    const saved = await native(mode)
    assert.equal(saved.status, 'saved')
    assert.equal(saved.receipt_confirmed, true)
    assert.equal(saved.content_sha256, phase.applied)
    phase.saved = { frame_id: saved.frame_id, receipt: saved.receipt, content_sha256: saved.content_sha256 }
    result = { phase: 'saved', frame_id: saved.frame_id, native_receipt: saved.receipt, receipt_only: saved.receipt_only === true }
  } else if (mode === 'cold-read') {
    assert.ok(phase.reopened)
    let cold
    try { cold = await native('cold-read') }
    catch (error) {
      const diagnostic = await native('inspect-saved').catch(() => null)
      if (diagnostic) await writeFile(join(root, 'workflow-cold-diagnostic.json'), JSON.stringify(diagnostic.diagnostics))
      throw error
    }
    assert.equal(cold.status, 'cold-read')
    assert.equal(cold.editor_new, true)
    assert.equal(cold.frame_id, phase.reopened)
    assert.equal(cold.content_sha256, phase.saved.content_sha256)
    phase.cold = cold.content_sha256
    result = { phase: phase.part === 'static' ? 'static-cold' : 'cold', native_cold: cold.native,
      content_sha256: cold.content_sha256, frame_id: cold.frame_id, ...(phase.part && { assembly_part: phase.part }) }
    if (phase.part === 'static') phase.checkpoint = { frame_id: cold.frame_id,
      content_sha256: cold.content_sha256, section_sha256: cold.section_sha256 }
    if (phase.part === 'events') delete phase.part
    if (phase.revision) {
      const baseline = phase.revision.baseline
      assert.equal(cold.invariant_sha256, baseline.invariant_sha256)
      assert.notEqual(cold.frame_id, baseline.frame_id)
      result.revision_verified = { changes: phase.revision.changes, frame_id: cold.frame_id,
        before_sha256: baseline.before_sha256, after_sha256: cold.content_sha256, invariant_sha256: cold.invariant_sha256 }
    }
  } else if (mode === 'preview') {
    assert.equal(phase.cold, phase.saved.content_sha256)
    const preview = await native('preview')
    assert.equal(preview.status, 'previewed')
    assert.equal(preview.opener_page_id, page_id)
    result = { phase: 'previewed', preview_page_id: preview.preview_page_id, opener_page_id: preview.opener_page_id }
  } else {
    throw new Error('Unknown fixture host mode')
  }
  await writeFile(phasePath, JSON.stringify(phase))
  const { platform_id, page_guid, page_model_id, page_model_guid } = config.identity
  console.log(JSON.stringify({ status: 'passed', scope: 'page-assembly', resource: assembly_target,
    platform_id, page_guid, page_model_id, page_model_guid, ...result }))
} catch (error) {
  console.log(JSON.stringify({ code: error.code ?? 'fixture_host_callback_failed' }))
  if (!error.code) console.error(error)
  process.exitCode = 1
} finally {
  await client.close()
}
