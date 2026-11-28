import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rowX, layoutFlow, layoutTimeline } from './river.js'

const MIN = 60_000

const agent = (id, parentId, depth, status, tokensK, extra = {}) => ({
  id, parentId, depth, status, tokens: tokensK * 1000, rateKPerMin: 0,
  startedAt: null, endedAt: null, queuedMs: null, waitingSince: null, ...extra
})

// The synthetic run of Flow.dc.html at tick 0.
const mockupRun = () => [
  agent('coord', null, 0, 'working', 402, { rateKPerMin: 0.8 }),
  agent('api', 'coord', 1, 'quiet', 186),
  agent('search', 'api', 2, 'done', 22),
  agent('rev', 'api', 2, 'working', 41, { rateKPerMin: 0.9 }),
  agent('ui', 'coord', 1, 'needs', 98),
  agent('mig', 'coord', 1, 'blocked', 162),
  agent('seed', 'mig', 2, 'working', 57, { rateKPerMin: 2.1 }),
  agent('docs', 'coord', 1, 'done', 31),
  agent('e2e', 'coord', 1, 'failed', 74)
]

const flowOpts = { collapseDone: true, focusId: null, filter: null }
const bandOf = (out, id) => out.bands.find((b) => b.id === id)
// Horizontal extent of a band's vertical stroke, from the returned numbers.
const edges = (b) => {
  const vx = Number(b.d.match(/^M(-?[\d.]+) /)[1])
  return { left: vx - b.width / 2, right: vx + b.width / 2 }
}

test('rowX: 66 for depth 0 and 1, then +30 per level, capped at depth 4', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(rowX), [66, 66, 96, 126, 156, 156, 156])
})

test('mockup run reproduces the mockup geometry', () => {
  const out = layoutFlow(mockupRun(), flowOpts)
  assert.deepEqual(out.rows.map((r) => r.top), [6, 78, 150, 182, 250, 394, 466, 534, 566])
  assert.deepEqual(out.rows.map((r) => r.ly), [21, 93, 165, 197, 265, 409, 481, 549, 581])
  assert.deepEqual(out.rows.map((r) => r.x), [66, 66, 96, 96, 66, 66, 96, 66, 66])
  assert.deepEqual(out.rows.filter((r) => r.compact).map((r) => r.id), ['search', 'docs'])
  assert.equal(out.height, 648)
  assert.equal(bandOf(out, 'api').d, 'M39.8 21.0 L39.8 85.0 Q39.8 93.0 47.8 93.0 L54 93.0')
  assert.equal(bandOf(out, 'seed').d, 'M73.6 421.0 L73.6 474.0 Q73.6 481.0 80.6 481.0 L84 481.0')
  assert.deepEqual([out.lake.x, out.lake.y, out.lake.w], [6, 18, 48])
  assert.equal(bandOf(out, 'coord'), undefined)
  assert.deepEqual(out.bands.map((b) => [b.id, b.delay]), [
    ['api', 150], ['ui', 230], ['mig', 310], ['docs', 390], ['e2e', 470],
    ['search', 520], ['rev', 620], ['seed', 520]
  ])
  // Width counts the agent plus its descendants: api 186k + 22k + 41k.
  assert.equal(bandOf(out, 'api').width, 12.5)
  assert.equal(bandOf(out, 'docs').width, 2)
  assert.equal(bandOf(out, 'api').len, 91)
})

test('24 workers with 2M tokens each stay inside x >= 4, every width >= 1', () => {
  const agents = [agent('c', null, 0, 'working', 500)]
  for (let i = 0; i < 24; i++) agents.push(agent('w' + i, 'c', 1, 'working', 2000))
  const out = layoutFlow(agents, flowOpts)
  assert.equal(out.bands.length, 24)
  for (const b of out.bands) {
    assert.ok(b.width >= 1, b.id + ' width ' + b.width)
    assert.ok(edges(b).left >= 4, b.id + ' left ' + edges(b).left)
  }
  assert.ok(out.lake.x >= 4)
})

test('one huge worker among tiny ones: floored bands still fit the gutter', () => {
  const agents = [agent('c', null, 0, 'working', 500), agent('big', 'c', 1, 'working', 50_000)]
  for (let i = 0; i < 23; i++) agents.push(agent('t' + i, 'c', 1, 'done', 1))
  const out = layoutFlow(agents, flowOpts)
  for (const b of out.bands) {
    assert.ok(b.width >= 1, b.id + ' width ' + b.width)
    assert.ok(edges(b).left >= 4, b.id + ' left ' + edges(b).left)
  }
  assert.ok(bandOf(out, 'big').width > 10)
})

test('more bands than 1 px each can hold: the bundle keeps to the gutter', () => {
  const agents = [agent('c', null, 0, 'working', 500)]
  for (let i = 0; i < 60; i++) agents.push(agent('w' + i, 'c', 1, 'working', 100))
  const out = layoutFlow(agents, flowOpts)
  for (const b of out.bands) assert.ok(edges(b).left >= 4 && b.width > 0, b.id)
})

test('8 subagents under one worker stay right of the worker box', () => {
  const agents = [agent('c', null, 0, 'working', 500), agent('w', 'c', 1, 'working', 300)]
  for (let i = 0; i < 8; i++) agents.push(agent('s' + i, 'w', 2, 'working', 1000))
  const out = layoutFlow(agents, flowOpts)
  const subs = out.bands.filter((b) => b.id.startsWith('s'))
  assert.equal(subs.length, 8)
  // Worker box starts at rowX(1) - 10 = 56; stems keep 1 px clear of it and start at rowX(1) + 9.
  for (const b of subs) {
    assert.ok(b.width >= 1, b.id + ' width ' + b.width)
    assert.ok(edges(b).left >= 57, b.id + ' left ' + edges(b).left)
    assert.ok(edges(b).right <= 75.1, b.id + ' right ' + edges(b).right)
  }
})

test('depth 3 worker sits at x 126 and hangs from its parent stem', () => {
  const agents = [
    agent('c', null, 0, 'working', 100),
    agent('w1', 'c', 1, 'working', 40),
    agent('w2', 'w1', 2, 'working', 40),
    agent('w3', 'w2', 3, 'working', 40)
  ]
  const out = layoutFlow(agents, flowOpts)
  const row = Object.fromEntries(out.rows.map((r) => [r.id, r]))
  assert.equal(row.w3.x, 126)
  // 40k tokens -> 2 px; the stem starts at rowX(2) + 9 = 105, centred 1 px left of it,
  // drops from w2's ly + 12 and ends at mouth(3) = 126 - 12.
  const y0 = row.w2.ly + 12
  assert.equal(bandOf(out, 'w3').d,
    `M104.0 ${y0.toFixed(1)} L104.0 ${(row.w3.ly - 7).toFixed(1)} Q104.0 ${row.w3.ly.toFixed(1)} 111.0 ${row.w3.ly.toFixed(1)} L114 ${row.w3.ly.toFixed(1)}`)
  assert.equal(bandOf(out, 'w3').delay, 520)
})

test('a row at the depth cap gets no band: there is no room left of its box', () => {
  const agents = [agent('c', null, 0, 'working', 100)]
  for (let d = 1; d <= 5; d++) agents.push(agent('d' + d, d === 1 ? 'c' : 'd' + (d - 1), d, 'working', 40))
  const out = layoutFlow(agents, flowOpts)
  assert.deepEqual(out.bands.map((b) => b.id), ['d1', 'd2', 'd3', 'd4'])
  assert.equal(out.rows.at(-1).x, 156)
})

// Regression: a gate card with a one-line ask is 119 px tall, but its slot was the two-line
// estimate, which left 33 px under it.
test('a measured needs-you card takes its own height plus the row gap', () => {
  const agents = [agent('c', null, 0, 'working', 100), agent('g', 'c', 1, 'needs', 40), agent('x', 'c', 1, 'working', 40), agent('d', 'c', 1, 'needs', 10)]
  const out = layoutFlow(agents, { ...flowOpts, cardHeights: { g: 119, x: 500, d: 0 } })
  assert.equal(out.rows[2].top - out.rows[1].top, 119 + 5)
  // A height for a row that is not a card, or a zero height, is ignored.
  assert.equal(out.rows[3].top - out.rows[2].top, 72)
  assert.equal(out.height, out.rows[3].top + 72 + 72 + 10)
  assert.equal(bandOf(out, 'x').d.endsWith(' ' + (out.rows[2].top + 15).toFixed(1)), true)
})

test('an unmeasured needs-you row is 72 px taller; a focused done row is not compact', () => {
  const run = (status) => [agent('c', null, 0, 'working', 100), agent('w', 'c', 1, status, 40), agent('x', 'c', 1, 'working', 40)]
  const working = layoutFlow(run('working'), flowOpts)
  const needs = layoutFlow(run('needs'), flowOpts)
  assert.equal(needs.rows[2].top - working.rows[2].top, 72)
  assert.equal(needs.height - working.height, 72)

  const done = run('done')
  assert.equal(layoutFlow(done, flowOpts).rows[1].compact, true)
  assert.equal(layoutFlow(done, { ...flowOpts, focusId: 'w' }).rows[1].compact, false)
  assert.equal(layoutFlow(done, { ...flowOpts, filter: 'done' }).rows[1].compact, false)
  assert.equal(layoutFlow(done, { ...flowOpts, collapseDone: false }).rows[1].compact, false)
  assert.equal(layoutFlow(done, { ...flowOpts, collapseDone: false }).rows[2].top, 6 + 72 + 72)
})

test('only Working bands flow; duration is 2.4 / rate', () => {
  const out = layoutFlow([
    agent('c', null, 0, 'working', 100),
    agent('a', 'c', 1, 'working', 40, { rateKPerMin: 1.4 }),
    agent('b', 'c', 1, 'quiet', 40, { rateKPerMin: 1.4 }),
    agent('z', 'c', 1, 'working', 40)
  ], flowOpts)
  assert.deepEqual(out.bands.map((b) => [b.id, b.flowing, b.durationS]), [
    ['a', true, 1.7], ['b', false, 1.7], ['z', true, 2.4]
  ])
})

test('empty run: no rows, no bands, no lake', () => {
  assert.deepEqual(layoutFlow([], flowOpts), { rows: [], bands: [], lake: null, height: 16 })
})

test('timeline: queue segment only with queuedMs, wait segment only for Needs you, at most 5 ticks', () => {
  const agents = [
    agent('c', null, 0, 'working', 100, { startedAt: 0 }),
    agent('w', 'c', 1, 'done', 40, { startedAt: 10 * MIN, endedAt: 30 * MIN, queuedMs: 2 * MIN }),
    agent('n', 'c', 1, 'needs', 40, { startedAt: 20 * MIN, waitingSince: 35 * MIN }),
    agent('p', 'c', 1, 'working', 0)
  ]
  // xOf(t) = 4 + t / 40 min * (236 - 12)
  const out = layoutTimeline(agents, { start: 0, now: 40 * MIN, trackWidth: 236 })
  const lane = Object.fromEntries(out.lanes.map((l) => [l.id, l]))
  assert.deepEqual(lane.c, { id: 'c', queue: null, run: 'M4.0 14 H228.0', wait: null, runLen: 226 })
  assert.deepEqual(lane.w, { id: 'w', queue: 'M48.8 14 H60.0', run: 'M60.0 14 H172.0', wait: null, runLen: 114 })
  assert.deepEqual(lane.n, { id: 'n', queue: null, run: 'M116.0 14 H200.0', wait: 'M200.0 14 H228.0', runLen: 86 })
  assert.deepEqual(lane.p, { id: 'p', queue: null, run: null, wait: null, runLen: 0 })
  assert.deepEqual(out.ticks, [{ x: 60, label: '10m' }, { x: 116, label: '20m' }, { x: 172, label: '30m' }])
  assert.equal(out.nowX, 228)
})

test('timeline: long runs keep at most 5 ticks; times outside the window clamp', () => {
  const now = 47 * 60 * MIN
  const out = layoutTimeline([agent('c', null, 0, 'working', 1, { startedAt: -5 * MIN })], { start: 0, now, trackWidth: 236 })
  assert.deepEqual(out.ticks.map((t) => t.label), ['8h', '16h', '24h', '32h', '40h'])
  assert.equal(out.lanes[0].run, 'M4.0 14 H228.0')

  const short = layoutTimeline([], { start: 0, now: 90 * MIN, trackWidth: 236 })
  assert.deepEqual(short.ticks.map((t) => t.label), ['15m', '30m', '45m', '1h', '1h15m'])

  const zero = layoutTimeline([agent('c', null, 0, 'working', 1, { startedAt: 0 })], { start: 0, now: 0, trackWidth: 236 })
  assert.deepEqual(zero.ticks, [])
  assert.equal(zero.lanes[0].run, 'M4.0 14 H6.0')
})
