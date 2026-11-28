import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LINEAGE_MS, LINEAGE_SOON_MS, lineageWait, parseWorktreeList } from './lineage.ts'

// Trimmed from a live `orca worktree list --json` result on 2026-11-28.
const LIVE = {
  worktrees: [
    { id: 'repo::/w/brainstorm-v1', displayName: 'brainstorm-v1', parentWorktreeId: null, lineage: null },
    {
      id: 'repo::/w/agent-river-v1', displayName: 'agent-river-v1', parentWorktreeId: 'repo::/w/brainstorm-v1',
      lineage: { origin: 'cli', capture: { source: 'cwd-context', confidence: 'inferred' } }
    },
    {
      id: 'repo::/w/ar11-adhoc', displayName: 'ar11-adhoc', parentWorktreeId: 'repo::/w/agent-river-v1',
      lineage: { origin: 'orchestration', orchestrationRunId: 'run_ce879f4d1906', createdByTerminalHandle: 'orca_session_id:e449f9b5' }
    }
  ],
  totalCount: 3,
  truncated: false
}

test('reads parent, orchestration run and creating session from a worktree list', () => {
  assert.deepEqual(parseWorktreeList(LIVE), {
    rows: [
      { id: 'repo::/w/brainstorm-v1', name: 'brainstorm-v1', parentId: null, orchestrationRunId: null, createdBy: null },
      { id: 'repo::/w/agent-river-v1', name: 'agent-river-v1', parentId: 'repo::/w/brainstorm-v1', orchestrationRunId: null, createdBy: null },
      { id: 'repo::/w/ar11-adhoc', name: 'ar11-adhoc', parentId: 'repo::/w/agent-river-v1', orchestrationRunId: 'run_ce879f4d1906', createdBy: 'e449f9b5' }
    ],
    truncated: false
  })
})

test('a terminal handle is no creating session; rows without an id are dropped', () => {
  const { rows, truncated } = parseWorktreeList({
    worktrees: [{ id: 'repo::/w/a', lineage: { createdByTerminalHandle: 'term_7f94' } }, { displayName: 'no id' }, null],
    truncated: true
  })
  assert.deepEqual(rows, [{ id: 'repo::/w/a', name: '', parentId: null, orchestrationRunId: null, createdBy: null }])
  assert.equal(truncated, true)
})

test('an unexpected answer reads as no worktrees', () => {
  assert.deepEqual(parseWorktreeList(null), { rows: [], truncated: false })
  assert.deepEqual(parseWorktreeList({ worktrees: 'x' }), { rows: [], truncated: false })
})

test('lineageWait: soon for a worktree the last listing did not answer for; slow for one it lacked, and after a failure', () => {
  const answered = new Set(['r::/w/a', 'r::/w/deleted'])
  assert.equal(lineageWait(['r::/w/a'], answered, false), LINEAGE_MS)
  assert.equal(lineageWait(['r::/w/a', 'r::/w/new'], answered, false), LINEAGE_SOON_MS)
  // A deleted worktree with its tab still open was asked about and lacked: no fast pace for it.
  assert.equal(lineageWait(['r::/w/deleted'], answered, false), LINEAGE_MS)
  assert.equal(lineageWait(['r::/w/new'], answered, true), LINEAGE_MS)
})
