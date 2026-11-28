import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyEntry, emptySummary, parseLine, rateKPerMin, recentSteps, stepsFromTail } from './transcript.ts'
import type { TranscriptSummary } from './types.ts'

const T0 = Date.parse('2026-11-27T10:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

function usage(output: number, input = 0, cacheRead = 0, cacheCreation = 0) {
  return { input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheCreation }
}

function assistant(opts: { id: string; model?: string; at?: number; usage?: object; content?: unknown[] }): string {
  return JSON.stringify({
    type: 'assistant',
    timestamp: iso(opts.at ?? T0),
    message: { id: opts.id, model: opts.model ?? 'claude-sonnet-5-5', role: 'assistant', usage: opts.usage ?? usage(1), content: opts.content ?? [] },
  })
}

function user(content: unknown, at = T0): string {
  return JSON.stringify({ type: 'user', timestamp: iso(at), message: { role: 'user', content } })
}

function replay(lines: string[]): TranscriptSummary {
  let s = emptySummary()
  for (const line of lines) {
    const e = parseLine(line)
    if (e) s = applyEntry(s, e)
  }
  return s
}

test('usage of one message split over lines counts once, last line wins', () => {
  const s = replay([
    assistant({ id: 'msg_1', usage: usage(10, 3, 100, 50), content: [{ type: 'thinking', thinking: '' }] }),
    assistant({ id: 'msg_1', usage: usage(25, 3, 100, 50), content: [{ type: 'text', text: 'Hi' }] }),
  ])
  assert.deepEqual(s.usage.Sonnet, { input: 3, output: 25, cacheRead: 100, cacheCreation: 50 })
})

test('usage sums across messages and splits by family', () => {
  const s = replay([
    assistant({ id: 'msg_1', model: 'claude-opus-5-5', usage: usage(10, 1) }),
    assistant({ id: 'msg_2', model: 'claude-opus-5-5', usage: usage(20, 2) }),
    assistant({ id: 'msg_3', model: 'claude-haiku-5-5', usage: usage(5) }),
  ])
  assert.deepEqual(Object.keys(s.usage).sort(), ['Haiku', 'Opus'])
  assert.equal(s.usage.Opus.output, 30)
  assert.equal(s.usage.Opus.input, 3)
  assert.equal(s.usage.Haiku.output, 5)
  assert.equal(s.model, 'Haiku')
})

test('synthetic model lines add no usage', () => {
  const s = replay([
    assistant({ id: 'msg_1', model: 'claude-opus-5-5', usage: usage(10) }),
    assistant({ id: 'msg_2', model: '<synthetic>', usage: usage(99), content: [{ type: 'text', text: 'API Error' }] }),
  ])
  assert.deepEqual(Object.keys(s.usage), ['Opus'])
  assert.equal(s.usage.Opus.output, 10)
  assert.equal(s.model, 'Opus')
})

test('lastOutputAt follows the newest line of any type, firstAt the oldest', () => {
  const s = replay([
    JSON.stringify({ type: 'session-owner' }),
    user('go', T0),
    assistant({ id: 'msg_1', at: T0 + 1000 }),
    JSON.stringify({ type: 'system', timestamp: iso(T0 + 5000) }),
    JSON.stringify({ type: 'attachment', timestamp: 'not a time' }),
  ])
  assert.equal(s.firstAt, T0)
  assert.equal(s.lastOutputAt, T0 + 5000)
})

test('cwd comes from the first line that has one', () => {
  const s = replay([
    JSON.stringify({ type: 'system' }),
    JSON.stringify({ type: 'user', cwd: '/repo/a', timestamp: iso(T0), message: { content: 'x' } }),
    JSON.stringify({ type: 'user', cwd: '/repo/b', timestamp: iso(T0), message: { content: 'y' } }),
  ])
  assert.equal(s.cwd, '/repo/a')
})

test('step is the latest tool call, else the first line of the latest text', () => {
  const read = { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: '/repo/src/a.ts' } }
  const a = replay([
    JSON.stringify({ type: 'user', cwd: '/repo', timestamp: iso(T0), message: { content: 'go' } }),
    assistant({ id: 'msg_1', content: [read] }),
    assistant({ id: 'msg_2', content: [{ type: 'text', text: 'Done.\nMore detail.' }] }),
  ])
  assert.equal(a.step, 'Done.')
  const b = replay([
    JSON.stringify({ type: 'user', cwd: '/repo', timestamp: iso(T0), message: { content: 'go' } }),
    assistant({ id: 'msg_1', content: [{ type: 'text', text: 'Let me look.' }] }),
    assistant({ id: 'msg_1', content: [read] }),
    assistant({ id: 'msg_2', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: '  ' }] }),
  ])
  assert.equal(b.step, 'Reading src/a.ts')
})

test('AskUserQuestion sets ask and its tool_result clears it', () => {
  const ask = { type: 'tool_use', id: 'toolu_q', name: 'AskUserQuestion', input: { questions: [{ question: 'Which DB?', options: [] }] } }
  const open = replay([assistant({ id: 'msg_1', content: [ask] })])
  assert.deepEqual(open.ask, { toolUseId: 'toolu_q', text: 'Which DB?' })
  assert.equal(open.step, 'Which DB?')
  const other = applyEntry(open, parseLine(user([{ type: 'tool_result', tool_use_id: 'toolu_x', content: 'ok' }]))!)
  assert.notEqual(other.ask, null)
  const answered = applyEntry(open, parseLine(user([{ type: 'tool_result', tool_use_id: 'toolu_q', content: 'Postgres' }]))!)
  assert.equal(answered.ask, null)
})

test('tool_result with is_error is recorded by tool_use id', () => {
  const s = replay([
    user([{ type: 'tool_result', tool_use_id: 'toolu_ok', content: 'fine' }]),
    user([{ type: 'tool_result', tool_use_id: 'toolu_bad', content: 'boom', is_error: true }]),
    user('plain prompt text'),
  ])
  assert.deepEqual(s.erroredToolUseIds, ['toolu_bad'])
})

test('Agent and Task tool calls are recorded as spawned', () => {
  const s = replay([
    assistant({
      id: 'msg_1',
      content: [
        { type: 'tool_use', id: 'toolu_a', name: 'Agent', input: { description: 'scan' } },
        { type: 'tool_use', id: 'toolu_b', name: 'Bash', input: { command: 'ls' } },
      ],
    }),
    assistant({ id: 'msg_2', content: [{ type: 'tool_use', id: 'toolu_t', name: 'Task', input: { description: 'old' } }] }),
  ])
  assert.deepEqual(s.spawnedToolUseIds, ['toolu_a', 'toolu_t'])
})

test('message ids and models named like Object.prototype keys add no usage', () => {
  const s = replay([
    assistant({ id: 'constructor', usage: usage(10) }),
    assistant({ id: 'msg_1', model: '__proto__', usage: usage(10) }),
    assistant({ id: 'msg_2', model: 'toString', usage: usage(10) }),
  ])
  assert.deepEqual(s.usage, {})
  assert.deepEqual(s.byMessage, {})
})

test('malformed JSON line parses to null and changes nothing', () => {
  assert.equal(parseLine('{"type":"assistant",'), null)
  assert.equal(parseLine(''), null)
  assert.equal(parseLine('42'), null)
  const s = replay(['{"type":"assistant",', 'null'])
  assert.deepEqual(s, emptySummary())
})

test('applyEntry leaves its input summary unchanged', () => {
  const before = replay([assistant({ id: 'msg_1', usage: usage(10) })])
  const copy = structuredClone(before)
  applyEntry(before, parseLine(assistant({ id: 'msg_1', usage: usage(30) }))!)
  applyEntry(before, parseLine(assistant({ id: 'msg_2', content: [{ type: 'tool_use', id: 't', name: 'Agent', input: {} }] }))!)
  assert.deepEqual(before, copy)
})

test('rateKPerMin counts shown tokens of messages in the last 120 s', () => {
  const now = T0 + 600_000
  const s = replay([
    assistant({ id: 'msg_old', at: now - 300_000, usage: usage(9000) }),
    assistant({ id: 'msg_new', at: now - 30_000, usage: usage(1000, 2000, 50_000, 3000) }),
  ])
  assert.equal(rateKPerMin(s, now), 3.0)
})

test('recentSteps lists tool calls, text and tool errors with their times, newest last', () => {
  const steps = recentSteps([
    JSON.stringify({ type: 'system', cwd: '/repo', timestamp: iso(T0) }),
    assistant({ id: 'm1', at: T0 + 1000, content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: '\nLooking at the export.\nMore.' }] }),
    assistant({ id: 'm1', at: T0 + 2000, content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'pnpm test' } }] }),
    user([{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'Exit code 1\nFAIL export' }], T0 + 3000),
    user([{ type: 'tool_result', tool_use_id: 't2', content: 'fine' }], T0 + 4000),
    user([{ type: 'tool_result', tool_use_id: 't3', is_error: true, content: [{ type: 'text', text: '<tool_use_error>File has not been read yet.</tool_use_error>' }] }], T0 + 5000),
    assistant({ id: 'm2', at: T0 + 6000, content: [{ type: 'tool_use', id: 't4', name: 'Edit', input: { file_path: '/repo/src/csv.ts' } }] }),
  ])
  assert.deepEqual(steps, [
    { at: T0 + 1000, kind: 'text', text: 'Looking at the export.' },
    { at: T0 + 2000, kind: 'tool', text: 'Bash pnpm test' },
    { at: T0 + 3000, kind: 'error', text: 'Exit code 1' },
    { at: T0 + 5000, kind: 'error', text: 'File has not been read yet.' },
    { at: T0 + 6000, kind: 'tool', text: 'Edit src/csv.ts' },
  ])
})

test('recentSteps keeps the last steps and skips broken or untimed lines', () => {
  const lines = ['{"type":"assistant","message":', JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'no time' }] } })]
  for (let i = 0; i < 12; i++) lines.push(assistant({ id: 'm' + i, at: T0 + i, content: [{ type: 'text', text: 'step ' + i }] }))
  const steps = recentSteps(lines)
  assert.equal(steps.length, 8)
  assert.equal(steps[0].text, 'step 4')
  assert.equal(steps.at(-1)!.text, 'step 11')
  assert.deepEqual(recentSteps([]), [])
})

test('stepsFromTail widens the window until it holds 8 steps, up to the last size', () => {
  const step = (i: number) => assistant({ id: 'm' + i, at: T0 + i, content: [{ type: 'text', text: 'step ' + i }] })
  // A window of n bytes holds n steps: a stand-in for a tail whose size bounds what it can hold.
  const read: number[] = []
  const tail = (n: number) => { read.push(n); return Array.from({ length: n }, (_, i) => step(i)).join('\n') }
  assert.equal(stepsFromTail(tail, [3, 9, 20]).length, 8)
  assert.deepEqual(read, [3, 9])

  read.length = 0
  const steps = stepsFromTail(tail, [2, 5])
  assert.deepEqual(steps.map((s) => s.text), ['step 0', 'step 1', 'step 2', 'step 3', 'step 4'])
  assert.deepEqual(read, [2, 5])

  assert.deepEqual(stepsFromTail(() => ''), [])
})

test('stepsFromTail reads once more up to the cap when no window holds a step', () => {
  const read: number[] = []
  const lines = [assistant({ id: 'm1', content: [{ type: 'text', text: 'before the long line' }] }), 'x'.repeat(30)]
  // Stands in for a newest line of 30 bytes: smaller windows hold no whole line.
  const tail = (n: number) => { read.push(n); return n >= 1000 ? lines.join('\n') : '' }
  assert.deepEqual(stepsFromTail(tail, [4, 8], 1000).map((s) => s.text), ['before the long line'])
  assert.deepEqual(read, [4, 8, 1000])
})
