import type { ActionRequest, ActionResult, AgentView, RunRow, RunView } from './domain/types.ts'
import { parseLine } from './domain/transcript.ts'
import { stepText } from './domain/steps.ts'
import { runCli } from './cli.ts'

// Spike (e): `orchestration send` from the worker needs `--from`, and any label is accepted for a
// plain message; both `run:<id>` and `orca_session_id:<coordinator>` wake a chat coordinator.
// The sender is the run's own mailbox, `run:<id>`. Orca prints `[Reply: orchestration reply --id …]`
// under every current mail except its own `orca:items` (message-formatting.ts), and a reply to a bare
// label such as `plugin:agent-river` fails with terminal_not_found (recipient-routing.ts,
// resolveBareOrchestrationRecipient). A reply to a `run:` sender goes to that run's mailbox without a
// liveness check (resolveReplyRecipient), so the coordinator's answer lands in its own chat.
export const SEND_MODE: { supported: boolean; replyTo: 'run' | 'orca_session_id' } = {
  supported: true,
  replyTo: 'orca_session_id',
}
const SENDER_LABEL = 'Agent River' // the mail header names the run, so the subject names the panel
// A reply to `run:<id>` comes back into the coordinator's own chat with a fresh reply hint, which
// invites a loop; the body asks for the answer in the chat, where the user reads it.
const ANSWER_NOTE = 'Sent by the user from the Agent River panel. Answer in this chat, not with orchestration reply.'

// Deny's approval id and the deny call are unverified against a live permission prompt; while off,
// deny answers not_supported and the panel offers Open chat.
const DENY_ENABLED = false

const OUTPUT_BYTES = 64 * 1024
// Tool results and thinking fill most of a transcript's bytes, so the raw window read from the end
// is much larger than the rendered text kept.
const TAIL_READ_BYTES = 1024 * 1024
// worker-read pages from the oldest message, about 50 KB a page; past these bounds the tail comes
// from the transcript file instead.
const READ_MAX_PAGES = 20
const READ_MAX_MS = 10_000

export type ActionTarget = {
  run: RunView
  row: RunRow // RunView carries no coordinator handle, which gate-resolve and deny need as `--from`; a stand-in for an ad-hoc run
  agent: AgentView
  transcriptPath: string | null
}

export type ActionDeps = {
  cli: () => string | null
  host: (method: string, params?: object) => Promise<any>
  find: (runId: string, agentId: string) => ActionTarget | null
  tailText: (path: string, maxBytes: number) => string
}

const NOT_SUPPORTED: ActionResult = { ok: false, error: 'not_supported' }
const fail = (error: string): ActionResult => ({ ok: false, error })
const done = (message: string, output?: string): ActionResult =>
  output === undefined ? { ok: true, message } : { ok: true, message, output }

// A subagent has no workspace of its own; it runs in its parent session's. workspace.open takes
// both contract forms: `folder:<id>` opens the folder workspace, anything else not `identity:` is
// wrapped as the `id:<repoId>::<path>` selector (Orca plugin-host-runtime-call.ts).
function workspaceOf(run: RunView, agent: AgentView): string | null {
  let cur: AgentView | undefined = agent
  const seen = new Set<string>()
  while (cur && !seen.has(cur.id)) {
    if (cur.workspaceId) return cur.workspaceId
    seen.add(cur.id)
    const parentId: string | null = cur.parentId
    cur = run.agents.find((a) => a.id === parentId)
  }
  return null
}

// gate-resolve and deny take only a terminal coordinator's handle as `--from`. Orca refuses
// `plugin:agent-river` (stable_pane_required), another run's chat (run_required) and a chat
// coordinator named by `orca_session_id:` (session_caller_chat_not_declarable), so a
// chat-coordinated run gets not_supported and the panel offers Open chat.
function runSender(row: RunRow): string | null {
  return row.coordinatorHandle
}

// The CLI's parser takes a separate value that starts with `--` for the next flag, so reply text
// such as `--to=…` would rewrite the command. The `--name=value` form is read verbatim.
function flag(name: string, value: string): string {
  return `--${name}=${value}`
}

function subjectOf(text: string): string {
  const line = `${SENDER_LABEL}: ${text.trim().split('\n', 1)[0]}`
  return line.length > 72 ? `${line.slice(0, 71)}…` : line
}

type Item = { role: string; text: string }

function render(items: Item[]): string {
  const out = items.filter((i) => i.text.trim()).map((i) => `${i.role}: ${i.text.trim()}`).join('\n\n')
  if (Buffer.byteLength(out) <= OUTPUT_BYTES) return out
  const buf = Buffer.from(out)
  // Skip continuation bytes so the cut does not land inside a character.
  let start = buf.length - OUTPUT_BYTES
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++
  return buf.toString('utf8', start)
}

function blockItems(role: string, blocks: unknown): Item[] {
  if (typeof blocks === 'string') return [{ role, text: blocks }]
  if (!Array.isArray(blocks)) return []
  const items: Item[] = []
  for (const b of blocks as { type?: unknown; text?: unknown; name?: unknown; input?: unknown }[]) {
    if (b?.type === 'text' && typeof b.text === 'string') items.push({ role, text: b.text })
    else if ((b?.type === 'tool_use' || b?.type === 'tool-call') && typeof b.name === 'string') {
      items.push({ role, text: `→ ${stepText({ name: b.name, input: b.input }, null)}` })
    }
  }
  return items
}

function transcriptItems(jsonl: string): Item[] {
  const items: Item[] = []
  for (const line of jsonl.split('\n')) {
    const e = parseLine(line)
    if (e?.type === 'user' || e?.type === 'assistant') items.push(...blockItems(e.type, e.message?.content))
  }
  return items
}

async function readWorker(cli: string, dispatchId: string, fallback: () => string | null): Promise<ActionResult> {
  const deadline = Date.now() + READ_MAX_MS
  const items: Item[] = []
  let cursor: string | null = null
  for (let page = 0; page < READ_MAX_PAGES && Date.now() < deadline; page++) {
    const args = ['orchestration', 'worker-read', flag('dispatch', dispatchId), flag('limit', '1000')]
    const r = await runCli(cli, cursor ? [...args, flag('cursor', cursor)] : args)
    if (r?.source === 'terminal') return done('Output', render([{ role: 'terminal', text: (r.terminal?.tail ?? []).join('\n') }]))
    const t = r?.transcript
    const messages: { role?: unknown; blocks?: unknown }[] = t?.messages ?? []
    for (const m of messages) {
      if (m.role === 'user' || m.role === 'assistant') items.push(...blockItems(m.role, m.blocks))
    }
    // The cursor of the last page stays set for output still to come, so an empty page ends it.
    if (messages.length === 0 || !t?.nextCursor || t.nextCursor === cursor) return done('Output', render(items))
    cursor = t.nextCursor
  }
  const tail = fallback()
  return tail === null ? done('Output, not the latest: too long to read through', render(items)) : done('Output', tail)
}

export function createActions(deps: ActionDeps): (req: ActionRequest) => Promise<ActionResult> {
  const send = async (cli: string, runId: string, to: string, text: string, message: string) => {
    await runCli(cli, ['orchestration', 'send', flag('to', to), flag('subject', subjectOf(text)), flag('body', `${text}\n\n${ANSWER_NOTE}`), flag('from', `run:${runId}`)])
    return done(message)
  }

  return async (req) => {
    const target = deps.find(req.runId, req.agentId)
    if (!target) return fail('This agent is no longer in the run.')
    const { run, row, agent, transcriptPath } = target
    const ask = agent.ask
    if (req.action === 'deny' && !DENY_ENABLED) return NOT_SUPPORTED
    // An ad-hoc run is linked only through worktree lineage; the plugin does not act on its chats.
    if (run.adhoc && req.action !== 'openChat' && req.action !== 'readOutput') return NOT_SUPPORTED
    const needsCli = req.action !== 'openChat' && req.action !== 'openWorktree'
    const cli = needsCli ? deps.cli() : null
    if (needsCli && !cli && !(req.action === 'readOutput' && agent.kind !== 'worker')) {
      return fail('Orca CLI not found. Set "Orca CLI path" in the plugin settings.')
    }
    const sendable = ['retry', 'merge', 'reply', 'deny', 'resolveGate'].includes(req.action)
    if (sendable && !SEND_MODE.supported) return NOT_SUPPORTED
    try {
      switch (req.action) {
        case 'openChat':
        case 'openWorktree': {
          const workspaceId = workspaceOf(run, agent)
          if (!workspaceId) return fail('No workspace is known for this agent.')
          await deps.host('workspace.open', { workspaceId })
          return done('Opened in Orca')
        }
        case 'readOutput': {
          const tail = () => (transcriptPath ? render(transcriptItems(deps.tailText(transcriptPath, TAIL_READ_BYTES))) : null)
          if (agent.kind === 'worker' && agent.dispatchId) {
            return await readWorker(cli!, agent.dispatchId, tail)
          }
          const output = tail()
          return output === null ? fail('No transcript for this agent yet.') : done('Output', output)
        }
        case 'stop': {
          if (agent.kind !== 'worker' || !agent.dispatchId) return fail('Only workers can be stopped.')
          await runCli(cli!, ['orchestration', 'worker-stop', flag('dispatch', agent.dispatchId)])
          return done(`Stopped ${agent.name}`)
        }
        case 'retry': {
          if (!agent.dispatchId) return fail('This agent has no dispatch to retry.')
          const text = `Retry task ${agent.name} (dispatch ${agent.dispatchId})`
          return await send(cli!, run.id, `run:${run.id}`, text, 'Asked the coordinator to retry')
        }
        case 'merge': {
          const text = `Merge ${agent.name} into the run branch`
          return await send(cli!, run.id, `run:${run.id}`, text, 'Asked the coordinator to merge')
        }
        case 'reply': {
          const text = req.text?.trim()
          if (!text) return fail('The reply is empty.')
          const to = SEND_MODE.replyTo === 'orca_session_id' && row.coordinatorOrcaSessionId
            ? `orca_session_id:${row.coordinatorOrcaSessionId}`
            : `run:${run.id}`
          return await send(cli!, run.id, to, text, 'Sent to the coordinator')
        }
        case 'deny': {
          const reason = req.text?.trim()
          const sender = runSender(row)
          if (ask?.kind !== 'permission' || !ask.approvalId || !agent.dispatchId) return fail('No open permission prompt.')
          if (!reason) return fail('Give a reason.')
          if (!sender) return NOT_SUPPORTED
          await runCli(cli!, [
            'orchestration', 'deny', flag('dispatch', agent.dispatchId), flag('prompt', ask.approvalId),
            flag('reason', reason), flag('from', sender),
          ])
          return done('Denied')
        }
        case 'resolveGate': {
          if (ask?.kind !== 'gate') return fail('No pending decision for this agent.')
          if (req.gateId !== ask.gateId) return fail('This decision changed. Pick again.')
          if (!req.option || !ask.options.includes(req.option)) return fail('Pick one of the offered options.')
          const sender = runSender(row)
          if (!sender) return NOT_SUPPORTED
          await runCli(cli!, ['orchestration', 'gate-resolve', flag('id', ask.gateId), flag('resolution', req.option), flag('from', sender)])
          return done(`Resolved: ${req.option}`)
        }
        case 'reviewDiff': {
          const workspaceId = workspaceOf(run, agent)
          if (!workspaceId) return fail('No worktree is known for this agent.')
          // A folder workspace (`folder:<id>`) is not a Git worktree, so it has no diff.
          if (!workspaceId.includes('::')) return fail('This agent runs in a folder, not a Git worktree, so there is no diff to show.')
          await runCli(cli!, ['file', 'open-changed', flag('worktree', `id:${workspaceId}`), flag('mode', 'diff'), '--focus'])
          return done('Opened the diff')
        }
        default:
          return fail(`Unknown action ${String((req as { action?: unknown }).action)}`)
      }
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err))
    }
  }
}
