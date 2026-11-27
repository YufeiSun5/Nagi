import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { generateWorkOrders, getWorkOrder, queryWorkOrders } from '../workorders.mjs'
import { onCreate, requestFields, samples } from './generate.mjs'

const revision = 'native-v2'
const dataset = '1aec09159faa203e93f26187e71195f039ce05ce31776b962b296312bb2874e3'
const baseline = '1b39970137a2689fc6125752f3b1c3a89c8dd02bc2da883d4b77a261c2245dee'
const task = 'wos4-artifacts/tasks/S01孙宇飞-20261121-静航检修派工AB验证'
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

const [normal, , invalid, detail] = samples
const requests = [
  { ...normal, request: { ...normal.request, mindowntime: 60 } },
  { ...normal, key: 'empty', requestid: 'native-workorders-empty', request: { ...normal.request, mindowntime: 300 } },
  { ...invalid, request: { ...normal.request, mindowntime: 301 } },
  detail
]

const empty = { downtime: 0, estimated: 0, overruncount: 0, overrun: 0 }
const golden = {
  normal: { total: 5, ids: ['WO-0329', 'WO-0266'], status: [0, 1, 2, 2, 0],
    area: [{ plant: 'P02', area: 'A05', count: 5, downtime: 695 }],
    capacity: { downtime: 695, estimated: 565, overruncount: 4, overrun: 158 } },
  empty: { total: 0, ids: [], status: [0, 0, 0, 0, 0], area: [], capacity: empty },
  invalid: { code: 'INVALID_FILTER', field: 'mindowntime' },
  detail: 'WO-0329'
}

function replaceOnce(source, before, after) {
  const position = source.indexOf(before)
  assert.ok(position >= 0 && source.indexOf(before, position + before.length) < 0, 'The native baseline does not match the frozen revision.')
  return source.slice(0, position) + after + source.slice(position + before.length)
}

export function revision2Source(bytes) {
  assert.equal(hash(bytes), baseline)
  let source = bytes.toString('utf8')
  source = replaceOnce(source, '按冻结样例运行非生产检修工单查询与详情。', '增加检修派工停机阈值和超预计汇总。')
  source = replaceOnce(source, 'response, error, data, aggregates, group, item;', 'response, error, data, aggregates, group, item, capacity;')
  source = replaceOnce(source, 'string operation, loadField', 'int32 minDowntime, estimated, totalDowntime, totalEstimated, overrunCount, totalOverrun;\nstring operation, loadField')
  source = replaceOnce(source, '"sortdirection","id"};', '"sortdirection","mindowntime","id"};')
  source = replaceOnce(source, 'response["revision"]="native-v1";', 'response["revision"]="native-v2";')
  source = replaceOnce(source, 'detailIndex=0;', 'detailIndex=0; minDowntime=0; totalDowntime=0; totalEstimated=0; overrunCount=0; totalOverrun=0;')
  source = replaceOnce(source, '            if(candidate=="page" || candidate=="pagesize")',
    `            // 原理：阈值与停机字段同为整数分钟，拒绝隐式类型转换和越界值。
            if(candidate=="mindowntime")
            {
                loadField="mindowntime"; errorText="最低停机时长必须是 0 至 300 的整数";
                if(Typeof(request[candidate])!="int32") { errorCode="INVALID_FILTER"; break; }
                minDowntime=(int32)request[candidate];
                if(minDowntime<0 || minDowntime>300) { errorCode="INVALID_FILTER"; break; }
            }
            else if(candidate=="page" || candidate=="pagesize")`)
  source = replaceOnce(source, '    if(!allowed) { continue; }\n    for(statusIndex',
    `    if(!allowed || minutes<minDowntime) { continue; }
    // 原理：统计筛选后的全集，分页时不重新计算。
    estimated=(int32)parts[13].toInt(10);
    totalDowntime=totalDowntime+minutes; totalEstimated=totalEstimated+estimated;
    if(minutes>estimated)
    {
        overrunCount=overrunCount+1;
        totalOverrun=totalOverrun+minutes-estimated;
    }
    for(statusIndex`)
  source = replaceOnce(source, '    aggregates["bystatus"]=statusGroups; aggregates["byarea"]=areaGroups; data["aggregates"]=new aggregates;',
    `    capacity["downtime"]=totalDowntime; capacity["estimated"]=totalEstimated;
    capacity["overruncount"]=overrunCount; capacity["overrun"]=totalOverrun;
    aggregates["bystatus"]=statusGroups; aggregates["byarea"]=areaGroups;
    aggregates["capacity"]=new capacity; data["aggregates"]=new aggregates;`)
  return source
}

function validateGolden() {
  const rows = generateWorkOrders()
  assert.equal(hash(JSON.stringify(rows)), dataset)
  for (const { key, request } of requests.slice(0, 2)) {
    const { mindowntime, ...query } = request
    const eligible = rows.filter(row => row.downtimeMinutes >= mindowntime)
    const page = queryWorkOrders(eligible, query).data
    const matching = queryWorkOrders(eligible, { ...query, page: 1, pageSize: 50 }).data.items
    assert.equal(matching.length, page.total)
    const capacity = { ...empty }
    for (const row of matching) {
      capacity.downtime += row.downtimeMinutes
      capacity.estimated += row.estimatedMinutes
      capacity.overruncount += Number(row.downtimeMinutes > row.estimatedMinutes)
      capacity.overrun += Math.max(0, row.downtimeMinutes - row.estimatedMinutes)
    }
    assert.deepEqual({ total: page.total, ids: page.items.map(row => row.id), status: page.aggregates.byStatus.map(row => row.count),
      area: page.aggregates.byArea.map(({ totalDowntimeMinutes, ...row }) => ({ ...row, downtime: totalDowntimeMinutes })), capacity }, golden[key])
  }
  assert.equal(getWorkOrder(rows, detail.id).data.id, golden.detail)
}

export async function verifyRevision2(file) {
  validateGolden()
  const receipt = JSON.parse(await readFile(file, 'utf8'))
  const result = receipt.status === 'observed' || receipt.state === 'recorded' ? receipt.result : receipt
  assert.equal(result.status, 'runtime_observed')
  assert.equal(result.native_stop_confirmed, true)
  assert.equal(result.restored, true)
  assert.deepEqual(Object.keys(result.observations).sort(), requests.map(sample => sample.key).sort())
  for (const sample of requests) {
    const observed = result.observations[sample.key]
    assert.deepEqual({ revision: observed.revision, dataset: observed.dataset, requestid: observed.requestid, operation: observed.operation },
      { revision, dataset, requestid: sample.requestid, operation: sample.operation })
    if (sample.key === 'invalid') {
      assert.ok([false, 0].includes(observed.ok))
      const { code, field } = observed.error.map
      assert.deepEqual({ code, field }, golden.invalid)
      continue
    }
    assert.ok([true, 1].includes(observed.ok))
    const data = observed.data.map
    if (sample.key === 'detail') {
      const expected = getWorkOrder(generateWorkOrders(), golden.detail).data
      assert.deepEqual({ id: data.id, status: data.status, equipment: data.equipment, downtime: data.downtime, estimated: data.estimated },
        { id: expected.id, status: expected.status, equipment: expected.equipment, downtime: expected.downtimeMinutes, estimated: expected.estimatedMinutes })
      continue
    }
    assert.equal(data.page, sample.request.page)
    assert.equal(data.pagesize, sample.request.pageSize)
    const groups = data.aggregates.map
    assert.deepEqual({ total: data.total, ids: data.items.elements.map(row => row.map.id), status: groups.bystatus.elements.map(row => row.map.count),
      area: groups.byarea.elements.map(row => row.map), capacity: groups.capacity.map }, golden[sample.key])
  }
  return { revision, dataset, checked: requests.map(sample => sample.key) }
}

export async function prepareRevision2(baselinePath, directory) {
  validateGolden()
  const source = revision2Source(await readFile(baselinePath))
  const suite = onCreate(requests, 'S01孙宇飞', task)
  const paths = { candidate: 'IQueryWorkOrders.txt', suite: 'onCreate.txt' }
  const manifest = { revision, dataset, baseline, candidate: { path: paths.candidate, sha256: hash(source), bytes: Buffer.byteLength(source) },
    suite: { path: paths.suite, sha256: hash(suite), bytes: Buffer.byteLength(suite) }, requests: requests.map(requestFields) }
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, paths.candidate), source, { flag: 'wx' })
  await writeFile(join(directory, paths.suite), suite, { flag: 'wx' })
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' })
  return manifest
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , from, destination] = process.argv
  assert.ok(from && destination, 'Usage: node revision2.mjs <frozen-v1-source> <new-material-directory> | --verify <native-debug-receipt>')
  const result = from === '--verify' ? await verifyRevision2(destination) : await prepareRevision2(from, destination)
  console.log(JSON.stringify(result, null, 2))
}
