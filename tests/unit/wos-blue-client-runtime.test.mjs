import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { rolldown } from 'rolldown'

const bundle = await rolldown({ input: fileURLToPath(new URL('../../src/sites/wos-blue-client-runtime.ts', import.meta.url)),
  platform: 'node', external: /^node:/ })
const { output } = await bundle.generate({ format: 'es' })
await bundle.close()
const { publicFrameInventory, readBlueClientRuntime } = await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'))
const callBundle = await rolldown({ input: fileURLToPath(new URL('../../src/sites/wos-published-call.ts', import.meta.url)),
  platform: 'node', external: /^node:/ })
const callModule = await callBundle.generate({ format: 'es' })
await callBundle.close()
const { verifyBlueCapturePage } = await import('data:text/javascript;base64,' + Buffer.from(callModule.output[0].code).toString('base64'))

const origin = 'https://fixture.test'
const client = { id: '2811', guid: 'b26398b2-ba8d-42cc-b7a4-5bd1628d948e', name: '测试卡片', resource: 'config-client:测试卡片' }
const leaf = { id: '2212', guid: '1476ff41-54da-4ca2-9469-da1d078f2020' }
const screen = { id: 'P01', name: '测试画面', source_file_id: '789', source_file_guid: 'fa9d9d4e-d721-427f-9444-64a4faa83bb6', registered_source_version: 0 }
const authority = { client, leaf, screen }
const resourceGuid = 'd822c0ba-400b-4b6a-9df9-59fd3947ed86'
const shellPath = origin + '/public/'
const filePath = origin + '/api/v1/GetFileContent/0/0/0/' + resourceGuid + '_7/index.html'
const source = '/* fixture source observation only */\r\n'
const frames = [{ id: 'desktop', url: origin + '/' }, { id: 'shell', parentId: 'desktop', url: shellPath },
  { id: 'file', parentId: 'shell', url: filePath }]

function fixture({ select = true, actualLeaf = leaf.guid, actualPageName = screen.name, openerId,
  shellLocation = shellPath, ownerHit = true, blocker = false, changeSelection = false } = {}) {
  const visible = { getBoundingClientRect: () => ({ width: 100, height: 80, top: 0, left: 0, bottom: 80, right: 100 }), closest: () => null }
  const card = { ...visible, title: client.name }
  const store = { appUnits: [{ guid: client.guid, name: client.name, spacetimeGuid: actualLeaf }],
    curId: select ? client.guid : 'another-app' }
  const mount = { ...visible, contains: item => item === mount, querySelectorAll: () => [],
    __vue__: { data: { pageProperty: { name: actualPageName } }, linkMng: { objectToJson: () => [{ script: source }] } } }
  const css = () => ({ display: 'block', visibility: 'visible' })
  const rootWindow = {}
  let desktopReads = 0
  return { openerId, dialog: () => blocker || null, state: () => ({}), frameList: async () => frames,
    frameOwnerHit: async () => ownerHit ? {} : { code: 'editor_frame_obscured' },
    evaluateInFrame: async (id, expression) => {
      if (id === 'desktop') {
        if (changeSelection && desktopReads++) store.curId = 'second-app'
        const host = { __vue_app__: {}, _vnode: { component: { setupState: { fuStore: store } } } }
        const document = { querySelectorAll: selector => selector === '*' ? [host] : selector.includes('.card-item') ? [card] : [] }
        return runInNewContext(expression, { window: rootWindow, top: rootWindow,
          location: new URL(origin), getComputedStyle: css, document })
      }
      assert.equal(id, 'file')
      const document = { elementFromPoint: () => mount, querySelectorAll: selector => selector === '#pageView' ? [mount] : [] }
      return runInNewContext(expression, { window: { frameElement: { dataset: { fuObjID: '9192' } } }, top: rootWindow,
        location: new URL(filePath), parent: { location: new URL(shellLocation) }, getComputedStyle: css,
        innerWidth: 1920, innerHeight: 1080, document })
    } }
}

test('native frame inventory requires desktop, public shell, and mounted file to be in one lineage', () => {
  assert.equal(publicFrameInventory(frames, origin).mounted[0].resourceVersion, 7)
  assert.deepEqual(publicFrameInventory([frames[0], frames[1], { ...frames[2], parentId: 'desktop' }], origin).mounted, [])
  assert.throws(() => publicFrameInventory([{ id: 'root', url: shellPath }], origin), { code: 'wos_blue_runtime_desktop_root_required' })
  assert.throws(() => publicFrameInventory([...frames, { ...frames[1], id: 'second-shell' }], origin), { code: 'wos_blue_runtime_public_shell_ambiguous' })
})

test('reports the unique actionable desktop card without opening it', async () => {
  const proof = await readBlueClientRuntime(fixture({ select: false }), origin, authority)
  assert.equal(proof.status, 'desktop-card-observed')
  assert.equal(proof.card.selector, 'div.data-item.card-item[title="测试卡片"]')
  assert.equal(proof.site_actions_dispatched, 0)
})

test('a mounted screen yields distinct runtime file identity and canonical source digests', async () => {
  const proof = await readBlueClientRuntime(fixture(), origin, authority)
  assert.equal(proof.status, 'blue-runtime-observed')
  assert.deepEqual(proof.deployment_leaf, leaf)
  assert.deepEqual(proof.app_resource, { guid: resourceGuid, version: 7 })
  assert.equal(proof.screen.source_file_id, '789')
  assert.equal(proof.screen.runtime_fu_id, '9192')
  assert.equal(proof.screen.frame_id, 'file')
  assert.deepEqual(proof.running_source, { status: 'digest-observed', sha256: [createHash('sha256').update(source.replace('\r\n', '\n')).digest('hex')] })
  assert.doesNotMatch(JSON.stringify(proof), /fixture source observation/)
})

test('rejects preview provenance even when the sanitized frame path is identical', async () => {
  await assert.rejects(readBlueClientRuntime(fixture({ shellLocation: shellPath + '#/%7B%22mode%22:%22client%2Fdebugger%22%7D' }), origin, authority),
    { code: 'wos_blue_runtime_public_screen_unverified' })
  await assert.rejects(readBlueClientRuntime(fixture({ openerId: 'editor-opener' }), origin, authority),
    { code: 'wos_blue_runtime_desktop_root_required' })
})

test('requires exact AU leaf, mounted page and stable active desktop selection', async () => {
  for (const [options, code] of [
    [{ actualLeaf: 'other-leaf' }, 'desktop_client_unverified'], [{ actualPageName: 'other-page' }, 'public_screen_unverified'],
    [{ ownerHit: false }, 'public_screen_owner_unverified'], [{ changeSelection: true }, 'public_screen_changed'],
    [{ blocker: true }, 'desktop_root_required']]) {
    await assert.rejects(readBlueClientRuntime(fixture(options), origin, authority), { code: 'wos_blue_runtime_' + code })
  }
})

test('blue Call authorization checks exact mounted file, source, ownership, and node continuity', async () => {
  const sourceSha256 = createHash('sha256').update(source.replace('\r\n', '\n')).digest('hex')
  const expected = { desktop_page_id: 'fixture-desktop', document_id: 'file', page_name: screen.name,
    file_id: screen.source_file_id, file_guid: screen.source_file_guid,
    blue_runtime: authority, blue_release: { source: { sha256: [sourceSha256], app_resource: { guid: resourceGuid, version: 7 } } } }
  const browser = (options, mountIds = ['node-one', 'node-one']) => ({
    ...fixture(options), id: expected.desktop_page_id,
    observationStamp: () => ({ ready: true, url: origin, navigation: 1, privacy: 1 }),
    visibleFrameNodeIdentity: async (id, selector) => {
      if (id === 'desktop') {
        assert.equal(selector, 'body')
        return options?.desktopDocumentMissing ? undefined : 'a'.repeat(64)
      }
      assert.equal(id, 'file')
      assert.equal(selector, '#pageView')
      return mountIds.shift()
    }
  })
  const result = await verifyBlueCapturePage(browser(), expected, origin)
  assert.equal(result.mountId, 'node-one')
  assert.equal(result.sourceFuId, '9192')
  assert.equal(result.desktopFrameId, 'desktop')
  assert.equal(result.desktopDocumentId, 'a'.repeat(64))
  assert.equal(result.publicShellFrameId, 'shell')
  assert.deepEqual(result.sourceSha256, [sourceSha256])
  for (const bad of [
    [browser(), { ...expected, file_id: '990' }],
    [browser({ select: false }), expected],
    [browser({ desktopDocumentMissing: true }), expected],
    [browser({}, ['node-one', 'replaced']), expected],
    [browser(), { ...expected, blue_release: { source: { ...expected.blue_release.source, sha256: ['1'.repeat(64)] } } }],
    [browser(), { ...expected, blue_release: { source: { ...expected.blue_release.source,
      app_resource: { guid: resourceGuid, version: 6 } } } }]
  ]) await assert.rejects(verifyBlueCapturePage(bad[0], bad[1], origin), { code: 'published_call_blue_screen_unverified' })
  await assert.rejects(verifyBlueCapturePage(browser({ ownerHit: false }), expected, origin),
    { code: 'wos_blue_runtime_public_screen_owner_unverified' })
})

test('the managed MCP discovers a strict read-only blue runtime tool', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'nagi-blue-runtime-tools-'))
  const serverBundle = await rolldown({ input: fileURLToPath(new URL('../../src/mcp/server.ts', import.meta.url)),
    platform: 'node', external: id => !id.startsWith('.') && !id.startsWith('/') && !id.startsWith('\0') })
  const file = join(temporary, 'server.mjs')
  const consumer = new Client({ name: 'readonly tool discovery', version: '1' })
  let server
  try {
    await symlink(fileURLToPath(new URL('../../node_modules', import.meta.url)), join(temporary, 'node_modules'), 'dir')
    await serverBundle.write({ file, format: 'es' })
    const { toolsFor } = await import(pathToFileURL(file).href)
    server = toolsFor({}, {}, {}, '/unused-test-login-config')
    const [caller, service] = InMemoryTransport.createLinkedPair()
    await server.connect(service)
    await consumer.connect(caller)
    const { tools } = await consumer.listTools()
    const read = tools.find(tool => tool.name === 'wos_blue_client_runtime')
    assert.deepEqual(read.annotations, { readOnlyHint: true, destructiveHint: false })
    assert.equal(read.inputSchema.additionalProperties, false)
    assert.deepEqual(Object.keys(read.inputSchema.properties).sort(),
      ['client_resource', 'context_id', 'generation', 'lease_id', 'owner', 'page_id', 'screen_id', 'session', 'slot_id', 'task_path'])
    const capture = tools.find(tool => tool.name === 'wos_blue_published_call_capture')
    assert.deepEqual(capture.annotations, { readOnlyHint: true, destructiveHint: false })
    assert.equal(capture.inputSchema.additionalProperties, false)
    assert.deepEqual(Object.keys(capture.inputSchema.properties).sort(),
      ['capture', 'client_resource', 'context_id', 'frame_id', 'generation', 'lease_id', 'owner',
        'page_id', 'screen_id', 'session', 'slot_id', 'task_path'])
    const preview = tools.find(tool => tool.name === 'wos_published_call_capture')
    assert.equal(preview.inputSchema.additionalProperties, false)
    assert.deepEqual(Object.keys(preview.inputSchema.properties).sort(),
      ['capture', 'context_id', 'frame_id', 'generation', 'lease_id', 'owner',
        'page_id', 'page_target', 'preview_page_id', 'session', 'slot_id', 'task_path'])
  } finally {
    await consumer.close()
    await server?.close()
    await serverBundle.close()
    await rm(temporary, { recursive: true, force: true })
  }
})
