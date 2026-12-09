(() => {
  // 1. Theme toggle (Warm Alabaster Paper <-> Quiet Obsidian Dark)
  const root = document.documentElement
  const stored = (() => {
    try { return localStorage.getItem('nagi-site-theme') } catch { return null }
  })()
  const initialTheme = stored === 'dark' || stored === 'light'
    ? stored
    : (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')

  function applyTheme(theme) {
    root.dataset.theme = theme
    const btn = document.querySelector('[data-theme-toggle]')
    if (btn) {
      btn.setAttribute('aria-pressed', String(theme === 'dark'))
      btn.textContent = theme === 'dark' ? '☀️' : '🌙'
    }
    try { localStorage.setItem('nagi-site-theme', theme) } catch { /* ignore */ }
  }
  applyTheme(initialTheme)

  document.querySelector('[data-theme-toggle]')?.addEventListener('click', () => {
    applyTheme(root.dataset.theme === 'dark' ? 'light' : 'dark')
  })

  // 2. Cute mascot speech bubble easter egg
  const mascotBtn = document.querySelector('[data-mascot-btn]')
  const mascotBubble = document.querySelector('[data-mascot-bubble]')
  if (mascotBtn && mascotBubble) {
    const raw = mascotBtn.getAttribute('data-quips') || '[]'
    let quips = []
    try { quips = JSON.parse(raw) } catch { quips = [] }
    let idx = 0
    mascotBtn.addEventListener('click', () => {
      if (!quips.length) return
      idx = (idx + 1) % quips.length
      mascotBubble.innerHTML = quips[idx]
    })
  }

  // 3. Auto-play hero recording once when scrolled into view
  const film = document.querySelector('.film-stage video')
  if (film && !matchMedia('(prefers-reduced-motion: reduce)').matches && 'IntersectionObserver' in window) {
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect()
        film.play().catch(() => {})
      }
    }, { threshold: 0.45 })
    observer.observe(film)
  }

  // 4. Interactive 4-Step Same-Page Handover Playground
  const stage = document.querySelector('[data-sim-stage]')
  const stepBtns = [...document.querySelectorAll('[data-sim-step]')]
  if (stage && stepBtns.length) {
    const statusEl = stage.querySelector('[data-sim-status]')
    const draftEl = stage.querySelector('[data-sim-draft]')
    const badgeEl = stage.querySelector('[data-sim-badge]')
    const captionEl = stage.querySelector('[data-sim-caption]')

    function activate(btn) {
      for (const b of stepBtns) b.setAttribute('aria-selected', String(b === btn))
      stage.dataset.state = btn.dataset.simStep || 'sail'
      if (statusEl) statusEl.textContent = btn.dataset.status || ''
      if (draftEl) draftEl.textContent = btn.dataset.draft || ''
      if (badgeEl) badgeEl.textContent = btn.dataset.badge || ''
      if (captionEl) captionEl.textContent = btn.dataset.caption || ''
    }

    for (const btn of stepBtns) {
      btn.addEventListener('click', () => activate(btn))
    }
    activate(stepBtns[0])
  }

  // 5. Quick Connect TOML / JSON Snippet Switcher + Copy Button
  const snippetBox = document.querySelector('[data-snippet-box]')
  if (snippetBox) {
    const pre = snippetBox.querySelector('[data-snippet-code]')
    const tabs = [...snippetBox.querySelectorAll('[data-snippet-format]')]
    const copyBtn = snippetBox.querySelector('[data-snippet-copy]')
    const snippets = {
      toml: `[mcp_servers.nagi]\nurl = "http://127.0.0.1:47136/mcp"\nhttp_headers = { Authorization = "Bearer <token-from-nagi-settings>" }`,
      json: JSON.stringify({
        mcpServers: {
          nagi: {
            url: 'http://127.0.0.1:47136/mcp',
            headers: { Authorization: 'Bearer <token-from-nagi-settings>' }
          }
        }
      }, null, 2)
    }
    let current = 'toml'
    function render(fmt) {
      current = fmt
      for (const tab of tabs) tab.setAttribute('aria-selected', String(tab.dataset.snippetFormat === fmt))
      if (pre) pre.textContent = snippets[fmt]
    }
    for (const tab of tabs) {
      tab.addEventListener('click', () => render(tab.dataset.snippetFormat || 'toml'))
    }
    render('toml')

    if (copyBtn) {
      const idleLabel = copyBtn.textContent || 'Copy'
      const copiedLabel = copyBtn.dataset.copied || 'Copied!'
      copyBtn.addEventListener('click', () => {
        navigator.clipboard?.writeText(snippets[current]).then(() => {
          copyBtn.textContent = copiedLabel
          setTimeout(() => { copyBtn.textContent = idleLabel }, 1600)
        }).catch(() => {})
      })
    }
  }
})()
