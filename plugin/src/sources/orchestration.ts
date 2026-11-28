import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type {
  ApprovalRow, DispatchRow, DispatchStatus, GateRow, QuestionRow, RunRow, SnapshotError, TaskRow, TaskStatus, World
} from '../domain/types.ts'
import { toMs } from '../domain/time.ts'

const DB = 'orchestration.db'
const LOOKBACK_MS = 48 * 60 * 60 * 1000

export const REQUIRED: Record<string, string[]> = {
  runs: ['id', 'objective', 'coordinator_handle', 'coordinator_orca_session_id', 'coordinator_orca_session_id_generation', 'consumer_generation', 'legacy', 'created_at', 'updated_at'],
  tasks: ['id', 'run_id', 'parent_id', 'task_title', 'display_name', 'status', 'created_at', 'completed_at'],
  dispatch_contexts: ['id', 'run_id', 'task_id', 'assignee_orca_session_id', 'creator_orca_session_id', 'creator_dispatch_id', 'follow_up_of_dispatch_id', 'retry_of_dispatch_id', 'status', 'created_at', 'dispatched_at', 'completed_at'],
  decision_gates: ['id', 'run_id', 'task_id', 'question', 'options', 'status'],
  question_threads: ['message_id', 'run_id', 'dispatch_id', 'status'],
  messages: ['id', 'payload', 'sequence']
}

export type OrchestrationReader = {
  // The baseline is taken at open, so the caller reads once unconditionally after opening.
  changed(): boolean
  read(now: number): Pick<World, 'runs' | 'tasks' | 'dispatches' | 'gates' | 'questions' | 'approvals'>
  close(): void
}

type Opened<R> = { ok: true; reader: R } | { ok: false; error: SnapshotError }

// Shared with the sessions reader: open read-only, then check the columns before any statement is
// prepared, because preparing against a dropped column throws instead of naming it.
export function openReadOnly(path: string, db: string, required: Record<string, string[]>): { ok: true; db: DatabaseSync } | { ok: false; error: SnapshotError } {
  let handle: DatabaseSync
  try {
    handle = new DatabaseSync(path, { readOnly: true })
  } catch (e) {
    return { ok: false, error: { kind: 'unreadable', db, message: (e as Error).message } }
  }
  try {
    const missing: string[] = []
    for (const [table, columns] of Object.entries(required)) {
      const present = new Set(handle.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name))
      for (const column of columns) if (!present.has(column)) missing.push(`${table}.${column}`)
    }
    if (missing.length) {
      handle.close()
      return { ok: false, error: { kind: 'schema', db, missing, orcaVersion: null } }
    }
    return { ok: true, db: handle }
  } catch (e) {
    handle.close()
    return { ok: false, error: { kind: 'unreadable', db, message: (e as Error).message } }
  }
}

export function dataVersionWatch(db: DatabaseSync): () => boolean {
  const stmt = db.prepare('PRAGMA data_version')
  const version = () => Number(stmt.get()?.data_version)
  let last = version()
  return () => {
    const now = version()
    const changed = now !== last
    last = now
    return changed
  }
}

type Row = Record<string, unknown>
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)

// The `cutoff` comparison uses unixepoch so both stored forms (`YYYY-MM-DD HH:MM:SS` and ISO) compare correctly.
// `run_unbound` holds mail from terminals outside any Run; Orca does not treat it as a Run.
// A chat coordinates only its current Run, as Orca's run-current decides (runsBoundToCoordinator in
// run-lookup.ts): the newest non-legacy Run by rowid that names the chat at its current generation.
// Binding a chat to a new Run leaves the older Run naming it, so the older one has no coordinator here.
const CURRENT_COORDINATOR = (row: string) =>
  `(${row}.legacy = 0 AND ${row}.coordinator_orca_session_id_generation = ${row}.consumer_generation)`
const RUNS = `
  SELECT id, objective, coordinator_handle, created_at, updated_at,
    CASE WHEN ${CURRENT_COORDINATOR('r')} AND NOT EXISTS (
      SELECT 1 FROM runs n WHERE n.rowid > r.rowid AND n.coordinator_orca_session_id = r.coordinator_orca_session_id
        AND ${CURRENT_COORDINATOR('n')}) THEN coordinator_orca_session_id END AS coordinator
  FROM runs r
  WHERE id <> 'run_unbound' AND (
    unixepoch(updated_at) >= :cutoff
    OR EXISTS (SELECT 1 FROM dispatch_contexts d WHERE d.run_id = r.id AND d.status IN ('pending', 'dispatched'))
    OR EXISTS (SELECT 1 FROM tasks t WHERE t.run_id = r.id AND t.status NOT IN ('completed', 'failed')))
  ORDER BY created_at`
const IN_RUNS = 'run_id IN (SELECT value FROM json_each(?))'
const TASKS = `SELECT id, run_id, parent_id, COALESCE(task_title, display_name) AS title, status, created_at, completed_at
  FROM tasks WHERE ${IN_RUNS} ORDER BY created_at`
const DISPATCHES = `SELECT id, run_id, task_id, assignee_orca_session_id, creator_orca_session_id, creator_dispatch_id,
    follow_up_of_dispatch_id, retry_of_dispatch_id, status, created_at, dispatched_at, completed_at
  FROM dispatch_contexts WHERE ${IN_RUNS} ORDER BY created_at`
// The gate times only feed the activity list, so a table without them reads as null, not as a schema error.
const GATES = (has: (column: string) => boolean) => {
  const opt = (c: string) => (has(c) ? c : `NULL AS ${c}`)
  return `SELECT id, run_id, task_id, question, options, status, ${opt('created_at')}, ${opt('resolved_at')}
  FROM decision_gates WHERE ${IN_RUNS}`
}
const QUESTIONS = `SELECT message_id, run_id, dispatch_id, status FROM question_threads WHERE ${IN_RUNS}`
// Approvals live in Orca's own stop reports (msg_stop_ ids). Rows of active dispatches come in sequence
// order; openApprovals keeps the ones whose id Orca derived from the payload, then the newest per approval.
// Same rules as Orca's readCrewApprovals and readApprovalReport (src/main/runtime/orchestration).
const APPROVALS = `
  SELECT m.id, m.payload FROM messages m
  JOIN dispatch_contexts d ON d.id = json_extract(m.payload, '$.approval.worker.dispatchId')
  WHERE m.id LIKE 'msg\\_stop\\_%' ESCAPE '\\' AND m.payload LIKE '%"approval":%' AND json_valid(m.payload)
    AND json_type(m.payload, '$.approval') = 'object' AND d.status IN ('pending', 'dispatched')
  ORDER BY m.sequence`

export function openOrchestration(path: string): Opened<OrchestrationReader> {
  const opened = openReadOnly(path, DB, REQUIRED)
  if (!opened.ok) return opened
  const { db } = opened
  const changed = dataVersionWatch(db)
  const gateColumns = new Set(db.prepare('PRAGMA table_info(decision_gates)').all().map((c) => c.name))
  const q = {
    runs: db.prepare(RUNS), tasks: db.prepare(TASKS), dispatches: db.prepare(DISPATCHES),
    gates: db.prepare(GATES((c) => gateColumns.has(c))), questions: db.prepare(QUESTIONS), approvals: db.prepare(APPROVALS)
  }
  return {
    ok: true,
    reader: {
      changed,
      read(now) {
        const runs = (q.runs.all({ cutoff: Math.floor((now - LOOKBACK_MS) / 1000) }) as Row[]).map(toRun)
        const ids = JSON.stringify(runs.map((r) => r.id))
        return {
          runs,
          tasks: (q.tasks.all(ids) as Row[]).map(toTask),
          dispatches: (q.dispatches.all(ids) as Row[]).map(toDispatch),
          gates: (q.gates.all(ids) as Row[]).map(toGate),
          questions: (q.questions.all(ids) as Row[]).map(toQuestion),
          approvals: openApprovals(q.approvals.all() as Row[])
        }
      },
      close: () => db.close()
    }
  }
}

function toRun(r: Row): RunRow {
  return {
    id: r.id as string, objective: r.objective as string,
    coordinatorOrcaSessionId: str(r.coordinator), coordinatorHandle: str(r.coordinator_handle),
    createdAt: toMs(r.created_at as string) ?? 0, updatedAt: toMs(r.updated_at as string) ?? 0
  }
}

function toTask(r: Row): TaskRow {
  return {
    id: r.id as string, runId: r.run_id as string, parentId: str(r.parent_id), title: str(r.title),
    status: r.status as TaskStatus, createdAt: toMs(r.created_at as string) ?? 0, completedAt: toMs(str(r.completed_at))
  }
}

function toDispatch(r: Row): DispatchRow {
  return {
    id: r.id as string, runId: r.run_id as string, taskId: r.task_id as string,
    assigneeOrcaSessionId: str(r.assignee_orca_session_id), creatorOrcaSessionId: str(r.creator_orca_session_id),
    creatorDispatchId: str(r.creator_dispatch_id), followUpOfDispatchId: str(r.follow_up_of_dispatch_id),
    retryOfDispatchId: str(r.retry_of_dispatch_id),
    status: r.status as DispatchStatus, createdAt: toMs(r.created_at as string) ?? 0,
    dispatchedAt: toMs(str(r.dispatched_at)), completedAt: toMs(str(r.completed_at))
  }
}

function toGate(r: Row): GateRow {
  return {
    id: r.id as string, runId: r.run_id as string, taskId: r.task_id as string, question: r.question as string,
    options: parseOptions(r.options), status: r.status as GateRow['status'],
    createdAt: toMs(str(r.created_at)), resolvedAt: toMs(str(r.resolved_at))
  }
}

function parseOptions(raw: unknown): string[] {
  try {
    const v: unknown = JSON.parse(String(raw))
    return Array.isArray(v) && v.every((o) => typeof o === 'string') ? v : []
  } catch {
    return []
  }
}

function toQuestion(r: Row): QuestionRow {
  return { messageId: r.message_id as string, runId: r.run_id as string, dispatchId: r.dispatch_id as string, status: r.status as QuestionRow['status'] }
}

type ApprovalPayload = {
  approvalId?: unknown; state?: unknown; worker?: { dispatchId?: unknown }; summary?: { title?: unknown; detail?: unknown }
}

// Orca's stopReportId: a worker's `send` can carry any payload but cannot choose this id.
function stopReportId(dispatchId: string, stopKey: string): string {
  return `msg_stop_${createHash('sha256').update(JSON.stringify([dispatchId, stopKey])).digest('hex').slice(0, 24)}`
}

function openApprovals(rows: Row[]): ApprovalRow[] {
  const newest = new Map<string, { state: unknown; row: ApprovalRow }>()
  for (const r of rows) {
    const a = (JSON.parse(r.payload as string) as { approval: ApprovalPayload }).approval
    const approvalId = str(a.approvalId)
    const dispatchId = str(a.worker?.dispatchId)
    if (!approvalId || !dispatchId) continue
    const key = `approval:${approvalId}`
    if (![key, `${key}:closed`, `${key}:refined`].some((k) => stopReportId(dispatchId, k) === r.id)) continue
    newest.set(approvalId, {
      state: a.state,
      row: { approvalId, dispatchId, title: str(a.summary?.title) ?? '', detail: str(a.summary?.detail) }
    })
  }
  return [...newest.values()].filter((n) => n.state === 'open').map((n) => n.row)
}
