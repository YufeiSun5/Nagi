const uuid = suffix => `1a000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`
export const authority = {
  page_id: uuid(1), frame_id: 'native-directory', target: 'model:Fixture group/TargetModel', group: 'Fixture group',
  groupGuid: uuid(2), name: 'TargetModel', route: { repositoryGuid: uuid(3), cloudId: 1, areaId: 0 }
}
const string = stringValue => ({ stringValue })
const int = int32Value => ({ int32Value })
const map = values => ({ keyValueList: Object.entries(values).map(([key, value]) => ({ key, value })) })
export const id = '288230376151732271'
export const guid = uuid(4)
export function request(requestID, { group = authority.groupGuid, repository = authority.route.repositoryGuid,
  fn = 'IQueryModelByGroup', cloud = authority.route.cloudId } = {}) {
  return { header: { commandID: 28944, requestID }, data: {
    param: map({ type: int(21001), cloudid: int(cloud), areaid: int(authority.route.areaId) }),
    input: map({ identifiertype: int(2), name: string('数字孪生建模_配置后台'), funcname: string(fn),
      inherit: string('test-private-inherit'), params: { valueArrayValue: { values: [
        { stringDictionaryValue: map({ modelgroupguid: string(group), digitaltwinrepoguid: string(repository), querymode: string('byGroup') }) }
      ] } } })
  } }
}
export function ack(requestID, ret = 0) {
  return { header: { commandID: 28944, requestID, packetType: 2 }, data: { output: map({ ret: int(ret) }) } }
}
export function row(name, extra = {}) {
  return map({ modelname: string(name), name: string(name), modelid: { uint64Value: id }, id: { uint64Value: id },
    modelguid: string(guid), guid: string(guid), type: string('普通'), ...extra })
}
export function reply(requestID, rows) {
  return { header: { commandID: 28945, requestID, packetType: 3 }, data: { input: map({ ret: int(0),
    returndata: { stringDictionaryValue: map({ errorcode: { int64Value: '0' }, returnInfo: { stringDictionaryArrayValue: { keyValueList: rows } } }) }
  }) } }
}
export const unrelated = Array.from({ length: 13 }, (_, index) => row('unrelated-model-' + index, {
  metadata: string('test-private-directory-detail-'.repeat(8))
}))
