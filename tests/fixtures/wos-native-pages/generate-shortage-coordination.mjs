import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { bundle, nativePage } from './generate.mjs'

// These input rows are a fixed UI acceptance sample. No external App is represented.
const date = '2026-11-22'
const warehouses = ['总库', '装配A库', '机加B库']
const states = ['待响应', '已催办', '已确认']
const sample = [
  ['MAT-01', '液压密封圈', '总库', 80, 25, '11-21', null, '待响应'],
  ['MAT-02', '联轴器弹性体', '总库', 40, 21, '11-29', '11-26', '已确认'],
  ['MAT-03', '风扇滤网', '总库', 96, 130, '11-24', null, '待响应'],
  ['MAT-04', '接线端子', '总库', 125, 30, '11-19', null, '已催办'],
  ['MAT-05', '输送机托辊', '装配A库', 45, 12, '11-20', '11-24', '已确认'],
  ['MAT-06', '挡圈', '装配A库', 110, 77, '11-27', null, '待响应'],
  ['MAT-07', '线束固定架', '装配A库', 55, 24, '12-01', '11-29', '已确认'],
  ['MAT-08', '三通阀', '装配A库', 12, 2, '11-21', null, '已催办'],
  ['MAT-09', '终端护套', '装配A库', 12, 15, '11-25', null, '待响应'],
  ['MAT-10', '耐磨导轨', '机加B库', 28, 9, '11-23', '11-27', '已确认'],
  ['MAT-11', '滚针轴承', '机加B库', 75, 30, '11-18', null, '已催办'],
  ['MAT-12', '主轴锁母', '机加B库', 95, 63, '11-30', null, '待响应'],
  ['MAT-13', '导向衬套', '机加B库', 40, 20, '11-19', '11-20', '已确认'],
  ['MAT-14', '定位键', '机加B库', 70, 62, '11-30', null, '待响应'],
  ['MAT-15', '耐温插头', '总库', 64, 34, '12-01', null, '已催办']
].map(([id, name, warehouse, demand, available, due, promise, response]) =>
  ({ id, name, warehouse, demand, available, due: '2026-'+due,
    promise: promise ? '2026-'+promise : null, response }))

const charts = [
  { component: 'shortage_qty_chart', title: '各仓库缺料数量', categories: warehouses, unit: '件', color: '#2563eb' },
  { component: 'shortage_due_chart', title: '按采购响应统计逾期风险', categories: states, unit: '笔', color: '#b45309' }
]
function options(chart, values) {
  return {
    animation: false, backgroundColor: '#fff', title: { text: chart.title, left: 16, top: 10 },
    tooltip: { trigger: 'axis' }, grid: { left: 65, right: 28, top: 53, bottom: 34 },
    xAxis: { type: 'category', data: chart.categories },
    yAxis: { type: 'value', name: chart.unit, minInterval: 1 },
    series: [{ type: 'bar', barMaxWidth: 60, data: values, itemStyle: { color: chart.color },
      label: { show: true, position: 'top' } }]
  }
}
const tick = '$Variable.shortageTick++;'
const query = (before = '') => before + `
$Variable.shortageQuery = JSON.stringify({
  warehouse: String(shortage_warehouse.getProperty('selectValue') || ''),
  response: String(shortage_response.getProperty('selectValue') || ''),
  page: 1
});
` + tick
const pager = offset => `const query = JSON.parse($Variable.shortageQuery);
const page = query.page + (${offset});
if (page > 0 && page <= $Variable.shortagePages) {
  $Variable.shortageQuery = JSON.stringify({ ...query, page });
  ${tick}
}`
const fields = [
  ['id', '物料编号', 132], ['name', '物料名称', 213], ['warehouse', '仓库', 155],
  ['demand', '需求数', 140], ['available', '可用数', 140],
  ['shortage', '缺料数量', 145], ['due', '需求交期', 215],
  ['arrival', '承诺到货', 215], ['response', '采购响应', 170], ['risk', '交期风险', 200]
]
const load = `// 固定业务输入只用于实站原生页面交互验收。
const cutoff = ${JSON.stringify(date)};
const input = ${JSON.stringify(sample)};
const filters = JSON.parse($Variable.shortageQuery);
const rows = input.map(row => {
  const shortage = Math.max(0, row.demand - row.available);
  const late = row.due < cutoff || (row.promise !== null && row.promise > row.due);
  return { ...row, shortage, late, arrival: row.promise || '待承诺', risk: late ? '有风险' : '按期' };
}).filter(row => row.shortage > 0 && (!filters.warehouse || row.warehouse === filters.warehouse) &&
  (!filters.response || row.response === filters.response));
const pageSize = 6;
$Variable.shortagePages = Math.max(1, Math.ceil(rows.length / pageSize));
const first = (filters.page - 1) * pageSize;
shortage_orders.SetCurrentRow();
shortage_orders.SetData(rows.slice(first, first + pageSize));
shortage_detail.setProperty('value', '');
shortage_summary.setProperty('value', '第 ' + filters.page + ' / ' + $Variable.shortagePages + ' 页 · ' + rows.length + ' 笔缺料');
const qty = ${JSON.stringify(options(charts[0], [0,0,0]))};
qty.series[0].data = qty.xAxis.data.map(warehouse => rows.reduce((sum, row) => sum + (row.warehouse === warehouse ? row.shortage : 0), 0));
shortage_qty_chart.SetOption(qty,true);
const due = ${JSON.stringify(options(charts[1], [0,0,0]))};
due.series[0].data = due.xAxis.data.map(response => rows.filter(row => row.response === response && row.late).length);
shortage_due_chart.SetOption(due,true);`

export function shortageMaterials(namespace, name) {
  const page = nativePage(namespace, name)
  const { row, column, container, text, select, button, element, event, press } = page
  const cell = (name, size, component) => column(name, size, [component])
  const selectOptions = values => values.map(value => ({ label: value, value }))
  const root = container('shortage_root', [
    row('shortage_heading', 61, [cell('heading',70,text('shortage_title','仓储缺料协调',{fontSize:27,fontWeight:700})),
      cell('source',30,text('shortage_source','验收样本 · 截止 2026-11-22'))]),
    row('shortage_filters', 58, [
      cell('warehouse',19,select('shortage_warehouse','全部仓库',selectOptions(warehouses))),
      cell('response',19,select('shortage_response','全部采购响应',selectOptions(states))),
      cell('query',11,button('shortage_search','查询')), cell('clear',13,button('shortage_clear','清空筛选')),
      cell('summary',38,text('shortage_summary',''))]),
    row('shortage_charts', 256, charts.map(chart => {
      const option = options(chart,[0,0,0])
      return cell(chart.component+'_col',50,element('ElementChart',chart.component,{
        id:'UI_'+createHash('sha256').update(namespace+'/'+chart.component).digest('hex').slice(0,32),
        chartName:'折线图',groupName:'折线图',height:240,option,detailConfig:'option='+JSON.stringify(option)
      }))
    })),
    row('shortage_table', 441, [cell('orders',100,element('ElementTable','shortage_orders',
      { height:425, columns:[], detailConfig:'', value:[], pagination:false }))]),
    row('shortage_actions', 63, [
      cell('prev',14,button('shortage_prev','上一页')), cell('next',14,button('shortage_next','下一页')),
      cell('details',21,button('shortage_show','查看缺料详情')),
      cell('result',51,text('shortage_detail','选中表格中的物料查看详情'))])
  ], true)
  const columns = 'this.table(' + JSON.stringify({ pagination:false, stripe:true, border:true, highlightCurrentRow:true,
    columns:fields.map(([prop,label,width])=>({prop,label,width})) }) + ');'
  const detail = `const token = $Variable.shortageTick;
shortage_orders.GetCurrentRow(row => {
  if (token !== $Variable.shortageTick) return;
  shortage_detail.setProperty('value', row?.id ? row.id + ' ' + row.name + ' · 缺料 ' + row.shortage +
    ' 件 · 交期 ' + row.due + ' · 承诺 ' + row.arrival + ' · ' + row.response : '请先选择物料');
});`
  const events = [
    event('ShortageOpen',null,'创建时',tick),
    event('ShortageLoad',null,'shortageTick',load),
    press('ShortageQuery','shortage_search',query()),
    press('ShortageReset','shortage_clear',query("shortage_warehouse.setProperty('selectValue','');\nshortage_response.setProperty('selectValue','');\n")),
    press('ShortagePrev','shortage_prev',pager(-1)),
    press('ShortageNext','shortage_next',pager(1)),
    press('ShortageDetail','shortage_show',detail)
  ]
  return bundle(page,root,{ shortageQuery:JSON.stringify({ warehouse:'',response:'',page:1 }),shortagePages:1,shortageTick:0 },events,
    {shortage_orders:{file:'ShortageColumns',source:columns,sourceSha256:createHash('sha256').update(columns).digest('hex')}},
    [{component:'shortage_orders',method:'SetData',input:'shortageTick',adapter:'ShortageLoad'},
      ...charts.map(({component})=>({component,method:'SetOption',input:'shortageTick',adapter:'ShortageLoad'}))])
}

if(process.argv[2] && process.argv[3] && process.argv[4]){
  const [directory, namespace, name] = process.argv.slice(2)
  await mkdir(directory, { recursive:true })
  const assets = shortageMaterials(namespace,name)
  for(const [kind, data] of Object.entries(assets)){
    await writeFile(join(directory,kind+'.json'),JSON.stringify(data,null,2)+'\n',{flag:'wx'})
  }
  const sources = join(directory,'frontend-sources')
  await mkdir(sources)
  for (const {file,source} of [...assets.behavior.events,...Object.values(assets.behavior.componentConfigs)]) {
    await writeFile(join(sources,file+'.js'),source,{flag:'wx'})
  }
  await writeFile(join(directory,'acceptance-input.json'),JSON.stringify({source:'controlled-ui-acceptance-sample',date,rows:sample},null,2)+'\n',{flag:'wx'})
}
