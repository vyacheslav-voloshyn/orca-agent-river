import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { encodeProjectDir, findTranscript, openSessions, type SessionsReader } from './sessions.ts'

function fixture(opts: { tabColumns?: string } = {}): { path: string; db: DatabaseSync } {
  const path = join(mkdtempSync(join(tmpdir(), 'river-sessions-')), 'agent-session-domain.db')
  const db = new DatabaseSync(path)
  db.exec('CREATE TABLE agent_session_records (session_id, record_json)')
  db.exec(`CREATE TABLE agent_session_tabs (${opts.tabColumns ?? 'tab_id, session_id, position'})`)
  return { path, db }
}

function record(db: DatabaseSync, sessionId: string, json: unknown): void {
  db.prepare('INSERT INTO agent_session_records VALUES (?, ?)').run(sessionId, typeof json === 'string' ? json : JSON.stringify(json))
}

function link(provider: string, sessionId: string) {
  return { linkId: `${provider}-${sessionId}`, handle: { provider, sessionId }, origin: 'created' }
}

function open(path: string): SessionsReader {
  const opened = openSessions(path)
  assert.ok(opened.ok, JSON.stringify(!opened.ok && opened.error))
  return opened.reader
}

test('encodeProjectDir replaces every non-alphanumeric character', () => {
  assert.equal(encodeProjectDir('/home/amsi/.orca/bots/x_y'), '-home-amsi--orca-bots-x-y')
})

test('record with two claude handles yields both ids in chain order; other providers ignored', () => {
  const { path, db } = fixture()
  record(db, 'orca-1', {
    location: { workspaceId: 'repo::/abs/path' },
    providerHandleChain: [link('claude', 'c-first'), link('codex', 'x-1'), link('claude', 'c-second'), link('claude', 'c-second')]
  })
  const reader = open(path)
  const info = reader.read(['orca-1']).get('orca-1')
  reader.close()
  assert.deepEqual(info?.claudeSessionIds, ['c-first', 'c-second'])
})

test('workspaceId repo::/abs/path yields path /abs/path', () => {
  const { path, db } = fixture()
  record(db, 'orca-1', { location: { workspaceId: 'repo::/abs/path::x' }, providerHandleChain: [] })
  record(db, 'orca-2', { location: { workspaceId: 'folder:af43' }, providerHandleChain: [] })
  record(db, 'orca-3', { providerHandleChain: [] })
  const reader = open(path)
  const sessions = reader.read(['orca-1', 'orca-2', 'orca-3', 'orca-none'])
  reader.close()
  assert.deepEqual(sessions.get('orca-1'), { orcaSessionId: 'orca-1', claudeSessionIds: [], workspaceId: 'repo::/abs/path::x', path: '/abs/path::x', open: false, title: null, createdAt: null })
  assert.equal(sessions.get('orca-2')?.workspaceId, 'folder:af43')
  assert.equal(sessions.get('orca-2')?.path, null)
  assert.equal(sessions.get('orca-3')?.workspaceId, null)
  assert.equal(sessions.has('orca-none'), false)
})

test('title and createdAt come from conversationName and createdAt', () => {
  const { path, db } = fixture()
  record(db, 'orca-1', { conversationName: 'Plan the export', createdAt: 1795792280243, providerHandleChain: [] })
  record(db, 'orca-2', { conversationName: '', createdAt: 'yesterday', providerHandleChain: [] })
  const reader = open(path)
  const sessions = reader.read(['orca-1', 'orca-2'])
  reader.close()
  assert.equal(sessions.get('orca-1')?.title, 'Plan the export')
  assert.equal(sessions.get('orca-1')?.createdAt, 1795792280243)
  assert.equal(sessions.get('orca-2')?.title, null)
  assert.equal(sessions.get('orca-2')?.createdAt, null)
})

test('malformed record_json reads as an empty session, no throw', () => {
  const { path, db } = fixture()
  record(db, 'orca-1', '{broken')
  const reader = open(path)
  const info = reader.read(['orca-1']).get('orca-1')
  reader.close()
  assert.deepEqual(info, { orcaSessionId: 'orca-1', claudeSessionIds: [], workspaceId: null, path: null, open: false, title: null, createdAt: null })
})

test('open follows agent_session_tabs', () => {
  const { path, db } = fixture()
  record(db, 'orca-open', { providerHandleChain: [] })
  record(db, 'orca-closed', { providerHandleChain: [] })
  db.prepare('INSERT INTO agent_session_tabs VALUES (?, ?, ?)').run('tab-1', 'orca-open', 0)
  const reader = open(path)
  assert.equal(reader.changed(), false)
  const first = reader.read(['orca-open', 'orca-closed'])
  assert.equal(first.get('orca-open')?.open, true)
  assert.equal(first.get('orca-closed')?.open, false)
  assert.deepEqual(reader.openIds(), ['orca-open'])
  db.prepare('DELETE FROM agent_session_tabs').run()
  assert.equal(reader.changed(), true)
  assert.equal(reader.read(['orca-open']).get('orca-open')?.open, false)
  assert.deepEqual(reader.openIds(), [])
  reader.close()
})

test('schema check names a missing column', () => {
  const { path } = fixture({ tabColumns: 'tab_id, position' })
  assert.deepEqual(openSessions(path), {
    ok: false,
    error: { kind: 'schema', db: 'agent-session-domain.db', missing: ['agent_session_tabs.session_id'], orcaVersion: null }
  })
})

test('findTranscript uses the encoded cwd folder', () => {
  const projects = mkdtempSync(join(tmpdir(), 'river-projects-'))
  const dir = join(projects, encodeProjectDir('/work/repo.x'))
  mkdirSync(dir)
  writeFileSync(join(dir, 'abc.jsonl'), '')
  assert.equal(findTranscript(projects, '/work/repo.x', 'abc'), join(dir, 'abc.jsonl'))
})

test('findTranscript falls back to a scan when the encoded folder has no such file', () => {
  const projects = mkdtempSync(join(tmpdir(), 'river-projects-'))
  mkdirSync(join(projects, encodeProjectDir('/work/repo')))
  const other = join(projects, '-somewhere-else')
  mkdirSync(other)
  assert.equal(findTranscript(projects, '/work/repo', 'late'), null)
  writeFileSync(join(other, 'late.jsonl'), '')
  assert.equal(findTranscript(projects, '/work/repo', 'late'), join(other, 'late.jsonl'))
  assert.equal(findTranscript(projects, null, 'late'), join(other, 'late.jsonl'))
})

test('findTranscript returns null when the projects folder is missing', () => {
  assert.equal(findTranscript(join(tmpdir(), 'river-no-projects'), '/work/repo', 'abc'), null)
})

test('findTranscript refuses a session id that is not a plain id', () => {
  const projects = mkdtempSync(join(tmpdir(), 'river-projects-'))
  mkdirSync(join(projects, 'a'))
  writeFileSync(join(projects, 'secret.jsonl'), '')
  assert.equal(findTranscript(projects, null, '../secret'), null)
})
