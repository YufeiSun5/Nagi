type Link = { KSCGUID?:unknown; linkId?:unknown; linkName?:unknown; name?:unknown; script?:unknown; enable?:unknown }

export function nativeCreateEventRows(tree:unknown):Link[]|null {
  if(!Array.isArray(tree)||!Array.isArray(tree[0]?.children)||tree[0].children.length>512)return null
  return tree[0].children.filter((row:Link) => (row?.linkId===0||row?.linkId==='0')&&(row.linkName||row.name)==='创建时')
}

export function resolveNativeEventIdentity(direct:Link|null|undefined, matches:Link[], propertyRows:Link[]|null=null,
  guidLookup:{supported:boolean;value:Link|null|undefined;composite?:boolean}={supported:false,value:null}) {
  // 原理：页面创建事件按原生属性行的 GUID 和状态回读。固定事件编号可重复，不能当作连接身份。
  const guid = (link:Link|null|undefined) => typeof link?.KSCGUID==='string'&&link.KSCGUID.trim()!==''?link.KSCGUID:null
  const source = (link:Link) => link.script==null||link.script===false?'':link.script
  const sameState = (first:Link, other:Link) => source(first)===source(other)&&(first.enable===true)===(other.enable===true)
  const isCreation = (link:Link|null|undefined) => link?.linkId===0||link?.linkId==='0'
  const directGuid = guid(direct)
  const validDefault = Boolean(direct&&directGuid&&(direct.linkId==null||direct.linkId===0||direct.linkId==='0'))
  const propertyRow = propertyRows?.length===1?propertyRows[0]:null
  const propertyGuid = guid(propertyRow)
  const returnedByGuid = guidLookup.supported?guidLookup.value:null
  const sameGuid = propertyGuid?[direct,...matches].filter(item=>guid(item)===propertyGuid):[]
  const propertyLink = guidLookup.supported?returnedByGuid:sameGuid[0]
  const propertySelected = Boolean(propertyRow&&propertyGuid&&isCreation(propertyLink)&&
    guid(propertyLink)===propertyGuid&&propertyLink&&sameState(propertyRow,propertyLink))
  const propertyGuidAgrees = Boolean(validDefault&&propertyGuid===directGuid)
  // 原理：原生属性行已用 GUID 唯一归属时，同编号的其他原生记录保留，永远不向它们写入。
  const attributable = propertySelected?matches.filter(item=>guid(item)===propertyGuid):matches
  const selected = propertySelected?propertyLink:validDefault?direct:attributable[0]
  const selectedGuid = guid(selected)
  const identities = matches.map(guid)
  const distinct = new Set(identities.filter(value=>value!==null))
  const referenceCount = validDefault?matches.filter(item=>item===direct).length:0
  const defaultGuidMatches = directGuid?identities.filter(value=>value===directGuid).length:0
  const missingGuid = identities.filter(value=>value===null).length
  const otherGuids = directGuid?identities.filter(value=>value!==null&&value!==directGuid).length:0
  const stateConflicts = selected&&selectedGuid?attributable.filter(item=>item!==selected&&guid(item)===selectedGuid&&!sameState(selected,item)).length:0
  const propertyConflict = Boolean(propertyRows?.length&&!propertySelected)
  const ambiguous = propertySelected?stateConflicts>0:
    Boolean(direct&&!validDefault)||distinct.size>1||missingGuid>0||otherGuids>0||stateConflicts>0||propertyConflict
  return { validDefault, propertySelected, ambiguous, link:ambiguous?null:selected??null,
    identity_facts:{default_record_returned:Boolean(direct),default_guid_available:directGuid!==null,
      property_readable:propertyRows!==null,property_guid_agrees:propertyGuidAgrees,property_conflict:propertyConflict,
      property_matches:propertyRows?.length??0,property_selected:propertySelected,
      property_guid_lookup_supported:guidLookup.supported,property_guid_lookup_found:Boolean(returnedByGuid),
      property_guid_lookup_composite:guidLookup.composite===true,
      unrelated_candidates_preserved:matches.length-attributable.length,
      enumerated_matches:matches.length,enumerated_distinct_guids:distinct.size,enumerated_missing_guid:missingGuid,
      default_reference_matches:referenceCount,default_guid_matches:defaultGuidMatches,
      enumerated_other_guid:otherGuids,identity_state_conflicts:stateConflicts} }
}

export const eventDialogSurface=`
    const openDialogs=dialogs(),dialog=exact(openDialogs);
    const confirms=dialog?all(dialog,'#SCRIPTEDITOR_COMFIRM').filter(item=>item.closest('.el-dialog')===dialog):[];
    const editors=dialog?all(dialog,'.ace_editor').filter(item=>item.closest('.el-dialog')===dialog):[];
    const confirm=exact(confirms),node=exact(editors);
    const owners=new Set();
    for(const root of [confirm,node,dialog]){
      for(let element=root;element&&dialog?.contains(element);element=element.parentElement){
        for(let instance=element.__vue__,depth=0;instance&&depth<24;instance=instance.$parent,depth++){
          if((instance.$options?._componentTag||instance.$options?.name)==='ScriptEditor')owners.add(instance);
        }
        if(element===dialog)break;
      }
    }
    const owner=owners.size===1?[...owners][0]:null;
    const editor=node?.env?.editor;
    const attached=Boolean(editor&&editor.container===node);
    const aceGetter=typeof editor?.getValue==='function',aceSetter=typeof editor?.setValue==='function';
    const openedGuid=owner?.currentLinkObj?.KSCGUID,openedName=owner?.currentLinkObj?.name||owner?.currentLinkObj?.linkName;
`
