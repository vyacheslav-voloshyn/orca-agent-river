import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import type { OrcaWorkerApi } from 'orca/worker'
import { startOrcaSource } from './orca.ts'

const flush = () => new Promise((r) => setImmediate(r))

function fakeOrca(failFirst: number) {
  const calls: string[] = []
  let agentCalls = 0
  const orca = {
    log: () => {},
    events: { on: () => ({ dispose() {} }) },
    host: {
      call: async (method: string, params: { workspaceId?: string }) => {
        calls.push(method)
        if (method === 'workspace.list') {
          return { workspaces: [{ id: 'w1', kind: 'folder', path: '/a', hostId: null }, { id: 'w2', kind: 'folder', path: '/b', hostId: null }] }
        }
        if (agentCalls++ < failFirst) throw new Error('plugin is not enabled with current consent')
        return { agents: [{ state: 'working', stateStartedAt: 5, sessionId: 'claude-' + params.workspaceId }] }
      },
    },
  }
  return { orca: orca as unknown as OrcaWorkerApi, calls }
}

test('seed retries the workspaces whose agents.list failed, then stops', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => mock.timers.reset())
  const { orca, calls } = fakeOrca(2)
  const source = startOrcaSource(orca, () => {})
  await flush()
  assert.equal(source.states.size, 0)

  mock.timers.tick(2000)
  for (let i = 0; i < 5; i++) await flush()
  assert.deepEqual([...source.states.keys()].sort(), ['claude-w1', 'claude-w2'])

  const settled = calls.length
  mock.timers.tick(60_000)
  for (let i = 0; i < 5; i++) await flush()
  assert.equal(calls.length, settled)
  source.dispose()
})

test('a partly failed seed asks only the failed workspace again', async (t) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => mock.timers.reset())
  const { orca, calls } = fakeOrca(1)
  const source = startOrcaSource(orca, () => {})
  await flush()
  mock.timers.tick(2000)
  for (let i = 0; i < 5; i++) await flush()
  assert.equal(calls.filter((c) => c === 'agents.list').length, 3)
  assert.equal(source.states.size, 2)
  source.dispose()
})
