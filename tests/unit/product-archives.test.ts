import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { gzipSync, gunzipSync } from 'node:zlib'
import { execFileSync } from 'node:child_process'
import { digest, createProductArchive, createPackArchive, readPackArchive } from '../../src/packs/product-archive.ts'
import { productForPack } from '../../src/packs/product.ts'
import { PackRegistry, packManifestSchema } from '../../src/packs/registry.ts'
import { SlotError } from '../../src/slots/write-gate.ts'
import type { PackManifest,SitePackContext } from '../../src/packs/types.ts'

function fixturePack(id: string, version: string, {platform = 'kf36', broken = false, marker = '',
  dynamic = [] as string[], declared = ['tool_' + id.replaceAll('-','_')], dependencies }: {platform?:string;broken?:boolean;marker?:string;dynamic?:string[];declared?:string[];dependencies?:PackManifest['dependencies']} = {}) {
  const entry = Buffer.from(broken ? 'broken export intentionally' :
    'export function registerSitePack({registerTool}) { for (const name of ' + JSON.stringify(dynamic) +
    ') registerTool(name,"",null,()=>true) }\n' + marker)
  const manifest: PackManifest = {apiVersion:1,id,name:id,version,platform,...(declared.length && {tools:declared}),
    entry:'index.mjs',files:{'index.mjs':digest(entry)},...(dependencies && {dependencies})}
  return {manifest,files:new Map([['manifest.json',Buffer.from(JSON.stringify(manifest))],['index.mjs',entry]])}
}

const observeRegistration = (registry:PackRegistry, ids?:string[]) => {
  const names:string[] = []
  const context = {registerTool:(name:string) => { names.push(name) }} as Pick<SitePackContext,'registerTool'>
  const slots = {} as SitePackContext['slots']
  registry.registerActiveSitePacks({...context,slots,SlotError},ids)
  return names
}

async function fixture(t: TestContext) {
  const temp = await mkdtemp(join(tmpdir(),'nagi-product-test-'))
  t.after(() => rm(temp,{recursive:true,force:true}))
  const sender = new PackRegistry(join(temp,'sender'))
  const recipient = new PackRegistry(join(temp,'recipient'))
  await Promise.all([sender.initialize(),recipient.initialize()])
  const archive = (name: string) => join(temp,name)
  async function install(registry: PackRegistry, pack: ReturnType<typeof fixturePack>) {
    const dir = join(registry.rootDirectory,pack.manifest.id,pack.manifest.version)
    await mkdir(dir,{recursive:true})
    for (const [name,bytes] of pack.files) await writeFile(join(dir,name),bytes)
    await registry.reload()
  }
  return {sender,recipient,archive,install}
}

test('single, subset, and all export only the selected product tools and scoped annotations', async t => {
  const {sender,recipient,archive,install} = await fixture(t)
  for (const id of ['kf-base','kf-design','kf-permissions']) await install(sender,fixturePack(id,'2.0.0'))
  await install(sender,fixturePack('wos-design','4.5.0',{platform:'wos45'}))
  for (const [tool,note] of [
    ['tool_kf_base','基础'],['tool_kf_design','设计'],['tool_kf_permissions','权限'],['tool_wos_design','其他产品'],
    ['list_slots','本机个人备注']
  ]) await sender.setToolNote(tool,note)
  await assert.rejects(sender.exportProductArchive('kf36',['wos-design'],archive('wrong.nagi-product')),/不属于/)
  const selected = await sender.exportProductArchive('kf36',['kf-base','kf-design','kf-base'],archive('selected.nagi-product'))
  assert.deepEqual(selected.packs.map(pack => pack.id),['kf-base','kf-design'])
  const inspected = await recipient.previewPackArchive(selected.path)
  assert.equal(inspected.product?.name,'KingFusion 3.6')
  assert.equal(inspected.sha256,selected.sha256)
  assert.equal(inspected.toolNoteCount,2)
  assert.ok(inspected.packs.every(pack => pack.disposition === 'new'))
  assert.equal(recipient.list().length,1)
  const parsed = await readPackArchive(selected.path,raw => packManifestSchema.parse(raw))
  assert.deepEqual(parsed.toolNotes,{tool_kf_base:'基础',tool_kf_design:'设计'})
  assert.ok(parsed.packs.every(pack => [...pack.files.keys()].sort().join(',') === 'index.mjs,manifest.json'))
  const one = await sender.exportProductArchive('kf36',['kf-design'],archive('one.nagi-product'))
  assert.deepEqual(one.packs.map(pack => pack.id),['kf-design'])
  const all = await sender.exportProductArchive('kf36',undefined,archive('all.nagi-product'))
  assert.deepEqual(all.packs.map(pack => pack.id).sort(),['kf-base','kf-design','kf-permissions'])
})

test('merges new and pre-existing packs, preserves active versions, and prevents same-version replacement', async t => {
  const {sender,recipient,archive,install} = await fixture(t)
  await install(sender,fixturePack('kf-existing','2.0.0'))
  await install(sender,fixturePack('kf-version','1.0.0'))
  await install(sender,fixturePack('kf-new','2.0.0'))
  await install(recipient,fixturePack('kf-existing','2.0.0'))
  await install(recipient,fixturePack('kf-version','3.0.0'))
  await recipient.setEnabled('kf-version',false)
  await sender.setToolNote('tool_kf_existing','分享名称')
  await sender.setToolNote('tool_kf_version','版本')
  await recipient.setToolNote('tool_kf_existing','接收方的名称')
  const file = await sender.exportProductArchive('kf36',undefined,archive('merge.nagi-product'))
  const preview = await recipient.previewPackArchive(file.path)
  assert.deepEqual(Object.fromEntries(preview.packs.map(pack => [pack.id,pack.disposition])),
    {'kf-existing':'existing','kf-new':'new','kf-version':'new_version'})
  assert.equal(preview.packs.find(pack => pack.id === 'kf-version')?.activeVersion,'3.0.0')
  await assert.rejects(recipient.importProductArchive(file.path,{expectedSha256:'0'.repeat(64)}),/与预览不一致/)
  const imported = await recipient.importProductArchive(file.path,{expectedSha256:preview.sha256})
  assert.deepEqual(imported.installed.sort(),['kf-new','kf-version'])
  assert.deepEqual(imported.skipped,['kf-existing'])
  assert.equal(imported.toolNotesStatus,'merged')
  assert.deepEqual(await recipient.notes.list(),{tool_kf_existing:'接收方的名称',tool_kf_version:'版本'})
  const version = recipient.list().find(pack => pack.id === 'kf-version')
  assert.equal(version?.version,'3.0.0')
  assert.equal(version?.status,'disabled')
  assert.equal((await readFile(join(recipient.rootDirectory,'kf-version','1.0.0','index.mjs'),'utf8')).includes('registerSitePack'),true)
  const second = await recipient.importProductArchive(file.path)
  assert.deepEqual(second.installed,[])
  assert.equal(second.skipped.length,3)
  await assert.rejects(recipient.importProductArchive(file.path,{activatePackIds:['outside']}),/本次归档/)
  await recipient.importProductArchive(file.path,{activatePackIds:['kf-version']})
  const switched = (await recipient.reload()).find(pack => pack.id === 'kf-version')
  assert.equal(switched?.version,'1.0.0')
  assert.equal(switched?.status,'disabled')

  const conflicting = fixturePack('kf-existing','2.0.0',{marker:'// different code'})
  const companion = fixturePack('kf-extra','2.0.0')
  const different = archive('conflict.nagi-product')
  await writeFile(different,await createProductArchive(productForPack(conflicting.manifest)!,[conflicting,companion]))
  assert.equal((await recipient.previewPackArchive(different)).packs[0].disposition,'conflict')
  await assert.rejects(recipient.importProductArchive(different),/版本存在冲突/)
  assert.ok(!recipient.list().some(pack => pack.id === 'kf-extra'))
})

test('invalid activation rolls back the whole product, and legacy import still handles both old and annotated single-pack archives', async t => {
  const {sender,recipient,archive,install} = await fixture(t)
  const valid = fixturePack('kf-intact','1.0.0')
  const broken = fixturePack('kf-corrupt','1.0.0',{broken:true})
  const compound = archive('compound.nagi-product')
  await writeFile(compound,await createProductArchive(productForPack(valid.manifest)!,[valid,broken]))
  await assert.rejects(recipient.importProductArchive(compound),/整批导入已取消/)
  assert.deepEqual(recipient.list().map(pack => pack.id),['core'])
  await assert.rejects(readFile(join(recipient.rootDirectory,valid.manifest.id,'1.0.0','index.mjs')),{code:'ENOENT'})

  await install(sender,valid)
  const originalPath = archive('old.nagi-pack')
  execFileSync('tar',['-czf',originalPath,'-C',join(sender.rootDirectory,valid.manifest.id,valid.manifest.version),'.'])
  assert.equal((await recipient.previewPackArchive(originalPath)).kind,'pack')
  assert.equal((await recipient.importPackArchive(originalPath)).id,valid.manifest.id)
  await sender.setToolNote('tool_kf_intact','共享注释')
  const shared = await sender.exportPackArchive(valid.manifest.id,archive('notes.nagi-pack'))
  const preview = await recipient.previewPackArchive(shared.path)
  assert.equal(preview.toolNoteCount,1)
  assert.equal(preview.packs[0].disposition,'existing')
  const legacy = await recipient.importPackArchive(shared.path,{id:valid.manifest.id,version:'1.0.0',name:valid.manifest.name})
  assert.equal(legacy.version,'1.0.0')
  assert.deepEqual(await recipient.notes.list(),{tool_kf_intact:'共享注释'})
})

test('unsafe tar paths, links, and file hash mismatches are rejected before install', async t => {
  const {recipient,archive} = await fixture(t)
  const original = await createPackArchive(fixturePack('kf-unsafe','1.0.0'))
  function checksum(header: Buffer) {
    header.fill(32,148,156)
    const sum = header.reduce((total,byte) => total + byte,0)
    header.write(sum.toString(8).padStart(6,'0') + '\0 ',148)
  }
  const changes: Array<[(h: Buffer) => unknown, RegExp]> = [
    [header => {header.fill(0,0,100); header.write('../outside',0)},/不安全的文件路径/],
    [header => {header[156] = 50; header.write('../outside',157)},/只允许普通文件/]
  ]
  for (const [edit,error] of changes) {
    const bytes = gunzipSync(original)
    const header = bytes.subarray(0,512)
    edit(header)
    checksum(header)
    const path = archive('unsafe.nagi-pack')
    await writeFile(path,gzipSync(bytes))
    await assert.rejects(recipient.previewPackArchive(path),error)
  }
  const corrupt = gunzipSync(original)
  corrupt[corrupt.indexOf(Buffer.from('export function'))] = 0x21
  const path = archive('bad-hash.nagi-pack')
  await writeFile(path,gzipSync(corrupt))
  await assert.rejects(recipient.importProductArchive(path),/SHA-256/)
  assert.deepEqual(recipient.list().map(pack => pack.id),['core'])
})

test('note write failure can be retried without reinstalling the selected pack', async t => {
  const {sender,recipient,archive,install} = await fixture(t)
  const pack = fixturePack('kf-retry-notes','1.0.0')
  await install(sender,pack)
  await sender.setToolNote('tool_kf_retry_notes','待重试的注释')
  const file = await sender.exportProductArchive('kf36',undefined,archive('note-retry.nagi-product'))
  const merge = recipient.notes.mergeMissing.bind(recipient.notes)
  recipient.notes.mergeMissing = async () => { throw Error('simulated note write failure') }
  const result = await recipient.importProductArchive(file.path)
  assert.deepEqual(result.installed,[pack.manifest.id])
  assert.equal(result.toolNotesStatus,'retry_required')
  recipient.notes.mergeMissing = merge
  const retry = await recipient.importProductArchive(file.path)
  assert.deepEqual(retry.installed,[])
  assert.equal(retry.toolNotesStatus,'merged')
  assert.equal((await recipient.notes.list()).tool_kf_retry_notes,'待重试的注释')
})

test('exports legacy dynamic tool notes in either archive and verifies ownership after a receiver restart', async t => {
  const {sender,recipient,archive,install} = await fixture(t)
  const dynamic = fixturePack('kf-legacy-dynamic','1.0.0',{declared:[],dynamic:['legacy_read','legacy_open']})
  const other = fixturePack('kf-legacy-other','1.0.0',{declared:[],dynamic:['other_read']})
  await install(sender,dynamic)
  await install(sender,other)
  assert.deepEqual(observeRegistration(sender,[dynamic.manifest.id]),['legacy_read','legacy_open'])
  observeRegistration(sender,[other.manifest.id])
  await sender.setToolNote('legacy_read','旧包读取')
  await sender.setToolNote('legacy_open','旧包打开')
  await sender.setToolNote('other_read','另一包注释')
  // Rediscovery of the same installed version keeps its already observed ownership.
  await sender.reload()
  const single = await sender.exportPackArchive(dynamic.manifest.id,archive('dynamic.nagi-pack'))
  const multi = await sender.exportProductArchive('kf36',[dynamic.manifest.id],archive('dynamic.nagi-product'))
  for (const file of [single.path,multi.path]) {
    const parsed = await readPackArchive(file,raw => packManifestSchema.parse(raw))
    assert.deepEqual(parsed.toolNoteCandidates,{[dynamic.manifest.id]:{legacy_read:'旧包读取',legacy_open:'旧包打开'}})
    assert.equal((await recipient.previewPackArchive(file)).toolNoteCount,2)
  }
  assert.deepEqual(recipient.list().map(pack => pack.id),['core'])
  await recipient.importPackArchive(single.path)
  const replay = await recipient.importProductArchive(multi.path)
  assert.equal(replay.toolNotesStatus,'pending_registration')
  assert.deepEqual(await recipient.notes.list(),{})
  const restarted = new PackRegistry(archive('recipient'))
  await restarted.initialize()
  assert.deepEqual(await restarted.notes.list(),{})
  await restarted.notes.set('legacy_open','本机显示名')
  assert.deepEqual(observeRegistration(restarted,[dynamic.manifest.id]),['legacy_read','legacy_open'])
  assert.deepEqual(await restarted.notes.list(),{legacy_open:'本机显示名',legacy_read:'旧包读取'})
})

test('one member cannot claim another member’s dynamic names or inject a note for a non-member', async t => {
  const {recipient,archive} = await fixture(t)
  const first = fixturePack('kf-first','1.0.0',{declared:[],dynamic:['first_tool']})
  const second = fixturePack('kf-second','1.0.0',{declared:[],dynamic:['second_tool']})
  const product = productForPack(first.manifest)!
  await assert.rejects(createProductArchive(product,[first,second],undefined,{'not-selected':{first_tool:'外部'}}),/不属于/)
  const file = archive('scoped-dynamic.nagi-product')
  await writeFile(file,await createProductArchive(product,[first,second],undefined,{
    'kf-first':{first_tool:'本包',second_tool:'冒名',unknown_tool:'不存在'},
  }))
  await recipient.importProductArchive(file)
  assert.deepEqual(observeRegistration(recipient,[second.manifest.id]),['second_tool'])
  assert.deepEqual(await recipient.notes.list(),{})
  assert.deepEqual(observeRegistration(recipient,[first.manifest.id]),['first_tool'])
  assert.deepEqual(await recipient.notes.list(),{first_tool:'本包'})
})

test('larger manifests retain all declared tools and still round-trip through archive validation', async t => {
  const {recipient,archive} = await fixture(t)
  const declared = Array.from({length:160},(_,index) => 'tool_large_' + index)
  const pack = fixturePack('kf-large','1.0.0',{declared})
  const file = archive('larger.nagi-pack')
  await writeFile(file,await createPackArchive(pack))
  assert.deepEqual((await recipient.importPackArchive(file)).tools,declared)
})

test('product preview lists missing, incompatible and wrong-version dependencies, and confirm enforces them atomically', async t => {
  const {sender,recipient,archive,install} = await fixture(t)
  const main = fixturePack('kf-main','2.0.0',{dependencies:[
    {id:'kf-engine',minVersion:'1.2.0-rc.2',maxVersionExclusive:'2.0.0'},
    {id:'core',minVersion:'1.0.0'}
  ]})
  const engine = fixturePack('kf-engine','1.2.0-rc.10')
  await install(sender,main)
  await install(sender,engine)
  const partial = await sender.exportProductArchive('kf36',['kf-main'],archive('partial.nagi-product'))
  const missing = await recipient.previewPackArchive(partial.path)
  assert.deepEqual(missing.compatibility,{productId:'kf36',coreApiVersion:1,compatibleWith:['core','kf36']})
  assert.deepEqual(missing.packs[0].dependencies,main.manifest.dependencies)
  assert.deepEqual(missing.issues,[{packId:'kf-main',dependencyId:'kf-engine',code:'missing_dependency',
    minVersion:'1.2.0-rc.2',maxVersionExclusive:'2.0.0'}])
  await assert.rejects(recipient.importProductArchive(partial.path),/kf-main → kf-engine/)
  assert.ok(!recipient.list().some(pack => pack.id === 'kf-main'))
  await install(recipient,fixturePack('kf-engine','2.0.0',{platform:'wos'}))
  assert.equal((await recipient.previewPackArchive(partial.path)).issues?.[0].code,'incompatible_dependency')
  await recipient.uninstallPack('kf-engine')
  await install(recipient,fixturePack('kf-engine','2.0.0'))
  assert.equal((await recipient.previewPackArchive(partial.path)).issues?.[0].code,'dependency_version')
  const full = await sender.exportProductArchive('kf36',undefined,archive('complete.nagi-product'))
  const compatible = await recipient.previewPackArchive(full.path)
  assert.equal(compatible.issues,undefined)
  assert.deepEqual((await recipient.importProductArchive(full.path)).installed.sort(),['kf-engine','kf-main'])
  assert.equal(recipient.list().find(pack => pack.id === 'kf-engine')?.version,'2.0.0')
  assert.equal((await recipient.previewPackArchive(partial.path)).issues,undefined)
  await recipient.uninstallPack('kf-engine')
  await assert.rejects(recipient.importProductArchive(partial.path,{expectedSha256:partial.sha256}),/kf-main → kf-engine/)
  await assert.rejects(recipient.importPackArchive((await sender.exportPackArchive('kf-main',archive('old-deps.nagi-pack'))).path),/kf-main → kf-engine/)
})

test('product preview reports future Core API and false product compatibility without changing installed state', async t => {
  const {recipient,archive} = await fixture(t)
  const pack = fixturePack('kf-intact','1.0.0')
  const buffer = gunzipSync(await createProductArchive(productForPack(pack.manifest)!,[pack]))
  const api = buffer.indexOf(Buffer.from('"coreApiVersion":1'))
  assert.ok(api > 0)
  buffer[api + Buffer.byteLength('"coreApiVersion":')] = 50
  const future = archive('future.nagi-product')
  await writeFile(future,gzipSync(buffer))
  const preview = await recipient.previewPackArchive(future)
  assert.equal(preview.compatibility?.coreApiVersion,2)
  assert.equal(preview.issues?.[0].code,'core_api_unsupported')
  await assert.rejects(recipient.importProductArchive(future),/Core API/)
  const compatibility = buffer.indexOf(Buffer.from('"compatibleWith":["core","kf36"]'))
  assert.ok(compatibility > 0)
  Buffer.from('wosx').copy(buffer,compatibility + Buffer.byteLength('"compatibleWith":["core","'))
  await writeFile(future,gzipSync(buffer))
  assert.ok((await recipient.previewPackArchive(future)).issues?.some(issue => issue.code === 'product_compatibility_invalid'))
  assert.deepEqual(recipient.list().map(item => item.id),['core'])
})
