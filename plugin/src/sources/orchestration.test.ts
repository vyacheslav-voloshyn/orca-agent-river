import { test } from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { REQUIRED, openOrchestration, type OrchestrationReader } from './orchestration.ts'

const NOW = Date.UTC(2026, 10, 27, 12)

function fixture(drop: string[] = []): { path: string; db: DatabaseSync } {
  const path = join(mkdtempSync(join(tmpdir(), 'river-orch-')), 'orchestration.db')
  const db = new DatabaseSync(path)
  for (const [table, columns] of Object.entries(REQUIRED)) {
    const kept = columns.filter((c) => !drop.includes(`${table}.${c}`))
    db.exec(`CREATE TABLE ${table} (${kept.join(', ')})`)
  }
  return { path, db }
}

function insert(db: DatabaseSync, table: string, row: Record<string, unknown>): void {
  const keys = Object.keys(row)
  db.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`)
    .run(...(Object.values(row) as never[]))
}

function run(db: DatabaseSync, id: string, over: Record<string, unknown> = {}): void {
  insert(db, 'runs', {
    id, objective: `objective ${id}`, coordinator_handle: null,
    coordinator_orca_session_id: `coord-${id}`, coordinator_orca_session_id_generation: 1, consumer_generation: 1, legacy: 0,
    created_at: '2026-11-27 10:00:00', updated_at: '2026-11-27 11:00:00', ...over
  })
}

function dispatch(db: DatabaseSync, id: string, runId: string, status: string, over: Record<string, unknown> = {}): void {
  insert(db, 'dispatch_contexts', {
    id, run_id: runId, task_id: `task-${id}`, assignee_orca_session_id: null, creator_orca_session_id: null,
    creator_dispatch_id: null, follow_up_of_dispatch_id: null, retry_of_dispatch_id: null, status,
    created_at: '2026-11-27 10:00:00', dispatched_at: null, completed_at: null, ...over
  })
}

function open(path: string): OrchestrationReader {
  const opened = openOrchestration(path)
  assert.ok(opened.ok, JSON.stringify(!opened.ok && opened.error))
  return opened.reader
}

let sequence = 0
// Orca names each stop report sha256([dispatchId, 'approval:<id>[:closed|:refined]']), 24 hex digits.
function reportId(dispatchId: string, approvalId: string, kind = ''): string {
  const key = `approval:${approvalId}${kind && `:${kind}`}`
  return `msg_stop_${createHash('sha256').update(JSON.stringify([dispatchId, key])).digest('hex').slice(0, 24)}`
}

function stopReport(db: DatabaseSync, approval: ReturnType<typeof approvalOf>, kind = '', id = reportId(approval.worker.dispatchId, approval.approvalId, kind)): void {
  insert(db, 'messages', { id, payload: JSON.stringify({ approval }), sequence: ++sequence })
}

function approvalOf(approvalId: string, dispatchId: string, state: string, title = `title ${approvalId}`) {
  return {
    v: 1, approvalId, state, worker: { handle: 'h', dispatchId, taskId: 't' },
    summary: { title, detail: `detail ${approvalId}`, reason: null }, allowedActions: []
  }
}

test('schema check passes on the required columns', () => {
  const { path } = fixture()
  const opened = openOrchestration(path)
  assert.equal(opened.ok, true)
  if (opened.ok) opened.reader.close()
})

test('schema check names a dropped column: dispatch_contexts.follow_up_of_dispatch_id', () => {
  const { path } = fixture(['dispatch_contexts.follow_up_of_dispatch_id'])
  assert.deepEqual(openOrchestration(path), {
    ok: false,
    error: { kind: 'schema', db: 'orchestration.db', missing: ['dispatch_contexts.follow_up_of_dispatch_id'], orcaVersion: null }
  })
})

test('schema check names every column of a missing table', () => {
  const { path, db } = fixture()
  db.exec('DROP TABLE question_threads')
  const opened = openOrchestration(path)
  assert.equal(opened.ok, false)
  if (!opened.ok && opened.error.kind === 'schema') {
    assert.deepEqual(opened.error.missing, REQUIRED.question_threads.map((c) => `question_threads.${c}`))
  }
})

test('missing file returns an unreadable error, no throw', () => {
  const opened = openOrchestration(join(tmpdir(), 'river-no-such-dir', 'orchestration.db'))
  assert.equal(opened.ok, false)
  if (!opened.ok) {
    assert.equal(opened.error.kind, 'unreadable')
    assert.equal(opened.error.db, 'orchestration.db')
  }
})

test('rows map to domain rows with UTC timestamps', () => {
  const { path, db } = fixture()
  run(db, 'run_a', { coordinator_handle: 'term_1' })
  insert(db, 'tasks', { id: 'task_1', run_id: 'run_a', parent_id: null, task_title: null, display_name: 'Shown', status: 'dispatched', created_at: '2026-11-27 10:01:00', completed_at: null })
  dispatch(db, 'ctx_1', 'run_a', 'completed', {
    task_id: 'task_1', assignee_orca_session_id: 'w1', creator_orca_session_id: 'coord-run_a',
    creator_dispatch_id: 'ctx_0', follow_up_of_dispatch_id: 'ctx_f', retry_of_dispatch_id: 'ctx_r',
    created_at: '2026-11-27 10:02:00', dispatched_at: '2026-11-27 10:02:05', completed_at: '2026-11-27 10:30:00'
  })
  insert(db, 'decision_gates', { id: 'gate_1', run_id: 'run_a', task_id: 'task_1', question: 'Ship?', options: '["yes","no"]', status: 'pending' })
  insert(db, 'question_threads', { message_id: 'msg_q', run_id: 'run_a', dispatch_id: 'ctx_1', status: 'pending' })
  const reader = open(path)
  const world = reader.read(NOW)
  reader.close()
  assert.deepEqual(world.runs, [{
    id: 'run_a', objective: 'objective run_a', coordinatorOrcaSessionId: 'coord-run_a', coordinatorHandle: 'term_1',
    createdAt: Date.UTC(2026, 10, 27, 10), updatedAt: Date.UTC(2026, 10, 27, 11)
  }])
  assert.deepEqual(world.tasks, [{ id: 'task_1', runId: 'run_a', parentId: null, title: 'Shown', status: 'dispatched', createdAt: Date.UTC(2026, 10, 27, 10, 1), completedAt: null }])
  assert.deepEqual(world.dispatches, [{
    id: 'ctx_1', runId: 'run_a', taskId: 'task_1', assigneeOrcaSessionId: 'w1', creatorOrcaSessionId: 'coord-run_a',
    creatorDispatchId: 'ctx_0', followUpOfDispatchId: 'ctx_f', retryOfDispatchId: 'ctx_r', status: 'completed',
    createdAt: Date.UTC(2026, 10, 27, 10, 2), dispatchedAt: Date.UTC(2026, 10, 27, 10, 2, 5), completedAt: Date.UTC(2026, 10, 27, 10, 30)
  }])
  assert.deepEqual(world.gates, [{ id: 'gate_1', runId: 'run_a', taskId: 'task_1', question: 'Ship?', options: ['yes', 'no'], status: 'pending', createdAt: null, resolvedAt: null }])
  assert.deepEqual(world.questions, [{ messageId: 'msg_q', runId: 'run_a', dispatchId: 'ctx_1', status: 'pending' }])
})

test('task title prefers task_title over display_name', () => {
  const { path, db } = fixture()
  run(db, 'run_a')
  insert(db, 'tasks', { id: 'task_1', run_id: 'run_a', parent_id: 'task_0', task_title: 'Title', display_name: 'Shown', status: 'completed', created_at: '2026-11-27 10:01:00', completed_at: '2026-11-27 10:05:00' })
  const reader = open(path)
  const [task] = reader.read(NOW).tasks
  reader.close()
  assert.equal(task.title, 'Title')
  assert.equal(task.parentId, 'task_0')
})

test('coordinator id is null when its generation differs from consumer_generation', () => {
  const { path, db } = fixture()
  run(db, 'run_ok')
  run(db, 'run_stale', { coordinator_orca_session_id_generation: 1, consumer_generation: 2 })
  run(db, 'run_null_generation', { coordinator_orca_session_id_generation: null })
  run(db, 'run_null_id', { coordinator_orca_session_id: null })
  const reader = open(path)
  const ids = Object.fromEntries(reader.read(NOW).runs.map((r) => [r.id, r.coordinatorOrcaSessionId]))
  reader.close()
  assert.deepEqual(ids, { run_ok: 'coord-run_ok', run_stale: null, run_null_generation: null, run_null_id: null })
})

// Live shape: run_32cdf1ddd958 and its successor run_ce879f4d1906 both named chat e449f9b5 at a current generation.
test('a chat coordinates only its newest bound run, as Orca\'s run-current decides', () => {
  const { path, db } = fixture()
  const old = { created_at: '2026-11-20 10:00:00', updated_at: '2026-11-20 10:00:00' }
  run(db, 'run_first', { coordinator_orca_session_id: 'chat1' })
  run(db, 'run_second', { coordinator_orca_session_id: 'chat1' })
  // A newer run takes the chat even when it is too old to be read itself.
  run(db, 'run_taken_by_unread', { coordinator_orca_session_id: 'chat2' })
  run(db, 'run_unread', { ...old, coordinator_orca_session_id: 'chat2' })
  // A newer run at a stale generation, or a legacy run, binds nothing.
  run(db, 'run_kept_over_stale', { coordinator_orca_session_id: 'chat3' })
  run(db, 'run_stale', { coordinator_orca_session_id: 'chat3', coordinator_orca_session_id_generation: 1, consumer_generation: 2 })
  run(db, 'run_kept_over_legacy', { coordinator_orca_session_id: 'chat4' })
  run(db, 'run_legacy', { coordinator_orca_session_id: 'chat4', legacy: 1 })
  const reader = open(path)
  const ids = Object.fromEntries(reader.read(NOW).runs.map((r) => [r.id, r.coordinatorOrcaSessionId]))
  reader.close()
  assert.deepEqual(ids, {
    run_first: null, run_second: 'chat1', run_taken_by_unread: null,
    run_kept_over_stale: 'chat3', run_stale: null, run_kept_over_legacy: 'chat4', run_legacy: null
  })
})

test('loads recent runs and old runs that still hold work, and never run_unbound', () => {
  const { path, db } = fixture()
  const old = { created_at: '2026-11-20 10:00:00', updated_at: '2026-11-20 10:00:00' }
  run(db, 'run_recent')
  run(db, 'run_old_done', old)
  dispatch(db, 'ctx_done', 'run_old_done', 'completed')
  insert(db, 'tasks', { id: 'task_done', run_id: 'run_old_done', parent_id: null, task_title: 't', display_name: null, status: 'completed', created_at: '2026-11-20 10:00:00', completed_at: '2026-11-20 11:00:00' })
  run(db, 'run_old_dispatch', old)
  dispatch(db, 'ctx_live', 'run_old_dispatch', 'dispatched')
  run(db, 'run_old_task', old)
  insert(db, 'tasks', { id: 'task_ready', run_id: 'run_old_task', parent_id: null, task_title: 't', display_name: null, status: 'ready', created_at: '2026-11-20 10:00:00', completed_at: null })
  run(db, 'run_unbound', { objective: 'Mail from terminals in no Run', coordinator_orca_session_id: null })
  const reader = open(path)
  const world = reader.read(NOW)
  reader.close()
  assert.deepEqual(world.runs.map((r) => r.id).sort(), ['run_old_dispatch', 'run_old_task', 'run_recent'])
  assert.deepEqual(world.dispatches.map((d) => d.id), ['ctx_live'])
  assert.deepEqual(world.tasks.map((t) => t.id), ['task_ready'])
})

test('only open approvals of active dispatches, newest per approval id', () => {
  const { path, db } = fixture()
  run(db, 'run_a')
  dispatch(db, 'ctx_live', 'run_a', 'dispatched')
  dispatch(db, 'ctx_pending', 'run_a', 'pending')
  dispatch(db, 'ctx_done', 'run_a', 'completed')
  stopReport(db, approvalOf('apr_open', 'ctx_live', 'open', 'old title'))
  stopReport(db, approvalOf('apr_open', 'ctx_live', 'open', 'refined title'), 'refined')
  stopReport(db, approvalOf('apr_answered', 'ctx_live', 'open'))
  stopReport(db, approvalOf('apr_answered', 'ctx_live', 'answered'), 'closed')
  stopReport(db, approvalOf('apr_pending', 'ctx_pending', 'open'))
  stopReport(db, approvalOf('apr_ended', 'ctx_done', 'open'))
  stopReport(db, approvalOf('apr_forged', 'ctx_live', 'open'), '', 'msg_other_7')
  // A report id derived from another dispatch: the payload's dispatch is not the one Orca named.
  stopReport(db, approvalOf('apr_moved', 'ctx_live', 'open'), '', reportId('ctx_other', 'apr_moved'))
  // A later row for apr_pending whose id does not match must not shadow the real report.
  stopReport(db, approvalOf('apr_pending', 'ctx_pending', 'answered'), '', 'msg_stop_000000000000000000000000')
  insert(db, 'messages', { id: 'msg_stop_broken', payload: '{"approval": {broken', sequence: ++sequence })
  insert(db, 'messages', { id: 'msg_stop_null', payload: null, sequence: ++sequence })
  const reader = open(path)
  const approvals = reader.read(NOW).approvals
  reader.close()
  assert.deepEqual(approvals.sort((a, b) => a.approvalId.localeCompare(b.approvalId)), [
    { approvalId: 'apr_open', dispatchId: 'ctx_live', title: 'refined title', detail: 'detail apr_open' },
    { approvalId: 'apr_pending', dispatchId: 'ctx_pending', title: 'title apr_pending', detail: 'detail apr_pending' }
  ])
})

test('gate times are read when the table has them', () => {
  const { path, db } = fixture()
  db.exec('ALTER TABLE decision_gates ADD COLUMN created_at')
  db.exec('ALTER TABLE decision_gates ADD COLUMN resolved_at')
  run(db, 'run_a')
  insert(db, 'decision_gates', {
    id: 'gate_1', run_id: 'run_a', task_id: 't', question: 'q', options: '[]', status: 'resolved',
    created_at: '2026-11-27 10:05:00', resolved_at: '2026-11-27 10:07:00'
  })
  const reader = open(path)
  const [gate] = reader.read(NOW).gates
  reader.close()
  assert.equal(gate.createdAt, Date.UTC(2026, 10, 27, 10, 5))
  assert.equal(gate.resolvedAt, Date.UTC(2026, 10, 27, 10, 7))
})

test('malformed gate options read as []', () => {
  const { path, db } = fixture()
  run(db, 'run_a')
  insert(db, 'decision_gates', { id: 'gate_bad', run_id: 'run_a', task_id: 't', question: 'q', options: 'not json', status: 'pending' })
  insert(db, 'decision_gates', { id: 'gate_obj', run_id: 'run_a', task_id: 't', question: 'q', options: '{"a":1}', status: 'pending' })
  insert(db, 'decision_gates', { id: 'gate_mixed', run_id: 'run_a', task_id: 't', question: 'q', options: '["yes",2]', status: 'pending' })
  const reader = open(path)
  const options = Object.fromEntries(reader.read(NOW).gates.map((g) => [g.id, g.options]))
  reader.close()
  assert.deepEqual(options, { gate_bad: [], gate_obj: [], gate_mixed: [] })
})

test('changed() is false until another connection writes, then true once', () => {
  const { path, db } = fixture()
  const reader = open(path)
  assert.equal(reader.changed(), false)
  assert.equal(reader.changed(), false)
  run(db, 'run_a')
  assert.equal(reader.changed(), true)
  assert.equal(reader.changed(), false)
  reader.close()
})
