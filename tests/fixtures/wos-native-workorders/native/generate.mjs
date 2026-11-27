import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultQuery, generateWorkOrders, taskChange } from '../workorders.mjs'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const method = 'IQueryWorkOrders'
const revision = { baseline: 'baseline', candidate: 'native-v1' }
const fields = { sortBy: 'sortby', sortDirection: 'sortdirection', pageSize: 'pagesize' }
const directory = fileURLToPath(new URL('./', import.meta.url))

export function requestFields({ requestid, operation, request, id }) {
  const result = { requestid, operation }
  if (operation === 'detail') return { ...result, id }
  for (const [name, value] of Object.entries(request)) {
    result[fields[name] ?? name] = Array.isArray(value) ? value.join(',') : value
  }
  return result
}

function headers(author, taskPath, purpose) {
  if (!author || !taskPath || /[\r\n\u0000]/.test(author + taskPath)) throw new Error('Invalid native source provenance')
  return '// 修改人：' + author + '\n// 任务包：' + taskPath + '\n// 目的：' + purpose + '\n'
}

export function onCreate(cases, author, taskPath) {
  const body = cases.flatMap(sample => {
    const suffix = cases.length === 1 ? '' : sample.key[0].toUpperCase() + sample.key.slice(1)
    const input = 'testRequest' + suffix
    const output = 'resultText' + suffix
    const params = Object.entries(requestFields(sample)).map(([key, value]) => {
      if (typeof value === 'string') return input + '[' + JSON.stringify(key) + '] = ' + JSON.stringify(value) + ';'
      if (Number.isSafeInteger(value)) return input + '[' + JSON.stringify(key) + '] = (int32)' + value + ';'
      throw new Error('Unsupported sample parameter')
    })
    return ['stringMap<var> ' + input + ';', 'string ' + output + ';', ...params,
      output + ' = ' + method + '(' + input + ');']
  })
  return headers(author, taskPath, '使用原生临时 App 执行冻结的只读样例。') +
    ['// [伪代码-1] 组装同一组 StringMap 并调用同一公开业务方法。',
      'int32 observationBoundary;', ...body,
      '// [伪代码-2] 只在所有返回值赋值后暂停读取当前变量。',
      'observationBoundary = 1;', ''].join('\n')
}

export const samples = [
  { key: 'normal', requestid: 'native-workorders-normal', operation: 'query', request: taskChange.request },
  { key: 'empty', requestid: 'native-workorders-empty', operation: 'query',
    request: { ...defaultQuery, keyword: '不存在的设备-99999' } },
  { key: 'invalid', requestid: 'native-workorders-invalid', operation: 'query', request: { ...defaultQuery, keyword: '泵'.repeat(81) } },
  { key: 'detail', requestid: 'native-workorders-detail', operation: 'detail', id: 'WO-0329' }
]

export async function nativeArtifacts({ author = 'S01孙宇飞', taskPath = 'tests/fixtures/wos-native-workorders/native' } = {}) {
  const template = await readFile(join(directory, 'IQueryWorkOrders.body.tpl'), 'utf8')
  const rows = generateWorkOrders()
  const dictionary = { plants: [], areas: [], types: [], issues: [], inspections: [], dates: [], requesters: [], technicians: [] }
  const add = (values, value) => {
    const index = values.indexOf(value)
    if (index !== -1) return index + 1
    values.push(value)
    return values.length
  }
  for (const row of rows) {
    dictionary.plants[Number(row.plant.slice(1)) - 1] = row.plantName
    dictionary.areas[Number(row.area.slice(1)) - 1] = row.areaName
  }
  const packed = rows.map((row, index) => {
    const [, number, equipment] = row.equipment.match(/^A[0-9]{2}-([0-9]{2}) (.+)$/u) ?? []
    const type = add(dictionary.types, equipment)
    const issue = add(dictionary.issues, row.title.slice(equipment.length))
    const prefix = row.areaName + ' ' + row.equipment + '，'
    if (row.id !== 'WO-' + String(index + 1).padStart(4, '0') || !row.description.startsWith(prefix) || !row.description.endsWith('。')) {
      throw new Error('Synthetic row shape cannot be packed losslessly')
    }
    const inspection = add(dictionary.inspections, row.description.slice(prefix.length, -1))
    return [
      Number(row.area.slice(1)), Number(number), type, issue, inspection,
      add(dictionary.requesters, row.requestedBy), row.technician ? add(dictionary.technicians, row.technician) : 0,
      ['NEW', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'].indexOf(row.status) + 1,
      Number(row.priority.slice(1)), add(dictionary.dates, row.createdAt), add(dictionary.dates, row.updatedAt),
      row.downtimeMinutes, row.estimatedMinutes
    ].join('|')
  })
  const lines = []
  for (let offset = 0; offset < packed.length; offset += 12) {
    lines.push('    ' + packed.slice(offset, offset + 12).map(value => JSON.stringify(value)).join(','))
  }
  const dictionarySource = Object.entries(dictionary).map(([key, values]) =>
    key + '={' + values.map(value => JSON.stringify(value)).join(',') + '};').join('\n')
  const dataset = hash(JSON.stringify(rows))
  const output = Object.fromEntries(Object.entries(revision).map(([stage, name]) => {
    const source = headers(author, taskPath, '按冻结样例运行非生产检修工单查询与详情。') + template
      .replace('@@DATA@@', () => lines.join(',\n'))
      .replace('@@DICTIONARY@@', () => dictionarySource)
      .replace('@@DATA_HASH@@', dataset)
      .replaceAll(/@@FEATURE_BEGIN@@\n([\s\S]*?)@@FEATURE_END@@\n/g, (_, block) => stage === 'candidate' ? block : '')
      .replace(/@@BASELINE_BEGIN@@\n([\s\S]*?)@@BASELINE_END@@\n/, (_, block) => stage === 'baseline' ? block : '')
      .replace('@@REVISION@@', name)
    return [stage, source]
  }))
  return { dataset, ...output, samples: Object.fromEntries(samples.map(sample => [sample.key, onCreate([sample], author, taskPath)])), suite: onCreate(samples, author, taskPath) }
}

async function writeNative(output, args) {
  const assets = await nativeArtifacts(args)
  const manifest = {
    schema: 1, method, parameter: 'stringMap<var> request', returns: 'string',
    dataset_sha256: assets.dataset, notice: 'WOS native candidates. Static checks do not establish compilation or runtime execution.',
    stages: {}, samples: {}
  }
  for (const stage of Object.keys(revision)) {
    await mkdir(join(output, stage), { recursive: true })
    const path = stage + '/' + method + '.txt'
    await writeFile(join(output, path), assets[stage])
    manifest.stages[stage] = { path, bytes: Buffer.byteLength(assets[stage]), sha256: hash(assets[stage]), revision: revision[stage] }
  }
  await mkdir(join(output, 'self-debug'), { recursive: true })
  for (const sample of samples) {
    const source = assets.samples[sample.key]
    const path = 'self-debug/' + sample.key + '.txt'
    await writeFile(join(output, path), source)
    manifest.samples[sample.key] = { path, sha256: hash(source), request: requestFields(sample),
      pause_line: source.split('\n').findIndex(line => line === 'observationBoundary = 1;') + 1 }
  }
  const suitePath = 'self-debug/suite.txt'
  await writeFile(join(output, suitePath), assets.suite)
  manifest.suite = { path: suitePath, bytes: Buffer.byteLength(assets.suite), sha256: hash(assets.suite),
    pause_line: assets.suite.split('\n').findIndex(line => line === 'observationBoundary = 1;') + 1,
    cases: Object.fromEntries(samples.map(sample => [sample.key, requestFields(sample)])) }
  await writeFile(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  return manifest
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , output, taskPath, author, ...extras] = process.argv
  if (!output || extras.length) throw new Error('Usage: node native/generate.mjs <output> [task-path] [author]')
  console.log(JSON.stringify(await writeNative(resolve(output), { taskPath, author }), null, 2))
}
