import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSnapshot, isLive, liveRuns, transcriptSessions } from './runs.ts'
import { emptySummary } from './transcript.ts'
import type {
  AgentView, DispatchRow, OrcaState, RunRow, SessionInfo, SubagentMeta, TaskRow, TranscriptSummary, World
} from './types.ts'

const T0 = Date.UTC(2026, 10, 27, 10)
const MIN = 60_000
const NOW = T0 + 120 * MIN
const OPTS = { quietMin: 3, subagentTailMin: 10, cliFound: true, sendSupported: true, error: null }

function world(over: Partial<World> = {}): World {
  return {
    runs: [], tasks: [], dispatches: [], gates: [], questions: [], approvals: [],
    sessions: new Map(), transcripts: new Map(), subagents: new Map(), orcaStates: new Map(), worktrees: [],
    focusedWorkspaceId: null, pickedRunId: null,
    ...over
  }
}

function runRow(id: string, coordinator: string | null, over: Partial<RunRow> = {}): RunRow {
  return { id, objective: 'Objective ' + id, coordinatorOrcaSessionId: coordinator, coordinatorHandle: null, createdAt: T0, updatedAt: T0, ...over }
}

function task(id: string, runId: string, title: string | null, status: TaskRow['status'] = 'dispatched'): TaskRow {
  return { id, runId, parentId: null, title, status, createdAt: T0, completedAt: null }
}

function dispatch(id: string, runId: string, minute: number, over: Partial<DispatchRow> = {}): DispatchRow {
  return {
    id, runId, taskId: 't-' + id,
    assigneeOrcaSessionId: 's-' + id, creatorOrcaSessionId: null,
    creatorDispatchId: null, followUpOfDispatchId: null, retryOfDispatchId: null,
    status: 'dispatched', createdAt: T0 + minute * MIN, dispatchedAt: T0 + minute * MIN + 30_000, completedAt: null,
    ...over
  }
}

function session(orcaSessionId: string, claudeSessionIds: string[], open = true, workspaceId: string | null = null): [string, SessionInfo] {
  return [orcaSessionId, { orcaSessionId, claudeSessionIds, workspaceId, path: null, open, title: null, createdAt: null }]
}

// One assistant message at `lastOutputAt` with the given shown tokens split as input/output.
function tx(model: string, lastOutputAt: number, over: Partial<TranscriptSummary> = {}, tokens = 1000): TranscriptSummary {
  const usage = { input: tokens / 2, output: tokens / 2, cacheRead: 0, cacheCreation: 0 }
  return {
    ...emptySummary(),
    usage: { [model]: usage }, byMessage: { ['m-' + lastOutputAt]: { family: model, usage, at: lastOutputAt } },
    model, firstAt: lastOutputAt - 5 * MIN, lastOutputAt, step: 'Step at ' + lastOutputAt,
    ...over
  }
}

const state = (s: OrcaState['state'], since = NOW - 20 * MIN): OrcaState => ({ state: s, since })
const agent = (agents: AgentView[], id: string) => agents.find((a) => a.id === id)!

// Run r1: open coordinator sC (claude cC), one worker A on session s-A (claude cA).
function oneWorker(over: { coordinatorOpen?: boolean; taskStatus?: TaskRow['status']; dispatchStatus?: DispatchRow['status']; lastAt?: number } = {}): World {
  const lastAt = over.lastAt ?? NOW - 2 * 60 * MIN
  return world({
    runs: [runRow('r1', 'sC')],
    tasks: [task('t-A', 'r1', 'api-export', over.taskStatus)],
    dispatches: [dispatch('A', 'r1', 1, { status: over.dispatchStatus ?? 'dispatched' })],
    sessions: new Map([session('sC', ['cC'], over.coordinatorOpen ?? true), session('s-A', ['cA'])]),
    transcripts: new Map([['cC', tx('Opus', lastAt)], ['cA', tx('Sonnet', lastAt)]])
  })
}

test('live: open coordinator with an active dispatch', () => {
  const w = oneWorker()
  assert.equal(isLive(w, w.runs[0], NOW), true)
})

test('not live: open coordinator, every task terminal, last activity 2 h ago', () => {
  const w = oneWorker({ taskStatus: 'completed', dispatchStatus: 'completed' })
  assert.equal(isLive(w, w.runs[0], NOW), false)
})

test('live: open coordinator, every task terminal, transcript activity 30 min ago', () => {
  const w = oneWorker({ taskStatus: 'completed', dispatchStatus: 'completed', lastAt: NOW - 30 * MIN })
  assert.equal(isLive(w, w.runs[0], NOW), true)
})

test('live: open coordinator, every task terminal, a subagent wrote 30 min ago', () => {
  const w = oneWorker({ taskStatus: 'completed', dispatchStatus: 'completed' })
  w.subagents.set('cA', [{ agentId: 'x', agentType: 'Explore', description: 'search', toolUseId: 'tu', spawnDepth: 1, finished: false, lastWriteAt: null }])
  w.transcripts.set('sub:x', tx('Haiku', NOW - 30 * MIN))
  assert.equal(isLive(w, w.runs[0], NOW), true)
})

test('not live: coordinator chat closed although a dispatch is active', () => {
  const w = oneWorker({ coordinatorOpen: false })
  assert.equal(isLive(w, w.runs[0], NOW), false)
  w.sessions.delete('sC')
  assert.equal(isLive(w, w.runs[0], NOW), false)
})

test('live: coordinator chat closed, transcript activity 30 min ago', () => {
  const w = oneWorker({ coordinatorOpen: false, lastAt: NOW - 30 * MIN })
  assert.equal(isLive(w, w.runs[0], NOW), true)
})

test('coordinator id null: live from activity alone; node shows transcript false, workers intact', () => {
  const w = oneWorker({ lastAt: NOW - 10_000 })
  w.runs = [runRow('r1', null)]
  w.sessions.delete('sC')
  w.orcaStates.set('cA', state('working'))
  assert.equal(isLive(w, w.runs[0], NOW), true)
  const s = buildSnapshot(w, NOW, OPTS)
  assert.equal(s.run?.id, 'r1')
  const [c, a] = s.run!.agents
  assert.deepEqual([c.id, c.kind, c.name, c.transcript, c.orcaSessionId, c.tokens], ['c:r1', 'coordinator', 'Coordinator', false, null, 0])
  assert.deepEqual([a.id, a.parentId, a.name, a.status, a.transcript], ['d:A', 'c:r1', 'api-export', 'working', true])
})

test('coordinator id null: open work without recent activity is not live', () => {
  const w = oneWorker()
  w.runs = [runRow('r1', null)]
  assert.equal(isLive(w, w.runs[0], NOW), false)
  w.transcripts.set('cA', tx('Sonnet', NOW - 59 * MIN))
  assert.equal(isLive(w, w.runs[0], NOW), true)
})

test('a coordinator without a session is never Needs you and counts quiet from the run\'s newest output', () => {
  const w = oneWorker({ lastAt: NOW - 10_000 })
  w.runs = [runRow('r1', null)]
  w.orcaStates.set('cA', state('working'))
  const coordinator = () => buildSnapshot(w, NOW, OPTS).run!.agents[0]
  assert.deepEqual([coordinator().status, coordinator().step], ['blocked', 'Waiting for its worker api-export'])

  w.dispatches[0] = { ...w.dispatches[0], status: 'completed', completedAt: NOW - 12 * MIN }
  w.tasks = [{ ...w.tasks[0], status: 'completed' }, task('t-B', 'r1', 'next')]
  w.transcripts.set('cA', tx('Sonnet', NOW - 12 * MIN))
  const c = coordinator()
  assert.deepEqual([c.status, c.step, c.quietMin, c.ask], ['quiet', 'No transcript', 12, null])

  w.tasks = [w.tasks[0]]
  assert.equal(coordinator().status, 'done')

  // A known id whose session has no transcript and no Orca state reads the same way.
  w.runs = [runRow('r1', 'sC')]
  w.tasks.push(task('t-B', 'r1', 'next'))
  w.sessions.set('sC', session('sC', ['cC'])[1])
  w.transcripts.delete('cC')
  assert.deepEqual([coordinator().status, coordinator().step], ['quiet', 'No transcript'])
})

test('a pending gate on a task no worker holds is carried by the coordinator', () => {
  const w = oneWorker({ lastAt: NOW - 10_000 })
  w.orcaStates.set('cC', state('working'))
  w.orcaStates.set('cA', state('working'))
  w.tasks.push(task('t-X', 'r1', 'pick a format', 'pending'))
  w.gates = [
    { id: 'g1', runId: 'r1', taskId: 't-X', question: 'CSV or XLSX?', options: ['CSV', 'XLSX'], status: 'pending' },
    { id: 'g2', runId: 'r1', taskId: 't-A', question: 'Keep the old endpoint?', options: ['yes', 'no'], status: 'pending' }
  ]
  const agents = buildSnapshot(w, NOW, OPTS).run!.agents
  assert.deepEqual(agent(agents, 'c:r1').ask, { kind: 'gate', gateId: 'g1', text: 'CSV or XLSX?', options: ['CSV', 'XLSX'], resolvable: false })
  assert.equal(agent(agents, 'c:r1').status, 'needs')
  assert.equal((agent(agents, 'd:A').ask as { gateId: string }).gateId, 'g2')

  w.runs = [runRow('r1', null)]
  assert.equal(buildSnapshot(w, NOW, OPTS).run!.agents[0].status, 'needs')
  assert.equal((buildSnapshot(w, NOW, OPTS).run!.agents[0].ask as { resolvable: boolean }).resolvable, false)

  // Only a terminal coordinator's handle can resolve a gate (gate-resolve --from).
  w.runs = [runRow('r1', null, { coordinatorHandle: 'term_1' })]
  const terminal = buildSnapshot(w, NOW, OPTS).run!.agents
  assert.equal((agent(terminal, 'c:r1').ask as { resolvable: boolean }).resolvable, true)
  assert.equal((agent(terminal, 'd:A').ask as { resolvable: boolean }).resolvable, true)
})

// Three live runs with open coordinators: r1 on workspace ws1, r2 on ws2 waiting since NOW-5m,
// r3 on ws3 waiting since NOW-2m and the most recently active of the three is r1.
function threeRuns(): World {
  const runs = ['r1', 'r2', 'r3'].map((id) => runRow(id, 'sC-' + id))
  return world({
    runs,
    tasks: runs.map((r) => task('t-' + r.id, r.id, 'task ' + r.id)),
    dispatches: runs.map((r) => dispatch('d' + r.id, r.id, 1, { taskId: 't-' + r.id, assigneeOrcaSessionId: 's-' + r.id })),
    sessions: new Map(runs.flatMap((r, i) => [
      session('sC-' + r.id, ['cC-' + r.id], true, 'repo::/ws' + (i + 1)),
      session('s-' + r.id, ['cW-' + r.id])
    ])),
    transcripts: new Map([
      ['cC-r1', tx('Opus', NOW - 10_000)], ['cW-r1', tx('Sonnet', NOW - 10_000)],
      ['cC-r2', tx('Opus', NOW - 20 * MIN)], ['cW-r2', tx('Sonnet', NOW - 20 * MIN)],
      ['cC-r3', tx('Opus', NOW - 15 * MIN)], ['cW-r3', tx('Sonnet', NOW - 15 * MIN)]
    ]),
    orcaStates: new Map([
      ['cC-r1', state('working')], ['cW-r1', state('working')],
      ['cC-r2', state('working')], ['cW-r2', state('waiting', NOW - 5 * MIN)],
      ['cC-r3', state('working')], ['cW-r3', state('blocked', NOW - 2 * MIN)]
    ])
  })
}

test('shown run: picked run wins over the focused workspace', () => {
  const w = threeRuns()
  w.focusedWorkspaceId = 'repo::/ws1'
  w.pickedRunId = 'r2'
  assert.equal(buildSnapshot(w, NOW, OPTS).run?.id, 'r2')
  w.pickedRunId = 'gone'
  assert.equal(buildSnapshot(w, NOW, OPTS).run?.id, 'r1')
})

test('shown run: focused workspace\'s run, else newest waitingSince, else most recent activity', () => {
  const w = threeRuns()
  w.focusedWorkspaceId = 'repo::/ws2'
  assert.equal(buildSnapshot(w, NOW, OPTS).run?.id, 'r2')
  w.focusedWorkspaceId = 'repo::/elsewhere'
  const s = buildSnapshot(w, NOW, OPTS)
  assert.equal(s.run?.id, 'r3')
  assert.equal(agent(s.run!.agents, 'd:dr3').waitingSince, NOW - 2 * MIN)
  w.orcaStates.set('cW-r2', state('working'))
  w.orcaStates.set('cW-r3', state('working'))
  assert.equal(buildSnapshot(w, NOW, OPTS).run?.id, 'r1')
  w.focusedWorkspaceId = null
  assert.equal(buildSnapshot(w, NOW, OPTS).run?.id, 'r1')
})

test('no live run: run is null and runs is empty', () => {
  const w = oneWorker({ taskStatus: 'completed', dispatchStatus: 'completed' })
  const s = buildSnapshot(w, NOW, { ...OPTS, cliFound: false })
  assert.deepEqual([s.at, s.run, s.runs, s.cliFound, s.sendSupported, s.error], [NOW, null, [], false, true, null])
})

test('runs list puts Needs-you runs first', () => {
  const w = threeRuns()
  w.orcaStates.set('cW-r3', state('working'))
  const s = buildSnapshot(w, NOW, OPTS)
  assert.deepEqual(s.runs.map((r) => [r.id, r.waitingCount, r.workingCount]), [['r2', 1, 0], ['r1', 0, 2], ['r3', 0, 0]])
  assert.equal(s.runs[0].objective, 'Objective r2')
  assert.equal(s.runs[0].tokens, 2000)
})

test('a /clear\'d session sums usage over both transcripts and takes the step from the newer', () => {
  const w = oneWorker()
  w.sessions.set('s-A', session('s-A', ['cA1', 'cA2'])[1])
  w.transcripts.set('cA1', tx('Sonnet', NOW - 30 * MIN, { step: 'Old step', ask: { toolUseId: 'q', text: 'Old question' } }, 4000))
  w.transcripts.set('cA2', tx('Opus', NOW - 10_000, { step: 'New step' }, 1000))
  // The cleared transcript's state is stale; the newer Claude session's state wins.
  w.orcaStates.set('cA1', state('waiting', NOW - 40 * MIN))
  w.orcaStates.set('cA2', state('working', NOW - 5 * MIN))
  const a = agent(buildSnapshot(w, NOW, OPTS).run!.agents, 'd:A')
  assert.equal(a.tokens, 5000)
  assert.equal(a.step, 'New step')
  assert.equal(a.model, 'Opus')
  assert.equal(a.status, 'working')
  assert.equal(a.ask, null)
})

test('totals: byModel ordered Opus, Sonnet, Haiku; rate sums only Working agents', () => {
  const w = world({
    runs: [runRow('r1', 'sC')],
    tasks: [task('t-A', 'r1', 'a'), task('t-B', 'r1', 'b'), task('t-C', 'r1', 'c')],
    dispatches: [dispatch('A', 'r1', 1), dispatch('B', 'r1', 2), dispatch('C', 'r1', 3, { status: 'completed', completedAt: NOW - MIN })],
    sessions: new Map([session('sC', ['cC']), session('s-A', ['cA']), session('s-B', ['cB']), session('s-C', ['cC2'])]),
    transcripts: new Map([
      ['cC', tx('Fable', NOW - 10_000, {}, 500)],
      ['cA', tx('Haiku', NOW - 10_000, {}, 3000)],
      ['cB', tx('Sonnet', NOW - 30_000, {}, 2000)],
      ['cC2', tx('Opus', NOW - 60_000, {}, 1000)]
    ]),
    orcaStates: new Map([['cC', state('working')], ['cA', state('working')], ['cB', state('working')], ['cC2', state('done')]])
  })
  const run = buildSnapshot(w, NOW, OPTS).run!
  assert.deepEqual(run.byModel, [{ model: 'Opus', tokens: 1000 }, { model: 'Sonnet', tokens: 2000 }, { model: 'Haiku', tokens: 3000 }, { model: 'Fable', tokens: 500 }])
  assert.equal(run.tokens, 6500)
  assert.equal(agent(run.agents, 'd:C').status, 'done')
  assert.ok(agent(run.agents, 'd:C').rateKPerMin > 0)
  // 120 s window, per minute: (500 + 3000 + 2000) / 1000 / 2; the done agent's 1000 is left out.
  assert.equal(run.rateKPerMin, 2.75)
  assert.ok(run.costUsd !== null && run.costUsd > 0)
})

test('agent times, cache hit and cost come from dispatches and usage', () => {
  const w = oneWorker({ lastAt: NOW - 10_000 })
  w.dispatches = [
    dispatch('A', 'r1', 1, { status: 'completed', completedAt: T0 + 20 * MIN }),
    dispatch('B', 'r1', 30, { followUpOfDispatchId: 'A', assigneeOrcaSessionId: 's-A', completedAt: null })
  ]
  w.transcripts.set('cA', { ...tx('Sonnet', NOW - 10_000), usage: { Sonnet: { input: 100, output: 200, cacheRead: 700, cacheCreation: 200 } } })
  const a = agent(buildSnapshot(w, NOW, OPTS).run!.agents, 'd:A')
  assert.deepEqual([a.startedAt, a.queuedMs, a.endedAt, a.dispatchId], [T0 + MIN + 30_000, 30_000, null, 'B'])
  assert.deepEqual([a.tokens, a.cacheRead, a.cacheHitPct], [500, 700, 70])
  assert.equal(a.costUsd, (100 * 2 + 200 * 10 + 700 * 0.1 + 200 * 4) / 1e6)
  const c = agent(buildSnapshot(w, NOW, OPTS).run!.agents, 'c:r1')
  assert.equal(c.startedAt, T0)
})

test('a finished subagent does not keep its parent Working', () => {
  const w = oneWorker({ lastAt: NOW - 10 * MIN })
  w.orcaStates.set('cA', state('working'))
  w.subagents.set('cA', [{ agentId: 'x', agentType: 'Explore', description: 'search', toolUseId: 'tu-x', spawnDepth: 1, finished: true, lastWriteAt: null }])
  w.transcripts.set('sub:x', tx('Haiku', NOW - 30_000))
  const agents = buildSnapshot(w, NOW, OPTS).run!.agents
  assert.equal(agent(agents, 's:x').status, 'done')
  assert.equal(agent(agents, 's:x').endedAt, NOW - 30_000)
  assert.equal(agent(agents, 'd:A').status, 'quiet')
})

test('a nested subagent fails on an errored tool result in its spawning subagent\'s transcript', () => {
  const w = oneWorker({ lastAt: NOW - 10_000 })
  w.subagents.set('cA', [
    { agentId: 'x', agentType: 'Plan', description: 'planner', toolUseId: 'tu-x', spawnDepth: 1, finished: false, lastWriteAt: null },
    { agentId: 'y', agentType: 'Explore', description: 'search', toolUseId: 'tu-y', spawnDepth: 2, finished: false, lastWriteAt: null }
  ])
  w.transcripts.set('sub:x', tx('Opus', NOW - 10_000, { spawnedToolUseIds: ['tu-y'], erroredToolUseIds: ['tu-y'] }))
  w.transcripts.set('sub:y', tx('Haiku', NOW - 20_000))
  const agents = buildSnapshot(w, NOW, OPTS).run!.agents
  assert.deepEqual(agents.map((a) => [a.id, a.parentId, a.status]), [
    ['c:r1', null, 'working'], ['d:A', 'c:r1', 'working'], ['s:x', 'd:A', 'working'], ['s:y', 's:x', 'failed']
  ])
  assert.equal(agent(agents, 's:y').endedAt, NOW - 20_000)
})

test('an idle coordinator whose only active dispatch is superseded needs you', () => {
  const w = world({
    runs: [runRow('r1', 'sC')],
    tasks: [task('t-A', 'r1', 'first'), task('t-B', 'r1', 'second', 'completed')],
    dispatches: [
      dispatch('A', 'r1', 1, { assigneeOrcaSessionId: 'sX' }),
      dispatch('B', 'r1', 5, { assigneeOrcaSessionId: 'sX', status: 'completed', completedAt: NOW - MIN })
    ],
    sessions: new Map([session('sC', ['cC']), session('sX', ['cX'])]),
    transcripts: new Map([['cC', tx('Opus', NOW - 10_000)], ['cX', tx('Sonnet', NOW - MIN)]]),
    orcaStates: new Map([['cC', state('done')], ['cX', state('done')]])
  })
  const agents = buildSnapshot(w, NOW, OPTS).run!.agents
  assert.deepEqual(agents.map((a) => [a.id, a.status]), [['c:r1', 'needs'], ['d:A', 'done'], ['d:B', 'done']])
  assert.equal(agent(agents, 'c:r1').ask?.kind, 'idle')
  assert.equal(agent(agents, 'd:A').transcript, false)
})

test('a run with no tasks yet does not show its coordinator done', () => {
  const w = world({
    runs: [runRow('r1', 'sC')],
    sessions: new Map([session('sC', ['cC'])]),
    transcripts: new Map([['cC', tx('Opus', NOW - 10_000)]]),
    orcaStates: new Map([['cC', state('working')]])
  })
  assert.equal(buildSnapshot(w, NOW, OPTS).run!.agents[0].status, 'working')
})

// Mirrors the synthetic run in docs/design/mockups/RunsDropdown.dc.html. The mockup's api-export is
// Quiet next to a working subagent; the design's status table overrides that to Working.
test('snapshot of the mockup run has 9 agents in the mockup order', () => {
  const fresh = NOW - 10_000
  const sub = (agentId: string, description: string, finished: boolean): SubagentMeta =>
    ({ agentId, agentType: 'general-purpose', description, toolUseId: 'tu-' + agentId, spawnDepth: 1, finished, lastWriteAt: null })
  const names: Record<string, string> = { api: 'api-export', ui: 'ui-export-button', mig: 'migrations', seed: 'seed-data', docs: 'docs', e2e: 'e2e' }
  const order = ['api', 'ui', 'mig', 'seed', 'docs', 'e2e']
  const w = world({
    runs: [runRow('r1', 'sC', { objective: 'Order export to CSV' })],
    tasks: order.map((id) => task('t-' + id, 'r1', names[id], id === 'docs' ? 'completed' : id === 'e2e' ? 'failed' : 'dispatched')),
    dispatches: order.map((id, i) => dispatch(id, 'r1', i + 1, {
      creatorOrcaSessionId: id === 'seed' ? 's-mig' : 'sC',
      creatorDispatchId: id === 'seed' ? 'mig' : null,
      status: id === 'docs' ? 'completed' : id === 'e2e' ? 'failed' : 'dispatched'
    })),
    sessions: new Map([session('sC', ['cC'], true, 'repo::/main'), ...order.map((id) => session('s-' + id, ['c-' + id], true, 'repo::/wt-' + id))]),
    transcripts: new Map([
      ['cC', tx('Opus', fresh)],
      ['c-api', tx('Sonnet', NOW - 7 * MIN, { spawnedToolUseIds: ['tu-search', 'tu-rev'] })],
      ['sub:search', tx('Haiku', NOW - 50 * MIN)],
      ['sub:rev', tx('Opus', fresh, { step: 'Reading src/export/csv.ts' })],
      ['c-ui', tx('Sonnet', NOW - 5 * MIN)],
      ['c-mig', tx('Sonnet', NOW - MIN)],
      ['c-seed', tx('Haiku', fresh)],
      ['c-docs', tx('Haiku', NOW - 30 * MIN)],
      ['c-e2e', tx('Sonnet', NOW - 20 * MIN)]
    ]),
    subagents: new Map([['c-api', [sub('search', 'search', true), sub('rev', 'reviewer', false)]]]),
    orcaStates: new Map([
      ['cC', state('working')], ['c-api', state('working')], ['c-ui', state('blocked', NOW - 252_000)],
      ['c-mig', state('done')], ['c-seed', state('working')], ['c-docs', state('done')], ['c-e2e', state('done')]
    ]),
    approvals: [{ approvalId: 'ap1', dispatchId: 'ui', title: 'Bash', detail: 'pnpm add xlsx' }]
  })
  const run = buildSnapshot(w, NOW, OPTS).run!
  assert.deepEqual(run.agents.map((a) => [a.name, a.kind, a.depth, a.model, a.status]), [
    ['Coordinator', 'coordinator', 0, 'Opus', 'working'],
    ['api-export', 'worker', 1, 'Sonnet', 'working'],
    ['search', 'subagent', 2, 'Haiku', 'done'],
    ['reviewer', 'subagent', 2, 'Opus', 'working'],
    ['ui-export-button', 'worker', 1, 'Sonnet', 'needs'],
    ['migrations', 'worker', 1, 'Sonnet', 'blocked'],
    ['seed-data', 'worker', 2, 'Haiku', 'working'],
    ['docs', 'worker', 1, 'Haiku', 'done'],
    ['e2e', 'worker', 1, 'Sonnet', 'failed']
  ])
  assert.equal(agent(run.agents, 'd:api').step, 'Waiting for subagent reviewer')
  assert.equal(agent(run.agents, 'd:mig').step, 'Waiting for its worker seed-data')
  assert.deepEqual(agent(run.agents, 'd:ui').ask, { kind: 'permission', text: 'Bash: pnpm add xlsx', approvalId: 'ap1' })
  assert.equal(agent(run.agents, 'd:ui').waitingSince, NOW - 252_000)
  const rev = agent(run.agents, 's:rev')
  assert.deepEqual([rev.parentId, rev.workspaceId, rev.orcaSessionId, rev.dispatchId], ['d:api', 'repo::/wt-api', null, null])
  assert.equal(run.objective, 'Order export to CSV')
  assert.equal(run.waitingCount, 1)
  assert.equal(run.tokens, 9000)
})

// Live shape (run_133d101a04f8): the failed attempt on one chat, its retry on a new chat.
function retried(retryStatus: DispatchRow['status']): World {
  return world({
    runs: [runRow('r1', 'sC')],
    tasks: [task('t1', 'r1', 'stop target')],
    dispatches: [
      dispatch('A1', 'r1', 1, { taskId: 't1', status: 'failed', completedAt: T0 + 5 * MIN }),
      dispatch('A2', 'r1', 10, { taskId: 't1', status: retryStatus, retryOfDispatchId: 'A1' })
    ],
    sessions: new Map([session('sC', ['cC']), session('s-A1', ['cA1']), session('s-A2', ['cA2'])]),
    // The failed attempt's chat wrote last, so it must not supply the step or model.
    transcripts: new Map([['cC', tx('Opus', NOW - MIN)], ['cA1', tx('Haiku', NOW, { usage: { Haiku: { input: 500, output: 500, cacheRead: 400, cacheCreation: 0 } } })], ['cA2', tx('Sonnet', NOW - MIN, {}, 2000)]]),
    orcaStates: new Map([['cA1', state('done', NOW)], ['cA2', state('working')]])
  })
}

test('a retry folds the failed attempt into one row with the retry\'s status', () => {
  for (const [status, shown] of [['completed', 'done'], ['dispatched', 'working']] as const) {
    const agents = buildSnapshot(retried(status), NOW, OPTS).run!.agents
    const workers = agents.filter((a) => a.kind === 'worker')
    assert.equal(workers.length, 1, status)
    const w = workers[0]
    assert.deepEqual([w.id, w.dispatchId, w.status, w.orcaSessionId], ['d:A1', 'A2', shown, 's-A2'], status)
    assert.deepEqual([w.model, w.step], ['Sonnet', 'Step at ' + (NOW - MIN)], status)
    assert.deepEqual([w.tokens, w.cacheRead], [3000, 400], status) // both attempts' usage
    assert.ok(!agents.some((a) => a.status === 'failed'), status)
  }
})

test('a retry back on its first chat counts that chat\'s tokens once', () => {
  const w = world({
    runs: [runRow('r1', 'sC')],
    tasks: [task('t1', 'r1', 'flaky')],
    dispatches: [
      dispatch('A1', 'r1', 1, { taskId: 't1', assigneeOrcaSessionId: 's1', status: 'failed', completedAt: T0 + 5 * MIN }),
      dispatch('A2', 'r1', 6, { taskId: 't1', assigneeOrcaSessionId: 's2', status: 'failed', completedAt: T0 + 9 * MIN, retryOfDispatchId: 'A1' }),
      dispatch('A3', 'r1', 10, { taskId: 't1', assigneeOrcaSessionId: 's1', retryOfDispatchId: 'A2' })
    ],
    sessions: new Map([session('sC', ['cC']), session('s1', ['c1']), session('s2', ['c2'])]),
    transcripts: new Map([['cC', tx('Opus', NOW - MIN)], ['c1', tx('Sonnet', NOW - MIN, {}, 1000)], ['c2', tx('Sonnet', NOW - 20 * MIN, {}, 2000)]])
  })
  const workers = buildSnapshot(w, NOW, OPTS).run!.agents.filter((a) => a.kind === 'worker')
  assert.deepEqual(workers.map((a) => [a.id, a.tokens]), [['d:A1', 3000]])
})

test('the run view carries its activity and each agent its last output time', () => {
  const lastAt = NOW - 10 * MIN
  const run = buildSnapshot(oneWorker({ lastAt }), NOW, OPTS).run!
  assert.equal(agent(run.agents, 'd:A').lastOutputAt, lastAt)
  assert.deepEqual(run.activity.map((e) => [e.kind, e.name, e.agentId]), [
    ['quiet', 'Coordinator', 'c:r1'],
    ['quiet', 'api-export', 'd:A'],
    ['dispatched', 'api-export', 'd:A'],
  ])
  assert.equal(run.activity[0].at, lastAt + OPTS.quietMin * MIN)
})

// Ad-hoc: chat sT in worktree top, chat sK in its child worktree; no orchestration run.
function adhocWorld(over: { rootState?: OrcaState['state']; childState?: OrcaState['state']; lastAt?: number } = {}): World {
  const lastAt = over.lastAt ?? NOW - MIN
  return world({
    worktrees: [
      { id: 'r::/w/top', name: 'top', parentId: null, orchestrationRunId: null, createdBy: null },
      { id: 'r::/w/child', name: 'child', parentId: 'r::/w/top', orchestrationRunId: null, createdBy: null }
    ],
    sessions: new Map([session('sT', ['cT'], true, 'r::/w/top'), session('sK', ['cK'], true, 'r::/w/child')]),
    transcripts: new Map([['cT', tx('Opus', lastAt - 10 * MIN)], ['cK', tx('Sonnet', lastAt)]]),
    orcaStates: new Map([['cT', state(over.rootState ?? 'done')], ['cK', state(over.childState ?? 'working')]])
  })
}

test('ad-hoc: a chat with a live chat in a child worktree is a run of sessions', () => {
  const s = buildSnapshot({ ...adhocWorld(), focusedWorkspaceId: 'r::/w/top' }, NOW, OPTS)
  assert.deepEqual(s.runs.map((r) => [r.id, r.objective, r.adhoc, r.workingCount]), [['adhoc:r::/w/top', 'top', true, 1]])
  const run = s.run!
  assert.equal(run.adhoc, true)
  assert.deepEqual(run.agents.map((a) => [a.id, a.kind, a.name, a.parentId, a.status]), [
    ['o:sT', 'session', 'top', null, 'blocked'],
    ['o:sK', 'session', 'child', 'o:sT', 'working']
  ])
  assert.equal(agent(run.agents, 'o:sT').step, 'Waiting for its session child')
  assert.equal(agent(run.agents, 'o:sK').workspaceId, 'r::/w/child')
  assert.equal(run.tokens, 2000)
})

test('ad-hoc: an idle session with nothing live below is done; Orca waiting is Needs you', () => {
  const s = buildSnapshot(adhocWorld({ childState: 'waiting' }), NOW, OPTS)
  assert.equal(agent(s.run!.agents, 'o:sK').status, 'needs')
  const idle = buildSnapshot(adhocWorld({ childState: 'done' }), NOW, OPTS)
  assert.deepEqual(idle.run!.agents.map((a) => a.status), ['done', 'done'])
})

test('ad-hoc: idle chats with no output in the last hour are not live; a busy one is', () => {
  assert.deepEqual(buildSnapshot(adhocWorld({ childState: 'done', lastAt: NOW - 2 * 60 * MIN }), NOW, OPTS).runs, [])
  assert.equal(buildSnapshot(adhocWorld({ childState: 'working', lastAt: NOW - 2 * 60 * MIN }), NOW, OPTS).runs.length, 1)
})

test('orchestration runs are not ad-hoc', () => {
  const s = buildSnapshot({ ...oneWorker({ lastAt: NOW - MIN }) }, NOW, OPTS)
  assert.deepEqual(s.runs.map((r) => r.adhoc), [false])
  assert.equal(s.run!.adhoc, false)
  assert.equal(s.run!.allowedActions, null)
})

test('an ad-hoc run allows only Open chat and Read output', () => {
  assert.deepEqual(buildSnapshot(adhocWorld(), NOW, OPTS).run!.allowedActions, ['openChat', 'readOutput'])
})

test('liveRuns gives each live run the row it is built on; an ad-hoc run\'s stands its root chat as coordinator', () => {
  const w = oneWorker({ lastAt: NOW - MIN })
  const a = adhocWorld()
  const runs = liveRuns({ ...a, runs: w.runs, tasks: w.tasks, dispatches: w.dispatches, sessions: new Map([...w.sessions, ...a.sessions]), transcripts: new Map([...w.transcripts, ...a.transcripts]) }, NOW)
  assert.deepEqual(runs.map(({ row, adhoc }) => [row.id, row.coordinatorOrcaSessionId, adhoc?.id ?? null]), [
    ['r1', 'sC', null],
    ['adhoc:r::/w/top', 'sT', 'adhoc:r::/w/top']
  ])
})

// An ad-hoc run's transcripts are read only once it is live; before that, only Orca state and the
// file's last write tell.
test('transcriptSessions: every run\'s chats, and the members of ad-hoc runs that are live', () => {
  const idle = { ...adhocWorld({ childState: 'done' }), transcripts: new Map<string, TranscriptSummary>() }
  const old = NOW - 2 * 60 * MIN
  const ended = oneWorker({ coordinatorOpen: false, taskStatus: 'completed', dispatchStatus: 'completed', lastAt: old })
  const w = { ...idle, runs: ended.runs, dispatches: ended.dispatches }
  assert.deepEqual([...transcriptSessions(w, NOW, { lastWrite: () => old })].sort(), ['s-A', 'sC'])
  assert.deepEqual([...transcriptSessions(w, NOW, { lastWrite: (id) => (id === 'sK' ? NOW - MIN : null) })].sort(), ['s-A', 'sC', 'sK', 'sT'])
  const busy = { ...w, orcaStates: new Map([['cK', state('working')]]) }
  assert.deepEqual([...transcriptSessions(busy, NOW, { lastWrite: () => null })].sort(), ['s-A', 'sC', 'sK', 'sT'])
})

test("focusing a coordinator's worktree shows its run, not an ad-hoc run there", () => {
  const w = adhocWorld()
  const s = buildSnapshot({
    ...w,
    runs: [runRow('r1', 'sC')],
    tasks: [task('t-A', 'r1', 'api-export')],
    dispatches: [dispatch('A', 'r1', 1)],
    sessions: new Map([...w.sessions, session('sC', ['cC'], true, 'r::/w/top'), session('s-A', ['cA'])]),
    transcripts: new Map([...w.transcripts, ['cC', tx('Opus', NOW - 30 * MIN)], ['cA', tx('Sonnet', NOW - 30 * MIN)]]),
    focusedWorkspaceId: 'r::/w/top'
  }, NOW, OPTS)
  assert.deepEqual(s.runs.map((r) => r.id).sort(), ['adhoc:r::/w/top', 'r1'])
  assert.equal(s.run!.id, 'r1')
})

test('ad-hoc runs carry an activity feed from their sessions', () => {
  const run = buildSnapshot(adhocWorld({ childState: 'waiting' }), NOW, OPTS).run!
  assert.deepEqual(run.activity, [{ at: NOW - 20 * MIN, kind: 'needs', name: 'child', agentId: 'o:sK' }])
  assert.equal(agent(run.agents, 'o:sK').lastOutputAt, NOW - MIN)
})

// A plain chat sP (claude cP) in a folder workspace, with one subagent x; no run and no lineage.
const subMeta = (finished: boolean, lastWriteAt: number | null): SubagentMeta =>
  ({ agentId: 'x', agentType: 'search', description: 'iDoklad API', toolUseId: 'tu-x', spawnDepth: 1, finished, lastWriteAt })
function subagentWorld(meta: SubagentMeta, over: { open?: boolean; chatState?: OrcaState['state'] } = {}): World {
  const [id, info] = session('sP', ['cP'], over.open ?? true, 'folder:chats')
  return world({
    sessions: new Map([[id, { ...info, title: 'Invoice bot' }]]),
    subagents: new Map([['cP', [meta]]]),
    transcripts: new Map([['cP', tx('Opus', NOW - 12 * MIN)], ['sub:x', tx('Haiku', meta.lastWriteAt ?? NOW - 60 * MIN)]]),
    orcaStates: new Map([['cP', state(over.chatState ?? 'done')]])
  })
}
const runIds = (w: World, tailMin = 10) => buildSnapshot(w, NOW, { ...OPTS, subagentTailMin: tailMin }).runs.map((r) => r.id)

test('subagent run: a chat with a running subagent is an ad-hoc run of the chat and its subagents', () => {
  const s = buildSnapshot(subagentWorld(subMeta(false, NOW - MIN)), NOW, OPTS)
  assert.deepEqual(s.runs.map((r) => [r.id, r.objective, r.adhoc]), [['adhoc:session:sP', 'Invoice bot', true]])
  assert.deepEqual(s.run!.allowedActions, ['openChat', 'readOutput'])
  assert.deepEqual(s.run!.agents.map((a) => [a.id, a.kind, a.name, a.parentId, a.status]), [
    ['o:sP', 'session', 'Invoice bot', null, 'working'],
    ['s:x', 'subagent', 'iDoklad API', 'o:sP', 'working']
  ])
  assert.equal(s.run!.agents[0].step, 'Waiting for subagent iDoklad API')
})

test('subagent run: it stays for the tail after the last subagent finished, then goes', () => {
  assert.deepEqual(runIds(subagentWorld(subMeta(true, NOW - 9 * MIN))), ['adhoc:session:sP'])
  assert.deepEqual(runIds(subagentWorld(subMeta(true, NOW - 11 * MIN))), [])
  assert.deepEqual(runIds(subagentWorld(subMeta(true, NOW - 11 * MIN)), 15), ['adhoc:session:sP'])
  const tail = buildSnapshot(subagentWorld(subMeta(true, NOW - 9 * MIN)), NOW, OPTS).run!
  assert.deepEqual(tail.agents.map((a) => a.status), ['done', 'done'])
})

test('subagent run: a chat whose subagents finished long ago, or whose chat is closed, does not show', () => {
  assert.deepEqual(runIds(subagentWorld(subMeta(true, NOW - 2 * 60 * MIN), { chatState: 'working' })), [])
  // A meta that never says finished counts as running only while its transcript was written within the hour.
  assert.deepEqual(runIds(subagentWorld(subMeta(false, NOW - 50 * MIN))), ['adhoc:session:sP'])
  assert.deepEqual(runIds(subagentWorld(subMeta(false, NOW - 2 * 60 * MIN))), [])
  assert.deepEqual(runIds(subagentWorld(subMeta(false, NOW - MIN), { open: false })), [])
})

test('subagent run: a session in a live orchestration run is not counted again', () => {
  const run = oneWorker({ lastAt: NOW - MIN })
  for (const sid of ['sC', 's-A']) {
    const cid = run.sessions.get(sid)!.claudeSessionIds[0]
    const w = { ...run, subagents: new Map([[cid, [subMeta(false, NOW - MIN)]]]) }
    assert.deepEqual(runIds(w), ['r1'], sid)
  }
})

test('subagent run: a lineage run member with subagents stays in its lineage run, which they keep live', () => {
  const lineage = adhocWorld({ childState: 'done', lastAt: NOW - 2 * 60 * MIN })
  assert.deepEqual(runIds(lineage), [])
  const w = { ...lineage, subagents: new Map([['cT', [subMeta(false, NOW - MIN)]]]) }
  const s = buildSnapshot(w, NOW, OPTS)
  assert.deepEqual(s.runs.map((r) => r.id), ['adhoc:r::/w/top'])
  assert.deepEqual(s.run!.agents.map((a) => [a.id, a.parentId]), [['o:sT', null], ['o:sK', 'o:sT'], ['s:x', 'o:sT']])
})

test('transcriptSessions: a chat that is a subagent run is read', () => {
  const w = { ...subagentWorld(subMeta(false, NOW - MIN)), transcripts: new Map<string, TranscriptSummary>() }
  assert.deepEqual([...transcriptSessions(w, NOW, {})], ['sP'])
  assert.deepEqual([...transcriptSessions(subagentWorld(subMeta(true, NOW - 11 * MIN)), NOW, {})], [])
})
