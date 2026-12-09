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
      void window.nagi.productionUsers({op:'list'}).then(rows=>{if(live) setUsers(rows as ProductionUser[])})
        .catch(err=>{if(live)setMessage(err.message)})
    }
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
    if(sessions) await showSessions(sessions.user)
  }
  const showSessions=async(user:string)=>{
    const items=await window.nagi.productionUsers({op:'sessions',id:user}) as {id:string;lastAccess:number}[]
    setSessions({user,items})
  }
  const sessionLabel={zh:'登录会话',ja:'ログインセッション',en:'Login sessions'}[lang]
  return <section className="settings-section production-settings" aria-labelledby="production-settings">
    <form className="pref-group" onSubmit={event=>{
      event.preventDefault()
      void run(async()=>{await window.nagi.productionPair('https://'+host.trim()+':'+port,code.trim());setCode('')})
    }}>
      <label>{t.host}<input required value={host} placeholder="nagi.example.com" onChange={e=>setHost(e.target.value)}/></label>
      <label>{t.port}<input required type="number" min="1" max="65535" value={port} onChange={e=>setPort(e.target.value)}/></label>
      <label>{t.code}<input required type="password" autoComplete="off" value={code} onChange={e=>setCode(e.target.value)}/></label>
      <button className="primary compact-primary" disabled={busy}>{t.pair}</button>
    </form>
    {state?.origin && <>
      <div className="pref-group"><strong>{state.online?t.online:t.offline}</strong><code>{state.mcpUrl}</code>
        {state.lastConnected && <small>{t.seen} · {new Date(state.lastConnected).toLocaleString()}</small>}
        <button className="text-btn" onClick={()=>void run(async()=>{await navigator.clipboard.writeText(state.mcpUrl);setMessage(t.copied)})}>{t.copy}</button></div>
      <div className="pref-heading">{t.users}<button className="text-btn" disabled={busy} onClick={()=>void run(()=>manage({op:'list'}))}>{t.refresh}</button></div>
      <div className="pref-group">{users.map(u=><div className="production-user" key={u.id}><strong>{u.username}</strong>
        <button className="text-btn" disabled={busy} onClick={()=>void run(()=>manage({op:u.enabled?'disable':'enable',id:u.id}))}>{u.enabled?t.disable:t.enable}</button>
        <button className="text-btn" disabled={busy} onClick={()=>void run(()=>showSessions(u.id))}>{sessionLabel}</button>
        <button className="text-btn" disabled={busy} onClick={()=>void run(()=>manage({op:'revoke',id:u.id}))}>{t.logout}</button></div>)}
        {sessions && <div><strong>{users.find(u=>u.id===sessions.user)?.username} · {sessionLabel} ({sessions.items.length})</strong>
          {sessions.items.map(s=><div key={s.id} className="production-user"><time>{new Date(s.lastAccess < 1e12 ? s.lastAccess*1000 : s.lastAccess).toLocaleString()}</time>
            <button className="text-btn" disabled={busy} onClick={()=>void run(()=>manage({op:'revoke-session',id:sessions.user,session:s.id}))}>{t.logout}</button></div>)}</div>}
        <form onSubmit={event=>{event.preventDefault();void run(()=>manage({op:'create',username:name,password}))}}>
          <label>{t.name}<input required value={name} autoComplete="off" onChange={e=>setName(e.target.value)}/></label>
          <label>{t.password}<input required type="password" minLength={12} value={password} autoComplete="new-password" onChange={e=>setPassword(e.target.value)}/></label>
          <button className="text-btn" disabled={busy}>{t.add}</button></form></div>
      <div className="pref-heading">{t.tasks}</div><div className="pref-group">{!state.tasks.length && <small>{t.empty}</small>}
        {state.tasks.map(task=><div className="production-user" key={task.id}><span>{task.name} · {task.resource}</span>
          <button className="text-btn" disabled={busy} onClick={()=>void run(async()=>{await window.nagi.productionRelease(task.id)})}>{t.release}</button></div>)}
        {state.unknown.map(item=><small key={item.id}>{t.unknown} · {item.id}</small>)}</div>
    </>}
    {(message || state?.issue) && <p role="status">{message || state?.issue}</p>}
  </section>
}
