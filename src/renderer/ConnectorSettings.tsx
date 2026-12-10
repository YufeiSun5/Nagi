import { useEffect, useState, type FormEvent } from 'react'
import type { ConnectorAdmin, ConnectorConnection, ConnectorPlugin, ConnectorState } from '../shared/connectors'
import { useI18n } from './i18n'

const words = {
  zh: {
    installed: "已安装连接器",
    browse: "从 GitHub 获取",
    importPackage: "导入插件包",
    install: "安装",
    uninstall: "卸载",
    connections: "数据库连接",
    add: "新建连接",
    name: "名称",
    version: "连接器版本",
    dsn: "连接字符串",
    save: "保存",
    cancel: "取消",
    edit: "编辑",
    remove: "删除连接",
    test: "测试连接",
    connected: "已连接",
    identities: "身份码",
    identityName: "身份名称",
    issue: "生成身份码",
    revoke: "撤销",
    copyOnce: "请复制身份码，关闭后无法再次查看。",
    close: "关闭",
    http: "HTTP 接入",
    enable: "启用",
    address: "监听地址",
    local: "仅本机",
    lan: "局域网",
    port: "端口",
    online: "在线",
    offline: "离线",
    drivers: "获取系统 ODBC 驱动",
    noPlugins: "尚未安装连接器",
    noConnections: "尚无连接",
    confirm: "确认删除？",
    keepDsn: "保留已保存的连接字符串",
    noVersions: "没有适配当前平台的版本",
    copy: "复制",
    endpoint: "请求地址", noLan:"未检测到局域网 IPv4 地址", cloud:"云端 MCP", cloudHint:"使用已登录的云端 MCP 调用连接器。",unpaired:"在「MCP 用户管理」中配对中转服务器。"
  },
  en: {
    installed: "Installed connectors",
    browse: "Browse GitHub",
    importPackage: "Import package",
    install: "Install",
    uninstall: "Uninstall",
    connections: "Connections",
    add: "New connection",
    name: "Name",
    version: "Connector version",
    dsn: "Connection string",
    save: "Save",
    cancel: "Cancel",
    edit: "Edit",
    remove: "Delete connection",
    test: "Test connection",
    connected: "Connected",
    identities: "Identity codes",
    identityName: "Identity name",
    issue: "Create code",
    revoke: "Revoke",
    copyOnce: "Copy this code now. It is shown once.",
    close: "Close",
    http: "HTTP access",
    enable: "Enable",
    address: "Listen address",
    local: "This device",
    lan: "LAN",
    port: "Port",
    online: "Online",
    offline: "Offline",
    drivers: "List system ODBC drivers",
    noPlugins: "No installed connectors",
    noConnections: "No connections",
    confirm: "Confirm removal?",
    keepDsn: "Keep the saved connection string",
    noVersions: "No releases for this platform",
    copy: "Copy",
    endpoint: "Request URL", noLan:"No LAN IPv4 address available", cloud:"Cloud MCP", cloudHint:"Use your authenticated cloud MCP session to call connectors.",unpaired:"Pair a relay under MCP Users."
  },
  ja: {
    installed: "インストール済み",
    browse: "GitHub から取得",
    importPackage: "パッケージを読み込む",
    install: "インストール",
    uninstall: "アンインストール",
    connections: "データ接続",
    add: "接続を追加",
    name: "名前",
    version: "コネクターのバージョン",
    dsn: "接続文字列",
    save: "保存",
    cancel: "キャンセル",
    edit: "編集",
    remove: "接続を削除",
    test: "接続テスト",
    connected: "接続しました",
    identities: "認証コード",
    identityName: "認証名",
    issue: "コードを作成",
    revoke: "失効",
    copyOnce: "コードをコピーしてください。表示は一度だけです。",
    close: "閉じる",
    http: "HTTP 接続",
    enable: "有効化",
    address: "待受アドレス",
    local: "この端末",
    lan: "LAN",
    port: "ポート",
    online: "オンライン",
    offline: "オフライン",
    drivers: "ODBC ドライバー一覧",
    noPlugins: "未インストール",
    noConnections: "接続なし",
    confirm: "削除しますか？",
    keepDsn: "保存済みの接続文字列を維持",
    noVersions: "対応するバージョンがありません",
    copy: "コピー",
    endpoint: "リクエスト URL", noLan:"LAN の IPv4 アドレスが見つかりません",cloud:"クラウド MCP",cloudHint:"ログイン済みのクラウド MCP からコネクターを利用できます。",unpaired:"MCP ユーザー管理でリレーとペアリングしてください。"
  }
}
export function ConnectorSettings(){
  const {lang}=useI18n(), w=words[lang]
  const [state,setState]=useState<ConnectorState>()
  const [catalog,setCatalog]=useState<ConnectorPlugin[]>()
  const [edit,setEdit]=useState<Partial<ConnectorConnection>>()
  const [selected,setSelected]=useState('')
  const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[token,setToken]=useState('')
  const [drivers,setDrivers]=useState<string[]>()
  const [adapter,setAdapter]=useState('')
  const [relay,setRelay]=useState<{mcpUrl:string;online:boolean}>()
  useEffect(()=>{
    let live=true
    const refresh=()=>{
      void window.nagi.connectorState().then(v=>{if(live)setState(v)},e=>{if(live)setMessage(String(e))})
      void window.nagi.productionStatus().then(v=>{if(live)setRelay(v)},()=>{})
    }
    refresh()
    window.addEventListener('focus',refresh)
    const timer=setInterval(()=>{if(!document.hidden)refresh()},15000)
    return()=>{live=false;window.removeEventListener('focus',refresh);clearInterval(timer)}
  },[])
  const addresses=state?.gateway.addresses??[]
  const lan=addresses.find(i=>i.address===adapter)?.address ?? addresses[0]?.address
  const address=state?.gateway.host==='127.0.0.1'?'127.0.0.1':lan
  const copy=(value:string)=>void navigator.clipboard.writeText(value).catch(e=>setMessage(e.message))
  const key=(p:ConnectorPlugin)=>p.id+'@'+p.version
  async function act(a:ConnectorAdmin, done?:(v:unknown)=>void) {
    setBusy(true);setMessage('')
    try{const result=await window.nagi.connectorAdmin(a);setState(await window.nagi.connectorState());done?.(result)}
    catch(error){setMessage((error as Error).message)} finally {setBusy(false)}
  }
  function begin(c:Partial<ConnectorConnection>){
    setEdit(c);setSelected(c.plugin?c.plugin+'@'+c.version:state?.plugins[0]?key(state.plugins[0]):'')
  }
  function form(event:FormEvent<HTMLFormElement>){event.preventDefault();return new FormData(event.currentTarget)}
  const plugin=state?.plugins.find(p=>key(p)===selected)
  return <section className="settings-section connector-settings" aria-labelledby="connector-settings">
    {message && <p role="status">{message}</p>}
    {token && <div className="pref-group connector-secret" role="status"><p>{w.copyOnce}</p><code>{token}</code><div>
      <button onClick={()=>void navigator.clipboard.writeText(token).catch(e=>setMessage(e.message))}>{w.copy}</button>
      <button onClick={()=>setToken('')}>{w.close}</button></div></div>}
    {state && <fieldset disabled={busy}>
      <h3 className="pref-heading">{w.installed} · {({win32:'Windows',linux:'Linux',darwin:'macOS'} as Record<string,string>)[state.platform]} {state.arch}</h3>
      <div className="pref-group"><div className="connector-actions">
        <button onClick={()=>void act({op:'catalog'},v=>setCatalog(v as ConnectorPlugin[]))}>{w.browse}</button>
        <button onClick={()=>void act({op:'import'})}>{w.importPackage}</button></div>
        {!state.plugins.length && <small>{w.noPlugins}</small>}
        {state.plugins.map(p=><div className="connector-row" key={key(p)}><span>{p.name} · {p.version}</span>
          <button disabled={state.connections.some(c=>c.plugin===p.id&&c.version===p.version)} onClick={()=>{if(confirm(w.confirm))void act({op:'uninstall',plugin:p.id,version:p.version})}}>{w.uninstall}</button></div>)}
        {catalog && <div>{!catalog.length && <small>{w.noVersions}</small>}{catalog.map(p=><div className="connector-row" key={key(p)}>
          <span>{p.name} · {p.version}</span><button disabled={state.plugins.some(i=>key(i)===key(p))} onClick={()=>void act({op:'install',plugin:p.id,version:p.version})}>{w.install}</button></div>)}</div>}
        {state.plugins.some(p=>p.id==='odbc') && <><button onClick={()=>void act({op:'drivers'},v=>setDrivers(v as string[]))}>{w.drivers}</button>
          {drivers && <small>{drivers.join(' · ') || '—'}</small>}</>}
      </div>
      <h3 className="pref-heading">{w.connections}</h3><div className="pref-group">
      {!state.connections.length && <small>{w.noConnections}</small>}
      {state.connections.map(c=><details key={c.id}><summary>{c.name} <small>{c.plugin} · {c.version}</small></summary>
        <div className="connector-actions"><button onClick={()=>void act({op:'ping',id:c.id},()=>setMessage(w.connected))}>{w.test}</button>
          <button onClick={()=>begin(c)}>{w.edit}</button><button onClick={()=>{if(confirm(w.confirm))void act({op:'remove',id:c.id},()=>{setToken('');setEdit(undefined)})}}>{w.remove}</button></div>
        <small>{w.endpoint} · {state.gateway.host==='127.0.0.1'?w.local:w.lan}</small>
        {address ? <div className="connector-actions"><code>{`http://${address}:${state.gateway.port}/v1/connections/${c.id}/run`}</code>
          <button onClick={()=>copy(`http://${address}:${state.gateway.port}/v1/connections/${c.id}/run`)}>{w.copy}</button></div>:<small>{w.noLan}</small>}
        <h4>{w.identities}</h4>{c.identities.map(i=><div className="connector-row" key={i.id}><span>{i.name}</span>
          <button onClick={()=>{if(confirm(w.confirm))void act({op:'revoke',id:c.id,identity:i.id},()=>setToken(''))}}>{w.revoke}</button></div>)}
        <form onSubmit={e=>{const el=e.currentTarget;const data=form(e);void act({op:'issue',id:c.id,name:String(data.get('name'))},v=>{setToken((v as {token:string}).token);el.reset()})}}>
          <label>{w.identityName}<input name="name" required maxLength={100}/></label><button>{w.issue}</button></form></details>)}
      <button disabled={!state.plugins.length} onClick={()=>begin({})}>{w.add}</button>
      {edit && <form key={edit.id??'new'} onSubmit={e=>{const data=form(e);if(plugin)void act({op:'save',id:edit.id,name:String(data.get('name')),plugin:plugin.id,version:plugin.version,dsn:String(data.get('dsn'))||undefined},()=>setEdit(undefined))}}>
        <label>{w.name}<input name="name" defaultValue={edit.name} required maxLength={100}/></label>
        <label>{w.version}<select value={selected} onChange={e=>setSelected(e.target.value)}>{state.plugins.map(p=><option key={key(p)} value={key(p)}>{p.name} · {p.version}</option>)}</select></label>
        <label>{w.dsn}<input name="dsn" type="password" autoComplete="off" required={!edit.id} placeholder={edit.id?w.keepDsn:undefined}/></label><code>{plugin?.example}</code>
        <div className="connector-actions"><button>{w.save}</button><button type="button" onClick={()=>setEdit(undefined)}>{w.cancel}</button></div></form>}
      </div>
      <h3 className="pref-heading">{w.http} · {state.gateway.online?w.online:w.offline}</h3>
      <form className="pref-group" key={[state.gateway.enabled,state.gateway.host,state.gateway.port].join('/')} onSubmit={e=>{const d=form(e);void act({op:'gateway',enabled:d.has('enabled'),host:String(d.get('host')),port:Number(d.get('port'))})}}>
        <label><span><input type="checkbox" name="enabled" defaultChecked={state.gateway.enabled}/> {w.enable}</span></label>
        <label>{w.address}<select name="host" defaultValue={state.gateway.host}><option value="127.0.0.1">{w.local}</option><option value="0.0.0.0">{w.lan}</option></select></label>
        {state.gateway.host==='0.0.0.0' && addresses.length>1 && <label>{w.lan}<select value={lan} onChange={e=>setAdapter(e.target.value)}>{addresses.map(i=><option key={i.name+i.address} value={i.address}>{i.name} · {i.address}</option>)}</select></label>}
        <label>{w.port}<input name="port" type="number" defaultValue={state.gateway.port} min="1" max="65535" required/></label>
        {state.gateway.error && <small>{state.gateway.error}</small>}<button>{w.save}</button>
      </form>
      <h3 className="pref-heading">{w.cloud}{relay?.mcpUrl && ' · '+(relay.online?w.online:w.offline)}</h3>
      <div className="pref-group">{relay?.mcpUrl?<><small>{w.cloudHint}</small><code>{relay.mcpUrl}</code>
        <button onClick={()=>copy(relay.mcpUrl)}>{w.copy}</button></>:<small>{w.unpaired}</small>}</div>
    </fieldset>}
  </section>
}
