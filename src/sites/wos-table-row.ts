import { z } from 'zod'

const rowTypes = ['Bool','String','Int8','Int16','Int32','Uint8','Uint16','Uint32','Float','Double'] as const
const rowFieldShape = z.strictObject({
  name:z.string().regex(/^[A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5]{0,31}$/u)
    .refine(name=>!['createobject','kindindex'].includes(name.toLowerCase())),
  type:z.enum(rowTypes),
  value:z.string().max(256),
  description:z.string().max(160)
})
export type RowField = z.infer<typeof rowFieldShape>
export const rowField = rowFieldShape.refine(field=>rowValue(field)!==undefined)
export type RowTest = {before:RowField; after:RowField; expected_page?:number}

export function rowValue(field: RowField): string | number | boolean | undefined {
  if (field.type==='Bool') return field.value==='true' ? true : field.value==='false' ? false : undefined
  if (field.type==='String') return field.value
  const numeric = Number(field.value)
  if (field.type==='Float' || field.type==='Double') {
    if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(field.value) || !Number.isFinite(numeric)) return
    const value = field.type==='Float' ? Math.fround(numeric) : numeric
    return Number.isFinite(value) ? value : undefined
  }
  const unsigned = field.type.startsWith('U')
  const bits = Number(field.type.match(/\d+/)?.[0])
  const bound = 2 ** (bits - Number(!unsigned))
  if (/^-?(?:0|[1-9]\d*)$/.test(field.value) && numeric >= (unsigned ? 0 : -bound) && numeric < bound) return numeric
}

// 修改人：S01孙宇飞
// 任务包：wos4-artifacts/tasks/S01孙宇飞-20261122-异常报警私人蓝端/
// 目的：沿用原生单行保存，让四个字段由同一次命令提交。
type Editor = {type:string; uiType?:string; value:unknown}
type NativeRow = {rowIndex:string|number; name:string; valuetype:number; value:Editor; description:string; unit:{value:unknown}}
type Table = {GetData:()=>NativeRow[]; GetCurrentPageData?:()=>NativeRow[]; UpdateRow:(patch:{rowIndex:NativeRow['rowIndex'];rowData:Partial<NativeRow>})=>void}
type Variable = {getValue:()=>unknown; setValue:(value:unknown)=>void}
export type RowStage = {stage:string; index?:NativeRow['rowIndex']; page?:number; pages?:number; detail?:string}

export function stageNativeRow(table: Table | undefined, oldVariable: Variable | undefined, command: Variable | undefined,
  listed: NativeRow[], test: RowTest, beforeType: number, afterType: number,
  visible: boolean, page: number | undefined, pages: number | undefined, dispatch: boolean): RowStage {
  const fail = (stage:string): RowStage => ({stage,page,pages})
  if (!table || typeof table.GetData!=='function' || typeof table.UpdateRow!=='function') return fail('table_api')
  if (!oldVariable || !command || typeof oldVariable.setValue!=='function' || typeof command.setValue!=='function' ||
      typeof command.getValue()!=='boolean') return fail('variable_api')
  if (!visible || (test.expected_page!==undefined && test.expected_page!==page)) return fail('target_page')
  const rows = table.GetData()
  if (!Array.isArray(rows) || rows.length!==listed.length) return fail('full_data')
  const hasEditor = (editor:Editor | undefined, type:number) => type===1
    ? editor?.type==='select' : editor?.type==='input' && editor.uiType==='text'
  const canonical = (row:NativeRow,field:RowField,type:number) =>
    row?.name===field.name && row.valuetype===type && row.description===field.description &&
    hasEditor(row.value,type) && String(row.value.value)===field.value
  const oldMatches = rows.filter(row=>row.name===test.before.name)
  const baseline = listed.filter(row=>row.name===test.before.name)
  const live = oldMatches[0]
  // [伪代码-1] 按字段身份核对原行和原生行索引，并保留原生值编辑器。
  // 原理：页码只验证目标当前可见。GetData 与全量成员中的原生 rowIndex 才是命令的定位依据。
  if (oldMatches.length!==1 || baseline.length!==1 || !canonical(live,test.before,beforeType) ||
      !canonical(baseline[0],test.before,beforeType) || baseline[0].rowIndex!==live.rowIndex ||
      !['string','number'].includes(typeof live.rowIndex) || String(live.rowIndex)==='' ||
      rows.filter(row=>String(row.rowIndex)===String(live.rowIndex)).length!==1 ||
      listed.filter(row=>String(row.rowIndex)===String(live.rowIndex)).length!==1 ||
      rows.some(row=>row!==live && row.name.toLowerCase()===test.after.name.toLowerCase()) ||
      !live.unit || !('value' in live.unit)) return fail('row_identity')
  const currentPageRows = table.GetCurrentPageData?.()
  if (Array.isArray(currentPageRows) && currentPageRows.length &&
      !currentPageRows.some(row=>row.rowIndex===live.rowIndex && row.name===live.name)) return fail('target_page')
  const scope = {index:live.rowIndex,page,pages}
  if (!dispatch) return {stage:'ready',...scope}

  // [伪代码-2] 更新单行，校验原生编辑器和旧快照，再翻转一次原生命令。
  // 原理：同类编辑器保留回调。跨 Bool 与文本时优先取原生组件全量数据中的包装，回读由平台重建。
  const snapshot = JSON.parse(JSON.stringify(live)) as NativeRow
  const previous = {name:live.name,valuetype:live.valuetype,description:live.description,value:{...live.value}}
  const peer = rows.find(row=>hasEditor(row.value,afterType))
  const editor = peer?.value ?? (afterType===1
    ? {type:'select',disabled:false,clearable:false,data:[{label:'true',value:true},{label:'false',value:false}]}
    : {type:'input',uiType:'text',disabled:false,clearable:false,placeholder:'请输入'})
  const next = {name:test.after.name,valuetype:afterType,description:test.after.description,
    value:{...(hasEditor(live.value,afterType)?live.value:editor),
      value:afterType===1 ? test.after.value==='true' : test.after.value}}
  const originalCommand = command.getValue()
  const stored = oldVariable.getValue()
  const patch = (rowData:Partial<NativeRow>)=>table.UpdateRow({rowIndex:scope.index,rowData})
  const rollback = () => {
    patch(previous)
    oldVariable.setValue(stored)
  }
  // 原理：组件读回可以重新包装下拉选项，逐项核对内容，同时保留函数引用验证。
  const sameEditorPart = (actual:unknown, expected:unknown): boolean => {
    if (Object.is(actual,expected)) return true
    if (Array.isArray(expected)) return Array.isArray(actual) && actual.length===expected.length &&
      expected.every((value,index)=>sameEditorPart(actual[index],value))
    if (!expected || typeof expected!=='object' || !actual || typeof actual!=='object' ||
        Array.isArray(actual) || Object.getPrototypeOf(expected)!==Object.prototype) return false
    return Object.keys(actual).length===Object.keys(expected).length &&
      Object.entries(expected).every(([key,value])=>Object.hasOwn(actual,key) && sameEditorPart(Reflect.get(actual,key),value))
  }
  try {
    patch(next)
    const changed = table.GetData().filter(row=>row.rowIndex===scope.index)
    const edited = changed[0]
    let detail: string | undefined
    if (changed.length!==1) detail='row_index'
    else if (!canonical(edited,test.after,afterType)) detail='row_fields'
    else if (edited.unit?.value!==snapshot.unit.value) detail='unit'
    else if (Object.entries(next.value).some(([key,value])=>key!=='value' &&
        !sameEditorPart(Reflect.get(edited.value,key),value))) detail='editor_config'
    if (detail) {
      rollback()
      return {stage:'component_readback',...scope,detail}
    }
    oldVariable.setValue(snapshot)
    const observed = oldVariable.getValue() as NativeRow
    if (!canonical(observed,test.before,beforeType) || observed.rowIndex!==scope.index ||
        observed.unit?.value!==snapshot.unit.value || command.getValue()!==originalCommand) {
      rollback()
      return {stage:'snapshot_readback',...scope}
    }
  } catch {
    if (command.getValue()===originalCommand) rollback()
    return {stage:'pre_command_error',...scope}
  }
  command.setValue(!originalCommand)
  return {stage:'command_set',...scope}
}
