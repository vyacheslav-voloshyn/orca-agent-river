import type { ModelUsage, Step, TranscriptSummary } from './types.ts'
import { addUsage, modelFamily, shownTokens } from './usage.ts'
import { callStep, stepText, textStep } from './steps.ts'
import { toMs } from './time.ts'

// One parsed JSONL line of a Claude Code transcript. Only the fields read here are typed; every
// one may be missing, since the file mixes many line types (attachment, system, queue-operation...).
export type Entry = {
  type?: unknown
  timestamp?: unknown
  cwd?: unknown
  message?: {
    id?: unknown
    model?: unknown
    usage?: unknown
    content?: unknown
  }
}

type Block = { type?: unknown; id?: unknown; name?: unknown; input?: unknown; text?: unknown; tool_use_id?: unknown; is_error?: unknown; content?: unknown }

const RATE_WINDOW_MS = 120_000

export function emptySummary(): TranscriptSummary {
  return {
    cwd: null,
    usage: {},
    byMessage: {},
    model: null,
    firstAt: null,
    lastOutputAt: null,
    step: null,
    ask: null,
    erroredToolUseIds: [],
    spawnedToolUseIds: [],
  }
}

export function parseLine(line: string): Entry | null {
  let v: unknown
  try {
    v = JSON.parse(line)
  } catch {
    return null
  }
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Entry) : null
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null
}

// `byMessage` and `Usage` are plain objects keyed by transcript text, so a key such as
// `constructor` or `__proto__` would read Object.prototype instead of a stored entry.
function mapKey(v: string | null): string | null {
  return v !== null && !(v in Object.prototype) ? v : null
}

function count(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

// Only the four top-level counters: `usage.iterations` and `usage.cache_creation` repeat the same
// tokens broken down differently and must not be added again.
function toModelUsage(u: unknown): ModelUsage {
  const r = u && typeof u === 'object' ? (u as Record<string, unknown>) : {}
  return {
    input: count(r.input_tokens),
    output: count(r.output_tokens),
    cacheRead: count(r.cache_read_input_tokens),
    cacheCreation: count(r.cache_creation_input_tokens),
  }
}

function negate(m: ModelUsage): ModelUsage {
  return { input: -m.input, output: -m.output, cacheRead: -m.cacheRead, cacheCreation: -m.cacheCreation }
}

function blocks(content: unknown): Block[] {
  return Array.isArray(content) ? content.filter((b): b is Block => !!b && typeof b === 'object') : []
}

function firstQuestion(input: unknown): string | null {
  const qs = input && typeof input === 'object' ? (input as { questions?: unknown }).questions : null
  if (!Array.isArray(qs) || qs.length === 0 || !qs[0] || typeof qs[0] !== 'object') return null
  const q = (qs[0] as { question?: unknown }).question
  return typeof q === 'string' && q.trim() ? q.trim() : null
}

export function applyEntry(s: TranscriptSummary, e: Entry): TranscriptSummary {
  const next: TranscriptSummary = { ...s }

  const at = typeof e.timestamp === 'string' ? toMs(e.timestamp) : null
  if (at !== null) {
    if (next.firstAt === null || at < next.firstAt) next.firstAt = at
    if (next.lastOutputAt === null || at > next.lastOutputAt) next.lastOutputAt = at
  }
  if (next.cwd === null) next.cwd = str(e.cwd)

  const msg = e.message && typeof e.message === 'object' ? e.message : null
  if (!msg) return next

  if (e.type === 'assistant') {
    const family = mapKey(typeof msg.model === 'string' ? modelFamily(msg.model) : null)
    const id = mapKey(str(msg.id))
    // Claude Code writes each content block of one API message as its own line and repeats the
    // message's usage on each, so usage is kept per message id and the latest line replaces it.
    if (family && id) {
      const m = toModelUsage(msg.usage)
      const prev = s.byMessage[id]
      let usage = prev ? addUsage(s.usage, prev.family, negate(prev.usage)) : s.usage
      usage = addUsage(usage, family, m)
      next.usage = usage
      next.byMessage = { ...s.byMessage, [id]: { family, usage: m, at: at ?? prev?.at ?? 0 } }
    }
    if (family) next.model = family

    for (const b of blocks(msg.content)) {
      if (b.type === 'text') {
        const t = typeof b.text === 'string' ? textStep(b.text) : ''
        if (t) next.step = t
      } else if (b.type === 'tool_use' && typeof b.name === 'string') {
        next.step = stepText({ name: b.name, input: b.input }, next.cwd)
        const toolUseId = str(b.id)
        if (!toolUseId) continue
        if (b.name === 'Agent' || b.name === 'Task') next.spawnedToolUseIds = [...next.spawnedToolUseIds, toolUseId]
        if (b.name === 'AskUserQuestion') next.ask = { toolUseId, text: firstQuestion(b.input) ?? next.step }
      }
    }
  } else if (e.type === 'user') {
    for (const b of blocks(msg.content)) {
      if (b.type !== 'tool_result') continue
      const toolUseId = str(b.tool_use_id)
      if (!toolUseId) continue
      if (b.is_error === true) next.erroredToolUseIds = [...next.erroredToolUseIds, toolUseId]
      if (next.ask?.toolUseId === toolUseId) next.ask = null
    }
  }
  return next
}

export function rateKPerMin(s: TranscriptSummary, now: number): number {
  let tokens = 0
  for (const m of Object.values(s.byMessage)) {
    if (m.at > now - RATE_WINDOW_MS && m.at <= now) tokens += shownTokens(m.usage)
  }
  return tokens / 1000 / (RATE_WINDOW_MS / 60_000)
}

const STEP_LIMIT = 8
// Tool results and thinking fill most of a transcript's bytes, so a small tail can hold only a few
// steps: the window grows until it holds STEP_LIMIT steps or reaches the last size.
export const STEP_WINDOWS = [64 * 1024, 128 * 1024, 256 * 1024]
// A newest line longer than the last window (a large tool result) leaves no whole line in it, so a
// tail without any step is read once more up to this size.
export const STEP_READ_CAP = 1024 * 1024

// Text of a tool result: a string, or text blocks. Claude Code wraps a refused call's message in
// `<tool_use_error>`.
function resultText(content: unknown): string {
  const raw = typeof content === 'string'
    ? content
    : blocks(content).map((b) => (b.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('\n')
  return raw.replace(/<\/?tool_use_error>/g, '')
}

// The agent's last steps, newest last, from the tail of its transcript: tool calls, assistant text
// and failed tool results. Lines without a timestamp are skipped.
export function recentSteps(lines: string[], limit = STEP_LIMIT): Step[] {
  const steps: Step[] = []
  let cwd: string | null = null
  for (const line of lines) {
    const e = parseLine(line)
    if (!e) continue
    cwd ??= str(e.cwd)
    const at = typeof e.timestamp === 'string' ? toMs(e.timestamp) : null
    const msg = e.message && typeof e.message === 'object' ? e.message : null
    if (at === null || !msg) continue
    for (const b of blocks(msg.content)) {
      if (e.type === 'assistant' && b.type === 'text' && typeof b.text === 'string') {
        const text = textStep(b.text)
        if (text) steps.push({ at, kind: 'text', text })
      } else if (e.type === 'assistant' && b.type === 'tool_use' && typeof b.name === 'string') {
        steps.push({ at, kind: 'tool', text: callStep({ name: b.name, input: b.input }, cwd) })
      } else if (e.type === 'user' && b.type === 'tool_result' && b.is_error === true) {
        steps.push({ at, kind: 'error', text: textStep(resultText(b.content)) || 'Tool error' })
      }
    }
  }
  return steps.slice(-limit)
}

// The last steps from the end of one transcript, read through `tail(maxBytes)` with growing windows.
export function stepsFromTail(tail: (maxBytes: number) => string, windows = STEP_WINDOWS, cap = STEP_READ_CAP): Step[] {
  let steps: Step[] = []
  for (const bytes of windows) {
    steps = recentSteps(tail(bytes).split('\n'))
    if (steps.length >= STEP_LIMIT) break
  }
  return steps.length === 0 ? recentSteps(tail(cap).split('\n')) : steps
}
