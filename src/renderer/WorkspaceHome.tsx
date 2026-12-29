import { useEffect, useRef, useState } from 'react'
import { htmlLang, useI18n } from './i18n'
import { addRecentSearch, historyLimit, builtInEngines, searchDestination, validEngine, type SearchEngine } from './search-engine'
import './WorkspaceHome.css'

const engineKey = 'nagi.home.engines.v1'
const defaultEngines = builtInEngines(new Intl.Locale(navigator.language).region)
type Engines = { custom: SearchEngine[]; selected: string }

function readEngines(): Engines {
  try {
    const saved = JSON.parse(localStorage.getItem(engineKey) || 'null')
    if (Array.isArray(saved?.custom) && saved.custom.every(validEngine)) return saved
  } catch { /* A fresh profile can always search with the built-in engines. */ }
  return { custom: [], selected: defaultEngines[0].name }
}

const historyKey = 'nagi.home.recent.v1'

function readHistory(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(historyKey) ?? '[]')
    if (Array.isArray(saved)) return saved.filter(item => typeof item === 'string' && item.trim()).slice(0, historyLimit)
  } catch { /* History is optional. */ }
  return []
}

export function HomeSearch({ busy, open }: { busy: boolean; open(url: string): void }) {
  const { t } = useI18n()
  const [engines, setEngines] = useState(readEngines)
  const [panel, setPanel] = useState<'list' | 'add' | 'recent'>()
  const [history, setHistory] = useState(readHistory)
  const [input, setInput] = useState('')
  const [cursor, setCursor] = useState(-1)
  const matches = history.filter(term => term.toLowerCase().includes(input.trim().toLowerCase()))
  const showing = panel === 'recent' && matches.length > 0
  const [issue, setIssue] = useState('')
  const query = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const items = [...defaultEngines, ...engines.custom]
  const current = items.find(item => item.name === engines.selected) ?? defaultEngines[0]

  function updateHistory(next: string[]) {
    setHistory(next)
    setCursor(-1)
    try {
      if (next.length) localStorage.setItem(historyKey, JSON.stringify(next))
      else localStorage.removeItem(historyKey)
    } catch { /* Keep the current session usable even if storage is unavailable. */ }
  }

  function search(text: string) {
    if (!text.trim() || busy) return
    const target = searchDestination(text, current)
    close()
    if (!target) return setIssue(t.homeQueryInvalid)
    const next = addRecentSearch(history, text)
    if (next !== history) updateHistory(next)
    setInput('')
    query.current?.blur()
    open(target)
  }

  function recent() {
    setIssue('')
    setPanel('recent')
    setCursor(-1)
  }

  useEffect(() => {
    if (showing && cursor >= 0) {
      root.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
    }
  }, [showing, cursor])

  function close() {
    setCursor(-1)
    setPanel(undefined)
    setIssue('')
  }
  useEffect(() => {
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) close()
    }
    function shortcut(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' &&
          !document.querySelector('dialog[open], [role="dialog"]')) {
        event.preventDefault()
        recent()
        query.current?.focus()
        query.current?.select()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', shortcut)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', shortcut)
    }
  }, [])

  function save(selected: string, custom = engines.custom) {
    const next = { selected, custom }
    try {
      localStorage.setItem(engineKey, JSON.stringify(next))
    } catch {
      setIssue(t.homeSaveFailed)
      return
    }
    setEngines(next)
    close()
    query.current?.focus()
  }

  return <div className="home-search" ref={root}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) close() }}
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
        query.current?.focus()
        close()
      }
    }}>
    <form className="home-field" role="search" onSubmit={event => {
      event.preventDefault()
      search(showing && cursor >= 0 ? matches[cursor] : input)
    }}>
      <button className="home-engine" type="button" aria-label={t.homeEngine + ' · ' + current.name}
        title={t.homeEngine + ' · ' + current.name} aria-expanded={panel === 'list' || panel === 'add'}
        onClick={() => { close(); if (!panel || panel === 'recent') setPanel('list') }}>
        <span>{current.name}</span>
      </button>
      <input ref={query} aria-label={t.homeInput} placeholder={t.homeInput} autoComplete="off"
        role="combobox" aria-autocomplete="list" aria-expanded={showing}
        aria-controls={showing ? 'recent-searches' : undefined}
        aria-activedescendant={showing && cursor >= 0 ? 'recent-' + cursor : undefined}
        spellCheck={false} value={input} onFocus={() => {
          recent()
          // Only warm a built-in origin on user intent. Never send keystrokes.
          if (defaultEngines.includes(current)) void window.nagi.prepareSearch(new URL(current.template).origin).catch(() => {})
        }} onClick={recent}
        onChange={event => { setInput(event.target.value); recent() }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || !matches.length) return
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          event.preventDefault()
          setIssue('')
          setPanel('recent')
          const step = event.key === 'ArrowDown' ? 1 : -1
          setCursor(index => index < 0 ? (step === 1 ? 0 : matches.length - 1) :
            (index + step + matches.length) % matches.length)
        }} />
      <button type="submit" disabled={busy} title={t.homeSearch} aria-label={t.homeSearch}>
        <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.8" strokeLinecap="round">
          <circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/>
        </svg>
      </button>
    </form>
    {showing && <div className="home-history" onMouseDown={event => event.preventDefault()}>
      <div className="home-history-title">
        <span>{t.homeRecent}</span>
        <button onClick={() => updateHistory([])}>{t.homeClear}</button>
      </div>
      <div role="listbox" id="recent-searches" aria-label={t.homeRecent}>
        {matches.map((term, index) =>
          <button key={term} role="option" id={'recent-' + index} aria-selected={cursor === index}
            tabIndex={-1} onClick={() => search(term)} title={term}>
            <span>{term}</span>
          </button>)}
      </div>
    </div>}
    {((panel && panel !== 'recent') || issue) && <div className="home-options">
      {panel === 'list' && <>
        <small>{t.homeEngine}</small>
        {items.map((item, i) => <div key={item.name}>
          <button aria-pressed={current.name === item.name} onClick={() => save(item.name)}>{item.name}</button>
          {i >= defaultEngines.length && <button aria-label={t.remove + ' ' + item.name}
            onClick={() => save(item === current ? defaultEngines[0].name : current.name,
              engines.custom.filter(engine => engine !== item))}>{t.remove}</button>}
        </div>)}
        <button onClick={() => { setPanel('add'); setIssue('') }}>{t.homeAdd}</button>
      </>}
      {panel === 'add' && <form onSubmit={event => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        const name = String(data.get('name')).trim()
        const template = String(data.get('template')).trim().replace('%s', '{query}')
        if (!validEngine({ name, template }) || items.some(item => item.name.toLowerCase() === name.toLowerCase())) {
          return setIssue(t.homeInvalid)
        }
        save(name, [...engines.custom, { name, template }])
      }}>
        <input autoFocus required name="name" aria-label={t.homeName} placeholder={t.homeName} maxLength={32} />
        <label>{t.homeTemplate}<input name="template" required maxLength={2048} placeholder="https://example.org/?q={query}" /></label>
        <div><button type="button" onClick={close}>{t.cancel}</button><button type="submit">{t.save}</button></div>
      </form>}
      {issue && <small role="alert">{issue}</small>}
    </div>}
  </div>
}

// Fixed-width numerals keep the clock centred when the minute changes.
const glyph = [
  'M22 0C7 0 1 16 1 40S7 80 22 80 43 64 43 40 37 0 22 0Z',
  'M6 16L26 0V80',
  'M2 18C4 7 12 0 23 0 35 0 42 8 42 19 42 29 37 37 27 49L1 79H44',
  'M2 14C6 4 13 0 23 0 34 0 41 7 41 18 41 30 33 38 20 38H15C33 37 44 45 44 59 44 72 35 80 22 80 11 80 3 74 0 65',
  'M35 79V1H33L0 57H45',
  'M40 1H7L4 37C9 32 15 30 22 30 36 30 43 40 43 54 43 70 34 80 21 80 11 80 3 74 0 66',
  'M40 10C36 3 31 0 24 0 8 0 1 18 1 43 1 67 9 80 23 80 36 80 43 69 43 55 43 40 35 31 23 31 10 31 2 42 2 55',
  'M0 1H44L13 79',
  'M22 38C11 38 3 30 3 19S11 0 22 0 41 8 41 19 33 38 22 38ZM22 38C10 38 0 47 0 59S9 80 22 80 44 71 44 59 34 38 22 38Z',
  'M4 70C8 77 13 80 20 80 36 80 43 62 43 37 43 13 35 0 21 0 8 0 1 11 1 25 1 40 9 49 21 49 34 49 42 38 42 25'
]

function HomeClock() {
  const { lang, t } = useI18n()
  const [now, setNow] = useState(() => new Date())
  const [month, setMonth] = useState(false)
  useEffect(() => {
    let timer: number
    function sync() {
      clearTimeout(timer)
      if (document.hidden) return
      setNow(new Date())
      timer = window.setTimeout(sync, 60000 - Date.now() % 60000 + 10)
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('focus', sync)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('focus', sync)
    }
  }, [])
  const time = now.toTimeString().slice(0, 5)
  const first = new Date(now.getFullYear(), now.getMonth(), 1)
  const offset = ((month ? first : now).getDay() + 6) % 7
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
  const cells = month ? Math.ceil((days + offset) / 7) * 7 : 7
  const date = new Intl.DateTimeFormat(htmlLang[lang], month
    ? { year: 'numeric', month: 'long' } : { month: 'long', day: 'numeric', weekday: 'long' })
    .formatToParts(now).map(part => part.type === 'weekday' && lang !== 'en' ? '　' + part.value : part.value).join('')
  return <div className="home-clock" data-month={month}>
    <button title={t.homeCalendar} aria-expanded={month} onClick={() => setMonth(!month)}>{date}</button>
    <time dateTime={time} aria-label={time}>
      <svg viewBox="0 0 244 90" aria-hidden="true">
        <g stroke="currentColor" fill="none" strokeWidth="4.2" strokeLinejoin="round" strokeLinecap="round">
          {[3, 59, 141, 197].map((x, i) => <path key={i} transform={'translate(' + x + ' 5)'} d={glyph[Number(time.replace(':', '')[i])]} />)}
        </g>
        <g fill="currentColor"><circle cx="122" cy="30" r="3.15"/><circle cx="122" cy="60" r="3.15"/></g>
      </svg>
    </time>
    <div className="home-days">
      {[...(lang === 'zh' ? '一二三四五六日' : lang === 'ja' ? '月火水木金土日' : 'MTWTFSS')].map((day, i) => <small key={i}>{day}</small>)}
      {Array.from({ length: cells }, (_, i) => {
        const day = new Date(now.getFullYear(), now.getMonth(), (month ? 1 : now.getDate()) - offset + i)
        return <span key={i} aria-current={day.toDateString() === now.toDateString() ? 'date' : undefined}
          data-outside={month && day.getMonth() !== now.getMonth()}>{day.getDate()}</span>
      })}
    </div>
  </div>
}

export function WorkspaceHome({ busy, open, create }: { busy: boolean; open(url?: string): void; create(): void }) {
  const { t } = useI18n()
  return <div className="empty">
    <h2>{t.emptyNoSlots}</h2>
    <HomeClock />
    <div className="home-actions">
      <div className="home-quick">
        <button disabled={busy} onClick={() => open()}>{busy ? t.openingBrowser : t.openBrowser}</button>
        <button onClick={create}>{t.newAiSlot}</button>
      </div>
    </div>
  </div>
}
