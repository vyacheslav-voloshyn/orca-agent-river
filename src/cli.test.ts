import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cliCandidates, findCli } from './cli.ts'

const HOME = '/home/u'
const SHIM = '/home/u/.config/orca/linux-orca-cli-shim/orca'
const IDE = '/opt/stably-orca/resources/bin/orca-ide'
const linux = (env: Record<string, string | undefined> = {}) =>
  cliCandidates({ PATH: '/usr/local/bin:/usr/bin:/bin', ...env }, HOME, 'linux')
const only = (...paths: string[]) => (p: string) => paths.includes(p)

test('never returns /usr/bin/orca even when it is the only file that exists', () => {
  assert.equal(findCli('', only('/usr/bin/orca'), linux()), null)
  assert.equal(findCli('/usr/bin/orca', only('/usr/bin/orca'), linux()), null)
  assert.equal(findCli('', only('/usr/bin/orca'), linux({ ORCA_CLI_COMMAND: '/usr/bin/orca' })), null)
  assert.ok(!linux({ ORCA_CLI_COMMAND: '/usr/bin/orca' }).includes('/usr/bin/orca'))
})

test('the shim wins over orca-ide when both exist', () => {
  assert.equal(findCli('', only(IDE, SHIM), linux()), SHIM)
  assert.equal(findCli('', only(IDE), linux()), IDE)
})

test('a configured override wins when it exists', () => {
  assert.equal(findCli('/x/orca-ide', only('/x/orca-ide', SHIM), linux()), '/x/orca-ide')
  assert.equal(findCli('/x/missing', only(SHIM), linux()), SHIM)
})

test('returns null when nothing exists', () => {
  assert.equal(findCli('', () => false, linux()), null)
})

test('looks for orca-ide on PATH, never for orca', () => {
  const list = linux()
  assert.ok(list.includes('/usr/bin/orca-ide'))
  for (const dir of ['/usr/local/bin', '/usr/bin', '/bin']) assert.ok(!list.includes(`${dir}/orca`))
})

test('ignores relative PATH entries and a relative override', () => {
  assert.ok(!linux({ PATH: '.:bin:/usr/bin' }).some((p) => !p.startsWith('/')))
  assert.equal(findCli('orca-ide', only('orca-ide'), linux()), null)
})
