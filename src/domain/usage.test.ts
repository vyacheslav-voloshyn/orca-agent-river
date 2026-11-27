import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ModelUsage } from './types.ts'
import { addUsage, costUsd, modelFamily, shownTokens } from './usage.ts'

const u = (input: number, output: number, cacheRead: number, cacheCreation: number): ModelUsage =>
  ({ input, output, cacheRead, cacheCreation })

test('modelFamily maps model ids to families', () => {
  assert.equal(modelFamily('claude-opus-4-5-20251101'), 'Opus')
  assert.equal(modelFamily('claude-sonnet-4-5'), 'Sonnet')
  assert.equal(modelFamily('claude-haiku-4-5'), 'Haiku')
  assert.equal(modelFamily('claude-fable-5-2'), 'Fable')
  assert.equal(modelFamily('<synthetic>'), null)
  assert.equal(modelFamily('gpt-x'), 'gpt-x')
})

test('shownTokens leaves cache reads out', () => {
  assert.equal(shownTokens({ input: 10, output: 20, cacheRead: 1000, cacheCreation: 5 }), 35)
})

test('addUsage adds into a new object', () => {
  const before = { Opus: u(1, 2, 3, 4) }
  assert.deepEqual(addUsage(before, 'Opus', u(1, 1, 1, 1)), { Opus: u(2, 3, 4, 5) })
  assert.deepEqual(before, { Opus: u(1, 2, 3, 4) })
})

test('costUsd gives no estimate for an unknown family', () => {
  assert.equal(costUsd({ 'gpt-x': u(1, 1, 1, 1) }), null)
})
