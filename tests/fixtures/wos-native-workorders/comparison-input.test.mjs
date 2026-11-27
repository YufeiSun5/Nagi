import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { prepareComparison } from './prepare-comparison.mjs'
import { taskChange } from './workorders.mjs'

const hash = value => createHash('sha256').update(value).digest('hex')
const permitted = ['TASK.md', 'manifest.json', 'requests.json', 'run-request.mjs', 'workorders.json', 'workorders.mjs']

test('both arms instantiate identical working old business code, and only receive common inputs', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'nagi-workorders-arms-'))
  try {
    const directory = join(tmp, 'pair')
    const packet = await prepareComparison(directory)
    assert.equal(packet.initial_source_sha256, '082ec1de581ec365effa87d2fe01168a1f098a3805dc82327c16313282b21fdd')
    assert.equal(packet.task_sha256, '2e881932555cfa81728332b9c48f258153e2803fe36d5ac2c87888fb599503ae')
    assert.deepEqual((await readdir(directory)).sort(), ['legacy', 'workflow'])
    const legacy = name => readFile(join(directory, 'legacy', name))
    const workflow = name => readFile(join(directory, 'workflow', name))
    assert.deepEqual((await readdir(join(directory, 'legacy'))).sort(), permitted)
    assert.deepEqual((await readdir(join(directory, 'workflow'))).sort(), permitted)
    const manifest = JSON.parse(await legacy('manifest.json'))
    for (const name of permitted) {
      const [left, right] = await Promise.all([legacy(name), workflow(name)])
      assert.deepEqual(left, right, name)
      const expected = name === 'manifest.json' ? packet.shared_manifest_sha256 : manifest.files[name].sha256
      assert.equal(hash(left), expected, name)
    }
    assert.equal(hash(await legacy('workorders.mjs')), packet.initial_source_sha256)
    const rows = JSON.parse(await workflow('workorders.json'))
    const cases = JSON.parse(await legacy('requests.json'))
    assert.deepEqual(cases.mixed, taskChange.request)
    for (const arm of packet.arms) {
      const loaded = await import(pathToFileURL(join(directory, arm, 'workorders.mjs')))
      const baseline = loaded.queryWorkOrders(rows, cases.initial)
      assert.equal(baseline.ok, true)
      assert.deepEqual(Object.keys(baseline.data), ['items', 'total', 'page', 'pageSize'])
      assert.equal(baseline.data.total, 480)
      assert.equal(baseline.data.items.length, 20)
      const legacyMixed = loaded.queryWorkOrders(rows, cases.mixed)
      assert.ok(!Object.hasOwn(legacyMixed.data, 'aggregates'))
      assert.equal(loaded.queryWorkOrders(rows, cases.invalid).ok, true)
      assert.equal(loaded.getWorkOrder(rows, baseline.data.items[0].id).ok, true)
    }
    await assert.rejects(prepareComparison(directory), { code: 'EEXIST' })
  } finally { await rm(tmp, { recursive: true, force: true }) }
})
