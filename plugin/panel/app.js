import { html, render, useState, useEffect, useRef, useCallback } from './vendor/preact-htm.js'
import { Flow } from './flow.js'
import { Timeline } from './timeline.js'
import { STATUS, fmtK, clock, fmtRate, fmtUsd } from './format.js'
import { CHEVRON_DOWN } from './icons.js'

// The frame's only channel to the worker. `request` resolves with the handler's output; `on`
// returns { dispose }. The frame is destroyed when the panel is hidden and no event says so,
// so every load asks for a fresh snapshot instead of tracking visibility.
const bridge = {
  request: (name, input) => window.orca.plugin.request(name, input),
  on: (name, fn) => window.orca.plugin.on(name, fn),
}

const TABS = [
  { id: 'flow', label: 'Flow', View: Flow },
  { id: 'timeline', label: 'Timeline', View: Timeline },
]
const TAB_KEY = 'agentRiver.tab'

// localStorage can be missing or throw in a plugin frame; the tab choice is a convenience only.
function readTab() {
  try {
    const id = localStorage.getItem(TAB_KEY)
    if (TABS.some((t) => t.id === id)) return id
  } catch {}
  return 'flow'
}
function saveTab(id) {
  try { localStorage.setItem(TAB_KEY, id) } catch {}
}

// A pushed snapshot can arrive before the requested one answers; keep the newer.
const newer = (prev, next) => (!prev || next.at >= prev.at ? next : prev)
const errorText = (e) => (e && e.message) || String(e)
const NOT_SUPPORTED = 'Not available from the panel yet. Use Open chat.'

function Icon({ paths, size }) {
  return html`<svg width=${size} height=${size} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <g transform=${'scale(' + (size / 24).toFixed(4) + ')'}>${paths.map((d) => html`<path d=${d} />`)}</g>
  </svg>`
}

// `boundary` holds the menu and the buttons that toggle it; a press anywhere else closes it.
function RunMenu({ snap, boundary, onPick, onClose }) {
  const ref = useRef(null)
  useEffect(() => {
    const away = (e) => { if (!boundary.current?.contains(e.target)) onClose() }
    const esc = (e) => { if (e.key === 'Escape') onClose(true) }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    ref.current?.querySelector('[aria-selected="true"]')?.focus()
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', esc)
    }
  }, [])
  return html`<div class="runmenu" role="listbox" aria-label="Live runs" ref=${ref}>
    ${snap.runs.map((u) => {
      const waits = u.waitingCount > 0
      const selected = u.id === snap.run.id
      return html`<button type="button" key=${u.id} class="runopt" role="option" aria-selected=${selected ? 'true' : 'false'}
        onClick=${() => { onClose(true); if (!selected) onPick(u.id) }}>
        <span class="dot" style=${'background:' + (waits ? STATUS.needs.color : STATUS.working.color)} aria-hidden="true"></span>
        <span class="ellipsis" style="flex:1;min-width:0">${u.objective}</span>
        ${u.adhoc && html`<span class="note" title="Linked by worktree lineage, not an orchestration run">ad-hoc</span>`}
        <span class=${'note' + (waits ? ' waits' : '')}>${waits ? u.waitingCount + ' needs you' : 'working'}</span>
        <span class="num tok">${fmtK(u.tokens)}</span>
      </button>`
    })}
  </div>`
}

function RunHeader({ snap, now, onPick }) {
  const run = snap.run
  const [open, setOpen] = useState(false)
  const pickRef = useRef(null)
  const headRef = useRef(null)
  const close = useCallback((refocus) => {
    setOpen(false)
    if (refocus) pickRef.current?.focus()
  }, [])
  const elsewhere = snap.runs.filter((u) => u.id !== run.id && u.waitingCount > 0)
  return html`<div class="runhead" ref=${headRef}>
    <div class="titlerow">
      <button type="button" class="tool runpick" ref=${pickRef} aria-haspopup="listbox" aria-expanded=${open ? 'true' : 'false'}
        title=${run.objective} onClick=${() => setOpen(!open)}>
        <span class="ellipsis">${run.objective}</span><${Icon} paths=${CHEVRON_DOWN} size=${14} />
      </button>
      <span class="num elapsed">${clock(now - run.createdAt)} elapsed</span>
      ${open && html`<${RunMenu} snap=${snap} boundary=${headRef} onPick=${onPick} onClose=${close} />`}
    </div>
    ${elsewhere.length > 0 && html`<button type="button" class="act act-secondary elsewhere" aria-haspopup="listbox" onClick=${() => setOpen(!open)}>
      <span class="dot" style=${'background:' + STATUS.needs.color} aria-hidden="true"></span>
      <span class="ellipsis">${elsewhere.map((u) => u.objective).join(', ')}</span>
      <span style="flex:none">${elsewhere.length === 1 ? 'needs you' : 'need you'}</span>
    </button>`}
    <div class="totals">
      <div class="totalrow">
        <span class="num total">${fmtK(run.tokens)}</span>
        <span class="muted">tokens</span>
        <span class="rates">
          <span class="num rate">${fmtRate(run.rateKPerMin)}/min</span>
          ${run.costUsd != null && html`<span class="num muted">≈ ${fmtUsd(run.costUsd)} est.</span>`}
        </span>
      </div>
      <div class="num models">
        ${run.byModel.map((m) => html`<span key=${m.model}><b>${m.model}</b> ${fmtK(m.tokens)}</span>`)}
      </div>
    </div>
  </div>`
}

// `missing` entries are `table.column`.
function ErrorBanner({ error }) {
  if (error.kind === 'schema') {
    const tables = [...new Set(error.missing.map((m) => m.split('.')[0]))]
    return html`<div class="banner" role="alert">
      ${error.orcaVersion ? 'Orca ' + error.orcaVersion : 'This Orca version'} changed ${tables.join(', ') || error.db}; tree unavailable.
      <div class="bannernote">Missing in ${error.db}:</div>
      <ul>${error.missing.map((m) => html`<li key=${m} class="num">${m}</li>`)}</ul>
    </div>`
  }
  return html`<div class="banner" role="alert">Cannot read ${error.db}: ${error.message}</div>`
}

function Tabs({ tab, onTab }) {
  const onKey = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    const i = TABS.findIndex((t) => t.id === tab)
    const next = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length]
    onTab(next.id)
    document.getElementById('tab-' + next.id)?.focus()
  }
  return html`<div class="tabs" role="tablist" aria-label="Agents views" onKeyDown=${onKey}>
    ${TABS.map((t) => html`<button type="button" key=${t.id} class="tab" role="tab" id=${'tab-' + t.id} aria-controls=${'panel-' + t.id}
      aria-selected=${t.id === tab ? 'true' : 'false'} tabindex=${t.id === tab ? 0 : -1} onClick=${() => onTab(t.id)}>${t.label}</button>`)}
  </div>`
}

export function App() {
  const [snap, setSnap] = useState(null)
  const [loadError, setLoadError] = useState(null)
  const [now, setNow] = useState(() => Date.now())
  const [tab, setTab] = useState(readTab)
  // A view replays its entrance animation only on its first visit (the `.played` rule).
  const [played, setPlayed] = useState({})
  const [toast, setToast] = useState(null)
  const toastTimer = useRef(0)

  useEffect(() => {
    const sub = bridge.on('river.changed', (next) => setSnap((prev) => newer(prev, next)))
    bridge.request('river.snapshot', null).then(
      (next) => setSnap((prev) => newer(prev, next)),
      (e) => setLoadError(errorText(e)),
    )
    return () => sub.dispose()
  }, [])

  // Clocks tick here; the panel never polls the worker.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])

  const showToast = useCallback((text, bad) => {
    clearTimeout(toastTimer.current)
    setToast({ text, bad })
    toastTimer.current = setTimeout(() => setToast(null), bad ? 6000 : 4000)
  }, [])

  // Tabs call this for every quick action; it never throws.
  const act = useCallback(async (req) => {
    let res
    try {
      res = await bridge.request('river.action', req)
    } catch (e) {
      res = { ok: false, error: errorText(e) }
    }
    showToast(res.ok ? res.message : res.error === 'not_supported' ? NOT_SUPPORTED : res.error, !res.ok)
    return res
  }, [])

  // The dock's steps for one agent: `{ steps }`; the Flow tab decides when to ask.
  const loadSteps = useCallback((req) => bridge.request('river.agentSteps', req), [])

  const pickRun = useCallback((runId) => {
    bridge.request('river.pickRun', { runId }).then(
      (next) => setSnap((prev) => newer(prev, next)),
      (e) => showToast(errorText(e), true),
    )
  }, [])

  const pickTab = (id) => {
    if (id === tab) return
    setPlayed((p) => ({ ...p, [tab]: true }))
    setTab(id)
    saveTab(id)
  }

  const current = TABS.find((t) => t.id === tab)
  let body
  if (!snap) {
    body = html`<div class="state" role="status">${loadError ? 'Cannot reach the Agent River worker: ' + loadError : 'Loading…'}</div>`
  } else if (!snap.run) {
    body = snap.error ? null : html`<div class="state">No live runs. Start a coordinator and its workers appear here.</div>`
  } else {
    body = html`
      <${RunHeader} snap=${snap} now=${now} onPick=${pickRun} />
      <div key=${tab} class=${'view' + (played[tab] ? ' played' : '')} id=${'panel-' + tab} role="tabpanel" aria-labelledby=${'tab-' + tab}
        style="flex:1;min-height:0;display:flex;flex-direction:column">
        <${current.View} snap=${snap} now=${now} act=${act} loadSteps=${loadSteps} />
      </div>`
  }

  return html`<div class="shell">
    <${Tabs} tab=${tab} onTab=${pickTab} />
    ${snap?.error && html`<${ErrorBanner} error=${snap.error} />`}
    ${body}
    <div role="status" aria-live="polite">${toast && html`<div class=${'toast' + (toast.bad ? ' bad' : '')}>${toast.text}</div>`}</div>
  </div>`
}

const root = document.getElementById('app')
if (root) render(html`<${App} />`, root)
