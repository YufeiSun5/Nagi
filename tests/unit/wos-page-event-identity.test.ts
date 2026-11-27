import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { eventDialogSurface, nativeCreateEventRows, resolveNativeEventIdentity } from '../../src/sites/wos-page-event-identity.ts'

const guid = 'k' + 'a'.repeat(31)
const link = { KSCGUID: guid, linkId: 0, script: '', enable: false }

test('同一引用、代理和同 GUID 等价快照按直接读取的默认连接归属', () => {
  const wrappers = [link, new Proxy(link, {}), { ...link, script: null }]
  const resolved = resolveNativeEventIdentity(link, wrappers)
  assert.equal(resolved.link, link)
  assert.equal(resolved.ambiguous, false)
  assert.deepEqual(resolved.identity_facts, {
    default_record_returned: true, default_guid_available: true, enumerated_matches: 3,
    enumerated_distinct_guids: 1, enumerated_missing_guid: 0, default_reference_matches: 1,
    default_guid_matches: 3, enumerated_other_guid: 0, identity_state_conflicts: 0,
    property_readable: false, property_guid_agrees: false, property_conflict: false, property_matches: 0,
    property_selected: false, property_guid_lookup_supported: false, property_guid_lookup_found: false,
    property_guid_lookup_composite: false, unrelated_candidates_preserved: 0
  })
})

test('相同原生事件编号不能覆盖不同或缺少 GUID 的记录', () => {
  const other = resolveNativeEventIdentity(link, [link, { ...link, KSCGUID: 'k' + 'b'.repeat(31) }])
  assert.equal(other.link, null)
  assert.equal(other.ambiguous, true)
  assert.equal(other.identity_facts.enumerated_other_guid, 1)
  const missing = resolveNativeEventIdentity(link, [{ linkId: 0 }])
  assert.equal(missing.link, null)
  assert.equal(missing.identity_facts.enumerated_missing_guid, 1)
})

test('同 GUID 的源码或启用状态不一致也会拦截，无直接默认连接时不推断身份', () => {
  const changed = resolveNativeEventIdentity(link, [{ ...link, script: 'saved' }, { ...link, enable: true }])
  assert.equal(changed.link, null)
  assert.equal(changed.identity_facts.identity_state_conflicts, 2)
  assert.equal(resolveNativeEventIdentity(undefined, []).ambiguous, false)
  assert.equal(resolveNativeEventIdentity({ linkId: 0 }, [link]).ambiguous, true)
})

test('顶层创建时行按 GUID 绑定，其他 ID 0 记录保留且不选取', () => {
  const chosen = { ...link, KSCGUID: 'k'+'b'.repeat(31) }
  const named = { ...chosen, name: '创建时' }
  const rows = nativeCreateEventRows([{ children: [named] }, { children: [{ linkId: 0, name: '创建时' }] }])
  assert.deepEqual(rows, [named])
  const nativeLookup = { supported:true,value:chosen,composite:true }
  const verified = resolveNativeEventIdentity(link, [link, chosen, { linkId: 0 }], rows, nativeLookup)
  assert.equal(verified.link, chosen)
  assert.equal(verified.identity_facts.property_guid_agrees, false)
  assert.equal(verified.identity_facts.property_selected, true)
  assert.equal(verified.identity_facts.property_guid_lookup_composite, true)
  assert.equal(verified.identity_facts.unrelated_candidates_preserved, 2)
  assert.equal(link.enable,false)
  assert.equal(resolveNativeEventIdentity(link, [chosen], rows, { supported:true,value:link }).ambiguous, true)
  assert.equal(resolveNativeEventIdentity(link, [chosen], rows, { supported:true,value:null }).ambiguous, true)
  assert.equal(resolveNativeEventIdentity(link, [{ ...chosen, enable:true }], rows, nativeLookup).ambiguous, true)
  assert.equal(resolveNativeEventIdentity(link, [chosen], [named,{ ...named }], nativeLookup).ambiguous, true)
  assert.equal(resolveNativeEventIdentity(link, [], [{ ...named, KSCGUID: 'other' }]).identity_facts.property_conflict, true)
})

test('站点注入的固定解析器可在独立 JavaScript 上下文运行', () => {
  const result = runInNewContext(`(${resolveNativeEventIdentity.toString()})(direct,matches)`, { direct: link, matches: [link] })
  assert.equal(result.link, link)
  assert.equal(result.ambiguous, false)
  assert.equal(link.script, '')
  assert.equal(link.enable, false)
})

test('脚本弹窗沿实际 Vue 归属找到唯一事件对象，只读取挂载的 Ace', () => {
  type Instance = { $options?:{_componentTag?:string;name?:string}; $parent?:Instance;
    currentLinkObj?:{KSCGUID:string;name:string} }
  const owner:Instance = { $options:{_componentTag:'',name:'ScriptEditor'},currentLinkObj:{KSCGUID:guid,name:'创建时'} }
  let editorGetterCalls = 0
  class Element {
    parentElement:Element|null
    __vue__?:Instance
    env?:{editor:{container:Element;getValue:()=>string;setValue:(value:string)=>void}}
    constructor(parentElement:Element|null=null){ this.parentElement=parentElement }
    contains(candidate:Element){
      for(let node:Element|null=candidate;node;node=node.parentElement)if(node===this)return true
      return false
    }
    closest(){return dialog}
  }
  const dialog=new Element(), container=new Element(dialog), confirm=new Element(container), surface=new Element(dialog)
  container.__vue__={$parent:{$parent:{$parent:owner}}}
  surface.env={editor:{container:surface,getValue:()=>{editorGetterCalls++;return ''},setValue:()=>assert.fail('只读阶段禁止写入')}}
  const evaluate=()=>runInNewContext(`(()=>{${eventDialogSurface}
    return {owners:owners.size,attached,aceGetter,aceSetter,openedGuid,openedName,confirm};})()`,{
    dialogs:()=>[dialog],exact:<T>(values:T[])=>values.length===1?values[0]:undefined,
    all:(_:Element,selector:string)=>selector==='#SCRIPTEDITOR_COMFIRM'?[confirm]:[surface]
  })
  const observed=evaluate()
  assert.equal(observed.owners,1)
  assert.equal(observed.openedGuid,guid)
  assert.equal(observed.openedName,'创建时')
  assert.equal(observed.confirm,confirm)
  assert.equal(observed.attached,true)
  assert.equal(observed.aceGetter,true)
  assert.equal(observed.aceSetter,true)
  assert.equal(editorGetterCalls,0)
  surface.__vue__={$options:{_componentTag:'ScriptEditor'}}
  const ambiguous=evaluate()
  assert.equal(ambiguous.owners,2)
  assert.equal(ambiguous.openedGuid,undefined)
})
