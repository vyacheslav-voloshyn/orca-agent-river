import type { WorktreeRow } from '../domain/types.ts'
import { runCli } from '../cli.ts'

// The host API's workspace.list carries no lineage, and Orca keeps it in its profile store, which
// the plugin does not read. `orca worktree list` is the supported route: each row has
// `parentWorktreeId` and `lineage` (Orca runtime-worktree-contracts.ts, RuntimeWorktreeRecord).
// Its default limit is 200 rows.
const LIMIT = 10_000

// Lineage changes only when a worktree is created or moved, so it is listed slowly, and sooner when
// an open chat sits in a worktree the last good listing did not answer for. A worktree the listing
// lacked (deleted, its tab still open) counts as answered, so it does not keep the fast pace. After
// a failed listing the slow pace holds until one succeeds.
export const LINEAGE_MS = 30_000
export const LINEAGE_SOON_MS = 5_000

// Time from the last listing to the next. `answered`: the worktrees the last good listing returned,
// and those open chats sat in when it was asked for.
export function lineageWait(openWorktreeIds: Iterable<string>, answered: ReadonlySet<string>, failed: boolean): number {
  if (failed) return LINEAGE_MS
  for (const id of openWorktreeIds) if (!answered.has(id)) return LINEAGE_SOON_MS
  return LINEAGE_MS
}

type ListedWorktree = {
  id?: unknown; displayName?: unknown; parentWorktreeId?: unknown
  lineage?: { orchestrationRunId?: unknown; createdByTerminalHandle?: unknown } | null
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

export function parseWorktreeList(result: unknown): { rows: WorktreeRow[]; truncated: boolean } {
  const r = (result ?? {}) as { worktrees?: unknown; truncated?: unknown }
  const listed: ListedWorktree[] = Array.isArray(r.worktrees) ? r.worktrees : []
  const rows: WorktreeRow[] = []
  for (const w of listed) {
    const id = str(w?.id)
    if (!id) continue
    const handle = str(w.lineage?.createdByTerminalHandle)
    rows.push({
      id,
      name: str(w.displayName) ?? '',
      parentId: str(w.parentWorktreeId),
      orchestrationRunId: str(w.lineage?.orchestrationRunId),
      createdBy: handle?.startsWith('orca_session_id:') ? handle.slice('orca_session_id:'.length) || null : null
    })
  }
  return { rows, truncated: r.truncated === true }
}

export async function readWorktrees(cli: string): Promise<{ rows: WorktreeRow[]; truncated: boolean }> {
  return parseWorktreeList(await runCli(cli, ['worktree', 'list', `--limit=${LIMIT}`]))
}
