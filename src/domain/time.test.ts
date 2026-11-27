import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toMs } from './time.ts'

test('toMs reads Orca UTC timestamps without a zone', () => {
  assert.equal(toMs('2026-11-27 10:00:00'), Date.UTC(2026, 10, 27, 10))
})

test('toMs reads ISO timestamps', () => {
  assert.equal(toMs('2026-11-27T10:00:00.000Z'), Date.UTC(2026, 10, 27, 10))
})

test('toMs passes null through', () => {
  assert.equal(toMs(null), null)
})
