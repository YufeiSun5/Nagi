import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'

const input = fileURLToPath(new URL('../../src/sites/wos-native-query-observation.ts', import.meta.url))
const bundle = await rolldown({ input, platform: 'node', external: /^node:/ })
const { output } = await bundle.generate({ format: 'es' })
await bundle.close()
const { projectWosNativeQuery, projectWosNativeAuRoleQuery, projectWosNativeAuRoleCreate,
  observeWosNativeClientScreenBind, projectWosNativeClientScreenBind, wosNativeClientScreenBind } =
  await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'))

const int = int32Value => ({ int32Value })
const str = stringValue => ({ stringValue })
const fields = object => ({ keyValueList: Object.entries(object).map(([key, value]) => ({ key, value })) })
const conditions = (...rows) => ({ stringDictionaryArrayValue: { keyValueList: rows.map(fields) } })
const scope = { table_name: 'WorkOrderPlan', spacetime_guid: '01aa7200-0000-4000-8000-000000000010',
  spacetime_id: '1152921504606847476', repository_guid: '01aa7200-0000-4000-8000-000000000012' }

test('只投影同文档原生 AU 对精确客户端的 516/1116 查询，不含安全凭据', () => {
  const target={client_guid:scope.repository_guid,spacetime_guid:scope.spacetime_guid}
  const header={commandID:516,dataType:1116,serviceType:1,requestID:11,sessionKey:'not exported'}
  const typed={spacetimeguid:str(target.spacetime_guid),auguids:{stringArrayValue:{stringArray:[target.client_guid]}}}
  const packet={header,data:{input:fields(typed),securityData:'not exported'}}
  assert.deepEqual(projectWosNativeAuRoleQuery(packet,target),{
    header:{commandID:516,dataType:1116,serviceType:1,requestID:11},
    data:{input:{spacetimeguid:target.spacetime_guid,auguids:[target.client_guid]}}
  })
  for(const changed of [
    {...packet,header:{...header,commandID:513}},
    {...packet,header:{...header,dataType:10003}},
    {...packet,data:{input:fields({...typed,auguids:{stringArrayValue:{stringArray:[target.client_guid,scope.spacetime_guid]}}})}},
    {...packet,data:{input:fields({...typed,spacetimeguid:str(target.client_guid)})}}
  ]) assert.equal(projectWosNativeAuRoleQuery(changed,target),undefined)
})

test('访问角色写回执只投影 513/1116 单一客户端和同一云区的唯一角色', () => {
  const target = { client_guid:scope.repository_guid, spacetime_guid:scope.spacetime_guid,
    cloud_id:1, area_id:0, role_name:'专属角色' }
  const header = { commandID:513, dataType:1116, serviceType:1, cloudID:1, desDataAreaID:0, credential:'must stay secret' }
  const param = fields({ type:int(1116), cloudid:int(1), areaid:int(0) })
  const strings = (...values) => ({ stringArrayValue: { stringArray:values } })
  const roleInput = { auguid:str(target.client_guid), spacetimeguid:str(target.spacetime_guid), rolenames:strings(target.role_name) }
  const packet = { header, data:{param,input:fields(roleInput)} }
  const ack = { header:{commandID:513,packetType:2,requestID:15}, data:{output:fields({ ret:int(0),
    errorcodes:{int32ArrayValue:{int32Array:[0]}}, private:str('must stay secret') })} }
  const proof = projectWosNativeAuRoleCreate(packet, ack, target)
  assert.deepEqual(proof.data.input, {auguid:target.client_guid,spacetimeguid:target.spacetime_guid,rolenames:[target.role_name]})
  assert.deepEqual(proof.response.data.output, {ret:0,errorcodes:[0]})
  assert.doesNotMatch(JSON.stringify(proof), /credential|secret/)
  for (const changed of [
    {...packet,header:{...header,requestID:16}},
    {...packet,data:{param,input:fields({...roleInput,rolenames:strings(target.role_name,'共享角色')})}},
    {...packet,data:{param,input:fields({...roleInput,auguid:str(target.spacetime_guid)})}},
    {...packet,header:{...header,cloudID:9}}
  ]) assert.equal(projectWosNativeAuRoleCreate(changed, ack, target), undefined)
  assert.equal(projectWosNativeAuRoleCreate(packet,{...ack,header:{...ack.header,packetType:1}},target),undefined)
})

function screenBindFixture() {
  const guid = n => '01aa7200-0000-4000-8000-0000000000' + n
  const target = wosNativeClientScreenBind.parse({
    frame_id: 'page-editor', after_seq: 5, repository_request_seq: 6, repository_request_id: 'repo-request',
    copy_request_seq: 9, client_guid: guid('11'), group_guid: guid('12'),
    page_name: '待绑定画面', source_file_guid: guid('13'), source_file_version: 3
  })
  const repositoryGuid = guid('14')
  const copyGuid = guid('15')
  const list = (type, values) => ({ [type + 'Value']: { [type]: values } })
  const strings = (...values) => list('stringArray', values)
  const dataValues = (...values) => ({ valueArray2DValue: { arrays: [{ values }] } })
  const create = (dataType, clientID, input) => ({
    header: { commandID: 513, serviceType: 1, packetType: 2, dataType, clientID, credential: 'private' },
    data: { input: fields(input) }
  })
  const response = (clientID, requestID, id, guid) => ({
    header: { commandID: 513, serviceType: 1, packetType: 2, clientID, requestID },
    data: { output: fields({ ret: int(0), errorcodes: list('int32Array', [0]), ids: list('uint64Array', [id]),
      guids: strings(guid) }) }
  })
  const repository = create(1001, 100, {
    createmode: int(1), datafields: strings('$name', '$description', '$parentguid', '$label1', '$label2',
      '$label3', '$auType', '$webAuType'), kind: int(3),
    datavalues: dataValues(str(target.page_name), str('说明'), str(target.client_guid),
      str('{"FUType":"21","type":1025}'), str(target.group_guid), str(''), int(2), int(3))
  })
  const copy = create(1005, 101, {
    createmode: int(3), datafields: strings('$name', 'quotedtype', '$repositoryGUID', 'spaceTime'),
    datavalues: dataValues(str('App'), str('add'), str(repositoryGuid), str('')),
    identifierType: int(5), guids: strings(target.source_file_guid), versions: list('int32Array', [3])
  })
  return { target, repository, copy, repositoryGuid, copyGuid,
    repositoryResult: response(100, 30, '1152921504606847476', repositoryGuid),
    copyResult: response(101, 31, '1152921504606847477', copyGuid) }
}

test('画面绑定证明将保存于精确客户端的新仓与冻结源版本的单份副本关联', () => {
  const { target, repository, repositoryResult, copy, copyResult, repositoryGuid, copyGuid } = screenBindFixture()
  const check = (source, candidate, expected = target) =>
    projectWosNativeClientScreenBind(repository, repositoryResult, source, candidate, expected)
  assert.deepEqual(check(copy, copyResult), {
    clientGuid: target.client_guid, groupGuid: target.group_guid,
    page: { name: target.page_name, sourceFileGuid: target.source_file_guid, sourceFileVersion: 3 },
    repository: { id: '1152921504606847476', guid: repositoryGuid, nativeRequestId: 30 },
    copy: { id: '1152921504606847477', guid: copyGuid, nativeRequestId: 31 }
  })
  assert.doesNotMatch(JSON.stringify(check(copy, copyResult)), /credential|private/)
  for (const patch of [
    { source_file_version: 4 }, { source_file_guid: target.group_guid },
    { client_guid: target.group_guid }, { group_guid: target.source_file_guid }
  ]) assert.equal(check(copy, copyResult, { ...target, ...patch }), undefined)
  const wrongRepo = structuredClone(copy)
  wrongRepo.data.input.keyValueList.find(entry => entry.key === 'datavalues')
    .value.valueArray2DValue.arrays[0].values[2].stringValue = target.group_guid
  assert.equal(check(wrongRepo, copyResult), undefined)
  const failure = structuredClone(copyResult)
  failure.data.output.keyValueList.find(entry => entry.key === 'errorcodes').value.int32ArrayValue.int32Array.push(4)
  assert.equal(check(copy, failure), undefined)
  assert.equal(check(copy, { ...copyResult, header: { ...copyResult.header, clientID: 100 } }), undefined)
})

test('画面绑定读取只接受同页同帧的独立完成请求并在读取后复核文档', async () => {
  const { target, repository, repositoryResult, copy, copyResult, copyGuid } = screenBindFixture()
  const rootUrl = 'https://fixture.invalid/client'
  const url = 'https://fixture.invalid/api/v1/Create'
  const frame_id = target.frame_id
  const traces = (request_id, seq) => [
    { seq, request_id, kind: 'request', method: 'POST', url, frame_id, at: '2026-11-27T12:00:00.000Z' },
    { seq: seq + 1, request_id, kind: 'response', url, frame_id, status: 200 },
    { seq: seq + 2, request_id, kind: 'finished', url }
  ]
  const events = [...traces(target.repository_request_id, 6), ...traces('copy-request', 9)]
  const page = {
    id: 'test-page', observationStamp: () => ({ ready: true, url: rootUrl, navigation: 1, privacy: 0 }),
    requestBelongsToDocument: () => true,
    originalRequestJson: async requestId => requestId === 'copy-request' ? copy : repository,
    responseBody: async () => ({ status: 'available', truncated: false, encoding: 'utf8', body: JSON.stringify(repositoryResult) })
  }
  const check = (items = events, pageState = page, truncated = false, args = target) =>
    observeWosNativeClientScreenBind(pageState, { query: (after, _limit, id) => {
      assert.equal(id, page.id)
      return { events: items.filter(item => item.seq > after), truncated }
    } }, 'copy-request', args, JSON.stringify(copyResult), 4096)
  const proof = await check()
  assert.equal(proof.copy.guid, copyGuid)
  assert.equal(proof.repository.responseSeq, 7)
  assert.equal(proof.copy.finishedSeq, 11)
  assert.match(proof.copy.bodySha256, /^[a-f0-9]{64}$/)
  assert.equal(await check(events.slice(0, -1)), undefined)
  assert.equal(await check(events.map(event => event.seq === 9 ? { ...event, frame_id: 'other' } : event)), undefined)
  assert.equal(await check(events.map(event => event.seq === 10 ? { ...event, status: 403 } : event)), undefined)
  assert.equal(await check(events, page, true), undefined)
  assert.equal(await check(events, { ...page, requestBelongsToDocument: () => false }), undefined)
  assert.equal(await check(events, page, false, { ...target, repository_request_id: 'copy-request' }), undefined)
})

test('WOS Query projection retains scope and route and excludes access-bearing fields', () => {
  const condition = conditions({ mode: int(11), spacetimeids: { uint64ArrayValue: { uint64Array: [scope.spacetime_id] } },
    filter: str(''), returnfields: { stringArrayValue: { stringArray: ['$name'] } } })
  const data = { param: fields({ type: int(4006), cloudid: int(1), areaid: int(0), private: str('credential') }),
    input: fields({ conditions: condition, inherit: str('secret') }) }
  const projected = projectWosNativeQuery({ data }, scope)
  assert.deepEqual(projected, { param: fields({ type: int(4006), cloudid: int(1), areaid: int(0) }),
    input: fields({ conditions: condition }) })
  assert.equal(projectWosNativeQuery({ data }, { ...scope, spacetime_id: '45' }), undefined)
  assert.equal(projectWosNativeQuery({ data: { ...data, param: fields({ type: int(21001), cloudid: int(1), areaid: int(0) }) } }, scope),
    undefined)
})

test('only copy Query can prove scope through the exact running repository', () => {
  const make = type => ({ data: { param: fields({ type: int(type), cloudid: int(1), areaid: int(0) }),
    input: fields({ conditions: conditions({ mode: int(210), repoguid: str(scope.repository_guid) }) }) } })
  assert.ok(projectWosNativeQuery(make(4806), scope))
  assert.equal(projectWosNativeQuery(make(4006), scope), undefined)
  assert.equal(projectWosNativeQuery(make(4806), { ...scope, repository_guid: undefined }), undefined)
})

test('only plan record Query can project typed record dates and versions', () => {
  const start = { dateTimeValue: { year: 2026, month: 11, day: 22, hour: 5, minute: 38, second: 0,
    millisecond: 0, microsecond: 0 } }
  const end = { dateTimeValue: { year: 2026, month: 11, day: 23 } }
  const record = { mode: int(61), starttime: start, endtime: end, timescopeversion: int(0), recordversion: int(0) }
  const make = (type, values = record, spacetime = scope.spacetime_guid) => ({
    data: { param: fields({ type: int(type), cloudid: int(1), areaid: int(0) }),
      input: fields({ appspacetimeguid: str(spacetime), conditions: conditions(values) }) }
  })
  assert.deepEqual(projectWosNativeQuery(make(4106), scope), make(4106).data)
  assert.equal(projectWosNativeQuery(make(4006), scope), undefined)
  assert.equal(projectWosNativeQuery(make(4106, record, scope.repository_guid), scope), undefined)
  assert.equal(projectWosNativeQuery(make(4106, { ...record, recordversion: str('0') }), scope), undefined)
  assert.equal(projectWosNativeQuery(make(4106, { ...record, starttime: {
    dateTimeValue: { ...start.dateTimeValue, hour: '05' }
  } }), scope), undefined)
  assert.equal(projectWosNativeQuery(make(4106, { ...record, starttime: {
    dateTimeValue: { ...start.dateTimeValue, extra: 'unexpected' }
  } }), scope), undefined)
})
