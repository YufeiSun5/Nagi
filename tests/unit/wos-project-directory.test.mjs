import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import vm from 'node:vm'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, server: { middlewareMode: true, watch: null, ws: false } })
after(() => vite.close())
const { readProjectDirectoryIdentity } = await vite.ssrLoadModule('/src/sites/wos-project-directory.ts')
const origin = 'https://fixture.test'
const name = '独立计划工程'
const fixtureRow = {
  projectname: name,
  projectrepositoryid: '288230376151732260',
  projectrepositoryguid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  projectrootrepositoryname: name,
  projectrootrepositoryid: '288230376151732261',
  projectrootrepositoryguid: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  entitycopyid: '1200',
  projectdesc: 'fixture-only-unreturned-metadata'
}

function fixture(overrides = {}) {
  const node = (innerText = '', options = {}) => ({
    innerText, getClientRects: () => [1], checkVisibility: () => true, closest: () => null,
    querySelectorAll: () => [], ...options
  })
  const badge = node('当前工程')
  const projectLabel = node(name)
  const shown = node(overrides.cell ?? name, {querySelectorAll: () => overrides.badge ? [projectLabel, badge] : []})
  const header = [node('描述'), node('工程名称'), node('操作')]
  const table = node('', { __vue__: { data: overrides.rows ?? [fixtureRow, { projectname: 'other-project', projectdesc: 'other-private' }] } })
  header.forEach(cell => { cell.closest = selector => selector === '.el-table' ? table : null })
  const bodyRow = node('', { cells: [node(''), shown, node('')], closest: selector => selector === '.el-table' ? table : null,
                             querySelectorAll: () => [node('进入工程')] })
  table.querySelectorAll = query => query.includes('thead') ? header : [bodyRow]
  const dir = node('组态系统\n工程目录', {querySelectorAll: selector => selector === '.el-table' ? [table] : []})
  const document = {querySelectorAll: selector => selector.startsWith('[page-name=') ? [dir] : overrides.modal ? [node('确定')] : []}
  let reads = 0
  return {
    page: {
      state: () => ({}),
      observationStamp: () => ({ready: true, url: origin, navigation: 1, privacy: 0}),
      frameList: async () => [{ id: 'root', url: origin }, { id: 'directory', parentId: 'root', url: overrides.frameOrigin ?? origin }],
      evaluateInFrame: async (frame, source) => {
        assert.equal(frame, 'directory')
        if (overrides.drift && reads++ > 0) table.__vue__.data[0] = { ...fixtureRow, projectrepositoryid: '4000' }
        return vm.runInNewContext(source, { document, location: { origin }, performance: { timeOrigin: 1790000000000 } })
      }
    }
  }
}

test('returns one exact native project and the separately named ID fields without exposing other native rows', async () => {
  const { page } = fixture({cell: name + '\n当前工程', badge: true})
  const result = await readProjectDirectoryIdentity(page, origin, 'directory', name)
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    status: 'observed', name, id: fixtureRow.projectrepositoryid, guid: fixtureRow.projectrepositoryguid,
    rootRepositoryName: name, rootRepositoryId: fixtureRow.projectrootrepositoryid,
    rootRepositoryGuid: fixtureRow.projectrootrepositoryguid, source: 'native-config-project-directory',
    document: 1790000000000, nameColumn: 2
  })
})

test('rejects duplicate rows, a suffixed project name, invalid IDs, blocking modals and drift', async () => {
  for (const optional of [
    { rows: [fixtureRow, {...fixtureRow}] }, { cell: name + '当前工程' },
    { rows: [{...fixtureRow, projectrepositoryid: Number(fixtureRow.projectrepositoryid)}] },
    { rows: [{...fixtureRow, projectrootrepositoryguid: fixtureRow.projectrepositoryguid}] },
    { modal: true }, { drift: true }, { frameOrigin: 'https://wrong.test' }
  ]) {
    await assert.rejects(readProjectDirectoryIdentity(fixture(optional).page, origin, 'directory', name),
                         {code: 'wos_project_identity_unverified'})
  }
})
