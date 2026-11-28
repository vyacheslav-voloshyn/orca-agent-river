import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { SessionInfo, SnapshotError } from '../domain/types.ts'
import { dataVersionWatch, openReadOnly } from './orchestration.ts'

const REQUIRED: Record<string, string[]> = {
  agent_session_records: ['session_id', 'record_json'],
  agent_session_tabs: ['session_id']
}

export type SessionsReader = {
  // The baseline is taken at open, so the caller reads once unconditionally after opening.
  changed(): boolean
  read(orcaSessionIds: string[]): Map<string, SessionInfo>
  openIds(): string[] // sessions with an open chat tab
  close(): void
}

type SessionRecord = {
  location?: { workspaceId?: unknown }
  conversationName?: unknown
  createdAt?: unknown
  providerHandleChain?: { handle?: { provider?: unknown; sessionId?: unknown } }[]
}

export function openSessions(path: string): { ok: true; reader: SessionsReader } | { ok: false; error: SnapshotError } {
  const opened = openReadOnly(path, 'agent-session-domain.db', REQUIRED)
  if (!opened.ok) return opened
  const { db } = opened
  const changed = dataVersionWatch(db)
  const ids = 'session_id IN (SELECT value FROM json_each(?))'
  const records = db.prepare(`SELECT session_id, record_json FROM agent_session_records WHERE ${ids}`)
  // A row per open chat tab; Orca removes it when the chat closes.
  const tabs = db.prepare(`SELECT DISTINCT session_id FROM agent_session_tabs WHERE ${ids}`)
  const allTabs = db.prepare('SELECT DISTINCT session_id FROM agent_session_tabs')
  return {
    ok: true,
    reader: {
      changed,
      read(orcaSessionIds) {
        const json = JSON.stringify(orcaSessionIds)
        const open = new Set(tabs.all(json).map((r) => r.session_id))
        const out = new Map<string, SessionInfo>()
        for (const row of records.all(json)) {
          const id = row.session_id as string
          out.set(id, toSession(id, row.record_json as string, open.has(id)))
        }
        return out
      },
      openIds: () => allTabs.all().map((r) => r.session_id as string),
      close: () => db.close()
    }
  }
}

function toSession(orcaSessionId: string, raw: string, open: boolean): SessionInfo {
  let rec: SessionRecord = {}
  try {
    rec = JSON.parse(raw) ?? {}
  } catch {}
  // A resumed chat repeats its Claude session id in the chain; the transcript is the same file.
  const claudeSessionIds = [...new Set((Array.isArray(rec.providerHandleChain) ? rec.providerHandleChain : [])
    .filter((l) => l?.handle?.provider === 'claude' && typeof l.handle.sessionId === 'string')
    .map((l) => l.handle!.sessionId as string))]
  // Worktrees are `<repoId>::<path>`; folder workspaces are `folder:<uuid>` and carry no path.
  const workspaceId = typeof rec.location?.workspaceId === 'string' ? rec.location.workspaceId : null
  const sep = workspaceId?.indexOf('::') ?? -1
  return {
    orcaSessionId, claudeSessionIds, workspaceId, path: sep >= 0 ? workspaceId!.slice(sep + 2) : null, open,
    title: typeof rec.conversationName === 'string' && rec.conversationName ? rec.conversationName : null,
    createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : null
  }
}

export function encodeProjectDir(absPath: string): string {
  return absPath.replace(/[^A-Za-z0-9]/g, '-')
}

// Hits only: a transcript not written yet must be found on a later call.
const found = new Map<string, string>()

// Claude session ids are UUIDs; anything else must not become a path segment.
const SESSION_ID = /^[A-Za-z0-9-]+$/

export function findTranscript(projectsDir: string, cwd: string | null, claudeSessionId: string): string | null {
  if (!SESSION_ID.test(claudeSessionId)) return null
  const file = `${claudeSessionId}.jsonl`
  if (cwd) {
    const direct = join(projectsDir, encodeProjectDir(cwd), file)
    if (existsSync(direct)) return direct
  }
  const key = `${projectsDir}\0${claudeSessionId}`
  const cached = found.get(key)
  if (cached && existsSync(cached)) return cached
  let dirs: string[]
  try {
    dirs = readdirSync(projectsDir)
  } catch {
    return null
  }
  for (const dir of dirs) {
    const candidate = join(projectsDir, dir, file)
    if (existsSync(candidate)) {
      found.set(key, candidate)
      return candidate
    }
  }
  return null
}
