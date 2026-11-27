import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { bundle, nativePage } from './generate.mjs'

const identifier = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const integer = value => Number.isInteger(value) && value >= 0 && value <= 2147483647
const fields = ['recordId', 'orderNo', 'equipment', 'status', 'downtimeMinutes']
const captions = ['记录 ID', '工单号', '设备', '状态', '停机分钟']

function boundRuntime(evidence) {
  if (evidence === undefined) return null
  const outcome = evidence.stages?.find(stage => stage.stage === 'release' && stage.status === 'verified')?.facts
  const runtime = outcome?.runtime
  const methods = new Set(outcome?.methods?.map(item => item.name))
  if (evidence.status !== 'verified' || evidence.through !== 'release' ||
      !methods.has('IQueryWorkOrders') || !methods.has('IGetWorkOrder') ||
      !runtime || typeof runtime.name !== 'string' || !runtime.name.trim() ||
      !identifier.test(runtime.guid) || !identifier.test(runtime.spacetimeGuid) ||
      !integer(runtime.cloudId) || !integer(runtime.areaId) || !String(runtime.modelVersion ?? '').trim()) {
    throw new Error('Published work-order runtime evidence is required')
  }
  return Object.fromEntries(['name', 'guid', 'spacetimeGuid', 'cloudId', 'areaId', 'modelVersion'].map(key => [key, runtime[key]]))
}

function runtimeDefault(runtime) {
  if (!runtime) return ''
  const value = JSON.stringify([runtime.name, runtime.spacetimeGuid, runtime.cloudId, runtime.areaId])
  if (value.length > 128) throw new Error('Published target exceeds the native variable default length')
  return value
}

function update() {
  return `// [伪代码-1] 使用已验证发布时空及同一运行对象，分别执行查询和详情。
const readRuntime = () => {
  let value;
  try { value = JSON.parse($Variable.maintenanceRuntimeConfig || 'null'); }
  catch (_) { return null; }
  if (!Array.isArray(value) || value.length !== 4) return null;
  const [name, spacetimeGuid, cloudId, areaId] = value;
  const validId = value => Number.isInteger(value) && value >= 0 && value <= 2147483647;
  if (typeof name !== 'string' || !name.trim() ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(spacetimeGuid) ||
    !validId(cloudId) || !validId(areaId)) return null;
  return { name, spacetimeGuid, cloudId, areaId };
};
const runtime = readRuntime();
const token = $Variable.maintenanceTick;
const detail = $Variable.maintenanceOperation === 'detail';
const detailId = detail ? String($Variable.maintenanceTarget || '') : '';
let active = true;
const current = () => active && token === $Variable.maintenanceTick &&
  (!detail || detailId === $Variable.maintenanceTarget);
$Variable.maintenanceReceipt = '';
maintenance_result.setProperty('value', '');
if (!detail) {
  // 清除上一页的选择和记录，异步刷新期间没有可选的旧行。
  $Variable.maintenanceTarget = '';
  maintenance_orders.SetCurrentRow();
  maintenance_orders.SetData([]);
}
const showError = message => {
  if (!current()) return;
  maintenance_summary.setProperty('value', message);
  maintenance_result.setProperty('value', '');
};
if (!runtime) {
  showError('等待已发布运行对象');
} else {
  maintenance_summary.setProperty('value', '正在读取工单…');
  const requestid = 'maintenance-' + Date.now() + '-' + token;
  const query = JSON.parse($Variable.maintenanceRequest);
  const queryCall = async () => {
    await new Promise((resolve, reject) => SetRunInfo({ stType: 4, spaceTime: runtime.spacetimeGuid }, state => {
      if (state === false || (state?.ret !== undefined && Number(state.ret) !== 0)) reject(Error('RUN_CONTEXT_FAILED'));
      else resolve();
    }));
    if (!current()) return;
    const dto = new StringMap({});
    dto._insert('requestid', requestid, 'string');
    dto._insert('spacetimeguid', runtime.spacetimeGuid, 'string');
    if (detail) {
      if (!/^[1-9][0-9]{0,19}$/.test(detailId)) throw Error('记录 ID 无效');
      dto._insert('recordid', detailId, 'string');
    } else {
      if (query.status) dto._insert('status', query.status, 'string');
      dto._insert('page', query.page, 'int32');
      dto._insert('pagesize', query.pagesize, 'int32');
    }
    const destination = new StringMap({ type: 21001, cloudID: runtime.cloudId, timeout: 5000 });
    destination._insert('areaID', runtime.areaId, 'int32');
    const input = new StringMap({ identifierType: 2, name: runtime.name,
      funcname: detail ? 'IGetWorkOrder' : 'IQueryWorkOrders', params: [new Variant(dto)] });
    const response = await Call(destination, input);
    if (!current()) return;
    if (response?.ret !== 0 || !Array.isArray(response.errorcodes) || response.errorcodes.some(value => value !== 0) ||
        typeof response.returndata !== 'string') throw Error('CALL_FAILED');
    const unwrap = value => {
      if (!value || typeof value !== 'object') return value;
      if (Array.isArray(value)) return value.map(unwrap);
      if (Array.isArray(value.elements)) return value.elements.map(unwrap);
      return Object.fromEntries(Object.entries(value.map || value).map(([key, item]) => [key, unwrap(item)]));
    };
    const payload = unwrap(JSON.parse(response.returndata));
    if (payload.requestid !== requestid) throw Error('RESULT_UNVERIFIED');
    if (payload.code === 'NOT_FOUND' && detail) throw Error('未找到该记录');
    if (payload.code === 'INVALID_INPUT') throw Error('查询参数无效');
    if ((payload.ok !== true && payload.ok !== 1) || payload.code !== 'OK') throw Error('RESULT_UNVERIFIED');
    const normalize = record => {
      if (!record || typeof record.recordId !== 'string' || !/^[1-9][0-9]{0,19}$/.test(record.recordId)) throw Error('ROW_INVALID');
      return Object.fromEntries(${JSON.stringify(fields)}.map(key => {
        if (key === 'downtimeMinutes' ? !Number.isInteger(record[key]) || record[key] < 0 :
            typeof record[key] !== 'string') throw Error('ROW_INVALID');
        return [key, record[key]];
      }));
    };
    if (detail) {
      const work = normalize(payload.data?.record);
      if (work.recordId !== detailId) throw Error('DETAIL_ID_MISMATCH');
      maintenance_result.setProperty('value', ['记录 ' + work.recordId, '工单 ' + work.orderNo, '设备 ' + work.equipment,
        '状态 ' + work.status, '停机 ' + work.downtimeMinutes + ' 分钟'].join(' · '));
      $Variable.maintenanceReceipt = JSON.stringify({ requestid, method: 'IGetWorkOrder', total: 1 });
      maintenance_summary.setProperty('value', '已读取工单详情');
      return;
    }
    const data = payload.data;
    if (!Array.isArray(data?.rows) || !Number.isInteger(data.total) || data.total < data.rows.length ||
        data.page !== query.page || data.pagesize !== query.pagesize) throw Error('PAGE_UNVERIFIED');
    const rows = data.rows.map(normalize);
    if (new Set(rows.map(item => item.recordId)).size !== rows.length) throw Error('ROW_ID_REPEATED');
    $Variable.maintenanceLastPage = Math.max(1, Math.ceil(data.total / query.pagesize));
    maintenance_orders.SetData(rows);
    $Variable.maintenanceReceipt = JSON.stringify({ requestid, method: 'IQueryWorkOrders', total: data.total,
      page: data.page, pagesize: data.pagesize });
    maintenance_summary.setProperty('value', '第 ' + data.page + ' / ' + $Variable.maintenanceLastPage + ' 页 · ' + data.total + ' 条');
  };
  let timeout;
  Promise.race([queryCall(), new Promise((_, reject) => {
    timeout = setTimeout(() => reject(Error('CALL_TIMEOUT')), 9000);
  })]).catch(error => showError('读取工单失败 · ' + error.message)).finally(() => {
    active = false;
    clearTimeout(timeout);
  });
}`
}

export function publishedWorkOrderMaterials({ name, namespace, releaseEvidence }) {
  const runtime = boundRuntime(releaseEvidence)
  const page = nativePage(namespace, name)
  const { row, column, container, text, input, select, button, element, event, press } = page
  const cell = (name, size, control) => column(name + '_col', size, [control])
  const root = container('maintenance_root', [
    row('maintenance_heading', 72, [cell('title', 100, text('maintenance_title', '维修工单', { fontSize: 28, fontWeight: 700 }))]),
    row('maintenance_filters', 70, [
      cell('status', 28, select('maintenance_status', '全部状态', [
        { label: '待处理', value: 'OPEN' }, { label: '维修中', value: 'IN_PROGRESS' }, { label: '已关闭', value: 'CLOSED' }
      ])),
      cell('filter', 17, button('maintenance_query', '查询')),
      cell('summary', 55, text('maintenance_summary', '等待已发布运行对象'))
    ]),
    row('maintenance_table_row', 570, [cell('orders', 100, element('ElementTable', 'maintenance_orders', {
      height: 544, columns: [], detailConfig: '', value: []
    }))]),
    row('maintenance_page_controls', 64, [
      cell('prev', 13, button('maintenance_prev', '上一页')),
      cell('next', 13, button('maintenance_next', '下一页')),
      cell('target', 40, input('maintenance_id', '按记录 ID 查询详情')),
      cell('view', 20, button('maintenance_detail', '查看详情'))
    ]),
    row('maintenance_detail_row', 95, [cell('result', 100, text('maintenance_result', ''))])
  ], true)
  const trigger = '$Variable.maintenanceTick++;'
  const changePage = delta => `const query = JSON.parse($Variable.maintenanceRequest);
const page = query.page + (${delta});
if (page >= 1 && page <= $Variable.maintenanceLastPage) {
  $Variable.maintenanceRequest = JSON.stringify({ ...query, page });
  $Variable.maintenanceOperation = 'query';
  ${trigger}
}`
  const events = [
    event('MaintenanceOpen', null, '创建时', trigger),
    event('MaintenanceLoad', null, 'maintenanceTick', update()),
    press('MaintenanceQuery', 'maintenance_query', `const status = String(maintenance_status.getProperty('selectValue') || '').trim();
$Variable.maintenanceRequest = JSON.stringify({ page: 1, pagesize: 10, status });
$Variable.maintenanceOperation = 'query';
${trigger}`),
    press('MaintenancePrevious', 'maintenance_prev', changePage(-1)),
    press('MaintenanceNext', 'maintenance_next', changePage(1)),
    press('MaintenanceDetail', 'maintenance_detail', `// 留空时从原生单选表格取当前行。手动填写时使用输入的记录 ID。
const typed = String(maintenance_id.getProperty('value') || '').trim();
const token = $Variable.maintenanceTick;
const selection = 'selection:' + Date.now() + ':' + Math.random();
$Variable.maintenanceTarget = selection;
const choose = id => {
  if (token !== $Variable.maintenanceTick || $Variable.maintenanceTarget !== selection) return;
  maintenance_result.setProperty('value', '');
  if (!/^[1-9][0-9]{0,19}$/.test(id)) {
    $Variable.maintenanceTarget = '';
    maintenance_result.setProperty('value', typed ? '记录 ID 无效' : '请先选择一条工单，或输入记录 ID');
    return;
  }
  $Variable.maintenanceTarget = id;
  $Variable.maintenanceOperation = 'detail';
  ${trigger}
};
if (typed) choose(typed);
else maintenance_orders.GetCurrentRow(row => choose(typeof row?.recordId === 'string' ? row.recordId : ''));`)
  ]
  const columns = fields.map((prop, index) => ({ prop, label: captions[index], width: [240, 580, 360, 240, 180][index] }))
  const tableSource = 'this.table(' + JSON.stringify({ stripe: true, border: true, highlightCurrentRow: true, columns }) + ');'
  const configs = { maintenance_orders: event('MaintenanceColumns', 'maintenance_orders', 'TableConfig', tableSource) }
  return bundle(page, root, {
    maintenanceRequest: '{"page":1,"pagesize":10}', maintenanceOperation: 'query',
    maintenanceTarget: '', maintenanceLastPage: 1, maintenanceTick: 0, maintenanceReceipt: '',
    maintenanceRuntimeConfig: runtimeDefault(runtime)
  }, events, configs, [{ component: 'maintenance_orders', method: 'SetData', input: 'maintenanceTick', adapter: 'MaintenanceLoad' }])
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , output, name, namespace, release] = process.argv
  if (!output || !name || !namespace) throw new Error('Usage: generate-published-workorders.mjs <new-directory> <page-name> <identity-namespace> [verified-release.json]')
  const releaseEvidence = release ? JSON.parse(await readFile(release, 'utf8')) : undefined
  const materials = publishedWorkOrderMaterials({ name, namespace, releaseEvidence })
  await mkdir(output, { mode: 0o700 })
  await mkdir(join(output, 'frontend-sources'), { mode: 0o700 })
  for (const [kind, material] of Object.entries(materials)) {
    await writeFile(join(output, kind + '.json'), JSON.stringify(material, null, 2) + '\n', { flag: 'wx' })
  }
  for (const material of [...materials.behavior.events, ...Object.values(materials.behavior.componentConfigs)]) {
    await writeFile(join(output, 'frontend-sources', material.file + '.js'), material.source, { flag: 'wx' })
  }
}
