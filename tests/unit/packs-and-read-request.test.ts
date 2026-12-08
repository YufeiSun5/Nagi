import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { rolldown } from 'rolldown'
import { PackRegistry, buildPackManifestHashes } from '../../src/packs/registry.ts'
import type { Harness } from '../../src/browser/harness.ts'
import type { Slots } from '../../src/slots/service.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')

async function loadListenMcp() {
  const cacheDir = join(root, 'node_modules/.cache')
  await mkdir(cacheDir, { recursive: true })
  const dir = await mkdtemp(join(cacheDir, 'nagi-packs-mcp-'))
  const out = join(dir, 'server.mjs')
  const build = await rolldown({
    input: join(root, 'src/mcp/server.ts'),
    platform: 'node',
    external: id => !id.startsWith('.') && !isAbsolute(id) && !id.startsWith('\0')
  })
  await build.write({ file: out, format: 'es' })
  const mod = await import(pathToFileURL(out).href)
  return { listenMcp: mod.listenMcp, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

async function mcpRequest(url: string, token: string, method: string, params: Record<string, unknown> = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`,
      'MCP-Protocol-Version': '2025-03-26'
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  })
  assert.equal(res.status, 200)
  return res.json() as Promise<{ result: Record<string, unknown> }>
}

test('PackRegistry supports .nagi-pack roundtrip, SHA-256 rollback, read_request redaction, and WOS platform filter', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'nagi-packs-data-'))
  const workDir = await mkdtemp(join(tmpdir(), 'nagi-packs-work-'))
  try {
    const registry = new PackRegistry(dataDir)
    await registry.initialize()

    // 1. Create a valid v1.0.0 site pack for wos + export/import roundtrip
    const v1Dir = join(registry.rootDirectory, 'wos45', '1.0.0')
    await mkdir(v1Dir, { recursive: true })
    await writeFile(join(v1Dir, 'index.mjs'),
      `export function registerSitePack(ctx) { /* placeholder site pack */ }\n`, 'utf8')
    const v1Files = await buildPackManifestHashes(v1Dir)
    await writeFile(join(v1Dir, 'manifest.json'), JSON.stringify({
      apiVersion: 1,
      id: 'wos45',
      name: 'WOS 4.5 能力包',
      version: '1.0.0',
      platform: 'wos',
      disabledGenericTools: ['read_request', 'act_on_page_state', 'run_page_flow'],
      entry: 'index.mjs',
      files: v1Files
    }, null, 2), 'utf8')

    await registry.reload()
    assert.equal(registry.isGenericToolDisabled('wos', 'read_request'), true)
    assert.equal(registry.isGenericToolDisabled('web', 'read_request'), false)

    // Export and re-import into a second fresh registry
    const archive = await registry.exportPackArchive('wos45', workDir)
    assert.match(archive.sha256, /^[a-f0-9]{64}$/)
    const dataDir2 = await mkdtemp(join(tmpdir(), 'nagi-packs-data2-'))
    try {
      const registry2 = new PackRegistry(dataDir2)
      await registry2.initialize()
      await assert.rejects(registry2.importPackArchive(archive.path, { id: 'other', version: '1.0.0', name: 'Other' }), /所选分享不一致/)
      assert.equal(registry2.list().some(p => p.id === 'wos45'), false)
      const imported = await registry2.importPackArchive(archive.path)
      assert.equal(imported.id, 'wos45')
      assert.equal(imported.status, 'ready')
      assert.deepEqual([...imported.disabledGenericTools].sort(), ['act_on_page_state', 'read_request', 'run_page_flow'])
    } finally {
      await rm(dataDir2, { recursive: true, force: true })
    }

    // 2. Corrupt v2.0.0 falls back to previous_version_active (v1.0.0)
    const v2Dir = join(registry.rootDirectory, 'wos45', '2.0.0')
    await mkdir(v2Dir, { recursive: true })
    await writeFile(join(v2Dir, 'index.mjs'), 'export const broken = true\n', 'utf8')
    await writeFile(join(v2Dir, 'manifest.json'), JSON.stringify({
      apiVersion: 1,
      id: 'wos45',
      name: 'WOS 4.5 能力包',
      version: '2.0.0',
      platform: 'wos',
      disabledGenericTools: ['read_request'],
      entry: 'index.mjs',
      files: { 'index.mjs': createHash('sha256').update('wrong').digest('hex') }
    }), 'utf8')
    const listAfterCorrupt = await registry.reload()
    const wosSummary = listAfterCorrupt.find(p => p.id === 'wos45')
    assert.equal(wosSummary?.status, 'previous_version_active')
    assert.equal(wosSummary?.version, '1.0.0')

    // 3. MCP read_request: allowed on web seat, blocked & hidden on WOS seat
    const webSlot = randomUUID()
    const wosSlot = randomUUID()
    const webPage = randomUUID()
    const wosPage = randomUUID()
    const platforms = new Map<string, string>([[webSlot, 'web'], [wosSlot, 'wos']])
    const fakeSlots = {
      snapshot: () => ({
        slots: [
          { slot_id: webSlot, profile_id: 'KF36-fixture', platform: 'web', pages: [{ page_id: webPage }] },
          { slot_id: wosSlot, platform: 'wos', pages: [{ page_id: wosPage }] }
        ],
        profiles: [],
        takeover: null
      }),
      slotPlatform: (id: string) => platforms.get(id) ?? null,
      requireGenericToolAllowed: (id: string, toolName: string, check?: (p: string | null, t: string) => boolean) => {
        const p = platforms.get(id) ?? null
        if (check ? check(p, toolName) : p === 'wos') {
          const err = new Error('disabled') as Error & { code: string }
          err.code = 'generic_tool_disabled_for_platform'
          throw err
        }
      },
      page: (_slotId: string, pageId: string) => ({
        id: pageId,
        requestBody: async (reqId: string) => ({
          request_id: reqId,
          method: 'POST',
          url: 'https://example.com/api/login',
          status: 'available',
          body: '{"user":"alice","password":"[REDACTED]"}',
          bytes: 39,
          truncated: false,
          redacted: true
        })
      })
    } as unknown as Slots
    const fakeSettings = {
      snapshot: async () => ({}),
      save: async () => ({}),
      workflows: async () => ({ directory: '', tools: [] }),
      chromeExtensions: async () => ({ extensions: [] }),
      installExtension: async () => ({ extension: null }),
      updateExtension: async () => ({ extensions: [] }),
      removeExtension: async () => ({ extensions: [] })
    }
    const masterToken = randomBytes(32).toString('hex')
    const { listenMcp, cleanup } = await loadListenMcp()
    const listener = await listenMcp(fakeSlots, {} as Harness, 0, masterToken, fakeSettings, undefined, undefined, undefined, registry)
    try {
      // Master calling read_request on webSlot succeeds
      const webRes = await mcpRequest(listener.url, masterToken, 'tools/call', {
        name: 'read_request',
        arguments: { slot_id: webSlot, page_id: webPage, request_id: 'req-1' }
      })
      assert.equal(webRes.result.isError, undefined)
      const webData = JSON.parse((webRes.result.content as Array<{ text: string }>)[0].text)
      assert.equal(webData.status, 'available')
      assert.equal(webData.redacted, true)
      assert.ok(webData.body.includes('[REDACTED]'))

      // Master calling read_request on wosSlot is rejected
      const wosRes = await mcpRequest(listener.url, masterToken, 'tools/call', {
        name: 'read_request',
        arguments: { slot_id: wosSlot, page_id: wosPage, request_id: 'req-2' }
      })
      assert.equal(wosRes.result.isError, true)

      // Scoped WOS token does NOT see read_request in tools/list; scoped web token DOES see it
      const wosLease = await mcpRequest(listener.url, masterToken, 'tools/call', {
        name: 'issue_slot_lease', arguments: { slot_id: wosSlot, holder: 'wos-child' }
      })
      const wosToken = JSON.parse((wosLease.result.content as Array<{ text: string }>)[0].text).token as string
      const wosTools = ((await mcpRequest(listener.url, wosToken, 'tools/list')).result.tools as Array<{ name: string }>).map(t => t.name)
      assert.equal(wosTools.includes('read_request'), false)

      const webLease = await mcpRequest(listener.url, masterToken, 'tools/call', {
        name: 'issue_slot_lease', arguments: { slot_id: webSlot, holder: 'web-child' }
      })
      const webToken = JSON.parse((webLease.result.content as Array<{ text: string }>)[0].text).token as string
      const webTools = ((await mcpRequest(listener.url, webToken, 'tools/list')).result.tools as Array<{ name: string }>).map(t => t.name)
      assert.equal(webTools.includes('read_request'), true)
      assert.equal(webTools.includes('stop_slot'), false)
      assert.equal(webTools.includes('wos_login'), false)

      assert.equal(webTools.includes('reload_capability_packs'), false)
      assert.equal(wosTools.includes('reload_capability_packs'), false)
      const staged = join(registry.rootDirectory, 'sample', '1.0.0')
      await mkdir(staged, { recursive: true })
      await writeFile(join(staged, 'manifest.json'), JSON.stringify({
        apiVersion: 1, id: 'sample', name: 'Sample', version: '1.0.0', tools: [], files: {}
      }))
      const prohibited = await mcpRequest(listener.url, webToken, 'tools/call', {
        name: 'reload_capability_packs', arguments: {}
      })
      assert.ok(!prohibited.result || prohibited.result.isError)
      assert.ok(!registry.list().some(pack => pack.id === 'sample'))
      const refresh = await mcpRequest(listener.url, masterToken, 'tools/call', {
        name: 'reload_capability_packs', arguments: {}
      })
      assert.equal(refresh.result.isError, undefined)
      const receipt = JSON.parse((refresh.result.content as Array<{ text: string }>)[0].text)
      assert.ok(receipt.packs.some((p: {id: string; status: string}) => p.id === 'sample' && p.status === 'ready'))
      const reopened = await mcpRequest(listener.url, webToken, 'tools/call', { name: 'list_slots', arguments: {} })
      const retained = JSON.parse((reopened.result.content as Array<{text: string}>)[0].text).slots[0]
      assert.equal(retained.slot_id, webSlot)
      assert.equal(retained.pages[0].page_id, webPage)

      // 4. Custom user tool disable rule takes effect immediately + restores to default cleanly
      await registry.setToolRule('read_request', { mode: 'disable_all' })
      const webToolsAfterGlobalDisable = ((await mcpRequest(listener.url, webToken, 'tools/list')).result.tools as Array<{ name: string }>).map(t => t.name)
      assert.equal(webToolsAfterGlobalDisable.includes('read_request'), false)
      await registry.setToolRule('read_request', null)
      assert.equal(registry.isToolDisabledForPlatform('wos', 'read_request'), true)
      assert.equal(registry.isToolDisabledForPlatform('web', 'read_request'), false)

      // 5. Real wos45 disable switch removes WOS tools from MCP
      await registry.setEnabled('wos45', false)
      assert.equal(registry.isPlatformPackEnabled('wos'), false)
      const masterToolsWithWosOff = ((await mcpRequest(listener.url, masterToken, 'tools/list')).result.tools as Array<{ name: string }>).map(t => t.name)
      assert.equal(masterToolsWithWosOff.includes('inspect_wos_seat'), false)
      await registry.setEnabled('wos45', true)
      assert.equal(registry.isPlatformPackEnabled('wos'), true)

      const fixtureTools = ['fixture_controls', 'fixture_permissions']
      for (const name of fixtureTools) {
        const id = name.replace('_', '-')
        const dir = join(registry.rootDirectory, id, '1.0.0')
        await mkdir(dir, {recursive:true})
        await writeFile(join(dir,'index.mjs'), 'import {z} from ' + JSON.stringify(import.meta.resolve('zod')) +
          '; export function registerSitePack({registerTool}) { registerTool(' + JSON.stringify(name) +
          ', "Fixture pack", z.strictObject({slot_id:z.uuid()}), () => ({ok:true})); }')
        await writeFile(join(dir,'manifest.json'), JSON.stringify({apiVersion:1,id,name,platform:'kf36',version:'1.0.0',entry:'index.mjs',
          tools:[name],files:await buildPackManifestHashes(dir)}))
      }
      await registry.reload()
      const toolNames = async (token: string) =>
        ((await mcpRequest(listener.url, token, 'tools/list')).result.tools as Array<{name: string}>).map(tool => tool.name)
      const resultData = (response: Awaited<ReturnType<typeof mcpRequest>>) =>
        JSON.parse((response.result.content as Array<{text: string}>)[0].text)

      const notesCall = (name:string,args:Record<string,unknown>) => mcpRequest(listener.url, masterToken,'tools/call',{name,arguments:args})
      const personal = '仅存在于个人注释中的名称'
      await notesCall('set_capability_tool_note',{tool_name:'fixture_controls',note:personal})
      assert.deepEqual(resultData(await notesCall('read_capability_tool_notes',{query:'个人注释'})),{fixture_controls:personal})
      assert.ok(!JSON.stringify(await mcpRequest(listener.url,masterToken,'tools/list')).includes(personal))
      assert.ok(!JSON.stringify(await mcpRequest(listener.url,webToken,'tools/list')).includes(personal))
      const freshRegistry = new PackRegistry(dataDir)
      assert.equal((await freshRegistry.notes.list()).fixture_controls,personal)
      await Promise.all([registry.notes.mergeMissing({fixture_controls:'incoming',fixture_permissions:'补充'}),
        registry.notes.set('fixture_controls',personal)])
      assert.deepEqual(await registry.notes.list(),{fixture_controls:personal,fixture_permissions:'补充'})
      await notesCall('set_capability_tool_note',{tool_name:'fixture_controls',note:''})
      assert.deepEqual(resultData(await notesCall('read_capability_tool_notes',{tool_name:'fixture_controls'})),{})
      const legacy = await toolNames(webToken)
      assert.ok(fixtureTools.every(name => legacy.includes(name)))
      const catalog = resultData(await mcpRequest(listener.url, masterToken, 'tools/call', {
        name:'list_capability_packs', arguments:{catalog_only:true}
      }))
      assert.ok(catalog.packs.some((pack: {id:string}) => pack.id === 'fixture-controls'))
      assert.ok(catalog.packs.every((pack: object) => !('tools' in pack) && !('toolPolicies' in pack)))
      const detail = resultData(await mcpRequest(listener.url, masterToken, 'tools/call', {
        name:'list_capability_packs', arguments:{pack_ids:['fixture-controls']}
      }))
      assert.deepEqual(detail.packs.map((pack: {id:string,tools:string[]}) => [pack.id,pack.tools]),
        [['fixture-controls',['fixture_controls']]])

      const grant = async (ids: string[]) => mcpRequest(listener.url, masterToken, 'tools/call', {
        name:'issue_slot_lease', arguments:{slot_id:webSlot,holder:'new-web-child',replace:true,capability_pack_ids:ids}
      })
      assert.equal(resultData(await grant(['missing-fixture'])).code,'capability_pack_unavailable')
      assert.deepEqual(await toolNames(webToken),legacy)
      assert.equal(resultData(await grant(['wos45','fixture-controls'])).code,'capability_product_mismatch')
      assert.equal((await toolNames(wosToken)).includes('fixture_controls'),false)
      assert.equal((await toolNames(webToken)).includes('inspect_wos_seat'),false)
      const wosMix = await mcpRequest(listener.url,masterToken,'tools/call',{name:'issue_slot_lease',
        arguments:{slot_id:wosSlot,holder:'mix',replace:true,capability_pack_ids:['fixture-permissions']}})
      assert.equal(resultData(wosMix).code,'capability_product_mismatch')
      const selected = resultData(await grant(['fixture-controls']))
      assert.deepEqual(selected.capability_pack_ids,['fixture-controls'])
      const scoped = await toolNames(selected.token)
      assert.ok(scoped.includes('list_slots') && scoped.includes('fixture_controls'))
      assert.ok(!scoped.includes('fixture_permissions') && scoped.length < legacy.length)
      const call = async (token: string, name: string) =>
        mcpRequest(listener.url, token, 'tools/call', {name,arguments:{slot_id:webSlot}})
      assert.deepEqual(resultData(await call(selected.token,'fixture_controls')),{ok:true})
      assert.ok((await call(selected.token,'fixture_permissions')).result.isError)
      const inherited = resultData(await mcpRequest(listener.url, masterToken, 'tools/call', {
        name:'handover_slot_lease', arguments:{slot_id:webSlot,next_holder:'next-web-child',expected_lease_id:selected.lease_id}
      }))
      assert.deepEqual(inherited.capability_pack_ids,['fixture-controls'])
      assert.deepEqual(await toolNames(inherited.token),scoped)
      await registry.setEnabled('fixture-controls',false)
      assert.ok(!(await toolNames(inherited.token)).includes('fixture_controls'))
      const coreOnly = resultData(await grant([]))
      const coreTools = await toolNames(coreOnly.token)
      assert.ok(coreTools.includes('list_slots') && fixtureTools.every(name => !coreTools.includes(name)))
    } finally {
      listener.close()
      await cleanup()
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true })
    await rm(workDir, { recursive: true, force: true })
  }
})
