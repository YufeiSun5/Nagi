// 修改人：S01孙宇飞
// 任务包：wos4-artifacts/tasks/S01孙宇飞-20261127-冷站交接双路线实站/
// 目的：从两版已冻结页面推导一个可审查的原生树改动。
import { approvedStyle, blocked, canonical, componentIndex, hash, type AssemblyAssets, type DocumentData } from './wos-page-assembly-assets'

const reject = (): never => { throw blocked('page_assembly_structure_conflict') }
const childKeys: Record<string, string> = { RContainer: 'rowsManager', RRow: 'colsManager', RCol: 'object' }
type Position = { parent: string; parentName: string; parentRoot: boolean; field: string; index: number; siblings: string[] }
export type StructurePatch = { kind: 'insert'|'remove'|'move'|'style'; guid: string; name: string;
  from?: Position; to?: Position; node?: DocumentData; style?: string }

function locations(data: DocumentData) {
  const result = new Map<string, {node: DocumentData; at: Position}>()
  for (const parent of componentIndex(data.objects)) {
    const field = childKeys[String(parent.prototypeName)]
    const children = parent[field]
    if (!Array.isArray(children)) continue
    const siblings = children.map(node => String(node.KSCGUID))
    children.forEach((node: DocumentData, index: number) => {
      const type = node.prototypeName
      const valid = parent.prototypeName === 'RContainer' ? type === 'RRow' : parent.prototypeName === 'RRow' ?
        type === 'RCol' : type === 'RContainer' || String(type).startsWith('Element')
      if (!valid || node.parentGUID !== parent.KSCGUID || result.has(siblings[index])) reject()
      result.set(siblings[index], {node, at: {parent: String(parent.KSCGUID), parentName: String(parent.UIName),
        parentRoot: parent.isRoot === true, field, index, siblings}})
    })
  }
  return result
}

function validateChangedParent(data: DocumentData, pos: Position) {
  if (pos.field === 'object') return
  const parent = componentIndex(data.objects).find(n => n.KSCGUID === pos.parent)
  if (!parent) return reject()
  const nodes = parent[pos.field]
  if (!Array.isArray(nodes)) return reject()
  const count = pos.field === 'rowsManager' ? 'rowsNumber' : 'colsNumber'
  if ((Object.hasOwn(parent,count) && parent[count] !== nodes.length) ||
      nodes.some((node,i) => Object.hasOwn(node,'index') && node.index !== i)) reject()
}

function synchronize(parent: DocumentData, field: string) {
  if (field === 'object') return
  const children = parent[field] as DocumentData[]
  const count = field === 'rowsManager' ? 'rowsNumber' : 'colsNumber'
  if (Object.hasOwn(parent,count)) parent[count] = children.length
  children.forEach((node,index) => { if (Object.hasOwn(node,'index')) node.index = index })
}

function omit(data: DocumentData, guid: string, style = false) {
  const copy = structuredClone(data)
  const entry = locations(copy).get(guid)
  if (entry) {
    if (style) delete entry.node.styleConfig
    else {
      const parent = componentIndex(copy.objects).find(node => node.KSCGUID === entry.at.parent)!
      const children = parent[entry.at.field] as DocumentData[]
      children.splice(entry.at.index, 1)
      synchronize(parent,entry.at.field)
    }
  }
  return canonical(copy)
}

export function structurePatch(base: AssemblyAssets, next: AssemblyAssets, target?: string): StructurePatch {
  // [伪代码-1] 核对冻结的资料与同一父子序列，只放行一处结构或样式变化。
  const before = locations(base.content), after = locations(next.content)
  const survivors = new Set([...before.values()].filter(({node}) => after.has(String(node.KSCGUID))).map(({node}) => node.UIName))
  const stable = (assets: AssemblyAssets) => [assets.variables, assets.native, assets.events, assets.configurations,
    assets.inputs.filter(item => survivors.has(item.component)),
    [...assets.nativeBindings].filter(([key]) => survivors.has(key)).sort(([a],[b]) => a.localeCompare(b))]
  if (canonical(stable(base)) !== canonical(stable(next))) reject()
  // 原理：原 UI 名、GUID 和父引用保留，移除目标后比对两份完整树，任何第二处改变都拒绝。
  const candidates: StructurePatch[] = []
  for (const guid of new Set([...before.keys(), ...after.keys()])) {
    if (target && guid !== target) continue
    const old = before.get(guid), fresh = after.get(guid)
    const name = String((fresh ?? old)!.node.UIName)
    if (old && fresh) {
      if (old.node.styleConfig !== fresh.node.styleConfig && typeof fresh.node.styleConfig === 'string' && approvedStyle(fresh.node.styleConfig) &&
          omit(base.content, guid, true) === omit(next.content, guid, true))
        candidates.push({kind:'style', guid, name, from:old.at, style:fresh.node.styleConfig})
      if (old.at.parent === fresh.at.parent && old.at.index === fresh.at.index) continue
      if (canonical({...old.node, parentGUID:fresh.node.parentGUID, ...(Object.hasOwn(old.node,'index') && old.at.field !== 'object' ? {index:fresh.node.index} : {})}) !== canonical(fresh.node)) continue
    } else if ((fresh && !before.has(fresh.at.parent) && !fresh.at.parentRoot) ||
               (old && !after.has(old.at.parent) && !old.at.parentRoot)) continue
    if (omit(base.content, guid) !== omit(next.content, guid)) continue
    if (old && fresh) candidates.push({kind:'move',guid,name,from:old.at,to:fresh.at})
    else if (fresh) candidates.push({kind:'insert',guid,name,to:fresh.at,node:fresh.node})
    else if (old) candidates.push({kind:'remove',guid,name,from:old.at})
  }
  if (candidates.length !== 1) reject()
  const patch = candidates[0]
  // 既有原生行可能保留历史索引。只核对本轮实际重新编排的父级，其他行的原值完整进入不变量。
  if (patch.kind !== 'style') for (const pos of [patch.from,patch.to]) {
    if (!pos) continue
    validateChangedParent(base.content,pos)
    validateChangedParent(next.content,pos)
  }
  if (patch.kind === 'remove') {
    const names = componentIndex(before.get(patch.guid)!.node).map(item => String(item.UIName))
    if ([...base.events,...base.configurations].some(item => names.some(name => item.source.includes(name)))) reject()
  }
  return patch
}

// [伪代码-2] 保留非目标节点的原生属性、样式、连接与变量指纹。
// 原理：两端都从原生文件去掉本次触及的子树或样式，根和图层的原生重签只在既有装配已验证后归一。
export function protectedStructureSnapshot(data: DocumentData, patch: StructurePatch) {
  const tree = structuredClone(data.objects) as DocumentData[]
  const root = tree[0]?.object as DocumentData
  if (!root || root.isRoot !== true) reject()
  const layerId = tree[0].KSCGUID, rootId = root.KSCGUID
  const nodes = componentIndex(tree)
  const moving = patch.kind === 'move' ? nodes.find(node => node.KSCGUID === patch.guid) : undefined
  if (patch.kind === 'move' && !moving) reject()
  for (const parent of nodes) {
    if (patch.kind === 'style' && parent.KSCGUID === patch.guid) delete parent.styleConfig
    const field = childKeys[String(parent.prototypeName)]
    if (field && patch.kind !== 'style' && Array.isArray(parent[field]) &&
        (parent[field] as DocumentData[]).some(node => node.KSCGUID === patch.guid)) {
      parent[field] = (parent[field] as DocumentData[]).filter(node => node.KSCGUID !== patch.guid)
      synchronize(parent,field)
    }
  }
  const inactiveLink = (link: unknown) => link && typeof link === 'object' && (link as DocumentData).enable === false &&
    !(link as DocumentData).script && (link as DocumentData).KSCGUID ? {...(link as DocumentData), KSCGUID: '@native-inactive-link'} : link
  const normalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key,child]) => {
      if ((key === 'KSCGUID' || key === 'parentGUID') && child === layerId) return [key, '@layer']
      if ((key === 'KSCGUID' || key === 'parentGUID') && child === rootId) return [key, '@root']
      if (key === 'linkList' && Array.isArray(child)) return [key, child.map(link => normalize(inactiveLink(link)))]
      if (key === 'uiOutputLinkList' && Array.isArray(child)) return [key, child.map(row => {
        if (row && typeof row === 'object' && row.key === 'button.trigger.dataSetOutput' && row.enable === false &&
            row.method === 'setButtonOutputData' && Array.isArray(row.source) && row.source.length === 1 &&
            row.source[0] && typeof row.source[0] === 'object' && row.source[0].name === 'dataSetLink' &&
            typeof row.source[0].id === 'string' && /^id-\d{13}$/.test(row.source[0].id)) {
          return normalize({...row, source: [{...row.source[0], id: '@native-button-output-id'}]})
        }
        return normalize(row)
      })]
      return [key, normalize(child)]
    }))
  }
  // 保存时平台可重算渲染计数、编辑标志、语言资源及禁用出口时间戳；选择层与实体层的一致性由同轮装配指纹独立核验。
  const {objects: _objects,currentLayer: _layer,renderComponents: _count,updateFlag: _updateFlag,languageRes: _languageRes,...untouched} = data
  const normalized = normalize([tree,untouched,moving ? {...moving,parentGUID:'@moving',...(patch.from?.field !== 'object' && Object.hasOwn(moving,'index') ? {index:0} : {})} : null])
  return { digest: hash(canonical(normalized)), normalized }
}

export function protectedStructure(data: DocumentData, patch: StructurePatch) {
  return protectedStructureSnapshot(data, patch).digest
}

export function verifyStructureTarget(data: DocumentData, expected: AssemblyAssets, patch: StructurePatch) {
  const nodes = componentIndex(data.objects)
  const actual = nodes.filter(node => node.KSCGUID === patch.guid)
  const position = locations(expected.content).get(patch.guid)
  if (!position) {
    if (actual.length) reject()
    return hash(canonical([patch.guid,null]))
  }
  const parent = nodes.filter(node => position.at.parentRoot ? node.isRoot === true &&
    node.UIName === position.at.parentName : node.KSCGUID === position.at.parent)
  const children = parent[0]?.[position.at.field]
  if (actual.length !== 1 || parent.length !== 1 || !Array.isArray(children) ||
      children[position.at.index] !== actual[0] || actual[0].parentGUID !== parent[0].KSCGUID ||
      canonical(children.map(child => child.KSCGUID)) !== canonical(position.at.siblings) ||
      actual[0].UIName !== position.node.UIName || actual[0].prototypeName !== position.node.prototypeName ||
      (patch.kind === 'style' && (actual[0].styleConfig ?? '') !== (position.node.styleConfig ?? ''))) reject()
  return hash(canonical([patch.guid,position.at.parent,position.at.index,actual[0].prototypeName,
    patch.kind === 'style' ? actual[0].styleConfig ?? '' : null]))
}
