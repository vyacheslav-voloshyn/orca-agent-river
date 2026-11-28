import type { OrcaWorkerApi } from 'orca/worker'
import type { OrcaState } from '../domain/types.ts'

type State = OrcaState['state']
type StatusEvent = {
  workspaceId: string | null
  workspaceListId?: string
  state: State
  receivedAt: number
  mainAgent?: { state: State; stateStartedAt: number }
  sessionId?: string
}
type ListRow = { id: string; kind: 'worktree' | 'folder'; projectId?: string | null; path: string; hostId: string | null }
type ListedAgent = { state: State; stateStartedAt: number; sessionId?: string | null }

const STATES: ReadonlySet<string> = new Set(['working', 'blocked', 'waiting', 'done'])
// Right after `plugin dev reload` the new worker runs before its consent is restored, and every
// agents.list call fails with "plugin is not enabled with current consent" for a moment.
const SEED_RETRY_MS = 2000

export type OrcaSource = {
  states: Map<string, OrcaState> // by Claude session id
  focusedWorkspaceId(): string | null // `<repoId>::<path>`
  dispose(): void
}

// Live Orca agent states, seeded from agents.list per workspace (a failed workspace is asked again
// until it answers once) and then kept current by agent.status.changed. workspace.list and
// workspace.changed name a worktree by its list id (`identity:…`); the contract's
// `<repoId>::<path>` is the raw worktree id, which is `<projectId>::<path>` of the list row, and
// every status event also carries the pair.
export function startOrcaSource(orca: OrcaWorkerApi, onChange: () => void): OrcaSource {
  const states = new Map<string, OrcaState>()
  const rawIds = new Map<string, string>()
  const fromEvents = new Set<string>()
  let focusedListId: string | null = null
  let listing: Promise<ListRow[]> | null = null
  let disposed = false
  const seeded = new Set<string>()
  let seedTimer: ReturnType<typeof setTimeout> | null = null
  let seedFailures = 0

  function set(sessionId: string, next: OrcaState): void {
    const prev = states.get(sessionId)
    if (prev && prev.state === next.state && prev.since === next.since) return
    states.set(sessionId, next)
    onChange()
  }

  function resolve(listId: string | null): string | null {
    if (!listId) return null
    return listId.startsWith('identity:') ? (rawIds.get(listId) ?? null) : listId
  }

  // Remote hosts are out of scope, and an unreachable one would hold up the seed.
  function listWorkspaces(): Promise<ListRow[]> {
    listing ??= orca.host
      .call('workspace.list', {})
      .then((answer: { workspaces: ListRow[] }) => {
        const rows = answer.workspaces.filter((r) => r.hostId === null || r.hostId === 'local')
        for (const r of rows) {
          if (r.kind === 'worktree' && r.id.startsWith('identity:') && r.projectId && !rawIds.has(r.id)) {
            rawIds.set(r.id, `${r.projectId}::${r.path}`)
          }
        }
        return rows
      })
      .finally(() => {
        listing = null
      })
    return listing
  }

  // Workspaces are listed again on each attempt, so one removed meanwhile does not keep it failing.
  async function seed(): Promise<void> {
    const rows = (await listWorkspaces()).filter((r) => !seeded.has(r.id))
    let failed = 0
    let error = ''
    await Promise.all(
      rows.map(async (row) => {
        try {
          const { agents } = (await orca.host.call('agents.list', { workspaceId: row.id })) as { agents: ListedAgent[] }
          seeded.add(row.id)
          for (const a of agents) {
            if (disposed || !a.sessionId || fromEvents.has(a.sessionId) || !STATES.has(a.state)) continue
            set(a.sessionId, { state: a.state, since: a.stateStartedAt })
          }
        } catch (err) {
          failed++
          error = String(err)
        }
      })
    )
    if (failed > 0) throw new Error(`agents.list failed for ${failed} of ${rows.length} workspaces: ${error}`)
  }

  function seedUntilDone(): void {
    seedTimer = null
    seed().then(
      () => {
        if (seedFailures > 0) orca.log(`agent seed done after ${seedFailures} failed attempts`)
      },
      (err: unknown) => {
        if (seedFailures++ === 0) orca.log(`agent seed failed, retrying every ${SEED_RETRY_MS / 1000} s: ${String(err)}`)
        if (!disposed) seedTimer = setTimeout(seedUntilDone, SEED_RETRY_MS)
      }
    )
  }

  const onStatus = (e: StatusEvent) => {
    if (disposed) return
    if (e.workspaceId && e.workspaceListId && rawIds.get(e.workspaceListId) !== e.workspaceId) {
      rawIds.set(e.workspaceListId, e.workspaceId)
      if (e.workspaceListId === focusedListId) onChange()
    }
    if (!e.sessionId) return
    const state = e.mainAgent?.state ?? e.state
    if (!STATES.has(state)) return
    fromEvents.add(e.sessionId)
    set(e.sessionId, { state, since: e.mainAgent?.stateStartedAt ?? e.receivedAt })
  }

  // Each new subscriber first gets the current context, so no separate readContext call.
  const onFocus = (e: { context: { workspaceId?: string } | null }) => {
    if (disposed) return
    focusedListId = e.context?.workspaceId ?? null
    onChange()
    if (focusedListId && resolve(focusedListId) === null) {
      listWorkspaces().then(
        () => !disposed && onChange(),
        (err: unknown) => orca.log(`workspace.list failed: ${String(err)}`)
      )
    }
  }

  const subs = [orca.events.on('agent.status.changed', onStatus), orca.events.on('workspace.changed', onFocus)]
  seedUntilDone()

  return {
    states,
    focusedWorkspaceId: () => resolve(focusedListId),
    dispose() {
      disposed = true
      if (seedTimer) clearTimeout(seedTimer)
      for (const s of subs) s.dispose()
    },
  }
}
