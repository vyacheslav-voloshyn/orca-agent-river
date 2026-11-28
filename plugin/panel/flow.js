// Flow tab: status chips, the river (bands from layoutFlow) and one row per agent with quick actions.
// Visual spec: docs/design/mockups/Flow.dc.html (`flowVals`); markup classes shared with style.css.
import { html, useState, useEffect, useLayoutEffect, useMemo, useRef } from './vendor/preact-htm.js'
import { layoutFlow } from './river.js'
import { STATUS, fmtK, clock, fmtRate, ago } from './format.js'
import { ACTION_ICONS, STATUS_ICONS, COLLAPSE, CHEVRON_DOWN } from './icons.js'

const ORDER = ['needs', 'working', 'quiet', 'blocked', 'done', 'failed']
const REPLY_ICON = { d: 'M20 18v-2a4 4 0 0 0-4-4H4m5 5-5-5 5-5' }
const NO_CLI = 'Set the Orca CLI path in Agent River settings'
// Below this much room under the tree (header, four list lines, action row) the dock folds to its header.
const DOCK_MIN = 150
// An open Read output block hangs below its row (flow.css `.output`: 180 px high, 4 px over the row).
const OUTPUT_ROOM = 184
// A new output time of the selected agent asks for its steps again at most this often.
const STEPS_GAP_MS = 2000

const without = (o, id) => {
  const { [id]: _, ...rest } = o
  return rest
}
const ended = (a) => a.status === 'done' || a.status === 'failed'

// `cli`: the worker runs the orca CLI for it. `send`: a message to the coordinator, which becomes
// "copy and open chat" when the worker cannot send (snap.sendSupported false).
const ACTIONS = {
  retry: { label: 'Retry', action: 'retry', icon: 'retry', cli: true, send: true },
  diff: { label: 'Review diff', action: 'reviewDiff', icon: 'diff', cli: true },
  merge: { label: 'Merge', action: 'merge', icon: 'merge', cli: true, send: true },
  chat: { label: 'Open chat', action: 'openChat', icon: 'chat' },
  worktree: { label: 'Open worktree', action: 'openWorktree', icon: 'worktree' },
  output: { label: 'Read output', action: 'readOutput', icon: 'output' },
  stop: { label: 'Stop', action: 'stop', icon: 'stop', cli: true },
}

// The mockup's `actionsFor`, narrowed to what each route supports: dispatch actions are for
// workers only, and Stop only while the worker is live. A run that allows only some actions (the
// snapshot's `allowedActions`, an ad-hoc run) offers each of those. A needs-you card has its own
// Open chat button.
function actionsFor(a, allowed) {
  if (allowed) return Object.keys(ACTIONS).filter((k) => allowed.includes(ACTIONS[k].action) && !(k === 'chat' && a.status === 'needs'))
  const worker = a.kind === 'worker'
  const sub = a.kind === 'subagent'
  const list = []
  if (a.status === 'failed' && worker) list.push('retry')
  if (a.status === 'done' && worker) list.push('diff', 'merge')
  if (a.status !== 'needs') list.push('chat')
  if (!sub) list.push('worktree')
  if (!ended(a) || a.status === 'failed' || sub) list.push('output')
  if (!ended(a) && worker) list.push('stop')
  return list
}

// Text the coordinator would receive; copied to the clipboard when the worker cannot send it.
function sendText(key, a) {
  if (key === 'retry') return 'Retry task ' + a.name + ' (dispatch ' + a.dispatchId + ')'
  if (key === 'merge') return 'Merge ' + a.name + ' into the run branch'
  return ''
}

// The panel frame has no async clipboard permission; execCommand works only synchronously
// inside the click that asked for it.
function copyText(text) {
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.cssText = 'position:fixed;top:0;left:0;opacity:0'
  document.body.appendChild(area)
  area.select()
  let ok = false
  try { ok = document.execCommand('copy') } catch {}
  area.remove()
  return ok
}

function word(a) {
  if (a.status === 'quiet' && a.quietMin != null) return 'Quiet ' + a.quietMin + 'm'
  return STATUS[a.status].word
}

const span = (a, now) => (a.startedAt == null ? null : (a.endedAt ?? now) - a.startedAt)

function clockText(a, now) {
  if (a.status === 'needs' && a.waitingSince != null) return 'waiting ' + clock(now - a.waitingSince)
  const ms = span(a, now)
  if (ms == null) return ''
  if (a.status === 'done') return 'took ' + clock(ms)
  if (a.status === 'failed') return 'ran ' + clock(ms)
  return clock(ms)
}

// Kind, model, tokens, rate, transcript note and clock. Each separator belongs to the part that
// can drop, so a dropped part takes its separator along. The drop order lives in flow.css.
function Meta({ a, now }) {
  const sep = '\u00a0·\u00a0'
  return html`<div class="num meta">
    ${a.model && html`<span class="m-kind">${a.kind + sep}</span>`}<span class="m-model">${a.model ? a.model.toLowerCase() : a.kind}</span><span class="m-tok">${sep + fmtK(a.tokens)}</span>${a.status === 'working' && html`<span class="m-rate">${sep + fmtRate(a.rateKPerMin)}/min</span>`}${!a.transcript && html`<span class="m-notx">${sep}no transcript</span>`}
    <span class="clock">${clockText(a, now)}</span>
  </div>`
}

const stepColor = (a) => (a.status === 'failed' ? 'var(--ar-failed-text)' : a.status === 'quiet' ? 'var(--ar-quiet-text)' : ended(a) ? 'var(--ar-muted-fg)' : 'var(--ar-fg-soft)')

function Glyph({ icon, size = 14 }) {
  return html`<svg width=${size} height=${size} fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <g transform=${'scale(' + (size / 24).toFixed(4) + ')'}><path d=${icon.d} style=${icon.fill ? 'fill:currentColor' : 'fill:none'} /></g>
  </svg>`
}

function StatusIcon({ status }) {
  if (status === 'working') return html`<span class="spin"></span>`
  if (status === 'failed') return html`<span class="ico faildot"></span>`
  const icon = html`<svg class="ico" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <g transform="scale(0.5)">${STATUS_ICONS[status].map((d) => html`<path d=${d} />`)}</g>
  </svg>`
  if (status !== 'needs') return icon
  return html`<span class="needsico">${icon}<svg width="12" height="12" class="ringbox"><circle cx="6" cy="6" r="5" fill="none" stroke="currentColor" stroke-width="1.5" class="ring" /></svg></span>`
}

// Branch membership: the focused agent, its ancestors and its descendants. A parent id that is not
// in the run ends the walk.
function branchOf(agents, focusId) {
  if (!focusId) return null
  const byId = new Map(agents.map((a) => [a.id, a]))
  const lineage = (id) => {
    const out = []
    for (let p = byId.get(id)?.parentId; p && byId.has(p) && !out.includes(p); p = byId.get(p).parentId) out.push(p)
    return out
  }
  const set = new Set([focusId, ...lineage(focusId)])
  for (const a of agents) if (lineage(a.id).includes(focusId)) set.add(a.id)
  return set
}

// The selected agent's steps, asked for when the selection changes and again when the snapshot
// shows a newer output time, at most once per STEPS_GAP_MS. Null until the first answer arrives.
function useSteps(loadSteps, runId, agent) {
  // An agent without a transcript has no steps to ask for.
  const id = agent && agent.transcript ? agent.id : null
  const out = agent ? agent.lastOutputAt : null
  const key = id && runId + '\n' + id
  const [got, setGot] = useState(null)
  const lastAt = useRef(0)
  const seq = useRef(0)
  const prevKey = useRef(null)
  useEffect(() => {
    const fresh = prevKey.current !== key
    prevKey.current = key
    if (!key) return
    const fire = () => {
      lastAt.current = Date.now()
      const n = ++seq.current
      const keep = (steps) => { if (n === seq.current) setGot({ key, steps }) }
      loadSteps({ runId, agentId: id }).then((r) => keep(Array.isArray(r?.steps) ? r.steps : []), () => keep([]))
    }
    const wait = fresh ? 0 : lastAt.current + STEPS_GAP_MS - Date.now()
    if (wait <= 0) return void fire()
    const t = setTimeout(fire, wait)
    return () => clearTimeout(t)
  }, [key, out])
  return got && got.key === key ? got.steps : null
}

export function Flow({ snap, now, act, loadSteps }) {
  const run = snap.run
  const agents = run.agents
  const [filter, setFilter] = useState(null)
  const [focusRaw, setFocus] = useState(null)
  const [collapseDone, setCollapseDone] = useState(true)
  const [hover, setHover] = useState(null)
  const [confirming, setConfirming] = useState(null)
  // Open output blocks by agent id; `text` is null while the worker reads it, which can take ~20 s.
  const [outputs, setOutputs] = useState({})
  const [drafts, setDrafts] = useState({})
  const [busy, setBusy] = useState({})
  const [gateFallback, setGateFallback] = useState({})

  // State survives a new snapshot or another run; an id that left the run no longer applies.
  const ids = useMemo(() => new Set(agents.map((a) => a.id)), [agents])
  const focusId = ids.has(focusRaw) ? focusRaw : null
  const confirmId = ids.has(confirming) ? confirming : null

  useEffect(() => {
    if (!confirmId) return
    const esc = (e) => { if (e.key === 'Escape') setConfirming(null) }
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [confirmId])

  // Needs-you cards differ in height (one or two lines of ask, a reply field), so the layout takes
  // each card's measured height. A card resizes when the panel width or the font changes.
  const treeRef = useRef(null)
  const [cardHeights, setCardHeights] = useState({})
  const measureRef = useRef(null)
  measureRef.current = () => {
    const next = {}
    for (const el of treeRef.current?.querySelectorAll('.row.card') ?? []) next[el.dataset.id] = el.offsetHeight
    const same = Object.keys(next).length === Object.keys(cardHeights).length && Object.keys(next).every((id) => next[id] === cardHeights[id])
    if (!same) setCardHeights(next)
  }
  const observer = useMemo(() => new ResizeObserver(() => measureRef.current()), [])
  useEffect(() => () => observer.disconnect(), [])
  useLayoutEffect(() => {
    observer.disconnect()
    for (const el of treeRef.current?.querySelectorAll('.row.card') ?? []) observer.observe(el)
    measureRef.current()
  }, [agents])

  // Room under the tab's bar; the dock gets what the tree leaves of it. Neither depends on the dock.
  const flowRef = useRef(null)
  const barRef = useRef(null)
  const [room, setRoom] = useState(null)
  useLayoutEffect(() => {
    const measure = () => setRoom(flowRef.current.clientHeight - barRef.current.offsetHeight)
    const ro = new ResizeObserver(measure)
    ro.observe(flowRef.current)
    ro.observe(barRef.current)
    measure()
    return () => ro.disconnect()
  }, [])
  const selected = focusId ? agents.find((a) => a.id === focusId) : null
  const steps = useSteps(loadSteps, run.id, selected)
  // Expanding over the tree is the user's choice until the selection changes.
  const [dockOpen, setDockOpen] = useState(false)
  useEffect(() => setDockOpen(false), [focusId])

  const layout = useMemo(() => layoutFlow(agents, { collapseDone, focusId, filter, cardHeights }), [agents, collapseDone, focusId, filter, cardHeights])
  // The top row's branch is the whole run: selecting it dims nothing.
  const branch = useMemo(() => (agents.find((a) => a.id === focusId)?.depth === 0 ? null : branchOf(agents, focusId)), [agents, focusId])
  const bandOf = new Map(layout.bands.map((b) => [b.id, b]))
  const root = agents.find((a) => a.depth === 0)
  const coordinatorId = root ? root.id : 'c:' + run.id
  const dimmed = (a) => (filter && a.status !== filter) || (branch && !branch.has(a.id))

  const call = async (key, req) => {
    setBusy((b) => ({ ...b, [key]: true }))
    try { return await act({ runId: run.id, ...req }) } finally { setBusy((b) => ({ ...b, [key]: false })) }
  }
  const copyAndOpen = (text) => {
    const copied = copyText(text)
    act({ action: 'openChat', runId: run.id, agentId: coordinatorId })
    return copied
  }

  const press = async (key, a) => {
    const def = ACTIONS[key]
    if (def.send && !snap.sendSupported) return copyAndOpen(sendText(key, a))
    if (def.cli && !snap.cliFound) return
    if (key === 'stop') return setConfirming(a.id)
    if (key === 'output') {
      if (outputs[a.id]) return closeOutput(a.id)
      setOutputs((o) => ({ ...o, [a.id]: { text: null } }))
      // The block opens under its row in the tree, which an unfolded dock would cover.
      setDockOpen(false)
    }
    const res = await call(a.id + ':' + key, { action: def.action, agentId: a.id })
    // A block closed while the read ran stays closed.
    if (key === 'output') setOutputs((o) => (!o[a.id] ? o : res.ok ? { ...o, [a.id]: { text: res.output ?? '' } } : without(o, a.id)))
  }
  const closeOutput = (id) => setOutputs((o) => without(o, id))
  const stop = async (a) => {
    setConfirming(null)
    await call(a.id + ':stop', { action: 'stop', agentId: a.id })
  }

  const counts = {}
  for (const k of ORDER) counts[k] = 0
  for (const a of agents) counts[a.status]++

  const scope = []
  if (focusId) scope.push('Branch: ' + agents.find((a) => a.id === focusId).name)
  if (filter) scope.push('Status: ' + STATUS[filter].word)

  const lakeColor = root ? STATUS[root.status].color : STATUS.working.color

  // The tree's box also holds an open output block that hangs past the last rows.
  let treeHeight = layout.height
  agents.forEach((a, i) => {
    if (outputs[a.id]) treeHeight = Math.max(treeHeight, (i + 1 < agents.length ? layout.rows[i + 1].top : layout.height) + OUTPUT_ROOM)
  })
  const cramped = room !== null && room - treeHeight < DOCK_MIN

  return html`<div class="flow" ref=${flowRef}>
    <div class="flowbar" ref=${barRef}>
      <div class="chips" role="group" aria-label="Filter by status">
        ${ORDER.map((k) => {
          const on = filter === k
          return html`<button type="button" key=${k} class="chip" aria-pressed=${on ? 'true' : 'false'} onClick=${() => setFilter(on ? null : k)}
            style=${'opacity:' + (counts[k] || on ? 1 : 0.55) + ';' + (on ? 'background:' + STATUS[k].color + ';color:var(--ar-on-status);border-color:' + STATUS[k].color : '')}>
            <span class="dot" style=${'background:' + (on ? 'var(--ar-on-status)' : STATUS[k].color)} aria-hidden="true"></span>${STATUS[k].word}<span class="num count">${counts[k]}</span>
          </button>`
        })}
      </div>
      <div class="scopeline">
        <span class=${'scope' + (scope.length ? ' on' : '')}>${scope.length ? scope.join(' · ') : 'Select an agent to focus its branch'}</span>
        ${scope.length > 0 && html`<button type="button" class="tool showall" onClick=${() => { setFocus(null); setFilter(null) }}>Show all</button>`}
        <button type="button" class=${'tool collapse' + (collapseDone ? ' on' : '')} aria-pressed=${collapseDone ? 'true' : 'false'} onClick=${() => setCollapseDone(!collapseDone)}>
          <svg width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><g transform="scale(0.5)">${COLLAPSE.map((d) => html`<path d=${d} />`)}</g></svg>
          Collapse done<span class="num count">${counts.done}</span>
        </button>
      </div>
    </div>

    <div class=${'scroll flowscroll' + (cramped ? '' : ' fit')}>
      <div class="tree" ref=${treeRef} role="list" aria-label="Agents" style=${'height:' + treeHeight + 'px'}>
        <svg class="river" width="100%" height=${layout.height} aria-hidden="true">
          ${agents.map((a) => {
            const b = bandOf.get(a.id)
            if (!b) return null
            const off = dimmed(a)
            const lit = hover === a.id || focusId === a.id
            const op = off ? 0.1 : ended(a) ? (lit ? 0.6 : 0.32) : lit ? 1 : 0.85
            const d = "d:path('" + b.d + "');"
            return html`<g key=${a.id}>
              <path class="band" fill="none" style=${d + '--len:' + b.len + ';stroke:' + STATUS[a.status].color + ';stroke-width:' + b.width + 'px;animation-delay:' + b.delay + 'ms;opacity:' + op} />
              <path class="current" fill="none" style=${d + 'stroke-width:' + Math.max(1, Math.min(2, b.width / 5)).toFixed(1) + 'px;animation-duration:' + b.durationS + 's;animation-play-state:' + (b.flowing ? 'running' : 'paused') + ';opacity:' + (b.flowing && !off ? 1 : 0)} />
            </g>`
          })}
          ${layout.lake && html`<rect class="lake" x=${layout.lake.x} y=${layout.lake.y} width=${layout.lake.w} height="6" rx="3"
            style=${'fill:' + lakeColor + ';opacity:' + (root && dimmed(root) ? 0.3 : 0.9)} />`}
        </svg>

        ${agents.map((a, i) => {
          const row = layout.rows[i]
          const focused = focusId === a.id
          const needs = a.status === 'needs'
          const keys = actionsFor(a, run.allowedActions)
          const output = outputs[a.id]
          const confirm = confirmId === a.id
          const boxLeft = row.x - 10
          const cls = 'row' + (focused ? ' pinned' : '') + (needs ? ' card' : '') + (row.compact ? ' compact' : '') + (focused && !needs ? ' focused' : '') + (output || confirm ? ' raised' : '')
          return html`<div key=${a.id} data-id=${a.id} class=${cls} role="listitem" onMouseEnter=${() => setHover(a.id)} onMouseLeave=${() => setHover(null)}
            style=${'transform:translate(' + boxLeft + 'px,' + row.top + 'px);width:calc(100% - ' + (boxLeft + 2) + 'px);animation-delay:' + (220 + i * 40) + 'ms;opacity:' + (dimmed(a) ? 0.3 : 1)}>
            <button type="button" class="head" aria-pressed=${focused ? 'true' : 'false'} title=${focused ? 'Show all agents' : 'Focus this branch'}
              onClick=${() => setFocus(focused ? null : a.id)} style=${focused ? 'padding-right:' + (keys.length * 24 + 4) + 'px' : ''}>
              <span class="sicon" style=${'color:' + STATUS[a.status].color} aria-hidden="true"><${StatusIcon} status=${a.status} /></span>
              <span class=${'name' + (a.depth === 0 ? ' root' : '') + (ended(a) ? ' ended' : '')}>${a.name}</span>
              ${row.compact && html`<span class="num trail brief">${fmtK(a.tokens)}${span(a, now) != null ? ' · ' + clock(span(a, now)) : ''}</span>`}
              <span class="word trail" style=${'color:' + (row.compact ? 'var(--ar-done-dim)' : STATUS[a.status].color)}>${word(a)}</span>
            </button>

            <${Acts} a=${a} snap=${snap} busy=${busy} open=${!!output} confirm=${confirm}
              onPress=${press} onStop=${stop} onCancel=${() => setConfirming(null)} />

            ${!row.compact && !needs && html`<div class="more">
              <div class="step" style=${'color:' + stepColor(a)} title=${a.step}>${a.step}</div>
              <${Meta} a=${a} now=${now} />
            </div>`}

            ${needs && html`<${AskCard} a=${a} snap=${snap} now=${now} busy=${busy} draft=${drafts[a.id] || ''}
              fallback=${!!gateFallback[a.id]}
              onDraft=${(text) => setDrafts((d) => ({ ...d, [a.id]: text }))}
              onOpenChat=${() => call(a.id + ':chat', { action: 'openChat', agentId: a.id })}
              onCopyOpen=${copyAndOpen}
              onReply=${async (text) => {
                const res = await call(a.id + ':reply', { action: 'reply', agentId: a.id, text })
                if (res.ok) setDrafts((d) => ({ ...d, [a.id]: '' }))
              }}
              onGate=${async (option) => {
                const res = await call(a.id + ':gate', { action: 'resolveGate', agentId: a.id, option, gateId: a.ask?.gateId })
                if (!res.ok && res.error === 'not_supported') setGateFallback((g) => ({ ...g, [a.id]: true }))
              }} />`}

            ${output && html`<div class="output" role="region" aria-label=${'Output of ' + a.name} aria-busy=${output.text == null ? 'true' : 'false'}>
              <div class="outhead"><span>Output</span><button type="button" class="tool" onClick=${() => closeOutput(a.id)}>Close</button></div>
              <pre class="num">${output.text == null ? 'Reading output…' : output.text || 'No output yet.'}</pre>
            </div>`}
          </div>`
        })}
      </div>
    </div>

    <${Dock} run=${run} agent=${selected} steps=${steps} now=${now} folded=${cramped && !dockOpen} over=${cramped && dockOpen}
      onToggle=${cramped ? () => setDockOpen(!dockOpen) : null}
      onPick=${(id) => { if (ids.has(id)) setFocus(id) }}>
      ${selected && html`<${Acts} a=${selected} snap=${snap} busy=${busy} open=${!!outputs[selected.id]} confirm=${confirmId === selected.id}
        onPress=${press} onStop=${stop} onCancel=${() => setConfirming(null)} />`}
    </${Dock}>
  </div>`
}

// Feed lines: the status colour of what happened and the words around the name.
const EVENT = {
  dispatched: { color: STATUS.working.color, before: 'dispatched ', after: '' },
  done: { color: STATUS.done.color, before: '', after: ' done' },
  failed: { color: STATUS.failed.color, before: '', after: ' failed' },
  needs: { color: STATUS.needs.color, before: '', after: ' needs you' },
  gateOpened: { color: STATUS.needs.color, before: 'gate opened: ', after: '' },
  gateResolved: { color: STATUS.done.color, before: 'gate resolved: ', after: '' },
  quiet: { color: STATUS.quiet.color, before: '', after: ' went quiet' },
}

// Bottom of the Flow tab: the selected agent's header, last steps and actions, or with nothing
// selected the run's activity. `folded`: only the header line, the tree needs the room. `over`:
// unfolded by the user over the tree's lower part. `onToggle` is null while the dock has room.
function Dock({ run, agent, steps, now, folded, over, onToggle, onPick, children }) {
  const activity = run.activity ?? []
  // Steps are newest last: a list taller than the dock shows its newest end.
  const bodyRef = useRef(null)
  useLayoutEffect(() => {
    if (agent && bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight
  }, [agent && agent.id, steps, folded])
  const cls = 'dock' + (folded ? ' folded' : '') + (over ? ' over' : '')
  const toggle = onToggle && html`<button type="button" class="qa docktoggle" aria-expanded=${folded ? 'false' : 'true'}
    aria-label=${folded ? 'Show details' : 'Hide details'} title=${folded ? 'Show details' : 'Hide details'} onClick=${onToggle}>
    <svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
      style=${folded ? 'transform:rotate(180deg)' : ''}><g transform="scale(0.5833)">${CHEVRON_DOWN.map((d) => html`<path d=${d} />`)}</g></svg>
  </button>`

  if (!agent) {
    return html`<section class=${cls} aria-label="Run activity">
      <div class="dockhead">
        <span class="dname">Activity</span>
        ${folded && activity[0] && html`<span class="dsub">${ago(now - activity[0].at)} ago</span>`}
        ${toggle}
      </div>
      ${!folded && html`<div class="scroll dockbody">
        ${activity.length === 0
          ? html`<p class="dockempty">No activity yet.</p>`
          : html`<ol class="docklist">${activity.map((e, i) => {
              const ev = EVENT[e.kind]
              const line = html`<span class="num ago">${ago(now - e.at)}</span><span class="dot" style=${'background:' + ev.color} aria-hidden="true"></span>
                <span class="dtext">${ev.before}<b>${e.name}</b>${ev.after}</span>`
              return html`<li key=${i}>${e.agentId
                ? html`<button type="button" class="dline" title=${'Select ' + e.name} onClick=${() => onPick(e.agentId)}>${line}</button>`
                : html`<div class="dline">${line}</div>`}</li>`
            })}</ol>`}
      </div>`}
    </section>`
  }

  return html`<section class=${cls} aria-label=${'Details of ' + agent.name}>
    <div class="dockhead">
      <span class="sicon" style=${'color:' + STATUS[agent.status].color} aria-hidden="true"><${StatusIcon} status=${agent.status} /></span>
      <span class="dname">${agent.name}</span>
      <span class="dword" style=${'color:' + STATUS[agent.status].color}>${word(agent)}</span>
      <span class="num dsub">${agent.model ? agent.model.toLowerCase() + ' · ' : ''}${fmtK(agent.tokens)}</span>
      ${toggle}
    </div>
    ${!folded && html`<div class="scroll dockbody" ref=${bodyRef}>
      ${!agent.transcript
        ? html`<p class="dockempty">no transcript</p>`
        : steps === null
          ? html`<p class="dockempty" role="status">Reading steps…</p>`
          : steps.length === 0
            ? html`<p class="dockempty">No recent steps.</p>`
            : html`<ol class="docklist" aria-label="Last steps">${steps.map((st, i) => {
                const sp = st.kind === 'tool' ? st.text.indexOf(' ') : -1
                return html`<li key=${i} class=${'dline ' + st.kind} title=${st.text}>
                  <span class="num ago">${ago(now - st.at)}</span>
                  <span class="dtext">${st.kind === 'error' && html`<span class="etag">error</span>`}${sp > 0
                    ? html`<b>${st.text.slice(0, sp)}</b>${st.text.slice(sp)}`
                    : st.kind === 'tool' ? html`<b>${st.text}</b>` : st.text}</span>
                </li>`
              })}</ol>`}
    </div>`}
    ${!folded && html`<div class="dockacts">${children}</div>`}
  </section>`
}

// The agent's quick actions, or the Stop confirm in their place; the row and the dock show the same.
function Acts({ a, snap, busy, open, confirm, onPress, onStop, onCancel }) {
  if (confirm) {
    return html`<div class="acts confirm" role="group" aria-label=${'Confirm stop, ' + a.name}>
      <span class="ask">Stop worker?</span>
      <button type="button" class="tool" onClick=${() => onStop(a)}>Stop</button>
      <button type="button" class="tool" onClick=${onCancel}>Cancel</button>
    </div>`
  }
  return html`<div class="acts" role="group" aria-label=${'Actions for ' + a.name}>
    ${actionsFor(a, snap.run.allowedActions).map((k) => {
      const def = ACTIONS[k]
      const copy = def.send && !snap.sendSupported
      // Read output needs the CLI for a worker only; a subagent's or coordinator's comes from its transcript.
      const cli = def.cli || (k === 'output' && a.kind === 'worker')
      const off = cli && !copy && !snap.cliFound
      const label = copy ? def.label + ': copy and open chat' : def.label
      return html`<button type="button" key=${k} class=${'qa' + (busy[a.id + ':' + k] ? ' flash' : '')} aria-label=${label + ', ' + a.name}
        title=${off ? NO_CLI : label} aria-disabled=${off ? 'true' : 'false'} aria-expanded=${k === 'output' ? (open ? 'true' : 'false') : undefined}
        onClick=${() => { if (!off) onPress(k, a) }}>
        <${Glyph} icon=${ACTION_ICONS[def.icon]} />
      </button>`
    })}
  </div>`
}

// Needs-you card, per the design's action table. Deny is not offered: in v1 the worker answers
// not_supported until a live permission prompt confirms the approval id (spike check k).
function AskCard({ a, snap, now, busy, draft, fallback, onDraft, onOpenChat, onCopyOpen, onReply, onGate }) {
  const ask = a.ask
  const openChat = html`<button type="button" class="act act-primary" onClick=${onOpenChat}><${Glyph} icon=${ACTION_ICONS.chat} />Open chat</button>`
  let actions = openChat
  // A run coordinated from a chat has no handle gate-resolve accepts, so its gate goes to the chat.
  if (ask?.kind === 'gate' && ask.resolvable && !fallback) {
    actions = ask.options.map((o) => {
      if (!snap.sendSupported) return html`<button type="button" key=${o} class="act act-secondary" title="Copy and open chat" onClick=${() => onCopyOpen('Decision for gate ' + ask.gateId + ': ' + o)}>${o}</button>`
      const off = !snap.cliFound
      return html`<button type="button" key=${o} class="act act-secondary" title=${off ? NO_CLI : 'Resolve with ' + o} aria-disabled=${off || busy[a.id + ':gate'] ? 'true' : 'false'}
        onClick=${() => { if (!off && !busy[a.id + ':gate']) onGate(o) }}>${o}</button>`
    })
  } else if (ask?.kind === 'idle') {
    const off = snap.sendSupported && !snap.cliFound
    const submit = (e) => {
      e.preventDefault()
      const text = draft.trim()
      if (!text || off || busy[a.id + ':reply']) return
      if (snap.sendSupported) onReply(text)
      else onCopyOpen(text)
    }
    actions = html`<form class="replyform" onSubmit=${submit}>
      <input class="replyfield" type="text" value=${draft} placeholder="Reply to the coordinator" aria-label=${'Reply to ' + a.name}
        onInput=${(e) => onDraft(e.currentTarget.value)} />
      <button type="submit" class="act act-primary" title=${off ? NO_CLI : undefined} aria-disabled=${off || !draft.trim() ? 'true' : 'false'}>
        <${Glyph} icon=${REPLY_ICON} />${snap.sendSupported ? 'Send' : 'Copy and open chat'}
      </button>
    </form>`
  }
  const text = ask?.text || a.step
  return html`<div class="more askcard">
    <p class="asktext" title=${text}>${text}</p>
    <${Meta} a=${a} now=${now} />
    <div class="cardacts">${actions}</div>
  </div>`
}
