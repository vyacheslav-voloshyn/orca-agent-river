import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stepText, textStep } from './steps.ts'

const step = (name: string, input: unknown) => stepText({ name, input }, '/repo')

test('stepText renders tool calls as one short sentence', () => {
  assert.equal(step('Read', { file_path: '/repo/src/export/csv.ts' }), 'Reading src/export/csv.ts')
  assert.equal(step('Bash', { command: 'pnpm test --filter export\necho done' }), 'Running pnpm test --filter export')
  assert.equal(step('Edit', { file_path: '/repo/a.ts' }), 'Editing a.ts')
  assert.equal(step('Write', { file_path: '/repo/a.ts' }), 'Writing a.ts')
  assert.equal(step('Grep', { pattern: 'OrderSerializer' }), 'Searching for OrderSerializer')
  assert.equal(step('Glob', { pattern: '**/*.sql' }), 'Finding **/*.sql')
  assert.equal(step('Agent', { description: 'Find call sites' }), 'Running subagent Find call sites')
  assert.equal(step('WebFetch', { url: 'https://example.com/x' }), 'Fetching example.com')
  assert.equal(step('AskUserQuestion', { questions: [{ question: 'Use xlsx?' }] }), 'Use xlsx?')
  assert.equal(step('mcp__github__get_pr', {}), 'Calling github get_pr')
  assert.equal(step('Frobnicate', {}), 'Using Frobnicate')
})

test('stepText cuts long steps to 80 characters', () => {
  const s = step('Bash', { command: 'x'.repeat(200) })
  assert.equal(s.length, 80)
  assert.ok(s.endsWith('…'))
})

test('textStep takes the first non-empty line', () => {
  assert.equal(textStep('\n\nFirst line\nsecond'), 'First line')
})
