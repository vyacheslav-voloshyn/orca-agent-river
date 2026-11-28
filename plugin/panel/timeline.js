import { html, useState, useRef, useLayoutEffect } from './vendor/preact-htm.js'
import { layoutTimeline } from './river.js'
import { STATUS, fmtK, clock } from './format.js'

// Timeline tab, after the Timeline view of docs/design/mockups/Flow.dc.html.
const LABEL = 120 // label column, px
const SIDE = 12 // board inset on both sides
const LANE = 28
const GAP = 2
const TOP = 22 // room for tick labels above the first lane
const DEFAULT_WIDTH = 380
// layoutTimeline keeps ticks only half a minute clear of `now`; on a narrow track a label that
// close would overlap the `now` label, so it is dropped and its line kept.
const NOW_CLEAR = 26

const ended = (a) => a.status === 'done' || a.status === 'failed'
const word = (a) => (a.status === 'quiet' && a.quietMin != null ? 'Quiet ' + a.quietMin + 'm' : STATUS[a.status].word)
// Same end of the run bar as layoutTimeline, so the detail and the lane agree.
const runEnd = (a, now) => a.endedAt ?? (a.status === 'needs' && a.waitingSince != null ? a.waitingSince : now)

function runFact(a, now) {
  if (a.startedAt == null) return { label: 'Running for', value: 'not started' }
  const end = runEnd(a, now)
  const ran = clock(end - a.startedAt)
  if (a.status === 'needs') return { label: 'Ran, then waiting', value: ran + ' + ' + clock(now - end) }
  return { label: ended(a) ? 'Ran for' : 'Running for', value: ran }
}

function Detail({ agents, a, now }) {
  const parent = agents.find((p) => p.id === a.parentId)
  const spawned = agents.filter((k) => k.parentId === a.id)
  const facts = [
    { label: 'Sent by', value: parent ? parent.name : 'you' },
    { label: 'Queued before start', value: a.queuedMs ? clock(a.queuedMs) : 'none' },
    runFact(a, now),
    { label: 'Tokens', value: fmtK(a.tokens) },
    { label: 'Cache hit', value: a.cacheHitPct != null ? Math.round(a.cacheHitPct) + '%' : a.transcript ? 'none' : 'no transcript' },
    { label: 'Spawned', value: spawned.length ? spawned.map((k) => k.name).join(', ') : 'none' },
  ]
  return html`<section class="tl-detail" aria-label="Selected agent">
    <div class="tl-dhead">
      <h2 class="tl-name">${a.name}</h2>
      <span class="tl-word" style=${'color:' + STATUS[a.status].color}>${word(a)}</span>
      <span class="num tl-kind">${a.kind}${a.model ? ' · ' + a.model : ''}</span>
    </div>
    <dl class="tl-facts">
      ${facts.map((f) => html`<div key=${f.label}><dt>${f.label}</dt><dd class="num" title=${f.value}>${f.value}</dd></div>`)}
    </dl>
  </section>`
}

export function Timeline({ snap, now }) {
  const run = snap.run
  const agents = run.agents
  const [selId, setSelId] = useState(null)
  const [width, setWidth] = useState(DEFAULT_WIDTH)
  const boardRef = useRef(null)

  // The sidebar is 320 to 420 px and the scrollbar takes part of it, so the track is measured.
  useLayoutEffect(() => {
    const el = boardRef.current
    if (!el) return
    setWidth(el.clientWidth)
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const trackWidth = Math.max(40, width - 2 * SIDE - LABEL)
  const { lanes, ticks, nowX } = layoutTimeline(agents, { start: run.createdAt, now, trackWidth })
  const laneOf = new Map(lanes.map((l) => [l.id, l]))
  // A picked lane can vanish when the run changes; fall back to whoever needs the user, else the root.
  const sel = agents.find((a) => a.id === selId) ?? agents.find((a) => a.status === 'needs') ?? agents[0]
  const lanesH = agents.length * (LANE + GAP) - GAP
  const off = SIDE + LABEL

  return html`<div class="scroll tl-scroll">
    <div class="tl-legend">
      <span><svg width="16" height="6" aria-hidden="true"><path d="M1 3H15" style="stroke:var(--ar-queued)" stroke-width="2" stroke-dasharray="1 3" stroke-linecap="round" /></svg>queued</span>
      <span><svg width="16" height="6" aria-hidden="true"><path d="M0 3H16" style="stroke:var(--ar-working)" stroke-width="6" /></svg>running, colour is status</span>
      <span><svg width="16" height="6" aria-hidden="true"><path d="M0 3H16" style="stroke:var(--ar-needs)" stroke-width="6" stroke-dasharray="2 2" /></svg>waiting for you</span>
    </div>

    <div class="tl-board" ref=${boardRef} style=${'height:' + (TOP + Math.max(0, lanesH) + 6) + 'px'}>
      ${ticks.map((k) => html`<div key=${k.label} aria-hidden="true">
        <div class="tl-tick" style=${'left:' + (off + k.x).toFixed(1) + 'px;height:' + (lanesH + 4) + 'px'}></div>
        ${nowX - k.x >= NOW_CLEAR && html`<span class="num tl-ticklabel" style=${'left:' + (off + k.x - 14).toFixed(1) + 'px'}>${k.label}</span>`}
      </div>`)}
      <div class="tl-now" style=${'left:' + (off + nowX).toFixed(1) + 'px;height:' + (lanesH + 4) + 'px'} aria-hidden="true"></div>
      <span class="num tl-nowlabel" style=${'left:' + (off + nowX - 24).toFixed(1) + 'px'} aria-hidden="true">now</span>

      <div class="tl-lanes" role="group" aria-label="Agents by time">
        ${agents.map((a, i) => {
          const l = laneOf.get(a.id)
          const selected = a.id === sel.id
          const working = a.status === 'working'
          const color = STATUS[a.status].color
          return html`<button type="button" key=${a.id} class=${'lane' + (selected ? ' tl-sel' : '')} aria-pressed=${selected ? 'true' : 'false'}
            aria-label=${a.name + ', ' + word(a).toLowerCase() + ', show details'} onClick=${() => setSelId(a.id)}>
            <span class=${'tl-label' + (selected ? ' on' : ended(a) ? ' off' : '')} style=${'padding-left:' + (8 + a.depth * 12) + 'px'}>${a.name}</span>
            <svg width=${trackWidth} height=${LANE} class="tl-track" aria-hidden="true">
              ${l.queue && html`<path d=${l.queue} fill="none" style="stroke:var(--ar-queued)" stroke-width="2" stroke-dasharray="1 3" stroke-linecap="round" />`}
              ${l.run && html`<path d=${l.run} fill="none" class="lane-run"
                style=${'stroke:' + color + ';stroke-width:6px;--len:' + l.runLen + ';animation-delay:' + (120 + i * 45) + 'ms;opacity:' + (ended(a) ? 0.45 : 0.9)} />`}
              ${l.run && working && html`<path d=${l.run} fill="none" class="current tl-current"
                style=${'animation-duration:' + (2.4 / (a.rateKPerMin || 1)).toFixed(2) + 's'} />`}
              ${l.wait && html`<path d=${l.wait} fill="none" style="stroke:var(--ar-needs)" stroke-width="6" stroke-dasharray="2 2" />`}
            </svg>
          </button>`
        })}
      </div>
    </div>

    ${sel && html`<${Detail} agents=${agents} a=${sel} now=${now} />`}
  </div>`
}
