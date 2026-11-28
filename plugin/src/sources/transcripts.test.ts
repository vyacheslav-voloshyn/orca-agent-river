import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, truncateSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JsonlTail, listSubagents, SubagentLister, tailText } from './transcripts.ts'
import { STEP_READ_CAP, STEP_WINDOWS, stepsFromTail } from '../domain/transcript.ts'

function tempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), 'river-tail-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('first read returns complete lines; the next read returns only appended lines and bytesRead equals the appended size', (t) => {
  const file = join(tempDir(t), 's.jsonl')
  writeFileSync(file, '{"a":1}\n{"a":2}\n')
  const tail = new JsonlTail(file)
  assert.deepEqual(tail.read(), { lines: ['{"a":1}', '{"a":2}'], reset: false, missing: false, bytesRead: 16 })
  const appended = '{"a":3}\n'
  appendFileSync(file, appended)
  assert.deepEqual(tail.read(), { lines: ['{"a":3}'], reset: false, missing: false, bytesRead: Buffer.byteLength(appended) })
  assert.deepEqual(tail.read(), { lines: [], reset: false, missing: false, bytesRead: 0 })
})

test('a line without newline is held until its newline arrives', (t) => {
  const file = join(tempDir(t), 's.jsonl')
  writeFileSync(file, '{"a":1}\n{"a":')
  const tail = new JsonlTail(file)
  assert.deepEqual(tail.read().lines, ['{"a":1}'])
  appendFileSync(file, '2}')
  assert.deepEqual(tail.read().lines, [])
  appendFileSync(file, '\n')
  assert.deepEqual(tail.read().lines, ['{"a":2}'])
})

test('a UTF-8 character split across two appends decodes intact', (t) => {
  const file = join(tempDir(t), 's.jsonl')
  const bytes = Buffer.from('{"t":"Přehled 🌊"}\n')
  const cut = bytes.indexOf(Buffer.from('🌊')) + 2
  writeFileSync(file, bytes.subarray(0, cut))
  const tail = new JsonlTail(file)
  assert.deepEqual(tail.read().lines, [])
  appendFileSync(file, bytes.subarray(cut))
  assert.deepEqual(tail.read().lines, ['{"t":"Přehled 🌊"}'])
})

test('truncation resets and rereads from the start', (t) => {
  const file = join(tempDir(t), 's.jsonl')
  writeFileSync(file, '{"a":1}\n{"a":2}\n')
  const tail = new JsonlTail(file)
  tail.read()
  truncateSync(file, 0)
  appendFileSync(file, '{"b":1}\n')
  assert.deepEqual(tail.read(), { lines: ['{"b":1}'], reset: true, missing: false, bytesRead: 8 })
})

test('rotation (new file renamed over the path) resets', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 's.jsonl')
  writeFileSync(file, '{"a":1}\n')
  const tail = new JsonlTail(file)
  tail.read()
  // Longer than the old offset, so only the inode change can reveal the rotation.
  const next = join(dir, 'next.jsonl')
  writeFileSync(next, '{"b":1}\n{"b":2}\n')
  renameSync(next, file)
  assert.deepEqual(tail.read(), { lines: ['{"b":1}', '{"b":2}'], reset: true, missing: false, bytesRead: 16 })
})

test('missing file reports missing; after it is created, its lines are read', (t) => {
  const file = join(tempDir(t), 's.jsonl')
  const tail = new JsonlTail(file)
  assert.deepEqual(tail.read(), { lines: [], reset: false, missing: true, bytesRead: 0 })
  writeFileSync(file, '{"a":1}\n')
  assert.deepEqual(tail.read(), { lines: ['{"a":1}'], reset: false, missing: false, bytesRead: 8 })
})

test('a file deleted and created again after a read resets', (t) => {
  const file = join(tempDir(t), 's.jsonl')
  writeFileSync(file, '{"a":1}\n')
  const tail = new JsonlTail(file)
  tail.read()
  unlinkSync(file)
  assert.equal(tail.read().missing, true)
  writeFileSync(file, '{"b":1}\n{"b":2}\n')
  assert.deepEqual(tail.read(), { lines: ['{"b":1}', '{"b":2}'], reset: true, missing: false, bytesRead: 16 })
})

test('listSubagents reads meta files next to the transcript', (t) => {
  const dir = tempDir(t)
  const transcript = join(dir, 'sess-1.jsonl')
  writeFileSync(transcript, '')
  const sub = join(dir, 'sess-1', 'subagents')
  mkdirSync(sub, { recursive: true })
  writeFileSync(join(sub, 'agent-aaa.meta.json'), JSON.stringify({
    agentType: 'general-purpose', description: 'Scan repo', toolUseId: 'toolu_1', spawnDepth: 1, finished: true, model: 'claude-opus-5-5',
  }))
  writeFileSync(join(sub, 'agent-aaa.jsonl'), '')
  writeFileSync(join(sub, 'agent-bbb.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Find', toolUseId: 'toolu_2', spawnDepth: 2 }))
  writeFileSync(join(sub, 'agent-ccc.meta.json'), '{not json')
  writeFileSync(join(sub, 'notes.txt'), 'x')

  const found = listSubagents(transcript).sort((a, b) => a.meta.agentId.localeCompare(b.meta.agentId))
  assert.deepEqual(found, [
    {
      meta: { agentId: 'aaa', agentType: 'general-purpose', description: 'Scan repo', toolUseId: 'toolu_1', spawnDepth: 1, finished: true, lastWriteAt: statSync(join(sub, 'agent-aaa.jsonl')).mtimeMs },
      path: join(sub, 'agent-aaa.jsonl'),
      metaMtimeMs: statSync(join(sub, 'agent-aaa.meta.json')).mtimeMs,
    },
    {
      meta: { agentId: 'bbb', agentType: 'Explore', description: 'Find', toolUseId: 'toolu_2', spawnDepth: 2, finished: false, lastWriteAt: null },
      path: join(sub, 'agent-bbb.jsonl'),
      metaMtimeMs: statSync(join(sub, 'agent-bbb.meta.json')).mtimeMs,
    },
  ])
  assert.deepEqual(listSubagents(join(dir, 'other.jsonl')), [])
})

test('SubagentLister reads a running subagent again, and a finished one only when its meta moves', (t) => {
  const dir = tempDir(t)
  const transcript = join(dir, 'sess-1.jsonl')
  const sub = join(dir, 'sess-1', 'subagents')
  mkdirSync(sub, { recursive: true })
  const meta = (finished: boolean) => JSON.stringify({ agentType: 'search', description: 'd', toolUseId: 't', spawnDepth: 1, finished })
  writeFileSync(join(sub, 'agent-aaa.meta.json'), meta(true))
  writeFileSync(join(sub, 'agent-bbb.meta.json'), meta(false))
  // Whole seconds, so setting the same time again gives the same mtime.
  const aaa = join(sub, 'agent-aaa.meta.json')
  const was = new Date(Date.UTC(2026, 10, 28, 10))
  utimesSync(aaa, was, was)
  const lister = new SubagentLister()
  const state = () => lister.list(transcript).map((f) => [f.meta.agentId, f.meta.finished]).sort()
  assert.deepEqual(state(), [['aaa', true], ['bbb', false]])
  // A finished meta is kept from the first read; a running one is read again on every call.
  writeFileSync(aaa, '{not json')
  utimesSync(aaa, was, was)
  writeFileSync(join(sub, 'agent-bbb.meta.json'), meta(true))
  assert.deepEqual(state(), [['aaa', true], ['bbb', true]])
  // A resumed subagent: Claude Code rewrites its meta in place without `finished`.
  writeFileSync(aaa, meta(false))
  utimesSync(aaa, was, new Date(was.getTime() + 5000))
  assert.deepEqual(state(), [['aaa', false], ['bbb', true]])
  assert.deepEqual(new SubagentLister().list(join(dir, 'other.jsonl')), [])
})

test('tailText returns the last complete lines within maxBytes', (t) => {
  const file = join(tempDir(t), 's.jsonl')
  writeFileSync(file, 'line one\nline two\nline three\npartial')
  // 36 bytes; the last 27 start exactly at "line two", the last 26 inside it.
  assert.equal(tailText(file, 27), 'line two\nline three')
  assert.equal(tailText(file, 26), 'line three')
  assert.equal(tailText(file, 1000), 'line one\nline two\nline three')
  assert.equal(tailText(join(file, 'missing'), 100), '')
})

test('a newest line longer than the last step window still leaves the steps before it', (t) => {
  const file = join(tempDir(t), 's.jsonl')
  const at = '2026-11-27T10:00:00.000Z'
  const call = JSON.stringify({ type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: '/r/big.log' } }] } })
  const result = JSON.stringify({ type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'y'.repeat(STEP_WINDOWS.at(-1)! + 1024) }] } })
  writeFileSync(file, call + '\n' + result + '\n')
  const read: number[] = []
  const steps = stepsFromTail((n) => { read.push(n); return tailText(file, n) })
  assert.deepEqual(steps.map((s) => [s.kind, s.text]), [['tool', 'Read /r/big.log']])
  assert.equal(Math.max(...read), STEP_READ_CAP)
})
