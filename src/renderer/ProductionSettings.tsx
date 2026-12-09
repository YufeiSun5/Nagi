import { useEffect, useState } from 'react'
import { useI18n } from './i18n'
import type { ProductionStatus, ProductionUser, ProductionUserAction } from '../shared/desktop'

const labels={
  zh:{host:'云端主机',port:'端口',code:'一次性配对码',pair:'配对',online:'在线',offline:'离线',users:'用户',name:'用户名',password:'临时密码（至少 12 位）',add:'添加用户',disable:'停用',enable:'启用',logout:'撤销会话',tasks:'正在占用',release:'收回',empty:'当前没有占用',copy:'复制 MCP 地址',copied:'已复制',refresh:'刷新用户',seen:'上次连接',unknown:'待核实的操作'},
  en:{host:'Cloud host',port:'Port',code:'One-time pairing code',pair:'Pair',online:'Online',offline:'Offline',users:'Users',name:'Username',password:'Temporary password (12+ characters)',add:'Add user',disable:'Disable',enable:'Enable',logout:'Revoke sessions',tasks:'Active tasks',release:'Reclaim',empty:'No active tasks',copy:'Copy MCP address',copied:'Copied',refresh:'Refresh users',seen:'Last connection',unknown:'Unresolved operations'},
  ja:{host:'クラウドホスト',port:'ポート',code:'ワンタイムペアリングコード',pair:'ペアリング',online:'オンライン',offline:'オフライン',users:'ユーザー',name:'ユーザー名',password:'仮パスワード（12 文字以上）',add:'ユーザーを追加',disable:'無効化',enable:'有効化',logout:'セッションを失効',tasks:'使用中のリソース',release:'回収',empty:'使用中のタスクはありません',copy:'MCP アドレスをコピー',copied:'コピー済み',refresh:'ユーザーを更新',seen:'最終接続',unknown:'要確認の操作'}
}

export function ProductionSettings() {
  const {lang}=useI18n()
  const t=labels[lang]
  const [state,setState]=useState<ProductionStatus>()
  const [users,setUsers]=useState<ProductionUser[]>([])
  const [adding,setAdding]=useState(false)
  const [selected,setSelected]=useState('')
  const [host,setHost]=useState('')
  const [port,setPort]=useState('443')
  const [code,setCode]=useState('')
  const [name,setName]=useState('')
  const [password,setPassword]=useState('')
  const [busy,setBusy]=useState(false)
  const [sessions,setSessions]=useState<{user:string;items:{id:string;lastAccess:number}[]}>()
  const [message,setMessage]=useState('')
  useEffect(()=>{
    let live=true
    const refresh=async()=>{
      try {const value=await window.nagi.productionStatus(); if(live) setState(value)}
      catch(err){if(live) setMessage((err as Error).message)}
    }
    void refresh()
    const timer=setInterval(refresh,3000)
    return ()=>{live=false;clearInterval(timer)}
  },[])
  useEffect(()=>{
    let live=true
    if(state?.origin) {
      const url=new URL(state.origin)
      setHost(url.hostname);setPort(url.port || '443')
    }
    void window.nagi.productionUsers({op:'list'}).then(rows=>{if(live) setUsers(rows as ProductionUser[])})
        .catch(err=>{if(live)setMessage(err.message)})
    return ()=>{live=false}
  },[state?.origin])
  const run=async(action:()=>Promise<void>)=>{
    setBusy(true);setMessage('')
    try {await action();setState(await window.nagi.productionStatus())}
    catch(err){setMessage((err as Error).message)}
    finally{setBusy(false)}
  }
  const manage=async(action:ProductionUserAction)=>{
    if(action.op!=='list') await window.nagi.productionUsers(action)
    setUsers(await window.nagi.productionUsers({op:'list'}) as ProductionUser[])
    setPassword('')
    if(action.op==='create'){setAdding(false);setName('')}
    if(sessions) await showSessions(sessions.user)
  }
  const showSessions=async(user:string)=>{
    const items=await window.nagi.productionUsers({op:'sessions',id:user}) as {id:string;lastAccess:number}[]
    setSessions({user,items})
  }
  const sessionLabel={zh:'登录会话',ja:'ログインセッション',en:'Login sessions'}[lang]
  const copy={
    zh:{cloud:'云端连接',unset:'未配置',empty:'还没有用户',active:'已启用',disabled:'已停用',cancel:'取消',options:'管理',end:'退出此会话',none:'没有登录会话'},
    en:{cloud:'Cloud connection',unset:'Not configured',empty:'No users yet',active:'Enabled',disabled:'Disabled',cancel:'Cancel',options:'Manage',end:'Sign out session',none:'No signed-in sessions'},
    ja:{cloud:'クラウド接続',unset:'未設定',empty:'ユーザーはまだいません',active:'有効',disabled:'無効',cancel:'キャンセル',options:'管理',end:'ログアウト',none:'ログイン中のセッションはありません'}
  }[lang]
  const connection=!state?.origin?'unset':state.online?'online':'offline'
  return <section className="settings-section production-settings" aria-labelledby="production-settings">
    <details className="pref-group production-cloud">
      <summary><strong>{copy.cloud}</strong><span className="production-status" data-status={connection}>{connection==='unset'?copy.unset:t[connection]}</span></summary>
      <form onSubmit={event=>{
        event.preventDefault()
        void run(async()=>{await window.nagi.productionPair('https://'+host.trim()+':'+port,code.trim());setCode('')})
      }}>
        <div className="production-address"><label>{t.host}<input required value={host} placeholder="203.0.113.10" onChange={e=>setHost(e.target.value)}/></label>
          <label>{t.port}<input required type="number" min="1" max="65535" value={port} onChange={e=>setPort(e.target.value)}/></label></div>
        <label>{t.code}<input required type="password" autoComplete="off" value={code} onChange={e=>setCode(e.target.value)}/></label>
        <button className="primary compact-primary" disabled={busy}>{t.pair}</button>
      </form>
      {state?.origin && <div className="production-endpoint"><code>{state.mcpUrl}</code>
        <button className="text-btn" onClick={()=>void run(async()=>{await navigator.clipboard.writeText(state.mcpUrl);setMessage(t.copied)})}>{t.copy}</button>
        {state.lastConnected && <small>{t.seen} · {new Date(state.lastConnected).toLocaleString()}</small>}</div>}
      {state?.issue && <p role="status">{state.issue}</p>}
    </details>
    <div className="pref-heading"><strong>{t.users} · {users.length}</strong>
      <button className="text-btn" disabled={busy} aria-expanded={adding} onClick={()=>{setAdding(!adding);setPassword('')}}>{adding?copy.cancel:t.add}</button></div>
    {adding && <form className="pref-group" onSubmit={event=>{event.preventDefault();void run(()=>manage({op:'create',username:name,password}))}}>
      <label>{t.name}<input autoFocus required maxLength={100} value={name} autoComplete="off" onChange={e=>setName(e.target.value)}/></label>
      <label>{t.password}<input required type="password" minLength={12} maxLength={200} value={password} autoComplete="new-password" onChange={e=>setPassword(e.target.value)}/></label>
      <button className="primary compact-primary" disabled={busy}>{t.add}</button></form>}
    <div className="pref-group production-members">
      {!users.length && <small>{copy.empty}</small>}
      {users.map(u=><div className="production-member" key={u.id}>
        <div className="production-user"><strong>{u.username}</strong><small>{u.enabled?copy.active:copy.disabled}</small>
          <button className="text-btn" aria-expanded={selected===u.id} disabled={busy} onClick={()=>{
            setSelected(selected===u.id?'':u.id);setSessions(undefined)
            if(selected!==u.id)void run(()=>showSessions(u.id))
          }}>{copy.options}</button></div>
        {selected===u.id && <div className="production-member-tools">
          <button className="text-btn" disabled={busy} onClick={()=>void run(()=>manage({op:u.enabled?'disable':'enable',id:u.id}))}>{u.enabled?t.disable:t.enable}</button>
          {sessions?.user===u.id && (sessions.items.length?<><button className="text-btn" disabled={busy}
            onClick={()=>void run(()=>manage({op:'revoke',id:u.id}))}>{t.logout}</button>
            <small>{sessionLabel} · {sessions.items.length}</small>
            {sessions.items.map(s=><div className="production-user" key={s.id}><time>{new Date(s.lastAccess*1000).toLocaleString()}</time>
              <button className="text-btn" disabled={busy} onClick={()=>void run(()=>manage({op:'revoke-session',id:u.id,session:s.id}))}>{copy.end}</button></div>)}</>:<small>{copy.none}</small>)}
        </div>}
      </div>)}
    </div>
    {state && (state.tasks.length>0 || state.unknown.length>0) && <><div className="pref-heading">{t.tasks}</div><div className="pref-group">
      {state.tasks.map(task=><div className="production-user" key={task.id}><span>{task.name} · {task.resource}</span>
        <button className="text-btn" disabled={busy} onClick={()=>void run(async()=>{await window.nagi.productionRelease(task.id)})}>{t.release}</button></div>)}
      {state.unknown.map(item=><small key={item.id}>{t.unknown} · {item.id}</small>)}</div></>}
    {message && <p role="status">{message}</p>}
  </section>
}
