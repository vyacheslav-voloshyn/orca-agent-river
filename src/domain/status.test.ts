import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deriveStatus } from './status.ts'
import type { StatusInput } from './status.ts'

const NOW = Date.UTC(2026, 10, 27, 12)
const MIN = 60_000

function input(over: Partial<StatusInput> = {}): StatusInput {
  return {
    kind: 'worker',
    dispatchStatus: 'dispatched',
    superseded: false,
    subagentFinished: null, subagentErrored: false,
    orca: { state: 'working', since: NOW - 10 * MIN },
    approval: null, gate: null, gateResolvable: false, openQuestion: false,
    ask: null,
    liveChildWorkers: [],
    runDone: false,
    runHasOpenTasks: true,
    startedAt: NOW - 20 * MIN, lastOutputAt: NOW - 10_000,
    liveSubagents: [],
    step: 'Running pnpm test', now: NOW, quietMin: 3,
    ...over
  }
}

const coordinator = (over: Partial<StatusInput> = {}) =>
  input({ kind: 'coordinator', dispatchStatus: null, ...over })

test('failed or circuit_broken dispatch is Failed, even with a permission prompt open', () => {
  const approval = { approvalId: 'a1', dispatchId: 'd1', title: 'Bash', detail: 'rm -rf dist' }
  for (const dispatchStatus of ['failed', 'circuit_broken'] as const) {
    const r = deriveStatus(input({ dispatchStatus, orca: { state: 'blocked', since: NOW }, approval }))
    assert.equal(r.status, 'failed')
    assert.equal(r.ask, null)
  }
})

test('errored subagent is Failed', () => {
  const r = deriveStatus(input({ kind: 'subagent', dispatchStatus: null, orca: null, subagentFinished: true, subagentErrored: true }))
  assert.equal(r.status, 'failed')
})

test('completed dispatch, finished subagent and superseded node are Done', () => {
  assert.equal(deriveStatus(input({ dispatchStatus: 'completed' })).status, 'done')
  assert.equal(deriveStatus(input({ kind: 'subagent', dispatchStatus: null, orca: null, subagentFinished: true })).status, 'done')
  assert.equal(deriveStatus(input({ superseded: true })).status, 'done')
})

test('coordinator of a finished run is Done although Orca says done', () => {
  const r = deriveStatus(coordinator({ orca: { state: 'done', since: NOW }, runDone: true, runHasOpenTasks: false }))
  assert.equal(r.status, 'done')
  assert.equal(r.ask, null)
})

test('Orca blocked with an approval is Needs you with the permission ask and approval id', () => {
  const approval = { approvalId: 'a1', dispatchId: 'd1', title: 'Bash', detail: 'rm -rf dist' }
  const r = deriveStatus(input({ orca: { state: 'blocked', since: NOW }, approval }))
  assert.equal(r.status, 'needs')
  assert.deepEqual(r.ask, { kind: 'permission', text: 'Bash: rm -rf dist', approvalId: 'a1' })
  assert.equal(r.step, 'Bash: rm -rf dist')
})

test('Orca blocked without an approval row asks for permission with no approval id', () => {
  const r = deriveStatus(input({ orca: { state: 'blocked', since: NOW } }))
  assert.equal(r.status, 'needs')
  assert.deepEqual(r.ask, { kind: 'permission', text: 'Asks for permission', approvalId: null })
})

test('Orca waiting with an AskUserQuestion is Needs you with the question', () => {
  const r = deriveStatus(input({ orca: { state: 'waiting', since: NOW }, ask: 'Ship the CSV export now?' }))
  assert.equal(r.status, 'needs')
  assert.deepEqual(r.ask, { kind: 'question', text: 'Ship the CSV export now?' })
})

test('pending gate is Needs you with its options while Orca says working', () => {
  const gate = { id: 'g1', runId: 'r1', taskId: 't1', question: 'Merge now?', options: ['yes', 'no'], status: 'pending' as const }
  const r = deriveStatus(input({ gate }))
  assert.equal(r.status, 'needs')
  assert.deepEqual(r.ask, { kind: 'gate', gateId: 'g1', text: 'Merge now?', options: ['yes', 'no'], resolvable: false })
  assert.deepEqual(deriveStatus(input({ gate, gateResolvable: true })).ask, { kind: 'gate', gateId: 'g1', text: 'Merge now?', options: ['yes', 'no'], resolvable: true })
})

// Orca opens a gate on a task only once its worker is no longer active.
test('pending gate wins over a stopped, failed or finished dispatch, not over a superseded one', () => {
  const gate = { id: 'g1', runId: 'r1', taskId: 't1', question: 'Quote all?', options: ['yes', 'no'], status: 'pending' as const }
  for (const dispatchStatus of ['failed', 'circuit_broken', 'completed'] as const) {
    const r = deriveStatus(input({ dispatchStatus, gate, orca: { state: 'done', since: NOW } }))
    assert.equal(r.status, 'needs', dispatchStatus)
    assert.equal(r.ask?.kind, 'gate')
  }
  assert.equal(deriveStatus(input({ dispatchStatus: 'completed', gate, superseded: true })).status, 'done')
  assert.equal(deriveStatus(input({ dispatchStatus: 'failed', gate: { ...gate, status: 'resolved' } })).status, 'failed')
})

test('idle coordinator with no live worker and open tasks is Needs you (idle ask)', () => {
  const r = deriveStatus(coordinator({ orca: { state: 'done', since: NOW }, step: 'Should I start the import task?' }))
  assert.equal(r.status, 'needs')
  assert.deepEqual(r.ask, { kind: 'idle', text: 'Should I start the import task?' })
})

test('idle worker with no children is not Needs you', () => {
  const r = deriveStatus(input({ orca: { state: 'done', since: NOW } }))
  assert.equal(r.status, 'working')
  assert.equal(r.ask, null)
})

test('worker with an open question thread is Blocked, not Needs you', () => {
  const r = deriveStatus(input({ orca: { state: 'done', since: NOW }, openQuestion: true }))
  assert.equal(r.status, 'blocked')
  assert.equal(r.step, "Waiting for its coordinator's answer")
  assert.equal(r.ask, null)
})

test('idle worker with live child seed-data is Blocked: "Waiting for its worker seed-data"', () => {
  const r = deriveStatus(input({ orca: { state: 'done', since: NOW }, liveChildWorkers: ['seed-data'] }))
  assert.equal(r.status, 'blocked')
  assert.equal(r.step, 'Waiting for its worker seed-data')
})

test('idle coordinator with 3 live workers is Blocked: "Waiting for 3 workers"', () => {
  const r = deriveStatus(coordinator({ orca: { state: 'done', since: NOW }, liveChildWorkers: ['a', 'b', 'c'] }))
  assert.equal(r.status, 'blocked')
  assert.equal(r.step, 'Waiting for 3 workers')
})

test('no output for 7 min is Quiet 7 with "No output since Running pnpm test"', () => {
  const r = deriveStatus(input({ lastOutputAt: NOW - 7 * MIN - 20_000 }))
  assert.equal(r.status, 'quiet')
  assert.equal(r.quietMin, 7)
  assert.equal(r.step, 'No output since Running pnpm test')
})

test('2:59 without output is Working; 3:00 is Quiet 3', () => {
  const working = deriveStatus(input({ lastOutputAt: NOW - 3 * MIN + 1000 }))
  assert.equal(working.status, 'working')
  assert.equal(working.quietMin, null)
  assert.equal(working.step, 'Running pnpm test')
  const quiet = deriveStatus(input({ lastOutputAt: NOW - 3 * MIN }))
  assert.equal(quiet.status, 'quiet')
  assert.equal(quiet.quietMin, 3)
})

test('own transcript still 7 min while subagent reviewer wrote 30 s ago is Working: "Waiting for subagent reviewer"', () => {
  const r = deriveStatus(input({
    lastOutputAt: NOW - 7 * MIN,
    liveSubagents: [{ name: 'explorer', lastOutputAt: NOW - 2 * MIN }, { name: 'reviewer', lastOutputAt: NOW - 30_000 }]
  }))
  assert.equal(r.status, 'working')
  assert.equal(r.step, 'Waiting for subagent reviewer')
})

test('own still 7 min and live subagent still 5 min is Quiet 5', () => {
  const r = deriveStatus(input({ lastOutputAt: NOW - 7 * MIN, liveSubagents: [{ name: 'reviewer', lastOutputAt: NOW - 5 * MIN }] }))
  assert.equal(r.status, 'quiet')
  assert.equal(r.quietMin, 5)
})

test('a finished subagent\'s recent output does not keep its parent Working', () => {
  // A finished subagent is not passed in liveSubagents; only the parent's own clock counts.
  const r = deriveStatus(input({ lastOutputAt: NOW - 7 * MIN, liveSubagents: [] }))
  assert.equal(r.status, 'quiet')
  assert.equal(r.quietMin, 7)
})

test('no transcript yet: quiet clock runs from startedAt', () => {
  const quiet = deriveStatus(input({ lastOutputAt: null, step: null, startedAt: NOW - 4 * MIN }))
  assert.equal(quiet.status, 'quiet')
  assert.equal(quiet.quietMin, 4)
  assert.equal(quiet.step, 'No output yet')
  const unknown = deriveStatus(input({ lastOutputAt: null, step: null, startedAt: null }))
  assert.equal(unknown.status, 'working')
  assert.equal(unknown.quietMin, null)
})
