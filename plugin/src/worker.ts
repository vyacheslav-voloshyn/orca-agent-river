import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type {
  ActionRequest, SessionInfo, Snapshot, SnapshotError, SubagentMeta, TranscriptSummary, World, WorktreeRow
} from './domain/types.ts'
import { buildSnapshot, isLive, liveRuns, statusBarItem, transcriptSessions } from './domain/runs.ts'
import { SUBAGENT_TAIL_MIN, subagentHolds } from './domain/adhoc.ts'
import { applyEntry, emptySummary, parseLine, stepsFromTail } from './domain/transcript.ts'
import { createActions, SEND_MODE } from './actions.ts'
import type { ActionTarget } from './actions.ts'
import { findCli, runCli } from './cli.ts'
import { openOrchestration } from './sources/orchestration.ts'
import type { OrchestrationReader } from './sources/orchestration.ts'
import { lineageWait, readWorktrees } from './sources/lineage.ts'
import { findTranscript, openSessions } from './sources/sessions.ts'
import type { SessionsReader } from './sources/sessions.ts'
import { JsonlTail, SubagentLister, tailText, TranscriptWatcher } from './sources/transcripts.ts'
import type { SubagentFile } from './sources/transcripts.ts'
import { startOrcaSource } from './sources/orca.ts'

const ORCA_DIR = join(homedir(), '.config', 'orca')
const PROJECTS_DIR = join(homedir(), '.claude', 'projects')
const TICK_MS = 2000
const POST_GAP_MS = 1000
const POST_LIMIT = 256 * 1024
const REOPEN_MS = 30_000

type Rows = Pick<World, 'runs' | 'tasks' | 'dispatches' | 'gates' | 'questions' | 'approvals'>
type Transcript = { key: string; path: string; tail: JsonlTail; summary: TranscriptSummary }

const EMPTY_ROWS: Rows = { runs: [], tasks: [], dispatches: [], gates: [], questions: [], approvals: [] }

let stop: (() => void) | null = null

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err))

// The readers cannot know the app version; the worker's environment carries it when Orca sets it.
function withVersion(e: SnapshotError): SnapshotError {
  return e.kind === 'schema' ? { ...e, orcaVersion: process.env.ORCA_APP_VERSION ?? null } : e
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  let orch: OrchestrationReader | null = null
  let sessionsDb: SessionsReader | null = null
  let orchError: SnapshotError | null = null
  let sessionsError: SnapshotError | null = null
  let rows: Rows = EMPTY_ROWS
  let sessions = new Map<string, SessionInfo>()
  let worktrees: WorktreeRow[] = []
  let worktreesAt = -Infinity
  let worktreesReading = false
  let worktreesAnswered = new Set<string>()
  let worktreesFailed = false
  let pickedRunId: string | null = null
  let lastFocused: string | null = null
  let quietMin = 3
  let subagentTailMin = SUBAGENT_TAIL_MIN
  let cliPath = ''
  let openedAt = -Infinity

  // Keyed by Claude session id, or `sub:<agentId>` for a subagent. A finished agent's file is
  // dropped from the watcher but its tail stays, so a follow-up dispatch catches up from the offset.
  const files = new Map<string, Transcript>()
  const byPath = new Map<string, Transcript>()
  const subagents = new Map<string, SubagentMeta[]>()
  const lister = new SubagentLister()
  // Where a Claude session's transcript was found, null without a hit. Searched once; an active
  // session is searched again until found.
  const located = new Map<string, string | null>()
  let watched = new Set<string>()

  const watcher = new TranscriptWatcher({
    statMs: TICK_MS,
    onChange: (path) => {
      const t = byPath.get(path)
      if (t && read(t)) schedule()
    }
  })
  const source = startOrcaSource(orca, () => schedule())

  function read(t: Transcript): boolean {
    const r = t.tail.read()
    if (r.reset) t.summary = emptySummary()
    for (const line of r.lines) {
      const e = parseLine(line)
      if (e) t.summary = applyEntry(t.summary, e)
    }
    return r.reset || r.lines.length > 0
  }

  function track(key: string, path: string): Transcript {
    let t = files.get(key)
    if (!t) {
      t = { key, path, tail: new JsonlTail(path), summary: emptySummary() }
      files.set(key, t)
      byPath.set(path, t)
      read(t)
    }
    return t
  }

  function locate(s: SessionInfo, cid: string, again: boolean): string | null {
    if (again || !located.has(cid)) located.set(cid, findTranscript(PROJECTS_DIR, s.path, cid))
    return located.get(cid)!
  }

  // The newest write of a session's transcripts that are not read yet, from the file's mtime.
  function lastWrite(orcaSessionId: string): number | null {
    const s = sessions.get(orcaSessionId)
    let last: number | null = null
    for (const cid of s?.claudeSessionIds ?? []) {
      if (files.has(cid)) continue
      const path = locate(s!, cid, false)
      if (!path) continue
      try {
        const at = statSync(path).mtimeMs
        if (last === null || at > last) last = at
      } catch {}
    }
    return last
  }

  // A database that failed to open, or failed a read, is tried again after REOPEN_MS.
  function openReaders(now: number): boolean {
    if ((orch && sessionsDb) || now - openedAt < REOPEN_MS) return false
    openedAt = now
    let changed = false
    if (!orch) {
      const o = openOrchestration(join(ORCA_DIR, 'orchestration.db'))
      if (o.ok) {
        orch = o.reader
        orchError = null
        changed = true
      } else orchError = withVersion(o.error)
    }
    if (!sessionsDb) {
      const s = openSessions(join(ORCA_DIR, 'agent-session-domain.db'))
      if (s.ok) {
        sessionsDb = s.reader
        sessionsError = null
        changed = true
      } else sessionsError = withVersion(s.error)
    }
    return changed
  }

  function world(): World {
    const transcripts = new Map<string, TranscriptSummary>()
    for (const [key, t] of files) transcripts.set(key, t.summary)
    return {
      ...rows, sessions, transcripts, subagents, worktrees,
      orcaStates: source.states, focusedWorkspaceId: source.focusedWorkspaceId(), pickedRunId
    }
  }

  const orcaBusy = (s: SessionInfo) =>
    s.claudeSessionIds.some((cid) => { const st = source.states.get(cid)?.state; return st !== undefined && st !== 'done' })

  // Records the session's subagents for the world and returns their files.
  function scan(cid: string, transcriptPath: string): SubagentFile[] {
    const found = lister.list(transcriptPath)
    subagents.set(cid, found.map((f) => f.meta))
    return found
  }

  // A session is followed live while it has open work, its run is live (coordinators), Orca
  // reports it busy, or a subagent of it runs (a background subagent runs on while its chat is
  // idle); anything else is read once.
  function activeSessions(w: World, now: number): Set<string> {
    const active = new Set<string>()
    for (const d of w.dispatches) {
      if (d.assigneeOrcaSessionId && (d.status === 'pending' || d.status === 'dispatched')) active.add(d.assigneeOrcaSessionId)
    }
    for (const r of w.runs) if (r.coordinatorOrcaSessionId && isLive(w, r, now)) active.add(r.coordinatorOrcaSessionId)
    for (const s of w.sessions.values()) {
      const running = s.claudeSessionIds.some((cid) => (w.subagents.get(cid) ?? []).some((m) => !m.finished && subagentHolds(m, now, 0)))
      if (running || orcaBusy(s)) active.add(s.orcaSessionId)
    }
    return active
  }

  function refresh(): void {
    const now = Date.now()
    let rowsChanged = openReaders(now)
    if (orch) {
      try {
        if (orch.changed() || rowsChanged) {
          rows = orch.read(now)
          rowsChanged = true
        }
      } catch (err) {
        orch.close()
        orch = null
        orchError = { kind: 'unreadable', db: 'orchestration.db', message: messageOf(err) }
        rows = EMPTY_ROWS
        openedAt = now
        rowsChanged = true
      }
    }
    if (sessionsDb) {
      try {
        if (sessionsDb.changed() || rowsChanged) {
          const ids = new Set<string>()
          for (const r of rows.runs) if (r.coordinatorOrcaSessionId) ids.add(r.coordinatorOrcaSessionId)
          for (const d of rows.dispatches) if (d.assigneeOrcaSessionId) ids.add(d.assigneeOrcaSessionId)
          for (const id of sessionsDb.openIds()) ids.add(id)
          sessions = sessionsDb.read([...ids])
        }
      } catch (err) {
        sessionsDb.close()
        sessionsDb = null
        sessionsError = { kind: 'unreadable', db: 'agent-session-domain.db', message: messageOf(err) }
        sessions = new Map()
        openedAt = now
      }
    }

    refreshWorktrees(now)
    // Every open chat's subagent metas are listed, as its subagents alone can make it an ad-hoc run;
    // that costs a stat or two per chat and reads no transcript.
    for (const s of sessions.values()) {
      if (!s.open) continue
      for (const cid of s.claudeSessionIds) {
        const path = files.get(cid)?.path ?? locate(s, cid, orcaBusy(s))
        if (path) scan(cid, path)
      }
    }
    const w = world()
    const active = activeSessions(w, now)
    // Every open chat is read from the database for the lineage; transcripts only for those in a
    // run or a live ad-hoc run.
    const shown = transcriptSessions(w, now, { subagentTailMin, lastWrite })
    const live = new Set<string>()
    for (const s of sessions.values()) {
      if (!shown.has(s.orcaSessionId)) continue
      const on = active.has(s.orcaSessionId)
      for (const cid of s.claudeSessionIds) {
        let t = files.get(cid)
        if (!t) {
          const path = locate(s, cid, on)
          if (path) t = track(cid, path)
        }
        if (!t) continue
        if (on) live.add(cid)
        for (const { meta, path } of scan(cid, t.path)) {
          track('sub:' + meta.agentId, path)
          if (on && !meta.finished) live.add('sub:' + meta.agentId)
        }
      }
    }
    // Entering the watch catches up on what was written meanwhile; leaving it takes the last lines.
    for (const key of live) if (!watched.has(key)) read(files.get(key)!)
    for (const key of watched) if (!live.has(key)) read(files.get(key)!)
    watched = live
    watcher.set([...live].map((k) => files.get(k)!.path))
  }

  // Without a CLI there is no lineage and so no ad-hoc runs; a failed listing keeps the last one.
  // The open worktrees are taken when the listing is asked for, so a worktree created during the call
  // is not counted as answered.
  function refreshWorktrees(now: number): void {
    const cli = findCli(cliPath)
    if (!cli || worktreesReading) return
    const openIds = [...sessions.values()].flatMap((s) => (s.open && s.workspaceId?.includes('::') ? [s.workspaceId] : []))
    if (now - worktreesAt < lineageWait(openIds, worktreesAnswered, worktreesFailed)) return
    worktreesAt = now
    worktreesReading = true
    readWorktrees(cli).then(
      ({ rows: listed, truncated }) => {
        if (truncated) orca.log(`worktree list is truncated at ${listed.length} rows`)
        worktreesFailed = false
        worktreesAnswered = new Set([...openIds, ...listed.map((w) => w.id)])
        if (JSON.stringify(listed) !== JSON.stringify(worktrees)) {
          worktrees = listed
          schedule()
        }
      },
      (err: unknown) => {
        worktreesFailed = true
        orca.log(`worktree list: ${messageOf(err)}`)
      }
    ).finally(() => { worktreesReading = false })
  }

  // A picked run holds until the user focuses another workspace. `focusedWorkspaceId` is compared
  // rather than hooked, because the source reports status and terminal changes through the same
  // callback. It is null until the source has seeded, so null to a value is not a change of focus.
  function snapshot(picked?: string): Snapshot {
    const focused = source.focusedWorkspaceId()
    if (focused !== null && focused !== lastFocused) {
      if (lastFocused !== null) pickedRunId = null
      lastFocused = focused
    }
    return buildSnapshot({ ...world(), pickedRunId: picked ?? pickedRunId }, Date.now(), {
      quietMin, subagentTailMin, cliFound: findCli(cliPath) !== null, sendSupported: SEND_MODE.supported, error: orchError ?? sessionsError
    })
  }

  let lastKey = ''
  let lastItem = ''          // the item Orca last accepted
  let itemInFlight = false
  let lastPostAt = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  function publish(): void {
    timer = null
    const s = snapshot()
    const item = statusBarItem(s)
    const itemKey = JSON.stringify(item)
    // One update at a time, recorded only once Orca accepts it, so a refused one (for example
    // before consent has settled after an approval) is sent again on the next tick.
    if (itemKey !== lastItem && !itemInFlight) {
      itemInFlight = true
      orca.host.call('statusBar.update', { id: 'river', ...item }).then(
        () => { lastItem = itemKey },
        (err: unknown) => orca.log(`statusBar.update: ${String(err)}`)
      ).finally(() => { itemInFlight = false })
    }
    const { at: _at, ...rest } = s
    const key = JSON.stringify(rest)
    if (key === lastKey) return
    if (key.length > POST_LIMIT) orca.log(`snapshot is ${key.length} bytes, over the ${POST_LIMIT} post limit`)
    lastKey = key
    lastPostAt = Date.now()
    orca.panels.post('river.changed', s)
  }

  function schedule(): void {
    if (timer) return
    timer = setTimeout(publish, Math.max(0, lastPostAt + POST_GAP_MS - Date.now()))
  }

  function tick(): void {
    try {
      refresh()
    } catch (err) {
      orca.log(`refresh failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}`)
    }
    schedule()
  }

  async function loadSettings(): Promise<void> {
    const all = ((await orca.settings.get()) ?? {}) as { quietMinutes?: unknown; subagentRunMinutes?: unknown; cliPath?: unknown }
    if (typeof all.quietMinutes === 'number' && all.quietMinutes >= 1) quietMin = all.quietMinutes
    subagentTailMin = typeof all.subagentRunMinutes === 'number' && all.subagentRunMinutes >= 0 ? all.subagentRunMinutes : SUBAGENT_TAIL_MIN
    cliPath = typeof all.cliPath === 'string' ? all.cliPath.trim() : ''
  }

  function find(runId: string, agentId: string): ActionTarget | null {
    const run = snapshot(runId).run
    const row = liveRuns(world(), Date.now(), { subagentTailMin }).find((r) => r.row.id === runId)?.row
    const agent = run?.id === runId ? run.agents.find((a) => a.id === agentId) : undefined
    if (!run || !row || !agent) return null
    let transcriptPath: string | null = null
    if (agent.kind === 'subagent') {
      transcriptPath = files.get('sub:' + agent.id.slice(2))?.path ?? null
    } else {
      let newest: Transcript | null = null
      for (const cid of (agent.orcaSessionId && sessions.get(agent.orcaSessionId)?.claudeSessionIds) || []) {
        const t = files.get(cid)
        if (t && (!newest || (t.summary.lastOutputAt ?? -Infinity) >= (newest.summary.lastOutputAt ?? -Infinity))) newest = t
      }
      transcriptPath = newest?.path ?? null
    }
    return { run, row, agent, transcriptPath }
  }

  const act = createActions({
    cli: () => findCli(cliPath),
    host: (method, params) => orca.host.call(method, params ?? {}),
    find,
    tailText
  })

  // The worker API carries no plugin key (spike j); `plugin list` names it, `local.agent-river`
  // for a development folder.
  async function pluginKey(cli: string): Promise<string | null> {
    const { plugins } = (await runCli(cli, ['plugin', 'list'])) as { plugins: { pluginKey: string }[] }
    return plugins.find((p) => p.pluginKey.endsWith('.agent-river'))?.pluginKey ?? null
  }

  const subs = [
    orca.panels.handle('river.snapshot', () => snapshot()),
    orca.panels.handle('river.pickRun', (input: unknown) => {
      const runId = (input as { runId?: unknown } | null)?.runId
      lastFocused = source.focusedWorkspaceId()
      pickedRunId = typeof runId === 'string' ? runId : null
      schedule()
      return snapshot()
    }),
    orca.panels.handle('river.action', (input: unknown) => {
      const r = input as Partial<ActionRequest> | null
      if (!r || typeof r.action !== 'string' || typeof r.runId !== 'string' || typeof r.agentId !== 'string') {
        return { ok: false, error: 'Malformed action request.' }
      }
      return act(r as ActionRequest).catch((err: unknown) => ({ ok: false, error: messageOf(err) }))
    }),
    orca.panels.handle('river.agentSteps', (input: unknown) => {
      const r = input as { runId?: unknown; agentId?: unknown } | null
      if (!r || typeof r.runId !== 'string' || typeof r.agentId !== 'string') return { steps: [] }
      const path = find(r.runId, r.agentId)?.transcriptPath
      if (!path) return { steps: [] }
      try {
        return { steps: stepsFromTail((bytes) => tailText(path, bytes)) }
      } catch (err) {
        orca.log(`agentSteps: ${messageOf(err)}`)
        return { steps: [] }
      }
    }),
    orca.commands.register('agentRiver.open', async () => {
      const cli = findCli(cliPath)
      if (!cli) throw new Error('Orca CLI not found. Set "Orca CLI path" in the plugin settings.')
      const key = await pluginKey(cli)
      if (!key) throw new Error('Agent River is not in `plugin list`.')
      return runCli(cli, ['plugin', 'open', key, '--panel', 'river'])
    }),
    orca.settings.onDidChange(() => {
      loadSettings().then(schedule, (err: unknown) => orca.log(`settings: ${String(err)}`))
    })
  ]

  try {
    await loadSettings()
  } catch (err) {
    orca.log(`settings: ${String(err)}`)
  }
  const started = Date.now()
  tick()
  orca.log(`first read: ${files.size} transcripts in ${Date.now() - started} ms`)
  const interval = setInterval(tick, TICK_MS)

  stop = () => {
    clearInterval(interval)
    if (timer) clearTimeout(timer)
    for (const s of subs) s.dispose()
    source.dispose()
    watcher.close()
    orch?.close()
    sessionsDb?.close()
  }
}

export function deactivate(): void {
  stop?.()
  stop = null
}
