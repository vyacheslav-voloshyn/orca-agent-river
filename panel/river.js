// Pure geometry for the Flow and Timeline tabs. Constants follow docs/design/mockups/Flow.dc.html
// (`flowVals`, `timelineVals`). Every number returned is rounded to one decimal.
/** @typedef {import('../src/domain/types.ts').AgentView} AgentView */

const MIN = 60_000
const r1 = (v) => Math.round(v * 10) / 10
const f1 = (v) => v.toFixed(1)

const FIRST_TOP = 6
const FULL_SHALLOW = 72 // depth 0 and 1
const FULL_DEEP = 68
const COMPACT = 32
// A Needs-you card replaces the step and meta lines (32 px) with its ask, meta line and buttons
// (100 px with a two-line ask), and pads 4 px more at the bottom. A one-line ask is 20 px less,
// so the panel passes each card's measured height and this is the fallback.
const ASK = 72
// Space under a measured card, the same as under a plain depth 0 or 1 row (72 - 67).
const CARD_GAP = 5
const BOTTOM = 10

const TOKEN_PX = 0.05 // px per thousand tokens
const MIN_BAND = 2
const FLOOR_BAND = 1
const GAP = 1.5
const LAKE_RIGHT = 46
const LAKE_ROOM = 42 // x 4 to 46
const STEM_OFFSET = 9 // a child stem starts under the parent's status icon
const STEM_ROOM = 18 // from the parent's box left + 1 to the stem start
// Bands are fitted this much inside their room, so rounding the returned centre and width
// (at most 0.05 + 0.025 px) cannot push an edge past it.
const SLACK = 0.1

export function rowX(depth) {
  return 66 + 30 * Math.max(0, Math.min(depth, 4) - 1)
}
const boxLeft = (depth) => rowX(depth) - 10
// Every strand stops 2 px before its row's box, so the mouth never touches the status icon.
const mouth = (depth) => boxLeft(depth) - 2

const strandLen = (vx, y0, y1, x2, r) => Math.ceil(Math.abs(y1 - y0) + r * 0.571 + (x2 - vx))
const strand = (vx, y0, y1, x2, r) =>
  'M' + f1(vx) + ' ' + f1(y0) + ' L' + f1(vx) + ' ' + f1(y1 - r) + ' Q' + f1(vx) + ' ' + f1(y1) + ' ' + f1(vx + r) + ' ' + f1(y1) + ' L' + x2 + ' ' + f1(y1)

// Scales widths and gap by one factor so the bundle fits `room`, flooring each width at 1 px.
// The factor is solved with the floor included: floored bands are pinned at 1 px and the rest
// share what is left. When even 1 px per band cannot fit, bands share the room equally, below 1 px.
function fitBundle(widths, room) {
  const n = widths.length
  const sum = widths.reduce((a, w) => a + w, 0)
  if (sum + GAP * Math.max(0, n - 1) <= room) return { widths, gap: GAP }
  if (n * FLOOR_BAND > room) return { widths: widths.map(() => room / n), gap: 0 }
  const gaps = GAP * (n - 1)
  const order = widths.map((_, i) => i).sort((a, b) => widths[a] - widths[b])
  let rest = sum
  let pinned = 0
  let f = (room - pinned) / (rest + gaps)
  while (pinned < n && widths[order[pinned]] * f < FLOOR_BAND) {
    rest -= widths[order[pinned]]
    pinned++
    f = (room - pinned * FLOOR_BAND) / (rest + gaps)
  }
  return { widths: widths.map((w) => Math.max(FLOOR_BAND, w * f)), gap: GAP * f }
}

/**
 * @param {AgentView[]} agents depth-first pre-order
 * @param {{ collapseDone: boolean, focusId: string | null, filter: string | null, cardHeights?: Record<string, number> }} opts
 * `cardHeights`: measured border-box height of each Needs-you card by agent id.
 */
export function layoutFlow(agents, { collapseDone, focusId, filter, cardHeights = {} }) {
  const rows = []
  let y = FIRST_TOP
  for (const a of agents) {
    const compact = collapseDone && a.status === 'done' && a.id !== focusId && filter !== 'done'
    rows.push({ id: a.id, top: y, ly: y + 15, x: rowX(a.depth), compact })
    const full = a.depth <= 1 ? FULL_SHALLOW : FULL_DEEP
    const card = a.status === 'needs' ? cardHeights[a.id] : undefined
    y += compact ? COMPACT : card > 0 ? card + CARD_GAP : full + (a.status === 'needs' ? ASK : 0)
  }
  const height = y + BOTTOM
  const root = agents.find((a) => a.depth === 0)
  if (!root) return { rows, bands: [], lake: null, height }

  const byId = new Map(agents.map((a) => [a.id, a]))
  const rowOf = new Map(rows.map((r) => [r.id, r]))
  // Band width encodes the agent's tokens plus all its descendants'.
  const tokensK = new Map(agents.map((a) => [a.id, a.tokens / 1000]))
  for (let i = agents.length - 1; i >= 0; i--) {
    const a = agents[i]
    if (byId.has(a.parentId)) tokensK.set(a.parentId, tokensK.get(a.parentId) + tokensK.get(a.id))
  }
  const kids = new Map(agents.map((a) => [a.id, []]))
  for (const a of agents) {
    if (a === root) continue
    kids.get(byId.has(a.parentId) ? a.parentId : root.id).push(a)
  }

  const bands = []
  const lay = (children, right, room, y0, r, delay) => {
    const fit = fitBundle(children.map((a) => Math.max(MIN_BAND, tokensK.get(a.id) * TOKEN_PX)), room - SLACK)
    children.forEach((a, k) => {
      const w = fit.widths[k]
      const g = [right - w / 2, y0, rowOf.get(a.id).ly, mouth(a.depth), r]
      bands.push({
        id: a.id, d: strand(...g), len: strandLen(...g), width: r1(w), delay: delay(k),
        flowing: a.status === 'working', durationS: r1(2.4 / (a.rateKPerMin || 1))
      })
      right -= w + fit.gap
    })
    return right + fit.gap
  }

  // Strands to the root's children hang from the lake; the first child's strand is rightmost so none cross.
  const rootRow = rowOf.get(root.id)
  const lakeX = lay(kids.get(root.id), LAKE_RIGHT, LAKE_ROOM, rootRow.ly, 8, (k) => 150 + 80 * k)
  for (const p of agents) {
    if (p === root) continue
    // Past the depth cap a child shares its parent's column: no room for a strand left of its box.
    const children = kids.get(p.id).filter((a) => rowX(a.depth) > rowX(p.depth))
    if (children.length) lay(children, rowX(p.depth) + STEM_OFFSET, STEM_ROOM, rowOf.get(p.id).ly + 12, 7, (k) => 520 + 100 * k)
  }

  return { rows, bands, lake: { x: r1(lakeX), y: rootRow.ly - 3, w: r1(mouth(0) - lakeX) }, height }
}

const TICK_STEPS = [1, 2, 5, 10, 15, 30, 60, 120]
const MAX_TICKS = 5

// Tick minutes after `start`, kept clear of the `now` label by half a minute.
function tickMinutes(spanMin) {
  const at = (step) => {
    const out = []
    for (let m = step; m < spanMin - 0.5 && out.length <= MAX_TICKS; m += step) out.push(m)
    return out
  }
  for (const step of TICK_STEPS) {
    const marks = at(step)
    if (marks.length <= MAX_TICKS) return marks
  }
  // Runs longer than 10 h: double the step until it fits.
  for (let step = 240; ; step *= 2) {
    const marks = at(step)
    if (marks.length <= MAX_TICKS) return marks
  }
}

const tickLabel = (m) => m < 60 ? m + 'm' : Math.floor(m / 60) + 'h' + (m % 60 ? (m % 60) + 'm' : '')

/**
 * @param {AgentView[]} agents
 * @param {{ start: number, now: number, trackWidth: number }} opts epoch ms; track width in px
 * Every x (lane paths, `ticks[].x`, `nowX`) is in track coordinates: 0 is the track's left edge,
 * right of the label column. Tick labels count from `start`.
 */
export function layoutTimeline(agents, { start, now, trackWidth }) {
  const span = Math.max(now - start, 1)
  const xOf = (t) => 4 + (Math.min(Math.max(t, start), now) - start) / span * (trackWidth - 12)
  const seg = (a, b) => 'M' + f1(xOf(a)) + ' 14 H' + f1(Math.max(xOf(b), xOf(a) + 2))

  const lanes = agents.map((a) => {
    if (a.startedAt == null) return { id: a.id, queue: null, run: null, wait: null, runLen: 0 }
    const needs = a.status === 'needs'
    const runEnd = a.endedAt ?? (needs && a.waitingSince != null ? a.waitingSince : now)
    return {
      id: a.id,
      queue: a.queuedMs ? seg(a.startedAt - a.queuedMs, a.startedAt) : null,
      run: seg(a.startedAt, runEnd),
      wait: needs ? seg(runEnd, now) : null,
      runLen: Math.ceil(xOf(runEnd) - xOf(a.startedAt)) + 2
    }
  })
  const ticks = tickMinutes((now - start) / MIN).map((m) => ({ x: r1(xOf(start + m * MIN)), label: tickLabel(m) }))
  return { lanes, ticks, nowX: r1(xOf(now)) }
}
