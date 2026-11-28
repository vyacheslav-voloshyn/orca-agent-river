import type { ModelUsage, Usage } from './types.ts'

export function modelFamily(model: string): string | null {
  if (!model || model === '<synthetic>') return null
  const id = model.toLowerCase()
  if (id.includes('opus')) return 'Opus'
  if (id.includes('sonnet')) return 'Sonnet'
  if (id.includes('haiku')) return 'Haiku'
  if (id.includes('fable')) return 'Fable'
  return model
}

export function shownTokens(m: ModelUsage): number {
  return m.input + m.output + m.cacheCreation
}

export function totalShown(u: Usage): number {
  let sum = 0
  for (const m of Object.values(u)) sum += shownTokens(m)
  return sum
}

export function addUsage(u: Usage, family: string, m: ModelUsage): Usage {
  const prev = u[family]
  const next: ModelUsage = prev
    ? {
        input: prev.input + m.input,
        output: prev.output + m.output,
        cacheRead: prev.cacheRead + m.cacheRead,
        cacheCreation: prev.cacheCreation + m.cacheCreation,
      }
    : { ...m }
  return { ...u, [family]: next }
}

// USD per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing, read 2026-11-27.
// One row per family, so each family takes its newest model's price (Opus 5.5, Sonnet 5.5,
// Haiku 5.5 up to 100k prompt tokens, Fable 5.2); older versions in the same family cost up to 10x more.
// The cache read ratio differs by model on that page: 0.05x input for Opus and Sonnet 5.5, 0.1x for
// Haiku 5.5, 0.025x for Fable 5.2.
// cacheCreation uses the 1h cache write price, since Claude Code writes 1h cache entries.
export const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheCreation: number }> = {
  Opus: { input: 4, output: 20, cacheRead: 0.2, cacheCreation: 8 },
  Sonnet: { input: 2, output: 10, cacheRead: 0.1, cacheCreation: 4 },
  Haiku: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheCreation: 0.2 },
  Fable: { input: 8, output: 40, cacheRead: 0.2, cacheCreation: 16 },
}

// A partial sum would understate the cost, so one unpriced family makes the whole estimate null.
export function costUsd(u: Usage): number | null {
  let usd = 0
  for (const [family, m] of Object.entries(u)) {
    const p = PRICES[family]
    if (!p) return null
    usd += (m.input * p.input + m.output * p.output + m.cacheRead * p.cacheRead + m.cacheCreation * p.cacheCreation) / 1e6
  }
  return usd
}

export function sumUsage(a: Usage, b: Usage): Usage {
  let u = a
  for (const [family, m] of Object.entries(b)) u = addUsage(u, family, m)
  return u
}
