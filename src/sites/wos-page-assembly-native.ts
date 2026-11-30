import { parse } from '@babel/parser'
import type { Expression } from '@babel/types'
import type { DocumentData } from './wos-page-assembly-assets'

// [伪代码-12] 将原生冷开文件中的压缩输入标识与已冻结控件逐项比对。
// 原理：WOS 解码 ElementInput 后不回填 id，首次保存的 page_data.json 保留 m1，二次及以上保存则会同时省略 m1 和 id。
// 只读取当前画面的原生查询数据；若 m1/id 存在且被篡改则拒绝，两侧其余字段继续由完整控件指纹严格校验。
export function nativePageInputIds(response:DocumentData, pageName:string) {
  const record=(value:unknown)=>value&&typeof value==='object'&&!Array.isArray(value)?value as DocumentData:undefined
  const output=record(record(response?.data)?.output)?.keyValueList
  if(record(response?.header)?.commandID!==516||!Array.isArray(output)||output.length!==3)return
  const meta=new Map<string,DocumentData>()
  for(const item of output){
    const row=record(item), value=record(row?.value)
    if(typeof row?.key!=='string'||!value||meta.has(row.key))return
    meta.set(row.key,value)
  }
  const ds=record(meta.get('returndata')?.dataSet)
  const errors=record(meta.get('errorcodes')?.int32ArrayValue)?.int32Array
  if(meta.get('ret')?.int32Value!==0||!Array.isArray(errors)||errors.length!==1||errors[0]!==0||
    !Array.isArray(ds?.fieldNames)||ds.fieldNames.join(',')!=='$fileid,$name,$data,$parentid'||
    !Array.isArray(ds.fieldValues)||ds.fieldValues.length>256)return
  const rows=ds.fieldValues.map(item=>record(item)?.values)
    .filter(row=>Array.isArray(row)&&row.length===4&&record(row[1])?.stringValue==='page_data.json')
  const encoded=Array.isArray(rows[0])?record(rows[0][2])?.binaryValue:undefined
  if(rows.length!==1||typeof encoded!=='string'||encoded.length>524288||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))return
  const content=record(JSON.parse(Buffer.from(encoded,'base64').toString('utf8')))
  if(record(content?.pageProperty)?.name!==pageName||!Array.isArray(content?.objects))return
  const ids=new Map<string,{name:string;id:string|null}>()
  const seen=new Set<string>()
  const scan=(value:unknown,depth=0):boolean=>{
    if(value===null||typeof value!=='object')return true
    if(depth>28)return false
    if(Array.isArray(value))return value.every(item=>scan(item,depth+1))
    const node=value as DocumentData
    if(node.pn==='ElementInput'&&typeof node.d==='string'&&typeof node.b==='string'){
      if(seen.has(node.d))return false
      seen.add(node.d)
      const hasM1=Object.hasOwn(node,'m1')
      const hasId=Object.hasOwn(node,'id')
      if(!hasM1&&!hasId)ids.set(node.d,{name:node.b,id:null})
      else if(hasM1&&typeof node.m1==='string'&&(!hasId||node.id===node.m1))ids.set(node.d,{name:node.b,id:node.m1})
      else if(!hasM1&&hasId&&typeof node.id==='string')ids.set(node.d,{name:node.b,id:node.id})
      else ids.set(node.d,{name:node.b,id:''})
    }
    return Object.values(node).every(item=>scan(item,depth+1))
  }
  if(scan(content.objects))return ids
}

const columnCallbacks = new Set(['selectable','html','formatter'])
const pluginCallbacks = new Set(['click','disabled','text','onChange'])
const unsafeKey = /^(?:__proto__|prototype|constructor)$/
const pathIndex = (value: unknown) => typeof value === 'number'
const syntaxMetadata = new Set(['start','end','loc','extra','leadingComments','innerComments','trailingComments'])
function stableSyntax(value:unknown):unknown {
  if(Array.isArray(value))return value.map(stableSyntax)
  if(!value||typeof value!=='object')return value
  return Object.fromEntries(Object.entries(value).filter(([key])=>!syntaxMetadata.has(key))
    .map(([key,child])=>[key,stableSyntax(child)]))
}

// [伪代码-1] 解析冻结的表格配置，保留已知列和插件回调的完整语义。
// 原理：候选只在 WOS 的原生配置编辑器应用。本地解析仅验证顶层形状与回调位置，不运行脚本。
export function nativeCallConfiguration(source: string, method: 'table'|'input'): DocumentData | undefined {
  try {
    const { program } = parse(source)
    if (program.directives.length || program.body.length !== 1) return
    const [statement] = program.body
    if (statement.type !== 'ExpressionStatement' || statement.expression.type !== 'CallExpression') return
    const { callee, arguments: args } = statement.expression
    if (callee.type !== 'MemberExpression' || callee.computed || callee.object.type !== 'ThisExpression' ||
        callee.property.type !== 'Identifier' || callee.property.name !== method || args.length !== 1 ||
        args[0].type !== 'ObjectExpression') return

    const symbol = Symbol('invalid native configuration')
    function read(node: Expression, path: (string | number)[], depth = 0): unknown {
      if (depth > 12) throw symbol
      switch (node.type) {
        case 'StringLiteral':
        case 'BooleanLiteral':
        case 'NumericLiteral': return node.value
        case 'NullLiteral': return null
        case 'UnaryExpression':
          if (node.operator === '-' && node.argument.type === 'NumericLiteral') return -node.argument.value
          throw symbol
        case 'ArrayExpression':
          return node.elements.map((element, index) => {
            if (!element || element.type === 'SpreadElement') throw symbol
            return read(element, [...path, index], depth + 1)
          })
        case 'ObjectExpression': {
          const result: DocumentData = {}
          for (const property of node.properties) {
            if (property.type !== 'ObjectProperty' || property.computed || property.shorthand ||
                (property.key.type !== 'StringLiteral' && property.key.type !== 'Identifier') ||
                property.value.type === 'AssignmentPattern') throw symbol
            const key = property.key.type === 'Identifier' ? property.key.name : property.key.value
            if (unsafeKey.test(key) || Object.hasOwn(result, key)) throw symbol
            result[key] = read(property.value as Expression, [...path, key], depth + 1)
          }
          return result
        }
        case 'FunctionExpression': {
          const [columns, column, field, plugin, callback] = path
          const known = columns === 'columns' && pathIndex(column) && (
            path.length === 3 && columnCallbacks.has(String(field)) ||
            path.length === 5 && field === 'plugins' && pathIndex(plugin) && pluginCallbacks.has(String(callback)))
          if (method!=='table'||!known||node.async||node.generator)throw symbol
          return { native_function_syntax: stableSyntax(node) }
        }
        default: throw symbol
      }
    }
    return read(args[0], []) as DocumentData
  } catch {
    return undefined
  }
}

// 原理：这些事件编号来自原生控件冷读，与页面、控件名称和对象 GUID 无关。
export const nativeEventIds: ReadonlyMap<string, ReadonlyMap<string,number>> = new Map([
  ['ElementButton', new Map([['OnClick',200001]])],
  ['ElementInput', new Map([['Focus',200001],['Blur',200002],['Change',200003],['Input',200004],['Clear',200005],['Select',200006]])],
  ['ElementSelect', new Map([['Change',200002],['VisibleChange',200003],['RemoveTag',200004],['Clear',200005],['Blur',200006],['Focus',200007],['ValueChange',200008]])],
  ['ElementDateTimePicker', new Map([['Change',200001],['Blur',200002],['Focus',200003]])],
  ['ElementTable', new Map([['Select',200001],['SelectAll',200002],['SelectionChange',200003],
    ['CellClick',200006],['CellDbclick',200007],['RowClick',200008],['RowDbclick',200010],['CurrentChange',200014]])]
])

const bindingMethods: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map([
  ['ElementInput', new Map([
    ['uiInputLinkList:input.trigger.defaultConfig','setInputDefaultData'],
    ['uiOutputLinkList:input.trigger.paramLinkOutput','']
  ])],
  ['ElementSelect', new Map([
    ['uiInputLinkList:select.trigger.defaultConfig','setSelectDefaultData'],
    ['uiOutputLinkList:select.trigger.paramLinkOutput','setSelectOutputData']
  ])],
  ['ElementDateTimePicker', new Map([
    ['uiInputLinkList:dateTimePicker.trigger.data','setDateTimePickerLinkData'],
    ['uiInputLinkList:dateTimePicker.trigger.startTime','setDateTimePickerLinkData'],
    ['uiOutputLinkList:dateTimePicker.trigger.paramLinkOutput','setDateTimePickerOutputData']
  ])]
])
export const linkFields = ['uiInputLinkList','uiOutputLinkList'] as const
type NativeVariable = {name:string;guid:string}

function localVariable(value: unknown, variableNames: Set<string>) {
  return typeof value === 'string' && variableNames.has(value.replace(/^\$Variable\./,''))
}

// [伪代码-2] 校验活动绑定的组件、原生方法和同页变量引用。
// 原理：允许已知原生绑定保留原始 JSON 字段，拒绝跨页、未知方法以及表达式型变量地址。
export function verifyBindingRows(control: DocumentData, variables: NativeVariable[]) {
  const methods = bindingMethods.get(String(control.prototypeName))
  const names = new Set(variables.map(variable => variable.name))
  const byGuid = new Map(variables.map(variable => [variable.guid, variable.name]))
  return linkFields.every(field => {
    const rows = control[field]
    if (rows == null) return true
    if (!Array.isArray(rows) || rows.length > 8) return false
    const seen = new Set<string>()
    return rows.every((row: DocumentData) => {
      if (!row || typeof row.key !== 'string' || seen.has(row.key) ||
          methods?.get(field+':'+row.key) !== row.method ||
          !Object.hasOwn(row,'method') || typeof row.method !== 'string' || row.enable !== true ||
          !Array.isArray(row.source) || row.source.length < 1 || row.source.length > 8 ||
          Object.keys(row).some(key => !['key','method','enable','source'].includes(key))) return false
      seen.add(row.key)
      return row.source.every(item => {
        if (!item || item.belongedPage !== '' || typeof item.guid !== 'string' ||
            (item.guid !== '' && !byGuid.has(item.guid)) ||
            typeof item.id !== 'string' || typeof item.name !== 'string' ||
            Object.hasOwn(item,'dataSourceType')&&![0,1].includes(item.dataSourceType) ||
            Object.hasOwn(item,'timeLimit')&&item.timeLimit!==0 ||
            Object.keys(item).some(key => !['id','name','guid','dataSourceType','belongedPage','options','timeLimit'].includes(key)) ||
            !item.options || typeof item.options !== 'object' || Array.isArray(item.options)) return false
        return Object.entries(item.options).every(([key,value]) => {
          if (unsafeKey.test(key)) return false
          if (key === 'defaultValue') return byGuid.get(item.guid) === String(value).replace(/^\$Variable\./,'')
          if (['paramValue','paramStartTimeValue','paramEndTimeValue'].includes(key)) return value === '' || localVariable(value,names)
          if (key === 'startTime' || key === 'endTime') {
            return Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
              Object.entries(value).every(([part,ref]) => ['date','time','dateTime','datasetMember'].includes(part) &&
                (ref === '' || byGuid.has(String(ref)))))
          }
          if(key==='showDefaultValue')return value===true
          if(key==='isEvalChange')return value===false
          if(['fillType','linkType'].includes(key))return value==='value'
          if(['dataSetMember','dataSetID','content'].includes(key))return value===''
          if(['dataTimeMode','startTimeMode','endTimeMode'].includes(key))return value===0
          if(key==='fixedDateTime'){
            return Boolean(value&&typeof value==='object'&&!Array.isArray(value)&&Object.entries(value).every(([part,data])=>
              ['mode','unit','continuousUnit'].includes(part)&&data===0||
              ['dateTime','continuousTime'].includes(part)&&data===''||part==='isContinuous'&&data===false))
          }
          return false
        })
      })
    })
  })
}
